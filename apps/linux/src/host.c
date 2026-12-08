#include "host.h"
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <locale.h>
#include <string.h>

static const char *const errors[] = {"denied", "not_found", "timeout", "network", "tls",
    "cancelled", "unsupported", "io", "crypto", "internal"};

JsonNode *json_string(const char *text)
{
    return json_node_init_string(json_node_alloc(), text);
}

JsonNode *json_bytes(GBytes *bytes)
{
    gsize size;
    const guint8 *data = g_bytes_get_data(bytes, &size);
    g_autofree char *encoded = g_base64_encode(data, size);
    return json_string(encoded);
}

JsonNode *json_object_node(JsonObject *object)
{
    JsonNode *node = json_node_new(JSON_NODE_OBJECT);
    json_node_take_object(node, object);
    return node;
}

JsonNode *json_array_node(JsonArray *array)
{
    JsonNode *node = json_node_new(JSON_NODE_ARRAY);
    json_node_take_array(node, array);
    return node;
}

const char *node_string(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_STRING ? json_node_get_string(node) : NULL;
}

JsonObject *node_object(JsonNode *node)
{
    return node && JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
}

JsonArray *node_array(JsonNode *node)
{
    return node && JSON_NODE_HOLDS_ARRAY(node) ? json_node_get_array(node) : NULL;
}

gint64 node_int(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_INT64 ? json_node_get_int(node) : 0;
}

gboolean node_bool(JsonNode *node)
{
    return node && json_node_get_value_type(node) == G_TYPE_BOOLEAN && json_node_get_boolean(node);
}

JsonNode *member(JsonObject *object, const char *key)
{
    return object ? json_object_get_member(object, key) : NULL;
}

JsonNode *arg(JsonArray *args, guint index)
{
    return args && index < json_array_get_length(args) ? json_array_get_element(args, index) : NULL;
}

void host_fail(HostReply reply, gpointer data, HostCode code, const char *message)
{
    g_autoptr(GError) error = g_error_new_literal(HOST_ERROR, code, message);
    reply(NULL, error, data);
}

void reply_string(HostReply reply, gpointer data, const char *text)
{
    g_autoptr(JsonNode) node = json_string(text);
    reply(node, NULL, data);
}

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
    json_object_set_array_member(info, "capabilities", caps);
    if (host->desktop)
        desktop_info(host->desktop, caps, info);
    reply(node, NULL, data);
}

static void decode_gray(const char *encoded, JsonObject *options, HostReply reply, gpointer data)
{
    gboolean mask = g_strcmp0(node_string(member(options, "mask")), "rgb-lt-50") == 0;
    gsize size = 0;
    g_autofree guint8 *bytes = encoded ? g_base64_decode(encoded, &size) : NULL;
    const char *format = NULL;
    if (size >= 8 && !memcmp(bytes, "\x89PNG\r\n\x1a\n", 8))
        format = "png";
    else if (size >= 3 && !memcmp(bytes, "\xff\xd8\xff", 3))
        format = "jpeg";
    if (!format) {
        host_fail(reply, data, DENIED, "Expected a PNG or JPEG image");
        return;
    }
    g_autoptr(GError) error = NULL;
    g_autoptr(GdkPixbufLoader) loader = gdk_pixbuf_loader_new_with_type(format, &error);
    if (!loader) {
        host_fail(reply, data, IO, error->message);
        return;
    }
    gboolean written = gdk_pixbuf_loader_write(loader, bytes, size, &error);
    gboolean closed = gdk_pixbuf_loader_close(loader, NULL);
    GdkPixbuf *pixbuf = gdk_pixbuf_loader_get_pixbuf(loader);
    if (!written || !closed || !pixbuf) {
        host_fail(reply, data, IO, error ? error->message : "Invalid image data");
        return;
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
    g_autoptr(JsonNode) node = json_object_node(result);
    json_object_set_int_member(result, "width", width);
    json_object_set_int_member(result, "height", height);
    json_object_set_member(result, "pixels", json_bytes(image));
    reply(node, NULL, data);
}

typedef struct {
    char *op;
    JsonArray *args;
    HostReply reply;
    gpointer data;
} StorageCall;

static void storage_thread(gpointer data, gpointer unused G_GNUC_UNUSED)
{
    g_autoptr(GTask) task = data;
    StorageCall *call = g_task_get_task_data(task);
    g_autoptr(GError) error = NULL;
    JsonNode *result = storage_run(call->op, call->args, &error);
    if (error)
        g_task_return_error(task, g_steal_pointer(&error));
    else
        g_task_return_pointer(task, result, (GDestroyNotify)json_node_unref);
}

static void storage_done(GObject *object G_GNUC_UNUSED, GAsyncResult *result, gpointer data)
{
    g_autofree StorageCall *call = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(JsonNode) node = g_task_propagate_pointer(G_TASK(result), &error);
    call->reply(node, error, call->data);
    g_clear_pointer(&call->args, json_array_unref);
    g_free(call->op);
}

static void queue_storage(const char *op, JsonArray *args, HostReply reply, gpointer data)
{
    static GThreadPool *pool;
    if (!pool)
        pool = g_thread_pool_new(storage_thread, NULL, 1, FALSE, NULL);
    StorageCall *call = g_new0(StorageCall, 1);
    *call = (StorageCall){g_strdup(op), args ? json_array_ref(args) : NULL, reply, data};
    GTask *task = g_task_new(NULL, NULL, storage_done, call);
    g_task_set_task_data(task, call, NULL);
    g_thread_pool_push(pool, task, NULL);
}

void host_dispatch(Host *host, const char *op, JsonArray *args, HostReply reply, gpointer data)
{
    static const char *const storage_ops[] = {"store.get", "store.set", "store.delete", "store.list",
        "prefs.get", "prefs.set", "legacy.list", "legacy.read", NULL};
    if (g_str_equal(op, "info"))
        app_info(host, reply, data);
    else if (g_str_equal(op, "http.request"))
        http_request(host, node_object(arg(args, 0)), reply, data);
    else if (g_strv_contains(storage_ops, op))
        queue_storage(op, args, reply, data);
    else if (g_str_equal(op, "image.decodeGray"))
        decode_gray(node_string(arg(args, 0)), node_object(arg(args, 1)), reply, data);
    else if (host->desktop)
        desktop_dispatch(host, op, args, reply, data);
    else if (g_str_equal(op, "notify.permission"))
        reply_string(reply, data, "denied");
    else
        host_fail(reply, data, UNSUPPORTED, "This operation requires a desktop session");
}

typedef struct {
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
    *call = (Envelope){id ? json_node_copy(id) : json_node_new(JSON_NODE_NULL), send, data};
    if (!id || !op || !args) {
        host_fail(envelope_reply, call, DENIED, "Expected a request with id, op and an args array");
        return;
    }
    host_dispatch(host, op, args, envelope_reply, call);
}
