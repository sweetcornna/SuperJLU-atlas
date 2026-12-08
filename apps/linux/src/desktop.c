#include "host.h"
#include "autostart.h"
#include "tray.h"
#include "wall-clock.h"
#include "sj_theme.h"
#include <gtk/gtk.h>
#include <webkit/webkit.h>
#include <stdio.h>
#include <string.h>

#define SETTINGS "org.freedesktop.portal.Settings"
#define APPEARANCE "org.freedesktop.appearance"
#define CHANNEL "superjlu"
#define BRIDGE_WORLD "superjlu-native"
#define CSP "default-src 'self'; script-src 'self'; style-src 'self'; " \
    "img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'"

static void dismiss_sandbox_help(GObject *source G_GNUC_UNUSED, GAsyncResult *result G_GNUC_UNUSED,
                                 gpointer data)
{
    g_main_loop_quit(data);
}

int desktop_sandbox_help(void)
{
    const char *message = "AppArmor 限制了 WebKit 沙箱所需的用户命名空间。请安装 SuperJLU 的 deb 或 Flatpak 版本。";
    fprintf(stderr, "SuperJLU: %s\n", message);
    if (gtk_init_check()) {
        g_autoptr(GtkAlertDialog) dialog = gtk_alert_dialog_new("%s", "SuperJLU 无法启动");
        gtk_alert_dialog_set_detail(dialog, message);
        g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
        gtk_alert_dialog_choose(dialog, NULL, NULL, dismiss_sandbox_help, loop);
        g_main_loop_run(loop);
    }
    return 1;
}

struct Desktop {
    Host *host;
    GtkApplication *app;
    GtkWindow *window;
    WebKitWebView *web;
    GtkWidget *cover;
    GtkCssProvider *css;
    GSettings *interface;
    GDBusConnection *bus;
    GKeyFile *labels;
    GKeyFile *widget_strings;
    Tray *tray;
    WallClock *clock;
    JsonObject *snapshot;
    char *widget_token, *plan_token;
    char *notifications_owner;
    gint64 generation;
    GPtrArray *scheduled;
    GQueue events;
    GQueue info_requests;
    GdkContentProvider *clipboard_content;
    GCancellable *portal_cancel;
    guint portal_sub, notifications_watch, notifications_action, gtk_notifications_watch, clipboard_timer;
    StorageWatch *storage_watch;
    gint64 tray_change, refresh_at;
    guint portal_scheme;
    guint probes;
    gboolean gtk_notifications, tray_capability, ready, core_ready;
    gboolean flatpak, portal_notifications, portal_denied;
    gboolean text_scaling, color_setting;
    gboolean ui_dark, user_chrome;
    gboolean quitting;
};

static void dispatch_event(Desktop *desktop, JsonNode *node)
{
    g_autofree char *json = json_to_string(node, FALSE);
    g_autofree char *script = g_strdup_printf("dispatchEvent(new CustomEvent('superjlu:host-event',{detail:%s}))", json);
    webkit_web_view_evaluate_javascript(desktop->web, script, -1, NULL, NULL, NULL, NULL, NULL);
}

static const char *event_kind(JsonObject *object)
{
    const char *type = json_object_get_string_member(object, "type");
    return g_str_equal(type, "resume") || g_str_equal(type, "pause") ? "activity" : type;
}

static void event(Desktop *desktop, JsonObject *object)
{
    g_autoptr(JsonNode) node = json_object_node(object);
    const char *kind = event_kind(object);
    if (desktop->ready || (desktop->core_ready &&
        (g_str_equal(kind, "activity") || g_str_equal(kind, "storeChanged")))) {
        dispatch_event(desktop, node);
        return;
    }
    if (g_str_equal(kind, "activity") || g_str_equal(kind, "network") || g_str_equal(kind, "colorScheme")) {
        for (GList *link = desktop->events.head; link; link = link->next) {
            JsonNode *queued = link->data;
            if (g_str_equal(kind, event_kind(json_node_get_object(queued)))) {
                json_node_unref(queued);
                g_queue_delete_link(&desktop->events, link);
                break;
            }
        }
    }
    g_queue_push_tail(&desktop->events, g_steal_pointer(&node));
}

static void simple_event(Desktop *desktop, const char *type)
{
    JsonObject *object = json_object_new();
    json_object_set_string_member(object, "type", type);
    event(desktop, object);
}

static void storage_event(JsonObject *object, gpointer data)
{
    Desktop *desktop = data;
#if APP_DEBUG
    // Exercise the timer fence with an observer that has not received filesystem events.
    if (desktop->host->testpage && g_getenv("SUPERJLU_TEST_STALE_PUBLICATIONS")) {
        json_object_unref(object);
        return;
    }
#endif
    desktop_publications_changed(desktop, FALSE);
    if (g_str_equal(event_kind(object), "publicationsChanged"))
        json_object_unref(object);
    else
        event(desktop, object);
}

static void emit_link(Desktop *desktop, const char *uri)
{
    if (g_str_has_prefix(uri, "superjlu://")) {
        JsonObject *object = json_object_new();
        json_object_set_string_member(object, "type", "deepLink");
        json_object_set_string_member(object, "url", uri);
        event(desktop, object);
    }
}

static void chrome(Desktop *desktop, const char *background)
{
    gboolean dark = desktop->user_chrome ? desktop->ui_dark : desktop->host->dark;
    char initial[8];
    g_snprintf(initial, sizeof(initial), "#%06x", dark ? SJ_DARK_BG : SJ_LIGHT_BG);
    GdkRGBA rgba;
    gdk_rgba_parse(&rgba, background ? background : initial);
    webkit_web_view_set_background_color(desktop->web, &rgba);
    g_autofree char *color = gdk_rgba_to_string(&rgba);
    g_autofree char *css = g_strdup_printf(".superjlu-startup { background-color: %s; }", color);
    gtk_css_provider_load_from_string(desktop->css, css);
    g_object_set(gtk_widget_get_settings(GTK_WIDGET(desktop->window)),
        "gtk-application-prefer-dark-theme", dark, NULL);
}

static void sync_theme(Desktop *desktop)
{
    g_autofree char *scheme = desktop->color_setting ? g_settings_get_string(desktop->interface, "color-scheme") : NULL;
    gboolean dark = desktop->portal_scheme == 1 ||
        (desktop->portal_scheme == 0 && g_strcmp0(scheme, "prefer-dark") == 0);
    if (dark == desktop->host->dark)
        return;
    desktop->host->dark = dark;
    if (!desktop->user_chrome)
        chrome(desktop, NULL);
    JsonObject *object = json_object_new();
    json_object_set_string_member(object, "type", "colorScheme");
    json_object_set_string_member(object, "value", dark ? "dark" : "light");
    event(desktop, object);
}

static void read_portal_value(Desktop *desktop, GVariant *value)
{
    if (g_variant_is_of_type(value, G_VARIANT_TYPE_VARIANT)) {
        g_autoptr(GVariant) child = g_variant_get_variant(value);
        read_portal_value(desktop, child);
    } else if (g_variant_is_of_type(value, G_VARIANT_TYPE_UINT32)) {
        desktop->portal_scheme = g_variant_get_uint32(value);
        sync_theme(desktop);
    }
}

typedef struct { Desktop *desktop; GCancellable *cancel; } PortalRead;

static void portal_read(GObject *source, GAsyncResult *result, gpointer data)
{
    g_autofree PortalRead *read = data;
    g_autoptr(GCancellable) cancel = read->cancel;
    g_autoptr(GVariant) response = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), result, NULL);
    if (response && !g_cancellable_is_cancelled(cancel)) {
        g_autoptr(GVariant) value = g_variant_get_child_value(response, 0);
        read_portal_value(read->desktop, value);
    }
}

static void portal_changed(GDBusConnection *bus G_GNUC_UNUSED, const char *sender G_GNUC_UNUSED,
    const char *path G_GNUC_UNUSED, const char *iface G_GNUC_UNUSED, const char *signal G_GNUC_UNUSED,
    GVariant *args, gpointer data)
{
    const char *space, *key;
    g_autoptr(GVariant) value = NULL;
    g_variant_get(args, "(&s&s@v)", &space, &key, &value);
    if (g_str_equal(space, APPEARANCE) && g_str_equal(key, "color-scheme"))
        read_portal_value(data, value);
}

static gboolean notifications_available(Desktop *desktop)
{
    return desktop->flatpak ? desktop->portal_notifications : desktop->notifications_owner || desktop->gtk_notifications;
}

static void arm_clock(Desktop *desktop);

enum { PROBE_GTK = 1, PROBE_FREEDESKTOP = 2, PROBE_TRAY = 4, PROBE_PORTAL = 8, PROBE_ALL = 15 };
typedef struct { HostReply reply; gpointer data; } InfoRequest;

static gboolean ready_for_reminders(Desktop *desktop)
{
    guint native_probes = PROBE_GTK | PROBE_FREEDESKTOP;
    return notifications_available(desktop) && (desktop->flatpak || (desktop->probes & native_probes) == native_probes);
}

gboolean desktop_defer_info(Desktop *desktop, HostReply reply, gpointer data)
{
    if (!desktop->bus || desktop->probes == PROBE_ALL)
        return FALSE;
    InfoRequest *request = g_new(InfoRequest, 1);
    *request = (InfoRequest){reply, data};
    g_queue_push_tail(&desktop->info_requests, request);
    return TRUE;
}

static void capability_probed(Desktop *desktop, guint probe)
{
    desktop->probes |= probe;
    if (desktop->probes == PROBE_ALL) {
        while (!g_queue_is_empty(&desktop->info_requests)) {
            g_autofree InfoRequest *request = g_queue_pop_head(&desktop->info_requests);
            host_dispatch(desktop->host, "info", NULL, request->reply, request->data);
        }
    }
}

static void tray_probed(gpointer data)
{
    Desktop *desktop = data;
    gboolean available = tray_available(desktop->tray);
    gboolean changed = desktop->tray_capability != available;
    desktop->tray_capability = available;
    capability_probed(desktop, PROBE_TRAY);
    if (changed)
        simple_event(desktop, "resume");
}

static void notification_status(Desktop *desktop, const char *name, const char *owner)
{
    gboolean available = notifications_available(desktop);
    gboolean gtk = g_str_equal(name, GTK_NOTIFICATIONS);
    if (gtk) {
        desktop->gtk_notifications = owner != NULL;
    } else {
        g_free(desktop->notifications_owner);
        desktop->notifications_owner = g_strdup(owner);
    }
    capability_probed(desktop, gtk ? PROBE_GTK : PROBE_FREEDESKTOP);
    arm_clock(desktop);
    if (available != notifications_available(desktop))
        simple_event(desktop, "resume");
}

static void notify_owner(GDBusConnection *connection G_GNUC_UNUSED, const char *name,
                         const char *owner, gpointer data)
{
    notification_status(data, name, owner);
}

static void notify_gone(GDBusConnection *connection G_GNUC_UNUSED, const char *name, gpointer data)
{
    notification_status(data, name, NULL);
}

static gboolean send_dbus_notification(Desktop *desktop, const DesktopStorage *storage,
                                       const char *id, GVariant *fields, GError **error)
{
    gboolean portal = desktop->flatpak;
    const char *app_id = portal ? NULL : g_application_get_application_id(G_APPLICATION(desktop->app));
    // Keep the store lock until the notification service has handled the submission.
    GVariant *args = portal ? g_variant_new("(s@a{sv})", id, fields) :
        g_variant_new("(ss@a{sv})", app_id, id, fields);
    g_autoptr(GVariant) response = g_dbus_connection_call_sync(desktop->bus,
        portal ? PORTAL : GTK_NOTIFICATIONS, portal ? PORTAL_PATH : GTK_NOTIFICATIONS_PATH,
        portal ? PORTAL_NOTIFICATION : GTK_NOTIFICATIONS, "AddNotification", args,
        G_VARIANT_TYPE_UNIT, G_DBUS_CALL_FLAGS_NONE, 3000, NULL, error);
    return response && storage_record_notification(storage, app_id, id, error);
}

static gboolean send_fdo_notification(Desktop *desktop, const DesktopStorage *storage,
                                      const char *id, const char *title, const char *body,
                                      const char *target, GError **error)
{
    const char *owner = desktop->notifications_owner;
    g_autoptr(JsonNode) journal = storage_fdo_journal(storage, desktop->bus, owner);
    JsonObject *ids = node_object(member(node_object(journal), "ids"));
    guint replaces = (guint)node_int(member(node_object(member(ids, id)), "number"));
    g_autofree char *label = g_key_file_get_string(desktop->labels, "Tray", "Open", NULL);
    const char *actions[] = {"default", label, NULL};
    g_autofree char *text = g_markup_escape_text(body ? body : "", -1);
    GVariantBuilder hints;
    g_variant_builder_init(&hints, G_VARIANT_TYPE_VARDICT);
    g_variant_builder_add(&hints, "{sv}", "desktop-entry", g_variant_new_string(APP_ID));
    g_autoptr(GVariant) response = g_dbus_connection_call_sync(desktop->bus, owner, FDO_NOTIFICATIONS_PATH,
        FDO_NOTIFICATIONS, "Notify", g_variant_new("(susss^as@a{sv}i)", "SuperJLU", replaces, APP_ID,
            title, text, actions, g_variant_builder_end(&hints), -1),
        G_VARIANT_TYPE("(u)"), G_DBUS_CALL_FLAGS_NONE, 3000, NULL, error);
    if (!response)
        return FALSE;
    guint number;
    g_variant_get(response, "(u)", &number);
    JsonObject *receipt = json_object_new();
    json_object_set_int_member(receipt, "number", number);
    json_object_set_string_member(receipt, "target", target);
    json_object_set_object_member(ids, id, receipt);
    return storage_save_fdo_journal(storage, journal, error);
}

static void notification_action(GDBusConnection *bus, const char *sender,
    const char *path G_GNUC_UNUSED, const char *iface G_GNUC_UNUSED, const char *signal,
    GVariant *args, gpointer data)
{
    Desktop *desktop = data;
    gboolean activation = g_str_equal(signal, "ActivationToken");
    if (g_strcmp0(sender, desktop->notifications_owner) ||
        (!activation && !g_str_equal(signal, "ActionInvoked")))
        return;
    guint number;
    const char *action;
    g_variant_get(args, "(u&s)", &number, &action);
    if (!activation && !g_str_equal(action, "default"))
        return;
    g_auto(DesktopStorage) storage = {.lock = -1, .generation = -1};
    if (!storage_desktop_open(&storage, NULL))
        return;
    g_autoptr(JsonNode) journal = storage_fdo_journal(&storage, bus, sender);
    JsonObject *ids = node_object(member(node_object(journal), "ids"));
    JsonObjectIter iter;
    JsonNode *value;
    json_object_iter_init(&iter, ids);
    while (json_object_iter_next(&iter, NULL, &value)) {
        JsonObject *receipt = node_object(value);
        if (node_int(member(receipt, "number")) == number) {
            if (activation) {
                gtk_window_set_startup_id(desktop->window, action);
            } else {
                const char *target = node_string(member(receipt, "target"));
                g_action_group_activate_action(G_ACTION_GROUP(desktop->app), "open-link", g_variant_new_string(target));
            }
            break;
        }
    }
}

static void portal_notification_probe(GObject *source, GAsyncResult *result, gpointer data)
{
    g_autofree PortalRead *probe = data;
    g_autoptr(GCancellable) cancel = probe->cancel;
    g_autoptr(GVariant) response = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), result, NULL);
    if (!g_cancellable_is_cancelled(cancel)) {
        probe->desktop->portal_notifications = response != NULL;
        capability_probed(probe->desktop, PROBE_PORTAL);
        arm_clock(probe->desktop);
    }
}

static gboolean notification_denied(const GError *error)
{
    g_autofree char *name = g_dbus_error_get_remote_error(error);
    return g_strcmp0(name, "org.freedesktop.portal.Error.NotAllowed") == 0 ||
        g_error_matches(error, G_DBUS_ERROR, G_DBUS_ERROR_ACCESS_DENIED);
}

static gboolean show_notification(Desktop *desktop, const DesktopStorage *storage,
                                  JsonObject *spec, GError **error)
{
    const char *id = node_string(member(spec, "id"));
    const char *title = node_string(member(spec, "title"));
    const char *body = node_string(member(spec, "body"));
    const char *link = node_string(member(spec, "deepLink"));
    g_autofree char *default_title = g_key_file_get_string(desktop->labels, "Notification", "DefaultTitle", NULL);
    if (!title)
        title = default_title;
    const char *target = link && g_str_has_prefix(link, "superjlu://") ? link : "";
    if (desktop->flatpak || desktop->gtk_notifications) {
        GVariantBuilder fields;
        g_variant_builder_init(&fields, G_VARIANT_TYPE_VARDICT);
        g_variant_builder_add(&fields, "{sv}", "title", g_variant_new_string(title));
        if (body)
            g_variant_builder_add(&fields, "{sv}", "body", g_variant_new_string(body));
        g_variant_builder_add(&fields, "{sv}", "default-action", g_variant_new_string("app.open-link"));
        g_variant_builder_add(&fields, "{sv}", "default-action-target", g_variant_new_string(target));
        if (!desktop->flatpak) {
            g_autoptr(GIcon) icon = g_themed_icon_new(APP_ID);
            g_autoptr(GVariant) serialized = g_icon_serialize(icon);
            g_variant_builder_add(&fields, "{sv}", "icon", serialized);
        }
        if (send_dbus_notification(desktop, storage, id, g_variant_builder_end(&fields), error)) {
            desktop->portal_denied = FALSE;
            return TRUE;
        }
        if (desktop->flatpak) {
            desktop->portal_denied |= notification_denied(*error);
            return FALSE;
        }
        g_autofree char *name = g_dbus_error_get_remote_error(*error);
        if (!desktop->notifications_owner || g_strcmp0(name, GTK_NOTIFICATIONS ".Error.InvalidApp"))
            return FALSE;
        g_clear_error(error);
    }
    return send_fdo_notification(desktop, storage, id, title, body, target, error);
}

typedef struct { JsonObject *spec; gint64 when; } Notice;

static void notice_free(gpointer data)
{
    g_autofree Notice *notice = data;
    json_object_unref(notice->spec);
}

static gint64 earlier(gint64 first, gint64 second)
{
    return !first ? second : !second ? first : MIN(first, second);
}

static void arm_clock(Desktop *desktop)
{
    gint64 next = earlier(desktop->tray_change, desktop->refresh_at);
    if (ready_for_reminders(desktop)) {
        for (guint i = 0; i < desktop->scheduled->len; i++) {
            Notice *notice = desktop->scheduled->pdata[i];
            next = earlier(next, notice->when);
        }
    }
    wall_clock_arm(desktop->clock, next);
}

static void load_schedule(Desktop *desktop, JsonObject *plan, gint64 now)
{
    g_ptr_array_set_size(desktop->scheduled, 0);
    JsonArray *specs = node_array(member(plan, "content"));
    gboolean legacy = !member(plan, "delivered");
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    for (guint i = 0; specs && i < json_array_get_length(specs); i++) {
        JsonObject *spec = node_object(arg(specs, i));
        gint64 when;
        if (notification_time(spec, zone, &when) && (!legacy || when > now)) {
            Notice *notice = g_new(Notice, 1);
            *notice = (Notice){json_object_ref(spec), when};
            g_ptr_array_add(desktop->scheduled, notice);
        }
    }
}

typedef struct { HostReply reply; gpointer data; GBytes *bytes; GByteArray *picked;
    GFile *file; GInputStream *stream; gsize limit; } FileCall;

static void file_free(FileCall *call)
{
    g_clear_pointer(&call->bytes, g_bytes_unref);
    g_clear_pointer(&call->picked, g_byte_array_unref);
    g_clear_object(&call->file);
    g_clear_object(&call->stream);
    g_free(call);
}

static void file_error(FileCall *call, const GError *error)
{
    if (g_error_matches(error, GTK_DIALOG_ERROR, GTK_DIALOG_ERROR_DISMISSED) ||
        g_error_matches(error, GTK_DIALOG_ERROR, GTK_DIALOG_ERROR_CANCELLED)) {
        if (call->bytes) reply_string(call->reply, call->data, "cancelled");
        else call->reply(NULL, NULL, call->data);
    } else {
        host_fail(call->reply, call->data, IO, error->message);
    }
    file_free(call);
}

static void file_written(GObject *source, GAsyncResult *result, gpointer data)
{
    FileCall *call = data;
    g_autoptr(GError) error = NULL;
    if (!g_file_replace_contents_finish(G_FILE(source), result, NULL, &error)) {
        file_error(call, error);
        return;
    }
    reply_string(call->reply, call->data, "saved");
    file_free(call);
}

static void picked_read(GObject *source, GAsyncResult *result, gpointer data)
{
    FileCall *call = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GBytes) chunk = g_input_stream_read_bytes_finish(G_INPUT_STREAM(source), result, &error);
    if (!chunk) {
        file_error(call, error);
        return;
    }
    gsize size;
    const guint8 *bytes = g_bytes_get_data(chunk, &size);
    if (size > call->limit - call->picked->len) {
        host_fail(call->reply, call->data, DENIED, "The file exceeds maxBytes");
        file_free(call);
        return;
    }
    if (size) {
        g_byte_array_append(call->picked, bytes, (guint)size);
        g_input_stream_read_bytes_async(call->stream, 16384, G_PRIORITY_DEFAULT, NULL, picked_read, call);
        return;
    }
    g_autoptr(GBytes) contents = g_byte_array_free_to_bytes(g_steal_pointer(&call->picked));
    g_autofree char *base = g_file_get_basename(call->file);
    g_autofree char *name = g_filename_display_name(base);
    JsonObject *object = json_object_new();
    g_autoptr(JsonNode) node = json_object_node(object);
    json_object_set_string_member(object, "name", name);
    json_object_set_member(object, "data", json_bytes(contents));
    call->reply(node, NULL, call->data);
    file_free(call);
}

static void picked_opened(GObject *source, GAsyncResult *result, gpointer data)
{
    FileCall *call = data;
    g_autoptr(GError) error = NULL;
    call->stream = G_INPUT_STREAM(g_file_read_finish(G_FILE(source), result, &error));
    if (!call->stream) {
        file_error(call, error);
        return;
    }
    call->picked = g_byte_array_new();
    g_input_stream_read_bytes_async(call->stream, 16384, G_PRIORITY_DEFAULT, NULL, picked_read, call);
}

static void dialog_finished(GObject *source, GAsyncResult *result, gpointer data)
{
    FileCall *call = data;
    g_autoptr(GError) error = NULL;
    GtkFileDialog *dialog = GTK_FILE_DIALOG(source);
    call->file = call->bytes ? gtk_file_dialog_save_finish(dialog, result, &error) :
                              gtk_file_dialog_open_finish(dialog, result, &error);
    if (!call->file) {
        file_error(call, error);
        return;
    }
    if (call->bytes)
        g_file_replace_contents_bytes_async(call->file, call->bytes, NULL, FALSE, G_FILE_CREATE_PRIVATE,
            NULL, file_written, call);
    else
        g_file_read_async(call->file, G_PRIORITY_DEFAULT, NULL, picked_opened, call);
}

static void file_dialog(Desktop *desktop, gboolean save, JsonObject *opts, HostReply reply, gpointer data)
{
    g_autoptr(GtkFileDialog) dialog = gtk_file_dialog_new();
    gtk_file_dialog_set_modal(dialog, TRUE);
    FileCall *call = g_new0(FileCall, 1);
    *call = (FileCall){.reply = reply, .data = data};
    if (save) {
        const char *name = node_string(member(opts, "name"));
        const char *encoded = node_string(member(opts, "data"));
        if (!name || !*name || strpbrk(name, "/\\") || g_str_equal(name, ".") ||
            g_str_equal(name, "..") || !encoded) {
            host_fail(reply, data, DENIED, "Invalid filename or file contents");
            file_free(call);
            return;
        }
        gsize length;
        guint8 *bytes = g_base64_decode(encoded, &length);
        call->bytes = g_bytes_new_take(bytes, length);
        gtk_file_dialog_set_initial_name(dialog, name);
        gtk_file_dialog_save(dialog, desktop->window, NULL, dialog_finished, call);
    } else {
        gint64 maximum = node_int(member(opts, "maxBytes"));
        if (maximum < 0 || maximum > G_MAXUINT) {
            host_fail(reply, data, DENIED, "Invalid maxBytes");
            file_free(call);
            return;
        }
        call->limit = (gsize)maximum;
        JsonArray *accept = node_array(member(opts, "accept"));
        if (accept && json_array_get_length(accept)) {
            g_autoptr(GtkFileFilter) filter = gtk_file_filter_new();
            g_autoptr(GListStore) filters = g_list_store_new(GTK_TYPE_FILE_FILTER);
            for (guint i = 0; i < json_array_get_length(accept); i++) {
                const char *type = node_string(arg(accept, i));
                if (!type) continue;
                if (*type == '.') gtk_file_filter_add_suffix(filter, type + 1);
                else if (strchr(type, '/')) gtk_file_filter_add_mime_type(filter, type);
                else gtk_file_filter_add_pattern(filter, type);
            }
            g_list_store_append(filters, filter);
            gtk_file_dialog_set_filters(dialog, G_LIST_MODEL(filters));
        }
        gtk_file_dialog_open(dialog, desktop->window, NULL, dialog_finished, call);
    }
}

typedef struct { HostReply reply; gpointer data; } Action;

static void clipboard_read(GObject *source, GAsyncResult *result, gpointer data)
{
    g_autofree Action *action = data;
    g_autoptr(GError) error = NULL;
    g_autofree char *text = gdk_clipboard_read_text_finish(GDK_CLIPBOARD(source), result, &error);
    if (error && !g_error_matches(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED))
        host_fail(action->reply, action->data, IO, error->message);
    else
        reply_string(action->reply, action->data, text ? text : "");
}

static GdkClipboard *system_clipboard(Desktop *desktop)
{
    return gtk_widget_get_clipboard(GTK_WIDGET(desktop->window));
}

static gboolean clipboard_expired(gpointer data)
{
    Desktop *desktop = data;
    desktop->clipboard_timer = 0;
    GdkClipboard *clipboard = system_clipboard(desktop);
    if (gdk_clipboard_get_content(clipboard) == desktop->clipboard_content)
        gdk_clipboard_set_content(clipboard, NULL);
    g_clear_object(&desktop->clipboard_content);
    return G_SOURCE_REMOVE;
}

static void clipboard_write(Desktop *desktop, const char *text, JsonObject *options,
                            HostReply reply, gpointer data)
{
    if (!text) {
        host_fail(reply, data, DENIED, "Clipboard text must be a string");
        return;
    }
    g_clear_handle_id(&desktop->clipboard_timer, g_source_remove);
    g_clear_object(&desktop->clipboard_content);
    GdkContentProvider *provider = gdk_content_provider_new_typed(G_TYPE_STRING, text);
    if (node_bool(member(options, "sensitive"))) {
        g_autoptr(GBytes) hint = g_bytes_new_static("secret", 6);
        GdkContentProvider *providers[] = {provider,
            gdk_content_provider_new_for_bytes("x-kde-passwordManagerHint", hint)};
        provider = gdk_content_provider_new_union(providers, G_N_ELEMENTS(providers));
    }
    desktop->clipboard_content = provider;
    if (!gdk_clipboard_set_content(system_clipboard(desktop), provider)) {
        host_fail(reply, data, IO, "Could not own the system clipboard");
        return;
    }
    gint64 expiry = node_int(member(options, "expireSeconds"));
    if (expiry > 0 && expiry <= G_MAXUINT)
        desktop->clipboard_timer = g_timeout_add_seconds((guint)expiry, clipboard_expired, desktop);
    reply(NULL, NULL, data);
}

static void url_opened(GObject *source, GAsyncResult *result, gpointer data)
{
    g_autofree Action *action = data;
    g_autoptr(GError) error = NULL;
    gboolean opened = gtk_uri_launcher_launch_finish(GTK_URI_LAUNCHER(source), result, &error);
    if (!action)
        return;
    if (opened)
        action->reply(NULL, NULL, action->data);
    else
        host_fail(action->reply, action->data, IO, error->message);
}

static void open_url(Desktop *desktop, const char *url, HostReply reply, gpointer data)
{
    g_autoptr(GUri) uri = url ? g_uri_parse(url, G_URI_FLAGS_NONE, NULL) : NULL;
    if (!uri || !g_uri_get_host(uri) || g_uri_get_userinfo(uri) ||
        !(g_str_equal(g_uri_get_scheme(uri), "https") || g_str_equal(g_uri_get_scheme(uri), "http"))) {
        if (reply)
            host_fail(reply, data, DENIED, "Only HTTP(S) links can be opened");
        return;
    }
    Action *action = reply ? g_new(Action, 1) : NULL;
    if (action)
        *action = (Action){reply, data};
    g_autoptr(GtkUriLauncher) launcher = gtk_uri_launcher_new(url);
    gtk_uri_launcher_launch(launcher, desktop->window, NULL, url_opened, action);
}

void desktop_info(Desktop *desktop, JsonArray *caps, JsonObject *info)
{
    gboolean animations;
    g_object_get(gtk_widget_get_settings(GTK_WIDGET(desktop->window)), "gtk-enable-animations", &animations, NULL);
    json_object_set_boolean_member(info, "reduceMotion", !animations);
    json_object_set_double_member(info, "textScale", desktop->text_scaling ?
        g_settings_get_double(desktop->interface, "text-scaling-factor") : 1.0);
    json_array_add_string_element(caps, "file-save");
    json_array_add_string_element(caps, "file-pick");
    if (tray_available(desktop->tray))
        json_array_add_string_element(caps, "tray");
    if (notifications_available(desktop)) {
        json_array_add_string_element(caps, "notifications");
        json_array_add_string_element(caps, "schedule-notifications");
    }
}

static void update_tray(Desktop *desktop, gint64 now)
{
    desktop->tray_change = 0;
    const char *covered = node_string(member(desktop->snapshot, "coveredThrough"));
    gint64 expires = wall_clock_coverage_end(covered);
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    JsonArray *sessions = node_array(member(desktop->snapshot, "sessions"));
    for (guint i = 0; sessions && i < json_array_get_length(sessions); i++) {
        JsonObject *session = node_object(arg(sessions, i));
        const char *start = node_string(member(session, "start"));
        const char *end = node_string(member(session, "end"));
        const char *title = node_string(member(session, "title"));
        const char *place = node_string(member(session, "place"));
        g_autoptr(GDateTime) begins = start ? g_date_time_new_from_iso8601(start, zone) : NULL;
        g_autoptr(GDateTime) ends = end ? g_date_time_new_from_iso8601(end, zone) : NULL;
        if (!begins || !ends || !title || g_date_time_to_unix_usec(ends) <= now)
            continue;
        gint64 begins_at = g_date_time_to_unix_usec(begins);
        gboolean current = begins_at <= now;
        g_autofree char *label = g_key_file_get_string(desktop->widget_strings, "Widget", current ? "now" : "next", NULL);
        g_autoptr(GDateTime) utc = g_date_time_new_from_unix_utc(now / G_USEC_PER_SEC);
        g_autoptr(GDateTime) local_now = g_date_time_to_timezone(utc, zone);
        g_autoptr(GDateTime) local_start = g_date_time_to_timezone(begins, zone);
        g_autofree char *day = !current &&
            (g_date_time_get_year(local_now) != g_date_time_get_year(local_start) ||
             g_date_time_get_day_of_year(local_now) != g_date_time_get_day_of_year(local_start)) ?
            g_date_time_format(local_start, "%m-%d ") : NULL;
        g_autofree char *summary = g_strconcat(label, " · ", day ? day : "", title,
            place && *place ? " · " : "", place ? place : "", NULL);
        tray_publish(desktop->tray, summary);
        desktop->tray_change = current ? g_date_time_to_unix_usec(ends) : begins_at;
        return;
    }
    if (desktop->snapshot && expires <= now) {
        tray_publish(desktop->tray, "打开 SuperJLU 更新课表");
        return;
    }
    const char *empty_key = node_string(member(desktop->snapshot, "termStart")) ? "noClassToday" : "empty";
    g_autofree char *empty = g_key_file_get_string(desktop->widget_strings, "Widget", empty_key, NULL);
    tray_publish(desktop->tray, empty);
}

static gint64 refresh_at(Desktop *desktop, gint64 now)
{
    return wall_clock_refresh(now,
        node_string(member(desktop->snapshot, "termBoundary")),
        node_string(member(desktop->snapshot, "coveredThrough")));
}

static JsonNode *reconcile_publications(Desktop *desktop, const DesktopStorage *storage, gint64 now)
{
    gboolean changed = desktop->generation != storage->generation;
    if (changed) {
        desktop->generation = storage->generation;
        if (storage->generation >= 0)
            storage_reconcile_notifications(storage);
    }
    g_autoptr(JsonNode) widget = storage->generation >= 0 ? storage_publication_read(storage, TRUE) : NULL;
    g_autoptr(JsonNode) plan = storage->generation >= 0 ? storage_publication_read(storage, FALSE) : NULL;
    JsonObject *saved = node_object(widget);
    const char *token = node_string(member(saved, "token"));
    if (g_strcmp0(desktop->widget_token, token)) {
        g_free(desktop->widget_token);
        desktop->widget_token = g_strdup(token);
        g_clear_pointer(&desktop->snapshot, json_object_unref);
        if (token)
            desktop->snapshot = json_object_ref(node_object(member(saved, "content")));
        desktop->refresh_at = desktop->snapshot ? refresh_at(desktop, now) : 0;
        update_tray(desktop, now);
    }
    saved = node_object(plan);
    token = node_string(member(saved, "token"));
    if (g_strcmp0(desktop->plan_token, token)) {
        g_free(desktop->plan_token);
        desktop->plan_token = g_strdup(token);
        load_schedule(desktop, saved, now);
    }
    return g_steal_pointer(&plan);
}

static void clock_tick(gboolean changed, gpointer data)
{
    Desktop *desktop = data;
    g_auto(DesktopStorage) storage = {.lock = -1, .generation = -1};
    g_autoptr(GError) error = NULL;
    gboolean opened = storage_desktop_open(&storage, &error);
    gint64 now = g_get_real_time();
    g_autoptr(JsonNode) plan = reconcile_publications(desktop, &storage, now);
    JsonObject *saved = node_object(plan);
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    gboolean consumed = FALSE;
    guint due = opened && ready_for_reminders(desktop) ? desktop->scheduled->len : 0;
    for (guint i = due; i > 0; i--) {
        Notice *notice = desktop->scheduled->pdata[i - 1];
        if (!notice->when || notice->when > now)
            continue;
        if (!notification_expired(notice->spec, zone, g_get_real_time())) {
            g_autoptr(GError) delivery_error = NULL;
            if (!show_notification(desktop, &storage, notice->spec, &delivery_error)) {
                // Leave the rejected entry pending for the next publication or launch.
                notice->when = 0;
                continue;
            }
            JsonObject *delivered = node_object(member(saved, "delivered"));
            if (!delivered) {
                delivered = json_object_new();
                json_object_set_object_member(saved, "delivered", delivered);
            }
            json_object_set_boolean_member(delivered, node_string(member(notice->spec, "id")), TRUE);
        }
        g_ptr_array_remove_index_fast(desktop->scheduled, i - 1);
        consumed = TRUE;
    }
    if (consumed) {
        JsonArray *pending = json_array_new();
        for (guint i = 0; i < desktop->scheduled->len; i++) {
            Notice *notice = desktop->scheduled->pdata[i];
            json_array_add_object_element(pending, json_object_ref(notice->spec));
        }
        json_object_set_array_member(saved, "content", pending);
        g_autofree char *token = g_uuid_string_random();
        json_object_set_string_member(saved, "token", token);
        if (storage_plan_write(&storage, plan, &error)) {
            g_free(desktop->plan_token);
            desktop->plan_token = g_steal_pointer(&token);
        } else {
            g_warning("SuperJLU reminder plan: %s", error->message);
        }
    }
    update_tray(desktop, now);
    if (changed || (desktop->refresh_at && desktop->refresh_at <= now)) {
        desktop->refresh_at = desktop->snapshot ? refresh_at(desktop, now) : 0;
        simple_event(desktop, "resume");
    }
    arm_clock(desktop);
}

void desktop_publications_changed(Desktop *desktop, gboolean widget)
{
#if APP_DEBUG
    gint64 started = g_get_monotonic_time();
#endif
    g_auto(DesktopStorage) storage = {.lock = -1, .generation = -1};
    g_autoptr(GError) error = NULL;
    storage_desktop_open(&storage, &error);
    g_autoptr(JsonNode) plan = reconcile_publications(desktop, &storage, g_get_real_time());
    arm_clock(desktop);
    /* Hidden windows can publish before the page is eligible for a painted frame. */
    if (widget)
        desktop->core_ready = TRUE;
#if APP_DEBUG
    if (widget && desktop->host->simulator_base)
        g_print("SuperJLU tray.publish %.3f ms\n", (g_get_monotonic_time() - started) / 1000.0);
#endif
}

void desktop_dispatch(Host *host, const char *op, JsonArray *args, HostReply reply, gpointer data)
{
    Desktop *desktop = host->desktop;
    JsonObject *opts = node_object(arg(args, 0));
#if APP_DEBUG
    if (host->simulator_base && g_str_equal(op, "test.report")) {
        g_print("%s\n", node_string(arg(args, 0)));
        reply(NULL, NULL, data);
        return;
    }
#endif
    if (g_str_equal(op, "ui.ready")) {
        if (!desktop->ready) {
            gtk_widget_set_visible(desktop->cover, FALSE);
            desktop->ready = TRUE;
            g_print("SuperJLU ui.ready %.3f ms\n", (g_get_monotonic_time() - host->started) / 1000.0);
            while (!g_queue_is_empty(&desktop->events)) {
                g_autoptr(JsonNode) queued = g_queue_pop_head(&desktop->events);
                dispatch_event(desktop, queued);
            }
#if APP_DEBUG
            if (host->test_online) {
                g_autoptr(GBytes) scenario = g_resources_lookup_data(ASSETS "/online.js", 0, NULL);
                webkit_web_view_evaluate_javascript(desktop->web, g_bytes_get_data(scenario, NULL),
                    g_bytes_get_size(scenario), NULL, NULL, NULL, NULL, NULL);
            }
#endif
        }
        host_ack_storage_reset(host, reply, data);
    } else if (g_str_equal(op, "ui.failed")) {
        static const char *const phases[] = {"host", "core-load", "init", "render", NULL};
        const char *code = node_string(arg(args, 0));
        const char *reason = node_string(arg(args, 1));
        if (!code || !g_strv_contains(phases, code)) {
            host_fail(reply, data, DENIED, "Invalid startup failure code");
            return;
        }
        if (reason && (!g_ascii_islower(*reason) || strlen(reason) > 32 ||
            reason[strspn(reason, "abcdefghijklmnopqrstuvwxyz0123456789-")]))
            reason = NULL;
        gtk_widget_set_visible(desktop->cover, FALSE);
        g_print("SuperJLU ui.failed %s%s%s\n", code, reason ? " " : "", reason ? reason : "");
        reply(NULL, NULL, data);
    } else if (g_str_equal(op, "ui.setChrome")) {
        const char *color = node_string(member(opts, "background"));
        const char *scheme = node_string(member(opts, "colorScheme"));
        GdkRGBA rgba;
        if (!color || !gdk_rgba_parse(&rgba, color) ||
            (g_strcmp0(scheme, "dark") && g_strcmp0(scheme, "light"))) {
            host_fail(reply, data, DENIED, "Invalid window colors");
            return;
        }
        desktop->user_chrome = TRUE;
        desktop->ui_dark = g_str_equal(scheme, "dark");
        chrome(desktop, color);
        reply(NULL, NULL, data);
    } else if (g_str_equal(op, "open.url")) {
        open_url(desktop, node_string(arg(args, 0)), reply, data);
    } else if (g_str_equal(op, "file.save") || g_str_equal(op, "file.pick")) {
        file_dialog(desktop, g_str_equal(op, "file.save"), opts, reply, data);
    } else if (g_str_equal(op, "clipboard.write")) {
        clipboard_write(desktop, node_string(arg(args, 0)), node_object(arg(args, 1)), reply, data);
    } else if (g_str_equal(op, "clipboard.clear")) {
        g_clear_handle_id(&desktop->clipboard_timer, g_source_remove);
        g_clear_object(&desktop->clipboard_content);
        gdk_clipboard_set_content(system_clipboard(desktop), NULL);
        reply(NULL, NULL, data);
    } else if (g_str_equal(op, "clipboard.read")) {
        GdkClipboard *clipboard = system_clipboard(desktop);
        if (!gdk_content_formats_contain_gtype(gdk_clipboard_get_formats(clipboard), G_TYPE_STRING)) {
            reply_string(reply, data, "");
            return;
        }
        Action *action = g_new(Action, 1);
        *action = (Action){reply, data};
        gdk_clipboard_read_text_async(clipboard, NULL, clipboard_read, action);
    } else if (g_str_equal(op, "notify.permission")) {
        if (desktop->flatpak && node_bool(arg(args, 0)))
            desktop->portal_denied = FALSE;
        reply_string(reply, data, desktop->flatpak ? (desktop->portal_denied ? "denied" : "default") :
            notifications_available(desktop) ? "granted" : "denied");
    } else if (notifications_available(desktop) && g_str_equal(op, "notify.show")) {
        const char *id = node_string(member(opts, "id"));
        if (!id || !*id) {
            host_fail(reply, data, DENIED, "A notification requires an id");
            return;
        }
        g_auto(DesktopStorage) storage = {.lock = -1, .generation = -1};
        g_autoptr(GError) error = NULL;
        if (!storage_desktop_open(&storage, &error)) {
            if (error)
                reply(NULL, error, data);
            else
                host_fail(reply, data, CONFLICT, "Storage cleanup is in progress");
            return;
        }
        if (host->seen_storage_generation >= 0 && host->seen_storage_generation != storage.generation) {
            host_fail(reply, data, CONFLICT, "Notification is based on an older store generation");
            return;
        }
        g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
        if (notification_expired(opts, zone, g_get_real_time()) ||
            show_notification(desktop, &storage, opts, &error))
            reply(NULL, NULL, data);
        else
            host_fail(reply, data, notification_denied(error) ? DENIED : IO, error->message);
    } else {
        host_fail(reply, data, UNSUPPORTED, "Operation unavailable on this Linux desktop");
    }
}

static void resource_request(WebKitURISchemeRequest *request, gpointer data)
{
    Desktop *desktop = data;
    const char *path = webkit_uri_scheme_request_get_path(request);
    const char *url = webkit_uri_scheme_request_get_uri(request);
    if (!g_str_has_prefix(url, ORIGIN "/") || !path || *path != '/') {
        g_autoptr(GError) error = g_error_new_literal(G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED, "Unknown resource origin");
        webkit_uri_scheme_request_finish_error(request, error);
        return;
    }
    if (g_str_equal(path, "/")) path = "/index.html";
    g_autofree char *asset = g_strconcat(ASSETS, desktop->host->testpage ? "/testpage" : "/ui", path, NULL);
    g_autoptr(GError) error = NULL;
    g_autoptr(GBytes) bytes = g_resources_lookup_data(asset, G_RESOURCE_LOOKUP_FLAGS_NONE, &error);
    if (!bytes) {
        webkit_uri_scheme_request_finish_error(request, error);
        return;
    }
    g_autofree char *type = g_content_type_guess(path, NULL, 0, NULL);
    g_autofree char *mime = g_content_type_get_mime_type(type);
    const char *content_type = mime;
    if (g_str_has_suffix(path, ".html")) content_type = "text/html; charset=utf-8";
    else if (g_str_has_suffix(path, ".js") || g_str_has_suffix(path, ".mjs")) content_type = "text/javascript; charset=utf-8";
    else if (g_str_has_suffix(path, ".css")) content_type = "text/css; charset=utf-8";
    g_autoptr(GInputStream) stream = g_memory_input_stream_new_from_bytes(bytes);
    g_autoptr(WebKitURISchemeResponse) response = webkit_uri_scheme_response_new(stream, g_bytes_get_size(bytes));
    webkit_uri_scheme_response_set_status(response, 200, NULL);
    webkit_uri_scheme_response_set_content_type(response, content_type);
    SoupMessageHeaders *headers = soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
    soup_message_headers_append(headers, "Content-Type", content_type);
    soup_message_headers_append(headers, "Content-Security-Policy", CSP);
    soup_message_headers_append(headers, "X-Content-Type-Options", "nosniff");
    webkit_uri_scheme_response_set_http_headers(response, headers);
    webkit_uri_scheme_request_finish_with_response(request, response);
}

typedef struct { WebKitScriptMessageReply *reply; JSCContext *context; } ScriptCall;

static void send_script_reply(const char *json, gpointer data)
{
    g_autofree ScriptCall *call = data;
    g_autoptr(JSCValue) result = jsc_value_new_from_json(call->context, json);
    webkit_script_message_reply_return_value(call->reply, result);
    webkit_script_message_reply_unref(call->reply);
    g_object_unref(call->context);
}

static gboolean received(WebKitUserContentManager *manager G_GNUC_UNUSED, JSCValue *message,
                         WebKitScriptMessageReply *reply, gpointer data)
{
    Desktop *desktop = data;
    ScriptCall *call = g_new(ScriptCall, 1);
    *call = (ScriptCall){webkit_script_message_reply_ref(reply), g_object_ref(jsc_value_get_context(message))};
    g_autofree char *json = jsc_value_to_json(message, 0);
    host_envelope(desktop->host, json, send_script_reply, call);
    return TRUE;
}

static gboolean decide_policy(WebKitWebView *view G_GNUC_UNUSED, WebKitPolicyDecision *decision,
                              WebKitPolicyDecisionType type, gpointer data)
{
    if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE)
        return FALSE;
    WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(
        WEBKIT_NAVIGATION_POLICY_DECISION(decision));
    const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
    if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION &&
        (g_str_has_prefix(uri, ORIGIN "/") || g_str_equal(uri, "about:blank") ||
         g_str_equal(uri, "about:srcdoc")))
        return FALSE;
    webkit_policy_decision_ignore(decision);
    open_url(data, uri, NULL, NULL);
    return TRUE;
}

static gboolean context_menu(WebKitWebView *web G_GNUC_UNUSED, WebKitContextMenu *menu,
                             WebKitHitTestResult *hit, gpointer data G_GNUC_UNUSED)
{
    gboolean editable = webkit_hit_test_result_context_is_editable(hit);
    g_autoptr(GList) items = g_list_copy(webkit_context_menu_get_items(menu));
    for (GList *node = items; node; node = node->next) {
        WebKitContextMenuItem *item = node->data;
        WebKitContextMenuAction action = webkit_context_menu_item_get_stock_action(item);
        if (action != WEBKIT_CONTEXT_MENU_ACTION_COPY &&
            !(editable && (action == WEBKIT_CONTEXT_MENU_ACTION_CUT ||
                action == WEBKIT_CONTEXT_MENU_ACTION_PASTE ||
                action == WEBKIT_CONTEXT_MENU_ACTION_SELECT_ALL)))
            webkit_context_menu_remove(menu, item);
    }
    return webkit_context_menu_get_n_items(menu) == 0;
}

static void load_changed(WebKitWebView *web G_GNUC_UNUSED, WebKitLoadEvent stage, gpointer data)
{
    Desktop *desktop = data;
    if (stage == WEBKIT_LOAD_STARTED) {
        desktop->ready = FALSE;
        desktop->core_ready = FALSE;
        desktop->host->storage_page++;
        desktop->host->seen_storage_generation = -1;
        desktop->host->reset_needs_ack = FALSE;
        gtk_widget_set_visible(desktop->cover, TRUE);
    }
}

static void web_terminated(WebKitWebView *web, WebKitWebProcessTerminationReason reason, gpointer data)
{
    Desktop *desktop = data;
    desktop->ready = FALSE;
    desktop->core_ready = FALSE;
    if (!desktop->quitting) {
        g_message("SuperJLU web process ended (%d); loading the interface again", reason);
        webkit_web_view_load_uri(web, ORIGIN "/index.html");
    }
}

static gboolean close_window(GtkWindow *window, gpointer data)
{
    Desktop *desktop = data;
    gtk_widget_set_visible(GTK_WIDGET(window), FALSE);
    simple_event(desktop, "pause");
    return TRUE;
}

static void network_changed(GNetworkMonitor *monitor G_GNUC_UNUSED, gboolean online, gpointer data)
{
    JsonObject *object = json_object_new();
    json_object_set_string_member(object, "type", "network");
    json_object_set_boolean_member(object, "online", online);
    event(data, object);
}

static void active(GtkWindow *window, GParamSpec *property G_GNUC_UNUSED, gpointer data)
{
    simple_event(data, gtk_window_is_active(window) ? "resume" : "pause");
}

static void theme_changed(GSettings *settings G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer data)
{
    sync_theme(data);
}

static void text_scale_changed(GSettings *settings G_GNUC_UNUSED, const char *key G_GNUC_UNUSED, gpointer data)
{
    simple_event(data, "resume");
}

static void startup(GApplication *app, gpointer data)
{
    Desktop *desktop = data;
    desktop->window = GTK_WINDOW(gtk_application_window_new(desktop->app));
    gtk_window_set_title(desktop->window, "SuperJLU");
    gtk_window_set_default_size(desktop->window, 1000, 680);
    gtk_window_set_icon_name(desktop->window, APP_ID);
    g_signal_connect(desktop->window, "close-request", G_CALLBACK(close_window), desktop);
    g_signal_connect(desktop->window, "notify::is-active", G_CALLBACK(active), desktop);

    g_autoptr(WebKitWebContext) context = webkit_web_context_new();
    webkit_web_context_set_cache_model(context, WEBKIT_CACHE_MODEL_DOCUMENT_VIEWER);
    g_autoptr(WebKitNetworkSession) session = webkit_network_session_new_ephemeral();
    desktop->web = g_object_new(WEBKIT_TYPE_WEB_VIEW, "web-context", context,
        "network-session", session, NULL);
    webkit_settings_set_hardware_acceleration_policy(webkit_web_view_get_settings(desktop->web),
        WEBKIT_HARDWARE_ACCELERATION_POLICY_NEVER);
    webkit_web_context_register_uri_scheme(context, "superjlu-app", resource_request, desktop, NULL);
    if (desktop->host->testpage) {
        g_object_bind_property(desktop->web, "title", desktop->window, "title", G_BINDING_DEFAULT);
        g_object_set(webkit_web_view_get_settings(desktop->web), "enable-write-console-messages-to-stdout", TRUE,
            "javascript-can-open-windows-automatically", TRUE, NULL);
    }
    WebKitSecurityManager *security = webkit_web_context_get_security_manager(context);
    webkit_security_manager_register_uri_scheme_as_secure(security, "superjlu-app");
    webkit_security_manager_register_uri_scheme_as_cors_enabled(security, "superjlu-app");
    WebKitUserContentManager *manager = webkit_web_view_get_user_content_manager(desktop->web);
    g_signal_connect(manager, "script-message-with-reply-received::" CHANNEL, G_CALLBACK(received), desktop);
    webkit_user_content_manager_register_script_message_handler_with_reply(manager, CHANNEL, BRIDGE_WORLD);
    const char *allowed[] = {ORIGIN "/*", NULL};
    g_autoptr(GBytes) bridge = g_resources_lookup_data(ASSETS "/bridge.js", 0, NULL);
    gsize bridge_size;
    const char *bridge_source = g_bytes_get_data(bridge, &bridge_size);
    for (int isolated = 0; isolated <= 1; isolated++) {
        g_autofree char *script = g_strdup_printf("%.*s\nconnectBridge(%d);",
            (int)bridge_size, bridge_source, isolated);
        WebKitUserScript *user_script = isolated ? webkit_user_script_new_for_world(script,
            WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
            BRIDGE_WORLD, allowed, NULL) : webkit_user_script_new(script,
            WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, allowed, NULL);
        webkit_user_content_manager_add_script(manager, user_script);
        webkit_user_script_unref(user_script);
    }
#if APP_DEBUG
    if (desktop->host->simulator_base)
        g_object_set(webkit_web_view_get_settings(desktop->web), "enable-write-console-messages-to-stdout", TRUE, NULL);
    if (desktop->host->simulator_base) {
        g_autoptr(JsonNode) base = json_string(desktop->host->simulator_base);
        g_autofree char *json = json_to_string(base, FALSE);
        g_autofree char *script = g_strdup_printf("Object.defineProperty(globalThis,'__sjSimulatorBase',{value:%s});", json);
        WebKitUserScript *simulator = webkit_user_script_new(script, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
            WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, allowed, NULL);
        webkit_user_content_manager_add_script(manager, simulator);
        webkit_user_script_unref(simulator);
    }
#endif
    if (desktop->host->testpage) {
        g_autoptr(GBytes) transport = g_resources_lookup_data(ASSETS "/transport.js", 0, NULL);
        WebKitUserScript *test = webkit_user_script_new(g_bytes_get_data(transport, NULL),
            WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, allowed, NULL);
        webkit_user_content_manager_add_script(manager, test);
        webkit_user_script_unref(test);
    }
    g_signal_connect(desktop->web, "decide-policy", G_CALLBACK(decide_policy), desktop);
    g_signal_connect(desktop->web, "context-menu", G_CALLBACK(context_menu), desktop);
    g_signal_connect(desktop->web, "load-changed", G_CALLBACK(load_changed), desktop);
    g_signal_connect(desktop->web, "web-process-terminated", G_CALLBACK(web_terminated), desktop);

    GtkWidget *overlay = gtk_overlay_new();
    gtk_overlay_set_child(GTK_OVERLAY(overlay), GTK_WIDGET(desktop->web));
    desktop->cover = gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    gtk_widget_add_css_class(desktop->cover, "superjlu-startup");
    gtk_overlay_add_overlay(GTK_OVERLAY(overlay), desktop->cover);
    gtk_window_set_child(desktop->window, overlay);
    desktop->css = gtk_css_provider_new();
    gtk_style_context_add_provider_for_display(gtk_widget_get_display(overlay), GTK_STYLE_PROVIDER(desktop->css),
        GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    chrome(desktop, NULL);
    GSettingsSchemaSource *schemas = g_settings_schema_source_get_default();
    g_autoptr(GSettingsSchema) schema = schemas ? g_settings_schema_source_lookup(schemas,
        "org.gnome.desktop.interface", TRUE) : NULL;
    if (schema) {
        desktop->interface = g_settings_new_full(schema, NULL, NULL);
        desktop->color_setting = g_settings_schema_has_key(schema, "color-scheme");
        if (desktop->color_setting) {
            g_signal_connect(desktop->interface, "changed::color-scheme", G_CALLBACK(theme_changed), desktop);
            sync_theme(desktop);
        }
        desktop->text_scaling = g_settings_schema_has_key(schema, "text-scaling-factor");
        if (desktop->text_scaling)
            g_signal_connect(desktop->interface, "changed::text-scaling-factor", G_CALLBACK(text_scale_changed), desktop);
    }
    webkit_web_view_load_uri(desktop->web, ORIGIN "/index.html");

    GDBusConnection *bus = g_application_get_dbus_connection(app);
    desktop->bus = bus ? g_object_ref(bus) : NULL;
    desktop->host->storage_event = storage_event;
    desktop->host->storage_event_data = desktop;
    desktop->labels = g_key_file_new();
    g_autoptr(GBytes) labels = g_resources_lookup_data(ASSETS "/desktop/desktop.ini", 0, NULL);
    g_key_file_load_from_bytes(desktop->labels, labels, G_KEY_FILE_NONE, NULL);
    desktop->widget_strings = g_key_file_new();
    g_autoptr(GBytes) strings = g_resources_lookup_data(ASSETS "/desktop/widget.ini", 0, NULL);
    g_key_file_load_from_bytes(desktop->widget_strings, strings, G_KEY_FILE_NONE, NULL);
    desktop->tray = tray_new(desktop->bus, app, desktop->labels, tray_probed, desktop);
    desktop->clock = wall_clock_new(clock_tick, desktop);
    update_tray(desktop, g_get_real_time());
    desktop->storage_watch = storage_watch(storage_event, desktop);
    desktop_publications_changed(desktop, FALSE);
    if (desktop->bus) {
        desktop->portal_cancel = g_cancellable_new();
        if (desktop->flatpak) {
            PortalRead *probe = g_new(PortalRead, 1);
            *probe = (PortalRead){desktop, g_object_ref(desktop->portal_cancel)};
            g_dbus_connection_call(desktop->bus, PORTAL, PORTAL_PATH, "org.freedesktop.DBus.Properties", "Get",
                g_variant_new("(ss)", PORTAL_NOTIFICATION, "version"), G_VARIANT_TYPE("(v)"),
                G_DBUS_CALL_FLAGS_NONE, 3000, desktop->portal_cancel, portal_notification_probe, probe);
        } else {
            capability_probed(desktop, PROBE_PORTAL);
        }
        desktop->portal_sub = g_dbus_connection_signal_subscribe(desktop->bus, PORTAL, SETTINGS,
            "SettingChanged", PORTAL_PATH, APPEARANCE, G_DBUS_SIGNAL_FLAGS_NONE, portal_changed, desktop, NULL);
        PortalRead *read = g_new(PortalRead, 1);
        *read = (PortalRead){desktop, g_object_ref(desktop->portal_cancel)};
        g_dbus_connection_call(desktop->bus, PORTAL, PORTAL_PATH, SETTINGS, "Read",
            g_variant_new("(ss)", APPEARANCE, "color-scheme"), G_VARIANT_TYPE("(v)"),
            G_DBUS_CALL_FLAGS_NONE, -1, desktop->portal_cancel, portal_read, read);
        if (!desktop->flatpak)
            desktop->notifications_action = g_dbus_connection_signal_subscribe(desktop->bus,
                FDO_NOTIFICATIONS, FDO_NOTIFICATIONS, NULL, FDO_NOTIFICATIONS_PATH, NULL,
                G_DBUS_SIGNAL_FLAGS_NONE, notification_action, desktop, NULL);
        desktop->notifications_watch = g_bus_watch_name_on_connection(desktop->bus, FDO_NOTIFICATIONS,
            G_BUS_NAME_WATCHER_FLAGS_AUTO_START, notify_owner, notify_gone, desktop, NULL);
        desktop->gtk_notifications_watch = g_bus_watch_name_on_connection(desktop->bus, GTK_NOTIFICATIONS,
            G_BUS_NAME_WATCHER_FLAGS_AUTO_START, notify_owner, notify_gone, desktop, NULL);
    }
    g_signal_connect(g_network_monitor_get_default(), "network-changed", G_CALLBACK(network_changed), desktop);
    g_application_hold(app);
}

static void activate(GApplication *app G_GNUC_UNUSED, gpointer data)
{
    Desktop *desktop = data;
    gtk_window_present(desktop->window);
}

static void open_link(GSimpleAction *action G_GNUC_UNUSED, GVariant *value, gpointer data)
{
    Desktop *desktop = data;
    const char *uri = g_variant_get_string(value, NULL);
    g_application_activate(G_APPLICATION(desktop->app));
    emit_link(desktop, uri);
}

static void open_files(GApplication *app, GFile **files, int count, const char *hint G_GNUC_UNUSED, gpointer data)
{
    Desktop *desktop = data;
    g_application_activate(app);
    for (int i = 0; i < count; i++) {
        g_autofree char *uri = g_file_get_uri(files[i]);
        emit_link(desktop, uri);
    }
}

typedef struct { GtkWindow *parent; char *path; gboolean enabled; } AutostartChange;

static void change_autostart(GObject *dialog, GAsyncResult *result, gpointer data)
{
    g_autofree AutostartChange *change = data;
    g_autoptr(GtkWindow) parent = change->parent;
    g_autofree char *path = change->path;
    if (gtk_alert_dialog_choose_finish(GTK_ALERT_DIALOG(dialog), result, NULL) != 1)
        return;
    g_autoptr(GError) error = NULL;
    if (!autostart_set(path, !change->enabled, &error)) {
        g_autoptr(GtkAlertDialog) alert = gtk_alert_dialog_new("%s", "无法更改登录时启动设置");
        gtk_alert_dialog_set_detail(alert, error->message);
        gtk_alert_dialog_show(alert, parent);
    }
}

static void settings_action(GSimpleAction *action G_GNUC_UNUSED, GVariant *value G_GNUC_UNUSED, gpointer data)
{
    Desktop *desktop = data;
    g_autoptr(GtkAlertDialog) dialog = gtk_alert_dialog_new("%s", "SuperJLU 后台设置");
    gtk_alert_dialog_set_modal(dialog, TRUE);
    if (g_getenv("FLATPAK_ID")) {
        gtk_alert_dialog_set_detail(dialog, "课前提醒依赖 SuperJLU 在后台运行。Flatpak 的后台权限由系统桌面管理。");
        gtk_alert_dialog_show(dialog, desktop->window);
        return;
    }
    char *path = autostart_path();
    gboolean enabled = autostart_enabled(path);
    gtk_alert_dialog_set_detail(dialog, enabled ?
        "登录时启动已开启。关闭窗口后，SuperJLU 仍在后台发送课前提醒。" :
        "登录时启动已关闭。开启后，SuperJLU 会在桌面登录时在后台启动并恢复课前提醒。");
    const char *buttons[] = {"关闭", enabled ? "关闭登录时启动" : "开启登录时启动", NULL};
    gtk_alert_dialog_set_buttons(dialog, buttons);
    gtk_alert_dialog_set_cancel_button(dialog, 0);
    AutostartChange *change = g_new(AutostartChange, 1);
    *change = (AutostartChange){g_object_ref(desktop->window), path, enabled};
    gtk_alert_dialog_choose(dialog, desktop->window, NULL, change_autostart, change);
}

static int command_line(GApplication *app, GApplicationCommandLine *command, gpointer data)
{
    GVariantDict *options = g_application_command_line_get_options_dict(command);
    if (g_variant_dict_contains(options, "background"))
        return 0;
    g_application_activate(app);
    if (g_variant_dict_contains(options, "settings"))
        g_action_group_activate_action(G_ACTION_GROUP(app), "settings", NULL);
    g_auto(GStrv) args = g_application_command_line_get_arguments(command, NULL);
    for (guint i = 1; args[i]; i++)
        emit_link(data, args[i]);
    return 0;
}

static void finish_quit(Desktop *desktop)
{
    g_auto(DesktopStorage) storage = {.lock = -1, .generation = -1};
    g_autoptr(GError) error = NULL;
    if (storage_desktop_open(&storage, &error))
        storage_withdraw_notifications(&storage, &error);
    if (error)
        g_warning("SuperJLU notification withdrawal: %s", error->message);
    if (desktop->bus)
        g_dbus_connection_flush_sync(desktop->bus, NULL, NULL);
    g_application_quit(G_APPLICATION(desktop->app));
}

static void paused_for_quit(GObject *web, GAsyncResult *result, gpointer data)
{
    g_autoptr(JSCValue) value = webkit_web_view_call_async_javascript_function_finish(WEBKIT_WEB_VIEW(web), result, NULL);
    finish_quit(data);
}

static void quit_action(GSimpleAction *action G_GNUC_UNUSED, GVariant *value G_GNUC_UNUSED, gpointer data)
{
    Desktop *desktop = data;
    if (desktop->quitting)
        return;
    desktop->quitting = TRUE;
    if (desktop->ready || desktop->core_ready)
        webkit_web_view_call_async_javascript_function(desktop->web, "await __superjluShutdown();",
            -1, NULL, NULL, NULL, NULL, paused_for_quit, desktop);
    else
        finish_quit(desktop);
}

int desktop_run(Host *host, int argc, char **argv)
{
    g_autoptr(GtkApplication) app = gtk_application_new(host->testpage ? APP_ID ".Test" : APP_ID,
        G_APPLICATION_HANDLES_OPEN | G_APPLICATION_HANDLES_COMMAND_LINE);
    Desktop desktop = {.host = host, .flatpak = g_getenv("FLATPAK_ID") != NULL, .app = app, .scheduled = g_ptr_array_new_with_free_func(notice_free),
        .generation = -1};
    host->desktop = &desktop;
    g_signal_connect(app, "startup", G_CALLBACK(startup), &desktop);
    g_signal_connect(app, "activate", G_CALLBACK(activate), &desktop);
    g_signal_connect(app, "open", G_CALLBACK(open_files), &desktop);
    g_signal_connect(app, "command-line", G_CALLBACK(command_line), &desktop);
    g_application_add_main_option(G_APPLICATION(app), "background", 0, G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE,
        "Run in the background", NULL);
    g_application_add_main_option(G_APPLICATION(app), "settings", 0, G_OPTION_FLAG_NONE, G_OPTION_ARG_NONE,
        "Open Linux background settings", NULL);
    const GActionEntry actions[] = {
        {.name = "open-link", .activate = open_link, .parameter_type = "s"},
        {.name = "quit", .activate = quit_action},
        {.name = "settings", .activate = settings_action},
    };
    g_action_map_add_action_entries(G_ACTION_MAP(app), actions, G_N_ELEMENTS(actions), &desktop);
    const char *accelerators[] = {"<Primary>q", NULL};
    gtk_application_set_accels_for_action(app, "app.quit", accelerators);
    const char *settings_accelerators[] = {"<Primary>comma", NULL};
    gtk_application_set_accels_for_action(app, "app.settings", settings_accelerators);
    int result = g_application_run(G_APPLICATION(app), argc, argv);
    host_drain_storage();
    g_clear_handle_id(&desktop.clipboard_timer, g_source_remove);
    g_clear_pointer(&desktop.clock, wall_clock_free);
    g_clear_pointer(&desktop.snapshot, json_object_unref);
    g_free(desktop.widget_token);
    g_free(desktop.plan_token);
    g_free(desktop.notifications_owner);
    g_clear_object(&desktop.clipboard_content);
    g_ptr_array_unref(desktop.scheduled);
    if (desktop.portal_cancel) {
        g_cancellable_cancel(desktop.portal_cancel);
        g_object_unref(desktop.portal_cancel);
        g_dbus_connection_signal_unsubscribe(desktop.bus, desktop.portal_sub);
        if (desktop.notifications_action)
            g_dbus_connection_signal_unsubscribe(desktop.bus, desktop.notifications_action);
    }
    g_clear_handle_id(&desktop.notifications_watch, g_bus_unwatch_name);
    g_clear_handle_id(&desktop.gtk_notifications_watch, g_bus_unwatch_name);
    tray_free(desktop.tray);
    g_clear_pointer(&desktop.storage_watch, storage_unwatch);
    g_clear_object(&desktop.bus);
    g_clear_pointer(&desktop.labels, g_key_file_unref);
    g_clear_pointer(&desktop.widget_strings, g_key_file_unref);
    g_clear_object(&desktop.interface);
    g_clear_object(&desktop.css);
    g_signal_handlers_disconnect_by_data(g_network_monitor_get_default(), &desktop);
    g_queue_clear_full(&desktop.events, (GDestroyNotify)json_node_unref);
    while (!g_queue_is_empty(&desktop.info_requests)) {
        g_autofree InfoRequest *request = g_queue_pop_head(&desktop.info_requests);
        host_fail(request->reply, request->data, CANCELLED, "The application is closing");
    }
    g_clear_object(&host->session);
    return result;
}
