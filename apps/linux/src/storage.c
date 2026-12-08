#include "host.h"
#include "crypto.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <glib/gstdio.h>
#include <libsecret/secret.h>
#include <sys/file.h>
#include <signal.h>
#include <sys/stat.h>
#include <unistd.h>
#include <gnutls/gnutls.h>

#define ATLAS_SERVICE "superjlu-atlas"
#define LEGACY_SERVICE "jlu-toolkit"
#define KEY_ENTRY "storage-key"
#define RECORD_HEADER 9
#define REV_STRIDE (G_GINT64_CONSTANT(1) << 40)
#define MAX_REV G_GINT64_CONSTANT(9007199254740991)
#define MAX_GENERATION (MAX_REV / REV_STRIDE)
#define CLEAR_INTENT ".store-clearing"
#define HIGH_WATER ".store-generation"
#define WIDGET_FILE ".store-widget"
#define PLAN_FILE ".store-reminders"
#define PORTAL_IDS ".store-notification-ids"
#define GTK_IDS ".store-gtk-notification-ids"
#define FDO_IDS ".store-fdo-notification-ids"
#define KEY_RECOVERY "无法确认档案密钥。请恢复并解锁原来的系统钥匙串后重试。"

typedef struct {
    gint64 generation, prune_generation;
    guint64 collection_created;
    char *id, *collection, *quarantine, *prune;
    const char *reason;
    gboolean pending, clear, loaded;
} Profile;

static void profile_clear(Profile *profile)
{
    g_free(profile->id);
    g_free(profile->collection);
    g_free(profile->quarantine);
    g_free(profile->prune);
}
G_DEFINE_AUTO_CLEANUP_CLEAR_FUNC(Profile, profile_clear)

static const SecretSchema key_schema = {
    .name = "io.github.sweetcornna.SuperJLU.Storage",
    .flags = SECRET_SCHEMA_DONT_MATCH_NAME,
    .attributes = {{"service", SECRET_SCHEMA_ATTRIBUTE_STRING},
                   {"username", SECRET_SCHEMA_ATTRIBUTE_STRING},
                   {"profile", SECRET_SCHEMA_ATTRIBUTE_STRING}}
};

static void fail(GError **error, HostCode code, const char *message)
{
    g_set_error_literal(error, HOST_ERROR, code, message);
}

static GHashTable *key_attributes(const char *service, const char *id)
{
    g_autofree char *username = id ? g_strconcat(KEY_ENTRY "-", id, NULL) : NULL;
    return id ? secret_attributes_build(&key_schema, "service", service, "username", username, "profile", id, NULL) :
                secret_attributes_build(&key_schema, "service", service, "username", KEY_ENTRY, NULL);
}

typedef enum { KEY_UNAVAILABLE, KEY_ABSENT, KEY_FOUND } KeyStatus;

static gboolean key_authenticates(const char *dir, GPtrArray *names, const guint8 key[KEY_SIZE]);

static gboolean item_key(SecretService *connection, SecretItem *item, guint8 key[KEY_SIZE])
{
    if (secret_item_get_locked(item)) {
        GList locked = {.data = item};
        if (secret_service_unlock_sync(connection, &locked, NULL, NULL, NULL) < 1)
            return FALSE;
    }
    if (!secret_item_load_secret_sync(item, NULL, NULL))
        return FALSE;
    g_autoptr(SecretValue) secret = secret_item_get_secret(item);
    const char *encoded = secret ? secret_value_get_text(secret) : NULL;
    gsize size = 0;
    g_autofree guint8 *decoded = encoded ? g_base64_decode(encoded, &size) : NULL;
    if (size == KEY_SIZE)
        memcpy(key, decoded, KEY_SIZE);
    if (decoded)
        gnutls_memset(decoded, 0, size);
    return size == KEY_SIZE;
}

static KeyStatus key_search(const char *service, const Profile *profile, const char *dir,
                            GPtrArray *evidence, guint8 key[KEY_SIZE])
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(SecretService) connection = secret_service_get_sync(SECRET_SERVICE_NONE, NULL, &cause);
    if (!connection)
        return KEY_UNAVAILABLE;
    g_autoptr(GHashTable) attributes = key_attributes(service, profile->id);
    g_autolist(SecretItem) items = secret_service_search_sync(connection, &key_schema, attributes,
        SECRET_SEARCH_ALL, NULL, &cause);
    if (cause)
        return KEY_UNAVAILABLE;
    if (!items) {
        // An alias change or a missing/locked collection is not evidence of key deletion.
        if (!profile->collection)
            return KEY_UNAVAILABLE;
        GDBusProxy *proxy = G_DBUS_PROXY(connection);
        g_autofree char *owner = g_dbus_proxy_get_name_owner(proxy);
        if (!owner)
            return KEY_UNAVAILABLE;
        g_autoptr(GVariant) reply = g_dbus_connection_call_sync(g_dbus_proxy_get_connection(proxy),
            owner, profile->collection, "org.freedesktop.DBus.Properties",
            "GetAll", g_variant_new("(s)", "org.freedesktop.Secret.Collection"),
            G_VARIANT_TYPE("(a{sv})"), G_DBUS_CALL_FLAGS_NONE, 3000, NULL, &cause);
        if (!reply)
            return KEY_UNAVAILABLE;
        g_autoptr(GVariant) properties = g_variant_get_child_value(reply, 0);
        gboolean locked;
        guint64 created, modified;
        if (!g_variant_lookup(properties, "Locked", "b", &locked) || locked ||
            !g_variant_lookup(properties, "Created", "t", &created))
            return KEY_UNAVAILABLE;
        // GNOME Keyring can swap Created and Modified when reloading a binary keyring.
        return (created == profile->collection_created ||
                (profile->collection_created && g_variant_lookup(properties, "Modified", "t", &modified) &&
                 modified == profile->collection_created)) ? KEY_ABSENT : KEY_UNAVAILABLE;
    }
    if (evidence) {
        // Legacy attributes identify the application. An authenticated record identifies the archive.
        guint8 candidate[KEY_SIZE] = {0};
        KeyStatus status = KEY_UNAVAILABLE;
        for (GList *entry = items; entry; entry = entry->next) {
            if (!item_key(connection, entry->data, candidate) ||
                !key_authenticates(dir, evidence, candidate))
                continue;
            if (status == KEY_FOUND && gnutls_memcmp(key, candidate, KEY_SIZE)) {
                status = KEY_UNAVAILABLE;
                break;
            }
            memcpy(key, candidate, KEY_SIZE);
            status = KEY_FOUND;
        }
        gnutls_memset(candidate, 0, KEY_SIZE);
        return status;
    }
    if (items->next)
        return KEY_UNAVAILABLE;
    return item_key(connection, items->data, key) ? KEY_FOUND : KEY_UNAVAILABLE;
}

static KeyStatus key_lookup(const char *service, const Profile *profile, const char *dir,
                            GPtrArray *evidence, guint8 key[KEY_SIZE])
{
    gboolean absent = TRUE;
    for (guint attempt = 0; attempt < 3; attempt++) {
        if (attempt)
            g_usleep(attempt * 50000);
        KeyStatus status = key_search(service, profile, dir, evidence, key);
        if (status == KEY_FOUND)
            return status;
        absent &= status == KEY_ABSENT;
    }
    return absent ? KEY_ABSENT : KEY_UNAVAILABLE;
}

static gboolean is_persistent(SecretCollection *collection, const char *session_path)
{
    if (!collection)
        return FALSE;
    const char *path = g_dbus_proxy_get_object_path(G_DBUS_PROXY(collection));
    return g_strcmp0(path, session_path) != 0 &&
        !g_str_equal(path, "/org/freedesktop/secrets/collection/session");
}

static gboolean key_create(Profile *profile, guint8 key[KEY_SIZE], const char *dir,
                            GPtrArray *evidence, GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(SecretService) connection = secret_service_get_sync(SECRET_SERVICE_NONE, NULL, &cause);
    if (!connection) {
        fail(error, CRYPTO, "无法连接系统钥匙串。请启动并解锁支持 Secret Service 的钥匙串后重试。");
        return FALSE;
    }
    g_autoptr(SecretCollection) collection = secret_collection_for_alias_sync(
        connection, SECRET_COLLECTION_DEFAULT, SECRET_COLLECTION_NONE, NULL, &cause);
    g_autoptr(SecretCollection) session_collection = NULL;
    if (!cause)
        session_collection = secret_collection_for_alias_sync(
            connection, SECRET_COLLECTION_SESSION, SECRET_COLLECTION_NONE, NULL, &cause);
    const char *session = session_collection ? g_dbus_proxy_get_object_path(G_DBUS_PROXY(session_collection)) : NULL;
    if (!cause && !is_persistent(collection, session)) {
        g_clear_object(&collection);
        collection = secret_collection_for_alias_sync(connection, "login", SECRET_COLLECTION_NONE, NULL, &cause);
    }
    if (cause || !is_persistent(collection, session)) {
        fail(error, CRYPTO, "无法打开持久钥匙串。请在系统钥匙串中创建或解锁默认钥匙串后重试。");
        return FALSE;
    }
    if (!evidence && !crypto_random(key, KEY_SIZE, &cause)) {
        fail(error, CRYPTO, cause->message);
        return FALSE;
    }
    g_autofree char *id = g_uuid_string_random();
    g_autoptr(GHashTable) attributes = key_attributes(ATLAS_SERVICE, id);
    g_autofree char *encoded = g_base64_encode(key, KEY_SIZE);
    g_autoptr(SecretValue) secret = secret_value_new(encoded, -1, "text/plain; charset=utf8");
    gnutls_memset(encoded, 0, strlen(encoded));
    g_autoptr(SecretItem) item = secret_item_create_sync(collection, &key_schema, attributes,
        "SuperJLU Atlas storage key", secret, SECRET_ITEM_CREATE_NONE, NULL, &cause);
    if (!item) {
        fail(error, CRYPTO, cause ? cause->message : KEY_RECOVERY);
        return FALSE;
    }
    guint8 stored[KEY_SIZE] = {0};
    gboolean verified = item_key(connection, item, stored) && !gnutls_memcmp(stored, key, KEY_SIZE) &&
        (!evidence || key_authenticates(dir, evidence, stored));
    gnutls_memset(stored, 0, sizeof stored);
    if (!verified) {
        fail(error, CRYPTO, KEY_RECOVERY);
        return FALSE;
    }
    profile->id = g_steal_pointer(&id);
    profile->collection = g_strdup(g_dbus_proxy_get_object_path(G_DBUS_PROXY(collection)));
    guint64 created = secret_collection_get_created(collection);
    guint64 modified = secret_collection_get_modified(collection);
    // The oldest nonzero timestamp is the creation time in either order.
    profile->collection_created = created && modified ? MIN(created, modified) : MAX(created, modified);
    return TRUE;
}

static GBytes *legacy_decrypt(const char *name, GBytes *bytes, GError **error)
{
    guint8 key[KEY_SIZE];
    g_autoptr(GError) cause = NULL;
    GBytes *result = NULL;
    if (key_lookup(LEGACY_SERVICE, &(Profile){0}, NULL, NULL, key) == KEY_FOUND)
        result = jlut_decrypt(key, name, bytes, &cause);
    if (!result)
        fail(error, CRYPTO, cause ? cause->message : KEY_RECOVERY);
    gnutls_memset(key, 0, sizeof key);
    return result;
}

static gboolean valid_name(const char *name)
{
    return name && *name && strlen(name) <= 64 &&
        strspn(name, "abcdefghijklmnopqrstuvwxyz0123456789_-") == strlen(name);
}

static GBytes *read_file(const char *path, GError **error)
{
    g_autoptr(GError) cause = NULL;
    char *contents;
    gsize size;
    GBytes *bytes = g_file_get_contents(path, &contents, &size, &cause) ?
        g_bytes_new_take(contents, size) : NULL;
    if (!bytes && !g_error_matches(cause, G_FILE_ERROR, G_FILE_ERROR_NOENT))
        fail(error, IO, cause->message);
    return bytes;
}

static JsonNode *parse_json(const char *data, gsize size, HostCode code, GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(JsonParser) parser = json_parser_new();
    if (!size || !json_parser_load_from_data(parser, data, size, &cause) || !json_parser_get_root(parser)) {
        fail(error, code, "Invalid JSON record");
        return NULL;
    }
    return json_node_copy(json_parser_get_root(parser));
}

static gboolean write_bytes(const char *path, const char *data, gsize size, GError **error)
{
    g_autoptr(GError) cause = NULL;
    gboolean written = g_file_set_contents_full(path, data, size,
        G_FILE_SET_CONTENTS_CONSISTENT | G_FILE_SET_CONTENTS_DURABLE, 0600, &cause);
    if (!written)
        fail(error, IO, cause->message);
    return written;
}

static int compare_names(gconstpointer a, gconstpointer b)
{
    return g_strcmp0(*(char *const *)a, *(char *const *)b);
}

static JsonNode *sorted_names(GPtrArray *names)
{
    g_ptr_array_sort(names, compare_names);
    JsonArray *array = json_array_new();
    for (guint i = 0; i < names->len; i++)
        json_array_add_string_element(array, names->pdata[i]);
    return json_array_node(array);
}

static GPtrArray *record_names(const char *path, GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(GDir) dir = g_dir_open(path, 0, &cause);
    g_autoptr(GPtrArray) names = g_ptr_array_new_with_free_func(g_free);
    if (!dir && !g_error_matches(cause, G_FILE_ERROR, G_FILE_ERROR_NOENT)) {
        fail(error, IO, cause->message);
        return NULL;
    }
    const char *entry;
    while (dir && (entry = g_dir_read_name(dir))) {
        if (!g_str_has_suffix(entry, ".enc"))
            continue;
        g_autofree char *name = g_strndup(entry, strlen(entry) - 4);
        if (valid_name(name))
            g_ptr_array_add(names, g_steal_pointer(&name));
    }
    return g_steal_pointer(&names);
}

/* A zero byte cannot begin legacy JSON. The revision and tombstone share the
 * same authenticated payload as the value, and a single rename commits them. */
static gboolean decode_record(GBytes *clear, gint64 *rev, JsonNode **value, GError **error)
{
    gsize size;
    const char *data = g_bytes_get_data(clear, &size);
    *rev = 1;
    if (size && !data[0]) {
        guint64 number;
        if (size < RECORD_HEADER) {
            fail(error, CRYPTO, "Truncated record revision");
            return FALSE;
        }
        memcpy(&number, data + 1, sizeof number);
        number = GUINT64_FROM_LE(number);
        if (!number || number >= REV_STRIDE) {
            fail(error, CRYPTO, "Invalid record revision");
            return FALSE;
        }
        *rev = number;
        size -= RECORD_HEADER;
        data += RECORD_HEADER;
        if (!size)
            return TRUE;
    }
    *value = parse_json(data, size, CRYPTO, error);
    if (!*value)
        return FALSE;
    if (JSON_NODE_HOLDS_NULL(*value))
        g_clear_pointer(value, json_node_unref);
    return TRUE;
}

static char *record_path(const char *dir, const char *name)
{
    g_autofree char *file = g_strconcat(name, ".enc", NULL);
    return g_build_filename(dir, file, NULL);
}

static gboolean key_authenticates(const char *dir, GPtrArray *names, const guint8 key[KEY_SIZE])
{
    for (guint i = 0; i < names->len; i++) {
        const char *name = names->pdata[i];
        g_autofree char *path = record_path(dir, name);
        g_autoptr(GBytes) sealed = read_file(path, NULL);
        g_autoptr(GBytes) clear = sealed ? jlut_decrypt(key, name, sealed, NULL) : NULL;
        if (clear)
            return TRUE;
    }
    return FALSE;
}

static gboolean load_record(const char *dir, const char *name, const guint8 key[KEY_SIZE],
                            gint64 *rev, JsonNode **value, const char **recover, GError **error)
{
    g_autofree char *path = record_path(dir, name);
    g_autoptr(GBytes) sealed = read_file(path, error);
    *rev = 0;
    if (!sealed)
        return !*error;
    g_autoptr(GError) cause = NULL;
    g_autoptr(GBytes) clear = jlut_decrypt(key, name, sealed, &cause);
    if (!clear) {
        if (g_error_matches(cause, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED))
            *recover = "corrupt";
        fail(error, CRYPTO, cause->message);
        return FALSE;
    }
    return decode_record(clear, rev, value, error);
}

static GBytes *seal_record(const char *name, const guint8 key[KEY_SIZE],
                          gint64 rev, JsonNode *value, GError **error)
{
    g_autofree char *json = value && !JSON_NODE_HOLDS_NULL(value) ? json_to_string(value, FALSE) : NULL;
    gsize size = json ? strlen(json) : 0;
    char *data = g_malloc(RECORD_HEADER + size);
    data[0] = 0;
    guint64 version = GUINT64_TO_LE((guint64)rev);
    memcpy(data + 1, &version, sizeof version);
    if (json)
        memcpy(data + RECORD_HEADER, json, size);
    g_autoptr(GBytes) clear = g_bytes_new_take(data, RECORD_HEADER + size);
    g_autoptr(GError) cause = NULL;
    GBytes *sealed = jlut_encrypt(key, name, clear, &cause);
    if (!sealed)
        fail(error, CRYPTO, cause->message);
    return sealed;
}

struct StorageWatch {
    HostEvent event;
    gpointer data;
    GFile *config, *root, *dir, *config_anchor, *config_next;
    GFileMonitor *config_monitor, *root_monitor, *dir_monitor;
    GHashTable *names;
    gint64 generation;
    gboolean clearing;
};

static void send_store_changed(StorageWatch *watch, GHashTable *changed)
{
    if (!g_hash_table_size(changed))
        return;
    JsonArray *names = json_array_new();
    GHashTableIter iter;
    gpointer name;
    g_hash_table_iter_init(&iter, changed);
    while (g_hash_table_iter_next(&iter, &name, NULL))
        json_array_add_string_element(names, name);
    JsonObject *event = json_object_new();
    json_object_set_string_member(event, "type", "storeChanged");
    json_object_set_array_member(event, "names", names);
    watch->event(event, watch->data);
}

static void record_changed(GFileMonitor *monitor G_GNUC_UNUSED, GFile *file, GFile *other,
                           GFileMonitorEvent kind, gpointer data)
{
    StorageWatch *watch = data;
    if (kind == G_FILE_MONITOR_EVENT_CHANGED || kind == G_FILE_MONITOR_EVENT_ATTRIBUTE_CHANGED)
        return;
    g_autoptr(GHashTable) changed = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    GFile *files[] = {file, other};
    for (guint i = 0; i < G_N_ELEMENTS(files) && files[i]; i++) {
        g_autofree char *name = g_file_get_basename(files[i]);
        if (!g_str_has_suffix(name, ".enc"))
            continue;
        name[strlen(name) - 4] = '\0';
        if (!valid_name(name))
            continue;
        if (g_file_query_exists(files[i], NULL))
            g_hash_table_add(watch->names, g_strdup(name));
        else
            g_hash_table_remove(watch->names, name);
        g_hash_table_add(changed, g_steal_pointer(&name));
    }
    send_store_changed(watch, changed);
}

static GFileMonitor *watch_directory(GFile *dir, GCallback changed, StorageWatch *watch)
{
    GFileMonitor *monitor = g_file_monitor_directory(dir, G_FILE_MONITOR_WATCH_MOVES, NULL, NULL);
    if (monitor)
        g_signal_connect(monitor, "changed", changed, watch);
    return monitor;
}

static void rewatch_store(StorageWatch *watch)
{
    g_clear_object(&watch->dir_monitor);
    watch->dir_monitor = watch_directory(watch->dir, G_CALLBACK(record_changed), watch);
    g_autoptr(GHashTable) previous = watch->names;
    watch->names = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    g_autofree char *path = g_file_get_path(watch->dir);
    g_autoptr(GError) error = NULL;
    g_autoptr(GPtrArray) names = record_names(path, &error);
    for (guint i = 0; names && i < names->len; i++) {
        g_hash_table_add(watch->names, g_strdup(names->pdata[i]));
        g_hash_table_add(previous, g_strdup(names->pdata[i]));
    }
    send_store_changed(watch, previous);
}

static gboolean path_moved(GFile *path, GFile *file, GFile *other, GFileMonitorEvent kind)
{
    return (kind == G_FILE_MONITOR_EVENT_CREATED || kind == G_FILE_MONITOR_EVENT_DELETED ||
            kind == G_FILE_MONITOR_EVENT_RENAMED || kind == G_FILE_MONITOR_EVENT_MOVED_IN ||
            kind == G_FILE_MONITOR_EVENT_MOVED_OUT) &&
        (g_file_equal(path, file) || (other && g_file_equal(path, other)));
}

static void watch_generation(StorageWatch *watch)
{
    g_autofree char *root = g_file_get_path(watch->root);
    g_autofree char *path = g_build_filename(root, ".store-profile", NULL);
    g_autoptr(GKeyFile) file = g_key_file_new();
    g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, NULL);
    gint64 generation = g_key_file_get_int64(file, "Store", "generation", NULL);
    g_autofree char *intent = g_build_filename(root, CLEAR_INTENT, NULL);
    g_autoptr(GKeyFile) clearing_intent = g_key_file_new();
    gboolean clearing = g_key_file_load_from_file(clearing_intent, intent, G_KEY_FILE_NONE, NULL);
    if (clearing)
        generation = g_key_file_get_int64(clearing_intent, "Store", "generation", NULL);
    else
        clearing = g_key_file_get_boolean(file, "Store", "clear", NULL) ||
            g_key_file_has_key(file, "Store", "prune", NULL);
    if (generation != watch->generation || clearing != watch->clearing) {
        watch->generation = generation;
        watch->clearing = clearing;
        // An empty archive still advances the revision for missing core_state.
        g_autoptr(GHashTable) changed = g_hash_table_new(g_str_hash, g_str_equal);
        g_hash_table_add(changed, "core_state");
        send_store_changed(watch, changed);
    }
}

static void root_changed(GFileMonitor *monitor G_GNUC_UNUSED, GFile *file, GFile *other,
                         GFileMonitorEvent kind, gpointer data)
{
    StorageWatch *watch = data;
    if (path_moved(watch->dir, file, other, kind))
        rewatch_store(watch);
    g_autoptr(GFile) profile = g_file_get_child(watch->root, ".store-profile");
    g_autoptr(GFile) intent = g_file_get_child(watch->root, CLEAR_INTENT);
    if (path_moved(profile, file, other, kind) || path_moved(intent, file, other, kind))
        watch_generation(watch);
    g_autoptr(GFile) widget = g_file_get_child(watch->root, WIDGET_FILE);
    g_autoptr(GFile) plan = g_file_get_child(watch->root, PLAN_FILE);
    if (path_moved(widget, file, other, kind) || path_moved(plan, file, other, kind)) {
        JsonObject *event = json_object_new();
        json_object_set_string_member(event, "type", "publicationsChanged");
        watch->event(event, watch->data);
    }
}

static void rewatch_config(StorageWatch *watch);

static void config_changed(GFileMonitor *monitor G_GNUC_UNUSED, GFile *file, GFile *other,
                           GFileMonitorEvent kind, gpointer data)
{
    StorageWatch *watch = data;
    GFile *next = watch->config_next ? watch->config_next : watch->root;
    if (path_moved(next, file, other, kind) || path_moved(watch->config_anchor, file, other, kind))
        rewatch_config(watch);
}

static void rewatch_config(StorageWatch *watch)
{
    GFile *anchor;
    GFile *next;
    do {
        g_clear_object(&watch->config_monitor);
        g_clear_object(&watch->config_next);
        g_clear_object(&watch->config_anchor);
        anchor = g_object_ref(watch->config);
        next = NULL;
        while (g_file_query_file_type(anchor, G_FILE_QUERY_INFO_NONE, NULL) != G_FILE_TYPE_DIRECTORY) {
            g_clear_object(&next);
            next = anchor;
            anchor = g_file_get_parent(next);
        }
        watch->config_anchor = anchor;
        watch->config_next = next;
        watch->config_monitor = watch_directory(anchor, G_CALLBACK(config_changed), watch);
        // Close the gap between finding the existing ancestor and adding its watch.
    } while (next && g_file_query_file_type(next, G_FILE_QUERY_INFO_NONE, NULL) == G_FILE_TYPE_DIRECTORY);

    g_clear_object(&watch->root_monitor);
    watch->root_monitor = watch_directory(watch->root, G_CALLBACK(root_changed), watch);
    watch_generation(watch);
    rewatch_store(watch);
}

StorageWatch *storage_watch(HostEvent event, gpointer data)
{
    StorageWatch *watch = g_new0(StorageWatch, 1);
    watch->config = g_file_new_for_path(g_get_user_config_dir());
    watch->event = event;
    watch->data = data;
    watch->root = g_file_get_child(watch->config, ATLAS_SERVICE);
    watch->dir = g_file_get_child(watch->root, "store");
    watch->names = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    rewatch_config(watch);
    return watch;
}

void storage_unwatch(StorageWatch *watch)
{
    g_clear_object(&watch->config_monitor);
    g_clear_object(&watch->root_monitor);
    g_clear_object(&watch->dir_monitor);
    g_clear_object(&watch->config_anchor);
    g_clear_object(&watch->config_next);
    g_object_unref(watch->config);
    g_object_unref(watch->dir);
    g_object_unref(watch->root);
    g_hash_table_unref(watch->names);
    g_free(watch);
}

static void list_legacy_dir(int fd, const char *prefix, GPtrArray *names)
{
    DIR *dir = fdopendir(fd);
    if (!dir) {
        close(fd);
        return;
    }
    for (struct dirent *item; (item = readdir(dir));) {
        const char *name = item->d_name;
        if (*name == '.' || !g_utf8_validate(name, -1, NULL))
            continue;
        struct stat st;
        if (fstatat(dirfd(dir), name, &st, AT_SYMLINK_NOFOLLOW) < 0)
            continue;
        g_autofree char *path = g_strconcat(prefix, name, NULL);
        if (S_ISDIR(st.st_mode)) {
            int subdir = openat(dirfd(dir), name, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            if (subdir >= 0) {
                g_autofree char *subprefix = g_strconcat(path, "/", NULL);
                list_legacy_dir(subdir, subprefix, names);
            }
        } else if (S_ISREG(st.st_mode)) {
            g_ptr_array_add(names, g_steal_pointer(&path));
        }
    }
    closedir(dir);
}

static int open_legacy_file(int root, char **parts)
{
    int fd = root;
    for (guint i = 0; parts[i]; i++) {
        int flags = O_NOFOLLOW | O_CLOEXEC | (parts[i + 1] ? O_DIRECTORY : O_NONBLOCK);
        int next = openat(fd, parts[i], flags);
        int saved_errno = errno;
        close(fd);
        errno = saved_errno;
        if (next < 0)
            return -1;
        fd = next;
    }
    return fd;
}

static JsonNode *legacy_read(const char *root, const char *path, GError **error)
{
    g_auto(GStrv) parts = path ? g_strsplit(path, "/", -1) : NULL;
    if (!parts || !parts[0] || strchr(path, '\\')) {
        fail(error, DENIED, "Expected a relative legacy path");
        return NULL;
    }
    guint n = g_strv_length(parts);
    for (guint i = 0; i < n; i++) {
        if (!*parts[i] || parts[i][0] == '.') {
            fail(error, DENIED, "Invalid legacy path component");
            return NULL;
        }
    }
    /* The configured root may be a symlink; descendants remain relative to this fd. */
    int fd = open(root, O_DIRECTORY | O_CLOEXEC);
    if (fd >= 0)
        fd = open_legacy_file(fd, parts);
    if (fd < 0) {
        if (errno != ENOENT)
            fail(error, errno == ELOOP || errno == ENOTDIR ? DENIED : IO, g_strerror(errno));
        return NULL;
    }
    struct stat st;
    if (fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        fail(error, DENIED, "Legacy path is not a regular file");
        return NULL;
    }
    g_autoptr(GByteArray) contents = g_byte_array_new();
    guint8 chunk[16384];
    ssize_t count;
    while ((count = read(fd, chunk, sizeof chunk)) > 0)
        g_byte_array_append(contents, chunk, (guint)count);
    int saved_errno = errno;
    close(fd);
    if (count < 0) {
        fail(error, IO, g_strerror(saved_errno));
        return NULL;
    }
    g_autoptr(GBytes) bytes = g_byte_array_free_to_bytes(g_steal_pointer(&contents));
    if (!g_str_has_suffix(path, ".enc"))
        return json_bytes(bytes);

    g_autofree char *name = g_strndup(parts[n - 1], strlen(parts[n - 1]) - 4);
    g_autoptr(GBytes) clear = legacy_decrypt(name, bytes, error);
    return clear ? json_bytes(clear) : NULL;
}

static gboolean profile_load(const char *path, Profile *profile, GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(GKeyFile) file = g_key_file_new();
    if (!g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, &cause)) {
        if (g_error_matches(cause, G_FILE_ERROR, G_FILE_ERROR_NOENT))
            return TRUE;
        profile->generation = -1;
        fail(error, IO, cause->message);
        return FALSE;
    }
    profile->loaded = TRUE;
    profile->id = g_key_file_get_string(file, "Store", "key", NULL);
    profile->collection = g_key_file_get_string(file, "Store", "collection", NULL);
    profile->collection_created = g_key_file_get_uint64(file, "Store", "collection-created", NULL);
    profile->generation = g_key_file_get_int64(file, "Store", "generation", &cause);
    if (cause)
        profile->generation = -1;
    profile->quarantine = g_key_file_get_string(file, "Store", "quarantine", NULL);
    profile->prune = g_key_file_get_string(file, "Store", "prune", NULL);
    profile->prune_generation = g_key_file_get_int64(file, "Store", "prune-generation", NULL);
    profile->pending = g_key_file_get_boolean(file, "Store", "pending", NULL);
    profile->clear = g_key_file_get_boolean(file, "Store", "clear", NULL);
    g_autofree char *reason = g_key_file_get_string(file, "Store", "reason", NULL);
    if (g_strcmp0(reason, "key-missing") == 0)
        profile->reason = "key-missing";
    else if (g_strcmp0(reason, "corrupt") == 0)
        profile->reason = "corrupt";
    if (cause || profile->generation < 0 || profile->generation > MAX_GENERATION ||
        (profile->id && (!g_uuid_string_is_valid(profile->id) || !profile->collection ||
                        !g_variant_is_object_path(profile->collection))) ||
        (profile->pending && !profile->reason) ||
        (profile->quarantine && (!profile->reason || !g_uuid_string_is_valid(profile->quarantine))) ||
        (profile->prune && (strlen(profile->prune) != 64 || strspn(profile->prune, "0123456789abcdef") != 64 ||
                           profile->prune_generation < 0 || profile->prune_generation > MAX_GENERATION))) {
        fail(error, IO, "Invalid storage profile");
        return FALSE;
    }
    return TRUE;
}

static gboolean profile_save(const char *path, const Profile *profile, GError **error)
{
    g_autoptr(GKeyFile) file = g_key_file_new();
    g_key_file_set_int64(file, "Store", "generation", profile->generation);
    if (profile->id) {
        g_key_file_set_string(file, "Store", "key", profile->id);
        g_key_file_set_string(file, "Store", "collection", profile->collection);
        g_key_file_set_uint64(file, "Store", "collection-created", profile->collection_created);
    }
    if (profile->reason) {
        g_key_file_set_string(file, "Store", "reason", profile->reason);
        g_key_file_set_boolean(file, "Store", "pending", profile->pending);
    }
    if (profile->quarantine)
        g_key_file_set_string(file, "Store", "quarantine", profile->quarantine);
    if (profile->prune) {
        g_key_file_set_string(file, "Store", "prune", profile->prune);
        g_key_file_set_int64(file, "Store", "prune-generation", profile->prune_generation);
    }
    if (profile->clear)
        g_key_file_set_boolean(file, "Store", "clear", TRUE);
    gsize size;
    g_autofree char *data = g_key_file_to_data(file, &size, NULL);
    return write_bytes(path, data, size, error);
}

static gboolean sync_directory(const char *path, GError **error)
{
    int fd = open(path, O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) {
        fail(error, IO, g_strerror(errno));
        return FALSE;
    }
    gboolean synced = fsync(fd) == 0;
    if (!synced)
        fail(error, IO, g_strerror(errno));
    close(fd);
    return synced;
}

static void cleanup_checkpoint(const char *step G_GNUC_UNUSED)
{
#if APP_DEBUG
    if (g_strcmp0(g_getenv("SUPERJLU_TEST_STORAGE_CRASH"), step) == 0)
        raise(SIGKILL);
#endif
}

static char *generation_record(gint64 generation)
{
    g_autofree char *number = g_strdup_printf("%" G_GINT64_FORMAT, generation);
    g_autofree char *digest = g_compute_checksum_for_string(G_CHECKSUM_SHA256, number, -1);
    return g_strdup_printf("%s %s\n", number, digest);
}

static gint64 generation_high_water(const char *path, GError **error)
{
    g_autoptr(GBytes) bytes = read_file(path, error);
    if (!bytes)
        return -1;
    gsize length;
    const char *data = g_bytes_get_data(bytes, &length);
    g_autofree char *text = g_strndup(data, length);
    gint64 number = g_ascii_strtoll(text, NULL, 10);
    g_autofree char *record = generation_record(number);
    if (number < 0 || number > MAX_GENERATION || length != strlen(record) || memcmp(data, record, length)) {
        fail(error, IO, "Invalid storage generation high water mark");
        return -1;
    }
    return number;
}

static gboolean save_generation(const char *root, const char *path, gint64 generation, GError **error)
{
    g_autofree char *record = generation_record(generation);
    return write_bytes(path, record, strlen(record), error) && sync_directory(root, error);
}

static gint64 reserve_generation(const char *root, gint64 current, GError **error)
{
    g_autofree char *path = g_build_filename(root, HIGH_WATER, NULL);
    gint64 high = generation_high_water(path, error);
    if (*error)
        return -1;
    gint64 previous = MAX(high, current);
    if (previous < 0 || previous == MAX_GENERATION) {
        fail(error, IO, "Cannot allocate a new storage generation");
        return -1;
    }
    return save_generation(root, path, previous + 1, error) ? previous + 1 : -1;
}

static JsonNode *read_cache(const char *path)
{
    g_autoptr(GError) error = NULL;
    g_autoptr(GBytes) bytes = read_file(path, &error);
    JsonNode *node = NULL;
    if (bytes) {
        gsize size;
        const char *data = g_bytes_get_data(bytes, &size);
        node = parse_json(data, size, IO, &error);
    }
    if (error)
        g_warning("SuperJLU cache %s: %s", path, error->message);
    return node;
}

static gboolean remove_cache(const char *root, const char *name, GError **error)
{
    g_autofree char *path = g_build_filename(root, name, NULL);
    g_autoptr(GFile) file = g_file_new_for_path(path);
    g_autoptr(GError) cause = NULL;
    if (g_file_delete(file, NULL, &cause)) {
        cleanup_checkpoint(name);
        return TRUE;
    }
    if (g_error_matches(cause, G_IO_ERROR, G_IO_ERROR_NOT_FOUND))
        return TRUE;
    fail(error, IO, cause->message);
    return FALSE;
}

static gboolean write_cache(const char *root, const char *name, JsonNode *node, GError **error)
{
    g_autofree char *path = g_build_filename(root, name, NULL);
    g_autofree char *data = json_to_string(node, FALSE);
    return write_bytes(path, data, strlen(data), error);
}

static gboolean withdraw_notifications(const char *root, gboolean portal, GHashTable *withdraw, GError **error)
{
    const char *name = portal ? PORTAL_IDS : GTK_IDS;
    g_autofree char *path = g_build_filename(root, name, NULL);
    g_autoptr(JsonNode) ledger = read_cache(path);
    JsonObject *state = node_object(ledger);
    const char *app_id = node_string(member(state, "appId"));
    JsonArray *ids = node_array(member(state, "ids"));
    if (!portal && g_strcmp0(app_id, APP_ID)
#if APP_DEBUG
        && g_strcmp0(app_id, APP_ID ".Test")
#endif
        )
        ids = NULL;
    gboolean changed = FALSE;
    for (guint i = 0; ids && i < json_array_get_length(ids);) {
        const char *id = node_string(arg(ids, i));
        if (!id || (withdraw && !g_hash_table_contains(withdraw, id))) {
            i++;
            continue;
        }
        g_autoptr(GError) cause = NULL;
        g_autoptr(GDBusConnection) bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &cause);
        g_autoptr(GVariant) removed = bus ? g_dbus_connection_call_sync(bus,
                portal ? PORTAL : GTK_NOTIFICATIONS, portal ? PORTAL_PATH : GTK_NOTIFICATIONS_PATH,
                portal ? PORTAL_NOTIFICATION : GTK_NOTIFICATIONS, "RemoveNotification",
                portal ? g_variant_new("(s)", id) : g_variant_new("(ss)", app_id, id),
                G_VARIANT_TYPE_UNIT, G_DBUS_CALL_FLAGS_NONE, 3000, NULL, &cause) : NULL;
        if (!removed && !g_error_matches(cause, G_DBUS_ERROR, G_DBUS_ERROR_SERVICE_UNKNOWN) &&
            !g_error_matches(cause, G_DBUS_ERROR, G_DBUS_ERROR_NAME_HAS_NO_OWNER)) {
            fail(error, IO, cause->message);
            return FALSE;
        }
        cleanup_checkpoint("notification-withdrawn");
        json_array_remove_element(ids, i);
        changed = TRUE;
    }
    if (withdraw && !changed)
        return TRUE;
    if (withdraw && json_array_get_length(ids))
        return write_cache(root, name, ledger, error);
    return remove_cache(root, name, error);
}

static gboolean withdraw_fdo(const char *root, GHashTable *withdraw, GError **error)
{
    g_autofree char *path = g_build_filename(root, FDO_IDS, NULL);
    g_autoptr(JsonNode) ledger = read_cache(path);
    if (!ledger)
        return TRUE;
    JsonObject *state = node_object(ledger);
    JsonObject *ids = node_object(member(state, "ids"));
    g_autoptr(GList) keys = ids ? json_object_get_members(ids) : NULL;
    g_autoptr(GDBusConnection) bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    const char *owner = node_string(member(state, "owner"));
    // Daemon IDs belong to this particular session bus and server instance.
    if (bus && owner && !g_strcmp0(g_dbus_connection_get_guid(bus), node_string(member(state, "bus")))) {
        gboolean changed = FALSE;
        for (GList *entry = keys; entry; entry = entry->next) {
            const char *id = entry->data;
            if (withdraw && !g_hash_table_contains(withdraw, id))
                continue;
            JsonObject *receipt = node_object(member(ids, id));
            guint number = (guint)node_int(member(receipt, "number"));
            // The server may already have closed this notification.
            g_autoptr(GVariant) result = g_dbus_connection_call_sync(bus, owner,
                FDO_NOTIFICATIONS_PATH, FDO_NOTIFICATIONS, "CloseNotification", g_variant_new("(u)", number),
                G_VARIANT_TYPE_UNIT, G_DBUS_CALL_FLAGS_NONE, 3000, NULL, NULL);
            json_object_remove_member(ids, id);
            changed = TRUE;
        }
        if (withdraw && !changed)
            return TRUE;
        if (withdraw && json_object_get_size(ids))
            return write_cache(root, FDO_IDS, ledger, error);
    }
    return remove_cache(root, FDO_IDS, error);
}

static gboolean withdraw_delivered(const char *root, GHashTable *withdraw, GError **error)
{
    return withdraw_notifications(root, TRUE, withdraw, error) &&
        withdraw_notifications(root, FALSE, withdraw, error) && withdraw_fdo(root, withdraw, error);
}

static gboolean cleanup_publications(const char *root, gboolean strict, GError **error)
{
    g_autoptr(GError) cause = NULL;
    // Automatic isolation can still open an empty archive if maintenance is temporarily blocked.
    gboolean removed = remove_cache(root, WIDGET_FILE, &cause) && remove_cache(root, PLAN_FILE, &cause) &&
        withdraw_delivered(root, NULL, &cause);
    if (removed)
        return TRUE;
    if (strict) {
        g_propagate_error(error, g_steal_pointer(&cause));
        return FALSE;
    }
    g_warning("SuperJLU publication maintenance will retry: %s", cause->message);
    return TRUE;
}

static gboolean finish_reset(const char *root, const char *dir, const char *profile_path,
                             Profile *profile, GError **error)
{
    g_autofree char *archive = g_strdup_printf("%s/store-reset-%s-%s", root, profile->reason, profile->quarantine);
    if (!g_file_test(archive, G_FILE_TEST_IS_DIR) && g_rename(dir, archive) < 0) {
        fail(error, IO, g_strerror(errno));
        return FALSE;
    }
    cleanup_checkpoint("quarantine-moved");
    if (!cleanup_publications(root, FALSE, error) || !sync_directory(root, error))
        return FALSE;
    g_clear_pointer(&profile->quarantine, g_free);
    return profile_save(profile_path, profile, error);
}

static gboolean recover_store(const char *root, const char *dir, const char *profile_path,
                              Profile *profile, const char *reason, GError **error)
{
    gint64 generation = reserve_generation(root, profile->generation, error);
    if (generation < 0)
        return FALSE;
    g_clear_pointer(&profile->id, g_free);
    g_clear_pointer(&profile->collection, g_free);
    profile->generation = generation;
    profile->reason = reason;
    profile->pending = TRUE;
    profile->quarantine = g_uuid_string_random();
    // Commit the intent before moving ciphertext. The next exclusive reader can finish either step.
    if (!profile_save(profile_path, profile, error) || !sync_directory(root, error))
        return FALSE;
    cleanup_checkpoint("quarantine-intent");
    return finish_reset(root, dir, profile_path, profile, error);
}

static gboolean store_read(const char *op)
{
    return g_str_equal(op, "store.get") || g_str_equal(op, "store.getVersioned") || g_str_equal(op, "store.list");
}

static gboolean forgets_account(JsonNode *previous, JsonNode *next)
{
    JsonArray *before = node_array(member(node_object(previous), "forgotten"));
    JsonArray *after = node_array(member(node_object(next), "forgotten"));
    for (guint i = 0; after && i < json_array_get_length(after); i++) {
        const char *name = node_string(arg(after, i));
        gboolean found = FALSE;
        for (guint j = 0; before && j < json_array_get_length(before); j++)
            found |= g_strcmp0(name, node_string(arg(before, j))) == 0;
        if (name && !found)
            return TRUE;
    }
    return FALSE;
}

static gboolean remove_tree(GFile *file, GFileType type, const char *step, GError **error)
{
    g_autoptr(GError) cause = NULL;
    if (type == G_FILE_TYPE_DIRECTORY) {
        g_autoptr(GFileEnumerator) children = g_file_enumerate_children(file,
            G_FILE_ATTRIBUTE_STANDARD_NAME "," G_FILE_ATTRIBUTE_STANDARD_TYPE,
            G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL, &cause);
        if (!children)
            goto failed;
        GFileInfo *info;
        GFile *child;
        while (g_file_enumerator_iterate(children, &info, &child, NULL, &cause) && info) {
            if (!remove_tree(child, g_file_info_get_file_type(info), step, error))
                return FALSE;
        }
        if (cause)
            goto failed;
    }
    if (g_file_delete(file, NULL, &cause)) {
        if (step)
            cleanup_checkpoint(step);
        return TRUE;
    }
failed:
    if (g_error_matches(cause, G_IO_ERROR, G_IO_ERROR_NOT_FOUND))
        return TRUE;
    fail(error, IO, cause->message);
    return FALSE;
}

static gboolean prune_archives(const char *root, gboolean forget, GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(GDir) dir = g_dir_open(root, 0, &cause);
    if (!dir) {
        fail(error, IO, cause->message);
        return FALSE;
    }
    const char *entry;
    while (dir && (entry = g_dir_read_name(dir))) {
        const char *id = NULL;
        if (g_str_has_prefix(entry, "store-reset-corrupt-"))
            id = entry + strlen("store-reset-corrupt-");
        else if (g_str_has_prefix(entry, "store-reset-key-missing-"))
            id = entry + strlen("store-reset-key-missing-");
        if (!id || !g_uuid_string_is_valid(id))
            continue;
        g_autofree char *path = g_build_filename(root, entry, NULL);
        struct stat st;
        if (g_lstat(path, &st) < 0) {
            if (errno == ENOENT)
                continue;
            fail(error, IO, g_strerror(errno));
            return FALSE;
        }
        if (S_ISDIR(st.st_mode) && (forget || st.st_ctime <= time(NULL) - 30 * 86400)) {
            g_autoptr(GFile) archive = g_file_new_for_path(path);
            if (!remove_tree(archive, G_FILE_TYPE_DIRECTORY, forget ? "archive-entry" : NULL, error))
                return FALSE;
        }
    }
    return TRUE;
}

static void maintain_archives(const char *root)
{
    g_autoptr(GError) error = NULL;
    if (!prune_archives(root, FALSE, &error))
        g_warning("SuperJLU archive maintenance will retry: %s", error->message);
}

static void maintain_temporary_files(const char *root, const char *dir)
{
    const char *const artifacts[] = {".store-profile", HIGH_WATER, CLEAR_INTENT, WIDGET_FILE,
        PLAN_FILE, PORTAL_IDS, GTK_IDS, FDO_IDS, NULL};
    const char *const directories[] = {root, dir};
    for (guint i = 0; i < G_N_ELEMENTS(directories); i++) {
        g_autoptr(GError) error = NULL;
        g_autoptr(GDir) entries = g_dir_open(directories[i], 0, &error);
        if (!entries) {
            if (!g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_NOENT))
                g_warning("SuperJLU temporary file maintenance will retry: %s", error->message);
            continue;
        }
        const char *entry;
        while ((entry = g_dir_read_name(entries))) {
            const char *suffix = strrchr(entry, '.');
            if (!suffix || strlen(suffix + 1) != 6 ||
                strspn(suffix + 1, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != 6)
                continue;
            g_autofree char *base = g_strndup(entry, suffix - entry);
            if (i == 0 ? g_strv_contains(artifacts, base) : g_str_has_suffix(base, ".enc")) {
                g_autofree char *path = g_build_filename(directories[i], entry, NULL);
                if (g_unlink(path) < 0 && errno != ENOENT)
                    g_warning("SuperJLU temporary file maintenance will retry: %s", g_strerror(errno));
            }
        }
    }
}

static gboolean finish_prune(const char *root, const char *dir, const char *profile_path,
                             Profile *profile, GError **error)
{
    g_autofree char *path = record_path(dir, "core_state");
    g_autoptr(GBytes) sealed = read_file(path, error);
    if (*error)
        return FALSE;
    g_autofree char *digest = sealed ? g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, sealed) : NULL;
    // If the write stopped before the record's rename, this forget was never committed.
    if (g_strcmp0(digest, profile->prune) == 0) {
        if (profile->prune_generation > profile->generation) {
            profile->generation = profile->prune_generation;
            if (!profile_save(profile_path, profile, error) || !sync_directory(root, error))
                return FALSE;
        }
        if (!cleanup_publications(root, TRUE, error) || !prune_archives(root, TRUE, error) ||
            !sync_directory(root, error))
            return FALSE;
    }
    g_clear_pointer(&profile->prune, g_free);
    return profile_save(profile_path, profile, error);
}

static gboolean finish_clear(const char *root, const char *dir, const char *profile_path,
                             const char *intent, Profile *profile, GError **error)
{
    if (intent && profile->quarantine) {
        // Keep the damaged binding out of the active path before removing the archive.
        g_autofree char *archive = g_strdup_printf("%s/store-reset-corrupt-%s", root, profile->quarantine);
        g_autofree char *backup = g_build_filename(archive, ".store-profile", NULL);
        if (g_mkdir_with_parents(archive, 0700) < 0 ||
            (!g_file_test(backup, G_FILE_TEST_EXISTS) && g_rename(profile_path, backup) < 0 && errno != ENOENT)) {
            fail(error, IO, g_strerror(errno));
            return FALSE;
        }
        if (!sync_directory(archive, error) || !sync_directory(root, error))
            return FALSE;
        cleanup_checkpoint("clear-metadata");
    }
    g_autoptr(GFile) active = g_file_new_for_path(dir);
    GFileType type = g_file_query_file_type(active, G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL);
    if (!remove_tree(active, type, "active-entry", error) ||
        !cleanup_publications(root, TRUE, error) ||
        !prune_archives(root, TRUE, error) || !sync_directory(root, error))
        return FALSE;
    profile->clear = FALSE;
    profile->reason = NULL;
    g_clear_pointer(&profile->quarantine, g_free);
    if (!profile_save(profile_path, profile, error))
        return FALSE;
    if (intent && g_unlink(intent) < 0) {
        fail(error, IO, g_strerror(errno));
        return FALSE;
    }
    return sync_directory(root, error);
}

static gboolean clear_store(const char *root, const char *dir, const char *profile_path,
                            const char *intent, Profile *profile, gboolean valid, GError **error)
{
    if (valid && profile->clear)
        return finish_clear(root, dir, profile_path, NULL, profile, error);

    // A usable generation from a pre-upgrade profile can seed the independent counter.
    gint64 current = profile->generation;
    if (!valid && (current < 0 || current > MAX_GENERATION))
        current = -1;
    gint64 generation = reserve_generation(root, current, error);
    if (generation < 0)
        return FALSE;
    profile_clear(profile);
    *profile = (Profile){.generation = generation, .clear = TRUE};
    if (!valid) {
        profile->reason = "corrupt";
        profile->quarantine = g_uuid_string_random();
    }
    if (!profile_save(intent, profile, error) || !sync_directory(root, error))
        return FALSE;
    cleanup_checkpoint("clear-intent");
    return finish_clear(root, dir, profile_path, intent, profile, error);
}

static JsonNode *store_access(const char *root, const char *dir, const char *profile_path, Profile *profile,
                              const char *op, JsonArray *args, gboolean *checked,
                              const char **recover, GError **error)
{
    const char *name = node_string(arg(args, 0));
    gboolean list = g_str_equal(op, "store.list");
    gboolean versioned = g_str_equal(op, "store.getVersioned");
    gboolean cas = g_str_equal(op, "store.compareAndSet");
    gboolean deleted = g_str_equal(op, "store.delete");
    gboolean write = !store_read(op);
    JsonNode *next = deleted ? NULL : arg(args, cas ? 2 : 1);
    JsonNode *expect = arg(args, 1);
    gint64 expected = node_int(expect);
    if ((!list && !valid_name(name)) || (write && !deleted && !next) ||
        (cas && (!expect || json_node_get_value_type(expect) != G_TYPE_INT64 ||
                 expected < 0 || expected > MAX_REV))) {
        fail(error, DENIED, "Invalid store arguments");
        return NULL;
    }

    gint64 epoch = profile->generation * REV_STRIDE;
    if (cas && expected / REV_STRIDE != profile->generation)
        return NULL;
    g_autoptr(GPtrArray) names = (!*checked || list || !profile->id) ? record_names(dir, error) : NULL;
    if (*error)
        return NULL;
    g_autofree char *path = list ? NULL : record_path(dir, name);
    gboolean exists = path && g_file_test(path, G_FILE_TEST_EXISTS);
    gboolean have_records = exists || (names && names->len);
    guint8 key[KEY_SIZE] = {0};
    g_autoptr(JsonNode) value = NULL;
    g_autoptr(GPtrArray) live = list ? g_ptr_array_new_with_free_func(g_free) : NULL;
    gint64 rev = 0;
    JsonNode *result = NULL;

    if (have_records || (write && profile->id)) {
        KeyStatus status = key_lookup(ATLAS_SERVICE, profile, dir, profile->id ? NULL : names, key);
        if (status != KEY_FOUND) {
            if (status == KEY_ABSENT && have_records)
                *recover = "key-missing";
            fail(error, CRYPTO, KEY_RECOVERY);
            goto done;
        }
    }
    if (names) {
        for (guint i = 0; i < names->len; i++) {
            const char *entry = names->pdata[i];
            g_autoptr(JsonNode) item = NULL;
            gint64 entry_rev;
            if (!load_record(dir, entry, key, &entry_rev, &item, recover, error))
                goto done;
            if (list && item)
                g_ptr_array_add(live, g_strdup(entry));
            if (!list && g_str_equal(entry, name)) {
                value = g_steal_pointer(&item);
                rev = entry_rev;
            }
        }
    } else if (exists && !load_record(dir, name, key, &rev, &value, recover, error)) {
        goto done;
    }
    *checked = TRUE;
    if (list) {
        result = sorted_names(live);
    } else if (versioned) {
        JsonObject *record = json_object_new();
        json_object_set_int_member(record, "rev", epoch + rev);
        json_object_set_member(record, "value", value ? g_steal_pointer(&value) : json_node_new(JSON_NODE_NULL));
        result = json_object_node(record);
    } else if (!write) {
        result = g_steal_pointer(&value);
    } else if (!cas || expected == epoch + rev) {
        if (rev == REV_STRIDE - 1) {
            fail(error, IO, "Store revision sequence exhausted");
            goto done;
        }
        if (!profile->id && (!key_create(profile, key, dir, have_records ? names : NULL, error) ||
                            !profile_save(profile_path, profile, error) || !sync_directory(root, error)))
            goto done;
        g_autofree char *water = g_build_filename(root, HIGH_WATER, NULL);
        if (!g_file_test(water, G_FILE_TEST_EXISTS) &&
            !save_generation(root, water, profile->generation, error))
            goto done;
        if (g_mkdir_with_parents(dir, 0700) < 0) {
            fail(error, IO, g_strerror(errno));
            goto done;
        }
        g_autoptr(GBytes) sealed = seal_record(name, key, rev + 1, next, error);
        if (!sealed)
            goto done;
        gboolean core = g_str_equal(name, "core_state");
        gboolean forget = core && (!next || JSON_NODE_HOLDS_NULL(next) || forgets_account(value, next));
        if (forget) {
            profile->prune_generation = reserve_generation(root, profile->generation, error);
            if (profile->prune_generation < 0)
                goto done;
            profile->prune = g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, sealed);
            if (!profile_save(profile_path, profile, error) || !sync_directory(root, error))
                goto done;
        } else if (core) {
            maintain_archives(root);
        }
        if (forget)
            cleanup_checkpoint("forget-intent");
        gsize size;
        const char *bytes = g_bytes_get_data(sealed, &size);
        if (!write_bytes(path, bytes, size, error))
            goto done;
        if (forget)
            cleanup_checkpoint("forget-committed");
        if (profile->prune && !finish_prune(root, dir, profile_path, profile, error))
            goto done;
        if (core) {
            JsonObject *before = node_object(member(node_object(value), "storageReset"));
            JsonObject *after = node_object(next);
            if (profile->pending && node_bool(member(after, "legacyMigrationBlocked")) &&
                g_strcmp0(node_string(member(before, "reason")), profile->reason) == 0 &&
                !member(after, "storageReset")) {
                profile->pending = FALSE;
                if (!profile_save(profile_path, profile, error))
                    goto done;
            }
        }
        if (cas)
            result = json_node_init_int(json_node_alloc(), profile->generation * REV_STRIDE + rev + 1);
    }
done:
    gnutls_memset(key, 0, sizeof key);
    return result;
}

static int open_write_lock(const char *root, const char *path, GError **error)
{
    if (g_mkdir_with_parents(root, 0700) < 0) {
        fail(error, IO, g_strerror(errno));
        return -1;
    }
    int fd = open(path, O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_RDWR, 0600);
    if (fd < 0 || flock(fd, LOCK_EX) < 0) {
        fail(error, IO, g_strerror(errno));
        if (fd >= 0)
            close(fd);
        return -1;
    }
    return fd;
}

gboolean notification_time(JsonObject *spec, GTimeZone *zone, gint64 *when)
{
    const char *id = node_string(member(spec, "id"));
    const char *at = node_string(member(spec, "at"));
    g_autoptr(GDateTime) time = at ? g_date_time_new_from_iso8601(at, zone) : NULL;
    if (!id || !*id || !time)
        return FALSE;
    *when = g_date_time_to_unix_usec(time);
    return TRUE;
}

gboolean notification_expired(JsonObject *spec, GTimeZone *zone, gint64 now)
{
    const char *expires_at = node_string(member(spec, "expiresAt"));
    g_autoptr(GDateTime) expiry = expires_at ? g_date_time_new_from_iso8601(expires_at, zone) : NULL;
    return expiry && g_date_time_to_unix_usec(expiry) <= now;
}

static JsonNode *replace_schedule(const DesktopStorage *storage, JsonObject *saved, JsonArray *specs, GError **error)
{
    g_autoptr(JsonNode) previous = storage_publication_read(storage, FALSE);
    JsonObject *state = node_object(previous);
    JsonObject *delivered = node_object(member(state, "delivered"));
    JsonArray *pending = node_array(member(state, "content"));
    g_autoptr(GHashTable) pending_ids = g_hash_table_new(g_str_hash, g_str_equal);
    // Old cache versions had no record of whether an overdue entry had been sent.
    for (guint i = 0; delivered && pending && i < json_array_get_length(pending); i++) {
        const char *id = node_string(member(node_object(arg(pending, i)), "id"));
        if (id)
            g_hash_table_add(pending_ids, (gpointer)id);
    }

    JsonArray *next = json_array_new();
    JsonObject *retained = json_object_new();
    json_object_set_array_member(saved, "content", next);
    json_object_set_object_member(saved, "delivered", retained);
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    gint64 now = g_get_real_time(), last = G_MININT64;
    const char *covered = NULL;
    for (guint i = 0; i < json_array_get_length(specs); i++) {
        JsonObject *spec = node_object(arg(specs, i));
        gint64 when;
        if (!notification_time(spec, zone, &when)) {
            fail(error, DENIED, "A notification requires an id and ISO timestamp");
            return NULL;
        }
        if (notification_expired(spec, zone, now))
            continue;
        const char *id = node_string(member(spec, "id"));
        if (delivered && json_object_has_member(delivered, id))
            json_object_set_boolean_member(retained, id, TRUE);
        if (when <= now && !g_hash_table_contains(pending_ids, id))
            continue;
        json_array_add_element(next, json_node_copy(arg(specs, i)));
        if (when > last) {
            last = when;
            covered = node_string(member(spec, "at"));
        }
    }
    g_autoptr(GHashTable) withdraw = g_hash_table_new(g_str_hash, g_str_equal);
    g_autoptr(GList) ids = delivered ? json_object_get_members(delivered) : NULL;
    for (GList *entry = ids; entry; entry = entry->next)
        if (!json_object_has_member(retained, entry->data))
            g_hash_table_add(withdraw, entry->data);
    if (g_hash_table_size(withdraw) && !withdraw_delivered(storage->root, withdraw, error))
        return NULL;

    JsonObject *coverage = json_object_new();
    json_object_set_int_member(coverage, "scheduled", json_array_get_length(next));
    json_object_set_int_member(coverage, "remaining", 0);
    json_object_set_member(coverage, "coveredThrough", covered ? json_string(covered) : json_node_new(JSON_NODE_NULL));
    return json_object_node(coverage);
}

static JsonNode *save_publication(const char *root, const char *dir, const char *profile_path,
                                  Profile *profile, gboolean widget, JsonArray *args, GError **error)
{
    JsonNode *content = arg(args, 0), *basis = arg(args, 1);
    g_autoptr(JsonNode) result = NULL;
    if (widget) {
        if (node_int(member(node_object(content), "v")) != 2) {
            fail(error, DENIED, "Only widget snapshot version 2 is supported");
            return NULL;
        }
    } else if (!node_array(content)) {
        fail(error, DENIED, "Expected an array of notifications");
        return NULL;
    }
    if (basis && !JSON_NODE_HOLDS_NULL(basis)) {
        gint64 expected = node_int(basis);
        if (json_node_get_value_type(basis) != G_TYPE_INT64 || expected < 0 || expected > MAX_REV) {
            fail(error, DENIED, "Invalid publication revision");
            return NULL;
        }
        if (expected / REV_STRIDE != profile->generation) {
            fail(error, CONFLICT, "Publication is based on an older store revision");
            return NULL;
        }
        g_autoptr(JsonArray) name = json_array_new();
        json_array_add_string_element(name, "core_state");
        const char *recover = NULL;
        gboolean checked = TRUE;
        g_autoptr(JsonNode) state = store_access(root, dir, profile_path, profile,
            "store.getVersioned", name, &checked, &recover, error);
        if (*error)
            return NULL;
        if (expected != node_int(member(node_object(state), "rev"))) {
            fail(error, CONFLICT, "Publication is based on an older store revision");
            return NULL;
        }
    }
    JsonObject *saved = json_object_new();
    json_object_set_int_member(saved, "generation", profile->generation);
    if (basis && !JSON_NODE_HOLDS_NULL(basis))
        json_object_set_member(saved, "basis", json_node_copy(basis));
    g_autofree char *token = g_uuid_string_random();
    json_object_set_string_member(saved, "token", token);
    g_autoptr(JsonNode) node = json_object_node(saved);
    if (widget) {
        json_object_set_member(saved, "content", json_node_copy(content));
    } else {
        DesktopStorage storage = {.root = (char *)root, .generation = profile->generation};
        result = replace_schedule(&storage, saved, node_array(content), error);
        if (!result)
            return NULL;
    }
    if (!write_cache(root, widget ? WIDGET_FILE : PLAN_FILE, node, error))
        return NULL;
    return g_steal_pointer(&result);
}

gboolean storage_desktop_open(DesktopStorage *storage, GError **error)
{
    storage->root = g_build_filename(g_get_user_config_dir(), ATLAS_SERVICE, NULL);
    g_autofree char *lock = g_build_filename(storage->root, ".store-lock", NULL);
    storage->lock = open_write_lock(storage->root, lock, error);
    if (storage->lock < 0)
        return FALSE;
    g_autofree char *path = g_build_filename(storage->root, ".store-profile", NULL);
    g_autofree char *intent = g_build_filename(storage->root, CLEAR_INTENT, NULL);
    g_auto(Profile) profile = {0};
    if (!profile_load(path, &profile, error) || profile.clear || profile.prune || profile.quarantine ||
        g_file_test(intent, G_FILE_TEST_EXISTS))
        return FALSE;
    storage->generation = profile.generation;
    return TRUE;
}

void storage_desktop_close(DesktopStorage *storage)
{
    if (storage->lock >= 0)
        close(storage->lock);
    g_free(storage->root);
}

JsonNode *storage_publication_read(const DesktopStorage *storage, gboolean widget)
{
    g_autofree char *path = g_build_filename(storage->root, widget ? WIDGET_FILE : PLAN_FILE, NULL);
    g_autoptr(JsonNode) node = read_cache(path);
    JsonObject *saved = node_object(node);
    JsonNode *generation = member(saved, "generation");
    if (!generation || json_node_get_value_type(generation) != G_TYPE_INT64 ||
        node_int(generation) != storage->generation || !node_string(member(saved, "token")))
        return NULL;
    if (widget ? node_int(member(node_object(member(saved, "content")), "v")) != 2 :
                 !node_array(member(saved, "content")))
        return NULL;
    return g_steal_pointer(&node);
}

gboolean storage_plan_write(const DesktopStorage *storage, JsonNode *plan, GError **error)
{
    return write_cache(storage->root, PLAN_FILE, plan, error);
}

gboolean storage_record_notification(const DesktopStorage *storage, const char *app_id,
                                     const char *id, GError **error)
{
    gboolean portal = app_id == NULL;
    g_autofree char *path = g_build_filename(storage->root, portal ? PORTAL_IDS : GTK_IDS, NULL);
    g_autoptr(JsonNode) ledger = read_cache(path);
    JsonObject *state = node_object(ledger);
    if (state && (node_int(member(state, "generation")) != storage->generation ||
                  g_strcmp0(node_string(member(state, "appId")), app_id))) {
        if (!withdraw_notifications(storage->root, portal, NULL, error))
            return FALSE;
        g_clear_pointer(&ledger, json_node_unref);
        state = NULL;
    }
    if (!state) {
        state = json_object_new();
        json_object_set_int_member(state, "generation", storage->generation);
        if (app_id)
            json_object_set_string_member(state, "appId", app_id);
        json_object_set_array_member(state, "ids", json_array_new());
        ledger = json_object_node(state);
    }
    JsonArray *ids = node_array(member(state, "ids"));
    if (!ids) {
        fail(error, IO, "Invalid notification ID journal");
        return FALSE;
    }
    for (guint i = 0; i < json_array_get_length(ids); i++)
        if (g_strcmp0(node_string(arg(ids, i)), id) == 0)
            return TRUE;
    json_array_add_string_element(ids, id);
    return write_cache(storage->root, portal ? PORTAL_IDS : GTK_IDS, ledger, error);
}

JsonNode *storage_fdo_journal(const DesktopStorage *storage, GDBusConnection *bus, const char *owner)
{
    g_autofree char *path = g_build_filename(storage->root, FDO_IDS, NULL);
    g_autoptr(JsonNode) ledger = read_cache(path);
    JsonObject *state = node_object(ledger);
    const char *guid = g_dbus_connection_get_guid(bus);
    if (state && node_int(member(state, "generation")) == storage->generation &&
        !g_strcmp0(node_string(member(state, "bus")), guid) &&
        !g_strcmp0(node_string(member(state, "owner")), owner))
        return g_steal_pointer(&ledger);
    state = json_object_new();
    json_object_set_int_member(state, "generation", storage->generation);
    json_object_set_string_member(state, "bus", guid);
    json_object_set_string_member(state, "owner", owner);
    json_object_set_object_member(state, "ids", json_object_new());
    return json_object_node(state);
}

gboolean storage_save_fdo_journal(const DesktopStorage *storage, JsonNode *journal, GError **error)
{
    return write_cache(storage->root, FDO_IDS, journal, error);
}

gboolean storage_withdraw_notifications(const DesktopStorage *storage, GError **error)
{
    return withdraw_delivered(storage->root, NULL, error);
}

void storage_reconcile_notifications(const DesktopStorage *storage)
{
    const char *journals[] = {PORTAL_IDS, GTK_IDS, FDO_IDS};
    for (guint i = 0; i < G_N_ELEMENTS(journals); i++) {
        g_autofree char *path = g_build_filename(storage->root, journals[i], NULL);
        g_autoptr(JsonNode) ledger = read_cache(path);
        JsonObject *state = node_object(ledger);
        if (state && node_int(member(state, "generation")) != storage->generation) {
            g_autoptr(GError) error = NULL;
            gboolean removed = i == 2 ? withdraw_fdo(storage->root, NULL, &error) :
                withdraw_notifications(storage->root, i == 0, NULL, &error);
            if (!removed)
                g_warning("SuperJLU notification maintenance will retry: %s", error->message);
        }
    }
}

static JsonNode *store_run(const char *root, const char *op, JsonArray *args, gboolean *checked,
                           StorageReset *reset, GError **error)
{
    g_autofree char *dir = g_build_filename(root, "store", NULL);
    g_autofree char *profile_path = g_build_filename(root, ".store-profile", NULL);
    g_autofree char *lock = g_build_filename(root, ".store-lock", NULL);
    g_autofree char *intent = g_build_filename(root, CLEAR_INTENT, NULL);
    g_autofree char *water = g_build_filename(root, HIGH_WATER, NULL);
    gboolean ready = g_str_equal(op, "store.ready");
    gboolean clear = g_str_equal(op, "store.clearAll");
    gboolean widget = g_str_equal(op, "widget.publish");
    gboolean publication = widget || g_str_equal(op, "notify.schedule");
    gboolean read = store_read(op);
    gboolean exclusive = !read;
    g_autoptr(JsonNode) result = NULL;
    for (;;) {
        g_auto(Profile) profile = {0};
        int fd = exclusive && !ready ? open_write_lock(root, lock, error) :
            open(lock, O_CLOEXEC | O_NOFOLLOW | (ready ? O_RDWR : O_RDONLY));
        if ((!exclusive || ready) && fd >= 0 && flock(fd, exclusive ? LOCK_EX : LOCK_SH) < 0) {
            fail(error, IO, g_strerror(errno));
            close(fd);
            return NULL;
        }
        if (*error)
            return NULL;
        if (fd < 0 && errno != ENOENT) {
            fail(error, IO, g_strerror(errno));
            return NULL;
        }
        if (ready && fd < 0)
            return NULL;
        const char *recover = NULL;
        gboolean resume_cleanup = FALSE;
        gboolean was_checked = *checked;
        gboolean has_intent = g_file_test(intent, G_FILE_TEST_EXISTS);
        gboolean valid = profile_load(has_intent ? intent : profile_path, &profile, error);
        if (clear && !has_intent) {
            g_clear_error(error);
            if (clear_store(root, dir, profile_path, intent, &profile, valid, error))
                *checked = FALSE;
        } else if (valid) {
            g_autoptr(GError) water_error = NULL;
            gint64 high = profile.generation > 0 || !profile.loaded ?
                generation_high_water(water, &water_error) : 0;
            if (!profile.loaded && high > 0) {
                fail(error, IO, "Storage profile is missing");
            } else if (profile.clear && !exclusive) {
                if (reset)
                    resume_cleanup = TRUE;
                else
                    fail(error, IO, "Storage clear is pending");
            } else if (!water_error && profile.generation > 0 && high < profile.generation) {
                // Adopt older profiles before exposing their generation to new callers.
                if (!exclusive)
                    resume_cleanup = TRUE;
                else if (save_generation(root, water, profile.generation, error)) {
                    close(fd);
                    continue;
                }
            } else if (profile.quarantine && !exclusive) {
                recover = profile.reason;
                fail(error, CRYPTO, "Storage quarantine is pending");
            } else if (profile.prune && !exclusive && reset) {
                resume_cleanup = TRUE;
            } else if ((!profile.clear || finish_clear(root, dir, profile_path, has_intent ? intent : NULL, &profile, error)) &&
                       (!profile.quarantine || finish_reset(root, dir, profile_path, &profile, error)) &&
                       (!profile.prune || !exclusive || finish_prune(root, dir, profile_path, &profile, error))) {
                if (clear) {
                    *checked = FALSE;
                } else if (ready) {
                    maintain_archives(root);
                    maintain_temporary_files(root, dir);
                    if (profile.pending && profile.generation == node_int(arg(args, 0))) {
                        profile.pending = FALSE;
                        profile_save(profile_path, &profile, error);
                    }
                } else if (publication) {
                    result = save_publication(root, dir, profile_path, &profile, widget, args, error);
                } else {
                    result = store_access(root, dir, profile_path, &profile, op, args, checked, &recover, error);
                    if (recover && exclusive && reset) {
                        g_clear_error(error);
                        if (recover_store(root, dir, profile_path, &profile, recover, error)) {
                            *checked = FALSE;
                            result = store_access(root, dir, profile_path, &profile, op, args,
                                checked, &recover, error);
                        }
                    }
                }
            }
        }
        if (fd >= 0)
            close(fd);
        // Writers create the lock before publishing data. If it first appeared during
        // a lock-free read, discard this snapshot and read it again under LOCK_SH.
        if (!exclusive && fd < 0 && g_file_test(lock, G_FILE_TEST_EXISTS)) {
            *checked = was_checked;
            g_clear_pointer(&result, json_node_unref);
            g_clear_error(error);
            continue;
        }
        if (resume_cleanup || (!exclusive && recover && reset)) {
            *checked = was_checked;
            g_clear_error(error);
            exclusive = TRUE;
            continue;
        }
        if (reset && (read || clear) && !*error)
            *reset = (StorageReset){profile.generation, profile.reason, profile.pending};
        return g_steal_pointer(&result);
    }
}

JsonNode *storage_run(const char *op, JsonArray *args, gboolean *checked, StorageReset *reset, GError **error)
{
    const char *name = node_string(arg(args, 0));
    if (g_str_has_prefix(op, "legacy.")) {
        const char *host_config = g_getenv("HOST_XDG_CONFIG_HOME");
        g_autofree char *default_host_config = g_getenv("FLATPAK_ID") && !host_config ?
            g_build_filename(g_get_home_dir(), ".config", NULL) : NULL;
        const char *config = host_config ? host_config : default_host_config;
        g_autofree char *legacy = g_build_filename(config ? config : g_get_user_config_dir(), LEGACY_SERVICE, NULL);
        if (g_str_equal(op, "legacy.read"))
            return legacy_read(legacy, name, error);
        g_autoptr(GPtrArray) names = g_ptr_array_new_with_free_func(g_free);
        int fd = open(legacy, O_DIRECTORY | O_CLOEXEC);
        if (fd >= 0)
            list_legacy_dir(fd, "", names);
        else if (errno != ENOENT) {
            fail(error, IO, g_strerror(errno));
            return NULL;
        }
        return sorted_names(names);
    }
    g_autofree char *root = g_build_filename(g_get_user_config_dir(), ATLAS_SERVICE, NULL);
    if (g_str_has_prefix(op, "store.") || g_str_equal(op, "widget.publish") || g_str_equal(op, "notify.schedule"))
        return store_run(root, op, args, checked, reset, error);
    if (!valid_name(name)) {
        fail(error, DENIED, "Invalid record name");
        return NULL;
    }
    g_autofree char *dir = g_build_filename(root, "prefs", NULL);
    g_autofree char *file = g_strconcat(name, ".json", NULL);
    g_autofree char *path = g_build_filename(dir, file, NULL);
    if (g_str_equal(op, "prefs.get")) {
        g_autoptr(GBytes) bytes = read_file(path, error);
        gsize size;
        const char *data = bytes ? g_bytes_get_data(bytes, &size) : NULL;
        return bytes ? parse_json(data, size, IO, error) : NULL;
    }
    JsonNode *value = arg(args, 1);
    if (!value) {
        fail(error, DENIED, "Missing record value");
    } else if (g_mkdir_with_parents(dir, 0700) < 0) {
        fail(error, IO, g_strerror(errno));
    } else {
        g_autofree char *json = json_to_string(value, FALSE);
        write_bytes(path, json, strlen(json), error);
    }
    return NULL;
}
