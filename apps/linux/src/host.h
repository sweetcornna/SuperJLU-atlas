#pragma once

#include <gio/gio.h>
#include <json-glib/json-glib.h>
#include <libsoup/soup.h>
#include "config.h"

#define APP_ID "io.github.sweetcornna.SuperJLU"
#define ASSETS "/superjlu"
#define ORIGIN "superjlu-app://ui"
#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define PORTAL_NOTIFICATION "org.freedesktop.portal.Notification"
#define GTK_NOTIFICATIONS "org.gtk.Notifications"
#define GTK_NOTIFICATIONS_PATH "/org/gtk/Notifications"
#define FDO_NOTIFICATIONS "org.freedesktop.Notifications"
#define FDO_NOTIFICATIONS_PATH "/org/freedesktop/Notifications"

typedef struct Desktop Desktop;
typedef void (*HostEvent)(JsonObject *, gpointer);
typedef struct {
    Desktop *desktop;
    SoupSession *session;
    gboolean dark;
    gboolean testpage;
    gboolean mcp;
    gboolean storage_checked;
    guint64 storage_page;
    gint64 seen_storage_generation;
    gboolean reset_needs_ack;
    const char *reply_reset;
    HostEvent storage_event;
    gpointer storage_event_data;
    gint64 started;
#if APP_DEBUG
    const char *simulator_base;
    int simulator_port;
    gboolean test_online;
#endif
} Host;

typedef enum { DENIED, NOT_FOUND, TIMEOUT, NETWORK, TLS, CANCELLED, UNSUPPORTED,
    IO, CRYPTO, INTERNAL, CONFLICT } HostCode;
#define HOST_ERROR (g_quark_from_static_string("superjlu-host-error"))

typedef void (*HostReply)(JsonNode *result, const GError *error, gpointer data);
void host_dispatch(Host *, const char *op, JsonArray *args, HostReply, gpointer);
void host_envelope(Host *, const char *message, void (*send)(const char *, gpointer), gpointer);
void host_drain_storage(void);
void host_fail(HostReply, gpointer, HostCode, const char *message);
JsonNode *json_string(const char *);
JsonNode *json_bytes(GBytes *);
JsonNode *json_object_node(JsonObject *);
JsonNode *json_array_node(JsonArray *);
const char *node_string(JsonNode *);
JsonObject *node_object(JsonNode *);
JsonArray *node_array(JsonNode *);
gint64 node_int(JsonNode *);
gboolean node_bool(JsonNode *);
JsonNode *member(JsonObject *, const char *);
JsonNode *arg(JsonArray *, guint);
void reply_string(HostReply, gpointer, const char *);
void reply_bytes(HostReply, gpointer, GBytes *);
GUri *http_request_uri(Host *, const char *);
void http_request(Host *, JsonObject *, HostReply, gpointer);
typedef struct { gint64 generation; const char *reason; gboolean pending; } StorageReset;
/* Passing NULL for reset disables recovery during reads. */
JsonNode *storage_run(const char *, JsonArray *, gboolean *checked, StorageReset *reset, GError **);
void host_ack_storage_reset(Host *, HostReply, gpointer);
typedef struct StorageWatch StorageWatch;
StorageWatch *storage_watch(HostEvent, gpointer);
void storage_unwatch(StorageWatch *);
void desktop_info(Desktop *, JsonArray *capabilities, JsonObject *info);
typedef struct {
    int lock;
    char *root;
    gint64 generation;
} DesktopStorage;
gboolean storage_desktop_open(DesktopStorage *, GError **);
void storage_desktop_close(DesktopStorage *);
G_DEFINE_AUTO_CLEANUP_CLEAR_FUNC(DesktopStorage, storage_desktop_close)
JsonNode *storage_publication_read(const DesktopStorage *, gboolean widget);
gboolean storage_plan_write(const DesktopStorage *, JsonNode *, GError **);
gboolean notification_time(JsonObject *, GTimeZone *, gint64 *when);
gboolean notification_expired(JsonObject *, GTimeZone *, gint64 now);
gboolean storage_record_notification(const DesktopStorage *, const char *app_id, const char *id, GError **);
JsonNode *storage_fdo_journal(const DesktopStorage *, GDBusConnection *, const char *owner);
gboolean storage_save_fdo_journal(const DesktopStorage *, JsonNode *, GError **);
void storage_reconcile_notifications(const DesktopStorage *);
gboolean storage_withdraw_notifications(const DesktopStorage *, GError **);
void desktop_publications_changed(Desktop *, gboolean widget);
gboolean desktop_defer_info(Desktop *, HostReply, gpointer);
void desktop_dispatch(Host *, const char *, JsonArray *, HostReply, gpointer);
int desktop_run(Host *, int argc, char **argv);
int desktop_sandbox_help(void);
int headless_run(Host *, int argc, char **argv);
