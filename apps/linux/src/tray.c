#include "host.h"
#include "tray.h"
#include <gdk-pixbuf/gdk-pixbuf.h>

#define ITEM "org.kde.StatusNotifierItem"
#define WATCHER "org.kde.StatusNotifierWatcher"
#define MENU "com.canonical.dbusmenu"
#define ITEM_PATH "/StatusNotifierItem"
#define MENU_PATH "/StatusNotifierMenu"

static const char interfaces[] =
    "<node><interface name='" ITEM "'>"
    "<property name='Category' type='s' access='read'/>"
    "<property name='Id' type='s' access='read'/>"
    "<property name='Title' type='s' access='read'/>"
    "<property name='Status' type='s' access='read'/>"
    "<property name='WindowId' type='i' access='read'/>"
    "<property name='IconName' type='s' access='read'/>"
    "<property name='IconPixmap' type='a(iiay)' access='read'/>"
    "<property name='Menu' type='o' access='read'/>"
    "<property name='ItemIsMenu' type='b' access='read'/>"
    "<property name='ToolTip' type='(sa(iiay)ss)' access='read'/>"
    "<method name='Activate'><arg type='i' direction='in'/><arg type='i' direction='in'/></method>"
    "<method name='SecondaryActivate'><arg type='i' direction='in'/><arg type='i' direction='in'/></method>"
    "<method name='ContextMenu'><arg type='i' direction='in'/><arg type='i' direction='in'/></method>"
    "<signal name='NewToolTip'/>"
    "</interface><interface name='" MENU "'>"
    "<property name='Version' type='u' access='read'/>"
    "<property name='TextDirection' type='s' access='read'/>"
    "<property name='Status' type='s' access='read'/>"
    "<method name='GetLayout'><arg type='i' direction='in'/><arg type='i' direction='in'/>"
    "<arg type='as' direction='in'/><arg type='u' direction='out'/><arg type='(ia{sv}av)' direction='out'/></method>"
    "<method name='AboutToShow'><arg type='i' direction='in'/><arg type='b' direction='out'/></method>"
    "<method name='Event'><arg type='i' direction='in'/><arg type='s' direction='in'/>"
    "<arg type='v' direction='in'/><arg type='u' direction='in'/></method>"
    "</interface></node>";

struct Tray {
    GApplication *app;
    GDBusConnection *bus;
    guint item, menu, watch;
    gboolean available;
    TrayProbed probed;
    gpointer probe_data;
    GCancellable *registration;
    GVariant *pixmap;
    char *title, *open, *quit, *settings, *summary;
};

static GVariant *icon_pixmap(Tray *tray)
{
    if (!tray->pixmap) {
        g_autoptr(GdkPixbuf) icon = gdk_pixbuf_new_from_resource_at_scale(ASSETS "/desktop/" APP_ID ".png", 24, 24, TRUE, NULL);
        GVariantBuilder array;
        g_variant_builder_init(&array, G_VARIANT_TYPE("a(iiay)"));
        if (icon) {
            int width = gdk_pixbuf_get_width(icon), height = gdk_pixbuf_get_height(icon);
            int stride = gdk_pixbuf_get_rowstride(icon), channels = gdk_pixbuf_get_n_channels(icon);
            const guint8 *pixels = gdk_pixbuf_read_pixels(icon);
            g_autofree guint8 *argb = g_malloc((gsize)width * height * 4);
            for (int y = 0; y < height; y++) {
                const guint8 *pixel = pixels + y * stride;
                for (int x = 0; x < width; x++, pixel += channels) {
                    guint8 *out = argb + (y * width + x) * 4;
                    out[0] = channels == 4 ? pixel[3] : 255;
                    out[1] = pixel[0];
                    out[2] = pixel[1];
                    out[3] = pixel[2];
                }
            }
            GVariant *bytes = g_variant_new_fixed_array(G_VARIANT_TYPE_BYTE, argb, (gsize)width * height * 4, 1);
            g_variant_builder_add(&array, "(ii@ay)", width, height, bytes);
        }
        tray->pixmap = g_variant_ref_sink(g_variant_builder_end(&array));
    }
    return g_variant_ref(tray->pixmap);
}

static GVariant *properties(GDBusConnection *bus G_GNUC_UNUSED, const char *sender G_GNUC_UNUSED,
    const char *path G_GNUC_UNUSED, const char *interface, const char *name,
    GError **error G_GNUC_UNUSED, gpointer data)
{
    Tray *tray = data;
    if (g_str_equal(interface, MENU)) {
        if (g_str_equal(name, "Version")) return g_variant_new_uint32(3);
        if (g_str_equal(name, "TextDirection")) return g_variant_new_string("ltr");
        return g_variant_new_string("normal");
    }
    if (g_str_equal(name, "Category")) return g_variant_new_string("ApplicationStatus");
    if (g_str_equal(name, "Id") || g_str_equal(name, "IconName")) return g_variant_new_string(APP_ID);
    if (g_str_equal(name, "IconPixmap")) return icon_pixmap(tray);
    if (g_str_equal(name, "Title")) return g_variant_new_string(tray->title);
    if (g_str_equal(name, "Status")) return g_variant_new_string("Active");
    if (g_str_equal(name, "WindowId")) return g_variant_new_int32(0);
    if (g_str_equal(name, "Menu")) return g_variant_new_object_path(MENU_PATH);
    if (g_str_equal(name, "ToolTip"))
        return g_variant_new("(s@a(iiay)ss)", APP_ID, icon_pixmap(tray), tray->title, tray->summary);
    return g_variant_new_boolean(FALSE);
}

static GVariant *menu_layout(Tray *tray, int id, int depth)
{
    GVariantBuilder props, children;
    g_variant_builder_init(&props, G_VARIANT_TYPE_VARDICT);
    g_variant_builder_init(&children, G_VARIANT_TYPE("av"));
    if (id != 0) {
        const char *label = id == 1 ? tray->open : id == 2 ? tray->quit : tray->settings;
        g_variant_builder_add(&props, "{sv}", "label", g_variant_new_string(label));
    } else {
        g_variant_builder_add(&props, "{sv}", "children-display", g_variant_new_string("submenu"));
        if (depth != 0) {
            g_variant_builder_add(&children, "v", menu_layout(tray, 1, 0));
            g_variant_builder_add(&children, "v", menu_layout(tray, 3, 0));
            g_variant_builder_add(&children, "v", menu_layout(tray, 2, 0));
        }
    }
    return g_variant_new("(ia{sv}av)", id, &props, &children);
}

static void method(GDBusConnection *bus G_GNUC_UNUSED, const char *sender G_GNUC_UNUSED,
    const char *path G_GNUC_UNUSED, const char *interface, const char *name, GVariant *args,
    GDBusMethodInvocation *invocation, gpointer data)
{
    Tray *tray = data;
    if (g_str_equal(interface, ITEM)) {
        if (!g_str_equal(name, "ContextMenu"))
            g_application_activate(tray->app);
    } else if (g_str_equal(name, "GetLayout")) {
        gint id, depth;
        g_variant_get_child(args, 0, "i", &id);
        g_variant_get_child(args, 1, "i", &depth);
        if (id < 0 || id > 3) {
            g_dbus_method_invocation_return_error_literal(invocation, G_DBUS_ERROR,
                G_DBUS_ERROR_INVALID_ARGS, "Unknown menu item");
            return;
        }
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(u@(ia{sv}av))", 1,
            menu_layout(tray, id, depth)));
        return;
    } else if (g_str_equal(name, "AboutToShow")) {
        g_dbus_method_invocation_return_value(invocation, g_variant_new("(b)", FALSE));
        return;
    } else if (g_str_equal(name, "Event")) {
        gint id;
        const char *event;
        g_variant_get_child(args, 0, "i", &id);
        g_variant_get_child(args, 1, "&s", &event);
        if (g_str_equal(event, "clicked")) {
            if (id == 1) g_application_activate(tray->app);
            if (id == 2) g_action_group_activate_action(G_ACTION_GROUP(tray->app), "quit", NULL);
            if (id == 3) g_action_group_activate_action(G_ACTION_GROUP(tray->app), "settings", NULL);
        }
    }
    g_dbus_method_invocation_return_value(invocation, NULL);
}

typedef struct { Tray *tray; GCancellable *cancel; } Registration;

static void registered(GObject *source, GAsyncResult *result, gpointer data)
{
    g_autofree Registration *call = data;
    g_autoptr(GCancellable) cancel = call->cancel;
    g_autoptr(GVariant) reply = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), result, NULL);
    if (!g_cancellable_is_cancelled(cancel)) {
        call->tray->available = reply != NULL;
        call->tray->probed(call->tray->probe_data);
    }
}

static void cancel_registration(Tray *tray)
{
    if (tray->registration)
        g_cancellable_cancel(tray->registration);
    g_clear_object(&tray->registration);
    tray->available = FALSE;
}

static void appeared(GDBusConnection *bus, const char *name G_GNUC_UNUSED, const char *owner, gpointer data)
{
    Tray *tray = data;
    cancel_registration(tray);
    tray->registration = g_cancellable_new();
    Registration *call = g_new(Registration, 1);
    *call = (Registration){tray, g_object_ref(tray->registration)};
    g_dbus_connection_call(bus, owner, "/StatusNotifierWatcher", WATCHER, "RegisterStatusNotifierItem",
        g_variant_new("(s)", ITEM_PATH), G_VARIANT_TYPE_UNIT, G_DBUS_CALL_FLAGS_NONE, -1,
        tray->registration, registered, call);
}

static void vanished(GDBusConnection *bus G_GNUC_UNUSED, const char *name G_GNUC_UNUSED, gpointer data)
{
    Tray *tray = data;
    cancel_registration(tray);
    tray->probed(tray->probe_data);
}

Tray *tray_new(GDBusConnection *bus, GApplication *app, GKeyFile *labels,
              TrayProbed probed, gpointer data)
{
    if (!bus)
        return NULL;
    static const GDBusInterfaceVTable vtable = {.method_call = method, .get_property = properties};
    g_autoptr(GDBusNodeInfo) node = g_dbus_node_info_new_for_xml(interfaces, NULL);
    Tray *tray = g_new0(Tray, 1);
    tray->app = app;
    tray->bus = bus;
    tray->probed = probed;
    tray->probe_data = data;
    tray->title = g_key_file_get_string(labels, "Tray", "Title", NULL);
    tray->open = g_key_file_get_string(labels, "Tray", "Open", NULL);
    tray->quit = g_key_file_get_string(labels, "Tray", "Quit", NULL);
    tray->settings = g_key_file_get_string(labels, "Tray", "Settings", NULL);
    tray->summary = g_strdup("");
    tray->item = g_dbus_connection_register_object(bus, ITEM_PATH, node->interfaces[0], &vtable, tray, NULL, NULL);
    tray->menu = g_dbus_connection_register_object(bus, MENU_PATH, node->interfaces[1], &vtable, tray, NULL, NULL);
    tray->watch = g_bus_watch_name_on_connection(bus, WATCHER, G_BUS_NAME_WATCHER_FLAGS_NONE,
        appeared, vanished, tray, NULL);
    return tray;
}

void tray_free(Tray *tray)
{
    if (!tray)
        return;
    g_bus_unwatch_name(tray->watch);
    cancel_registration(tray);
    g_dbus_connection_unregister_object(tray->bus, tray->menu);
    g_dbus_connection_unregister_object(tray->bus, tray->item);
    g_free(tray->open);
    g_free(tray->quit);
    g_free(tray->settings);
    g_free(tray->title);
    g_free(tray->summary);
    g_clear_pointer(&tray->pixmap, g_variant_unref);
    g_free(tray);
}

gboolean tray_available(Tray *tray)
{
    return tray && tray->available;
}

void tray_publish(Tray *tray, const char *text)
{
    if (!tray || g_str_equal(tray->summary, text))
        return;
    g_free(tray->summary);
    tray->summary = g_strdup(text);
    g_dbus_connection_emit_signal(tray->bus, NULL, ITEM_PATH, ITEM, "NewToolTip", NULL, NULL);
}
