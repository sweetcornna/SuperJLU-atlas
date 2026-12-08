#include "host.h"
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <locale.h>
#include <string.h>

static const char *const errors[] = {"denied", "not_found", "timeout", "network", "tls",
    "cancelled", "unsupported", "io", "crypto", "internal", "conflict"};

static void app_info(Host *host, HostReply reply, gpointer data)
{
    JsonObject *info = json_object_new();
    g_autoptr(JsonNode) node = json_object_node(info);
    g_autofree char *os = g_get_os_info(G_OS_INFO_KEY_VERSION_ID);
    const char *language = g_get_language_names()[0];
    g_autofree char *locale = g_strndup(language, strcspn(language, ".@"));
    g_strdelimit(locale, "_", '-');
    json_object_set_string_member(info, "platform", host->desktop ? "linux" : "headless");
    json_object_set_string_member(info, "osVersion", os ? os : "Linux");
    json_object_set_string_member(info, "appVersion", APP_VERSION);
    json_object_set_string_member(info, "build", APP_VERSION);
    json_object_set_string_member(info, "locale", locale);
    json_object_set_string_member(info, "colorScheme", host->dark ? "dark" : "light");
    json_object_set_boolean_member(info, "reduceMotion", FALSE);
    json_object_set_boolean_member(info, "debug", APP_DEBUG);
    JsonObject *safe = json_object_new();
    json_object_set_int_member(safe, "top", 0);
    json_object_set_int_member(safe, "right", 0);
    json_object_set_int_member(safe, "bottom", 0);
    json_object_set_int_member(safe, "left", 0);
    json_object_set_object_member(info, "safeArea", safe);
    JsonArray *caps = json_array_new();
    json_array_add_string_element(caps, "legacy-import");
    json_array_add_string_element(caps, "store-cas");
    json_object_set_array_member(info, "capabilities", caps);
    if (host->desktop)
        desktop_info(host->desktop, caps, info);
    reply(node, NULL, data);
}

#define MAX_IMAGE_PIXELS (4 * 1024 * 1024)

static void image_size(GdkPixbufLoader *loader, int width, int height, gpointer data)
{
    gboolean *oversize = data;
    if ((gint64)width * height > MAX_IMAGE_PIXELS) {
        *oversize = TRUE;
        /* PNG and JPEG loaders stop before allocating pixels when the target is zero. */
        gdk_pixbuf_loader_set_size(loader, 0, 0);
    }
}

static JsonNode *decode_gray(JsonArray *args, GError **error)
{
    const char *encoded = node_string(arg(args, 0));
    JsonObject *options = node_object(arg(args, 1));
    gboolean mask = g_strcmp0(node_string(member(options, "mask")), "rgb-lt-50") == 0;
    gsize size = 0;
    g_autofree guint8 *bytes = encoded ? g_base64_decode(encoded, &size) : NULL;
    const char *format = NULL;
    if (size >= 8 && !memcmp(bytes, "\x89PNG\r\n\x1a\n", 8))
        format = "png";
    else if (size >= 3 && !memcmp(bytes, "\xff\xd8\xff", 3))
        format = "jpeg";
    if (!format) {
        g_set_error_literal(error, HOST_ERROR, DENIED, "Expected a PNG or JPEG image");
        return NULL;
    }
    g_autoptr(GError) cause = NULL;
    g_autoptr(GdkPixbufLoader) loader = gdk_pixbuf_loader_new_with_type(format, &cause);
    if (!loader) {
        g_set_error_literal(error, HOST_ERROR, IO, cause->message);
        return NULL;
    }
    gboolean oversize = FALSE;
    g_signal_connect(loader, "size-prepared", G_CALLBACK(image_size), &oversize);
    gboolean written = gdk_pixbuf_loader_write(loader, bytes, size, &cause);
    gboolean closed = gdk_pixbuf_loader_close(loader, NULL);
    GdkPixbuf *pixbuf = gdk_pixbuf_loader_get_pixbuf(loader);
    if (oversize || !written || !closed || !pixbuf) {
        g_set_error_literal(error, HOST_ERROR, IO, oversize ? "Image dimensions exceed 4194304 pixels" :
            cause ? cause->message : "Invalid image data");
        return NULL;
    }
    int width = gdk_pixbuf_get_width(pixbuf), height = gdk_pixbuf_get_height(pixbuf);
    int channels = gdk_pixbuf_get_n_channels(pixbuf), stride = gdk_pixbuf_get_rowstride(pixbuf);
    const guint8 *source = gdk_pixbuf_read_pixels(pixbuf);
    gsize count = (gsize)width * height;
    guint8 *gray = g_malloc(count);
    for (int y = 0; y < height; y++) {
        const guint8 *pixel = source + (gsize)y * stride;
        for (int x = 0; x < width; x++, pixel += channels) {
            if (mask) {
                gray[(gsize)y * width + x] = pixel[0] < 50 && pixel[1] < 50 && pixel[2] < 50 ? 0 : 255;
                continue;
            }
            guint intensity = (299 * pixel[0] + 587 * pixel[1] + 114 * pixel[2] + 500) / 1000;
            if (channels == 4)
                intensity = (intensity * pixel[3] + 255 * (255 - pixel[3]) + 127) / 255;
            gray[(gsize)y * width + x] = intensity;
        }
    }
    g_autoptr(GBytes) image = g_bytes_new_take(gray, count);
    JsonObject *result = json_object_new();
    json_object_set_int_member(result, "width", width);
    json_object_set_int_member(result, "height", height);
    json_object_set_member(result, "pixels", json_bytes(image));
    return json_object_node(result);
}

typedef struct {
    Host *host;
    char *op;
    JsonArray *args;
    HostReply reply;
    gpointer data;
    guint64 page;
    StorageReset reset;
} WorkCall;

static GThreadPool *storage_pool;

static void finish_work(GTask *task, JsonNode *node, GError *error)
{
    if (error)
        g_task_return_error(task, error);
    else
        g_task_return_pointer(task, node, (GDestroyNotify)json_node_unref);
}

static void image_thread(GTask *task, gpointer source G_GNUC_UNUSED, gpointer data,
                         GCancellable *cancel G_GNUC_UNUSED)
{
    WorkCall *call = data;
    GError *error = NULL;
    JsonNode *node = decode_gray(call->args, &error);
    finish_work(task, node, error);
}

static void storage_thread(gpointer data, gpointer unused G_GNUC_UNUSED)
{
    g_autoptr(GTask) task = data;
    WorkCall *call = g_task_get_task_data(task);
    GError *error = NULL;
    StorageReset *reset = call->host->mcp ? NULL : &call->reset;
    JsonNode *result = storage_run(call->op, call->args, &call->host->storage_checked, reset, &error);
    finish_work(task, result, error);
}

static void work_done(GObject *object G_GNUC_UNUSED, GAsyncResult *result, gpointer data)
{
    g_autofree WorkCall *call = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(JsonNode) node = g_task_propagate_pointer(G_TASK(result), &error);
    Host *host = call->host;
    gboolean cleared = !error && g_str_equal(call->op, "store.clearAll");
    if (call->reset.generation >= 0 && call->page == host->storage_page) {
        gint64 seen = host->seen_storage_generation;
        if (!call->reset.reason && seen >= 0 && call->reset.generation != seen)
            cleared = TRUE;
        if (call->reset.reason && call->reset.generation != seen &&
            (seen >= 0 || call->reset.pending)) {
            host->reset_needs_ack = call->reset.pending;
            if (host->desktop) {
                host->reply_reset = call->reset.reason;
            } else if (host->storage_event) {
                JsonObject *event = json_object_new();
                json_object_set_string_member(event, "type", "storageReset");
                json_object_set_string_member(event, "reason", call->reset.reason);
                host->storage_event(event, host->storage_event_data);
            }
        }
        host->seen_storage_generation = call->reset.generation;
    }
    if (cleared)
        host->reset_needs_ack = FALSE;
    gboolean widget = g_str_equal(call->op, "widget.publish");
    if (host->desktop && (cleared || widget || g_str_equal(call->op, "notify.schedule")))
        desktop_publications_changed(host->desktop, widget && !error);
    call->reply(node, error, call->data);
    host->reply_reset = NULL;
    g_clear_pointer(&call->args, json_array_unref);
    g_free(call->op);
}

static void queue_work(Host *host, const char *op, JsonArray *args, HostReply reply, gpointer data, gboolean image)
{
    WorkCall *call = g_new(WorkCall, 1);
    *call = (WorkCall){.host = host, .op = g_strdup(op), .args = args ? json_array_ref(args) : NULL,
        .reply = reply, .data = data, .page = host->storage_page, .reset = {.generation = -1}};
    GTask *task = g_task_new(NULL, NULL, work_done, call);
    g_task_set_task_data(task, call, NULL);
    if (image) {
        g_task_run_in_thread(task, image_thread);
        g_object_unref(task);
    } else {
        if (!storage_pool)
            storage_pool = g_thread_pool_new(storage_thread, NULL, 1, FALSE, NULL);
        g_thread_pool_push(storage_pool, task, NULL);
    }
}

void host_ack_storage_reset(Host *host, HostReply reply, gpointer data)
{
    if (host->testpage) {
        reply(NULL, NULL, data);
        return;
    }
    g_autoptr(JsonArray) args = json_array_new();
    json_array_add_int_element(args, host->reset_needs_ack ? host->seen_storage_generation : -1);
    queue_work(host, "store.ready", args, reply, data, FALSE);
    host->reset_needs_ack = FALSE;
}

void host_drain_storage(void)
{
    if (storage_pool)
        g_thread_pool_free(g_steal_pointer(&storage_pool), FALSE, TRUE);
}

void host_dispatch(Host *host, const char *op, JsonArray *args, HostReply reply, gpointer data)
{
    static const char *const storage_ops[] = {"store.get", "store.set", "store.delete", "store.list",
        "store.getVersioned", "store.compareAndSet", "store.clearAll",
        "prefs.get", "prefs.set", "legacy.list", "legacy.read", "widget.publish", "notify.schedule", NULL};
    if (g_str_equal(op, "info")) {
        if (!host->desktop || !desktop_defer_info(host->desktop, reply, data))
            app_info(host, reply, data);
    } else if (g_str_equal(op, "http.request"))
        http_request(host, node_object(arg(args, 0)), reply, data);
    else if (g_strv_contains(storage_ops, op))
        queue_work(host, op, args, reply, data, FALSE);
    else if (g_str_equal(op, "image.decodeGray"))
        queue_work(host, op, args, reply, data, TRUE);
    else if (host->desktop)
        desktop_dispatch(host, op, args, reply, data);
    else if (g_str_equal(op, "notify.permission"))
        reply_string(reply, data, "denied");
    else
        host_fail(reply, data, UNSUPPORTED, "This operation requires a desktop session");
}

typedef struct {
    Host *host;
    JsonNode *id;
    void (*send)(const char *, gpointer);
    gpointer data;
} Envelope;

static void envelope_reply(JsonNode *value, const GError *error, gpointer data)
{
    g_autofree Envelope *call = data;
    JsonObject *object = json_object_new();
    g_autoptr(JsonNode) node = json_object_node(object);
    json_object_set_member(object, "id", call->id);
    json_object_set_boolean_member(object, "ok", !error);
    if (call->host->reply_reset)
        json_object_set_string_member(object, "storageReset", call->host->reply_reset);
    if (error) {
        JsonObject *details = json_object_new();
        HostCode code = error->domain == HOST_ERROR ? (HostCode)error->code : INTERNAL;
        json_object_set_string_member(details, "code", errors[code]);
        json_object_set_string_member(details, "message", error->message);
        json_object_set_object_member(object, "error", details);
    } else {
        json_object_set_member(object, "result", value ? json_node_copy(value) : json_node_new(JSON_NODE_NULL));
    }
    g_autofree char *json = json_to_string(node, FALSE);
    call->send(json, call->data);
}

void host_envelope(Host *host, const char *message, void (*send)(const char *, gpointer), gpointer data)
{
    g_autoptr(JsonNode) node = message ? json_from_string(message, NULL) : NULL;
    JsonObject *object = node_object(node);
    JsonNode *id = member(object, "id");
    const char *op = node_string(member(object, "op"));
    JsonArray *args = node_array(member(object, "args"));
    Envelope *call = g_new0(Envelope, 1);
    *call = (Envelope){host, id ? json_node_copy(id) : json_node_new(JSON_NODE_NULL), send, data};
    if (!id || !op || !args) {
        host_fail(envelope_reply, call, DENIED, "Expected a request with id, op and an args array");
        return;
    }
    host_dispatch(host, op, args, envelope_reply, call);
}
