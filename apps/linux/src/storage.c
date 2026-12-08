#include "host.h"
#include "crypto.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <glib/gstdio.h>
#include <libsecret/secret.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <gnutls/gnutls.h>

#define ATLAS_SERVICE "superjlu-atlas"
#define LEGACY_SERVICE "jlu-toolkit"
#define KEY_ENTRY "storage-key"
#define STORE_PATH "/io/github/sweetcornna/SuperJLU/Storage"
#define STORE_INTERFACE APP_ID ".Storage"
#define RECORD_HEADER 9
#define MAX_REV G_GINT64_CONSTANT(9007199254740991)

static const SecretSchema key_schema = {
    .name = "io.github.sweetcornna.SuperJLU.Storage",
    .flags = SECRET_SCHEMA_DONT_MATCH_NAME,
    .attributes = {{"service", SECRET_SCHEMA_ATTRIBUTE_STRING},
                   {"username", SECRET_SCHEMA_ATTRIBUTE_STRING},
                   {"application", SECRET_SCHEMA_ATTRIBUTE_STRING}}
};

static void fail(GError **error, HostCode code, const char *message)
{
    g_set_error_literal(error, HOST_ERROR, code, message);
}

static gboolean key_lookup(const char *service, gboolean create, guint8 key[KEY_SIZE], GError **error)
{
    g_autoptr(GError) cause = NULL;
    g_autoptr(SecretService) connection = secret_service_get_sync(SECRET_SERVICE_NONE, NULL, &cause);
    if (!connection) {
        fail(error, CRYPTO, "无法连接系统钥匙串。请启动并解锁支持 Secret Service 的钥匙串后重试。");
        return FALSE;
    }
    g_autoptr(SecretCollection) collection = secret_collection_for_alias_sync(
        connection, SECRET_COLLECTION_DEFAULT, SECRET_COLLECTION_NONE, NULL, &cause);
    if (!collection) {
        fail(error, CRYPTO, "无法打开默认钥匙串。请在系统钥匙串中创建或解锁默认钥匙串后重试。");
        return FALSE;
    }
    g_autoptr(GHashTable) attributes = secret_attributes_build(&key_schema,
        "service", service, "username", KEY_ENTRY, NULL);
    GList *items = secret_collection_search_sync(collection, &key_schema, attributes,
        SECRET_SEARCH_UNLOCK | SECRET_SEARCH_LOAD_SECRETS, NULL, &cause);
    if (items) {
        g_autoptr(SecretValue) secret = secret_item_get_secret(items->data);
        const char *encoded = secret ? secret_value_get_text(secret) : NULL;
        gsize size = 0;
        g_autofree guint8 *decoded = encoded ? g_base64_decode(encoded, &size) : NULL;
        if (size == KEY_SIZE)
            memcpy(key, decoded, KEY_SIZE);
        if (decoded)
            gnutls_memset(decoded, 0, size);
        g_list_free_full(items, g_object_unref);
        if (size == KEY_SIZE)
            return TRUE;
        fail(error, CRYPTO, "Invalid or locked Secret Service key");
        return FALSE;
    }
    if (cause || !create) {
        fail(error, cause ? CRYPTO : NOT_FOUND, cause ? cause->message : "Secret Service key is missing");
        return FALSE;
    }
    if (!crypto_random(key, KEY_SIZE, &cause)) {
        fail(error, CRYPTO, cause->message);
        return FALSE;
    }
    g_hash_table_insert(attributes, g_strdup("application"), g_strdup("Python keyring library"));
    g_autofree char *encoded = g_base64_encode(key, KEY_SIZE);
    g_autoptr(SecretValue) secret = secret_value_new(encoded, -1, "text/plain; charset=utf8");
    gnutls_memset(encoded, 0, strlen(encoded));
    g_autoptr(SecretItem) item = secret_item_create_sync(collection, &key_schema, attributes,
        "SuperJLU Atlas storage key", secret, SECRET_ITEM_CREATE_REPLACE, NULL, &cause);
    if (!item)
        fail(error, CRYPTO, cause->message);
    return item != NULL;
}

static GBytes *legacy_decrypt(const char *name, GBytes *bytes, GError **error)
{
    guint8 key[KEY_SIZE];
    g_autoptr(GError) cause = NULL;
    GBytes *result = NULL;
    if (key_lookup(LEGACY_SERVICE, FALSE, key, &cause))
        result = jlut_decrypt(key, name, bytes, &cause);
    if (!result)
        fail(error, CRYPTO, cause->message);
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
        if (!number || number > MAX_REV) {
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
    return *value != NULL;
}

static char *record_path(const char *dir, const char *name)
{
    g_autofree char *file = g_strconcat(name, ".enc", NULL);
    return g_build_filename(dir, file, NULL);
}

static gboolean load_record(const char *dir, const char *name, const guint8 key[KEY_SIZE],
                            gint64 *rev, JsonNode **value, GError **error)
{
    g_autofree char *path = record_path(dir, name);
    g_autoptr(GBytes) sealed = read_file(path, error);
    *rev = 0;
    if (!sealed)
        return !*error;
    g_autoptr(GError) cause = NULL;
    g_autoptr(GBytes) clear = jlut_decrypt(key, name, sealed, &cause);
    if (!clear) {
        fail(error, CRYPTO, cause->message);
        return FALSE;
    }
    return decode_record(clear, rev, value, error);
}

static gboolean save_record(const char *dir, const char *name, const guint8 key[KEY_SIZE],
                            gint64 rev, JsonNode *value, GError **error)
{
    g_autofree char *json = value ? json_to_string(value, FALSE) : NULL;
    gsize size = json ? strlen(json) : 0;
    char *data = g_malloc(RECORD_HEADER + size);
    data[0] = 0;
    guint64 version = GUINT64_TO_LE((guint64)rev);
    memcpy(data + 1, &version, sizeof version);
    if (json)
        memcpy(data + RECORD_HEADER, json, size);
    g_autoptr(GBytes) clear = g_bytes_new_take(data, RECORD_HEADER + size);
    g_autoptr(GError) cause = NULL;
    g_autoptr(GBytes) sealed = jlut_encrypt(key, name, clear, &cause);
    if (!sealed) {
        fail(error, CRYPTO, cause->message);
        return FALSE;
    }
    g_autofree char *path = record_path(dir, name);
    const char *bytes = g_bytes_get_data(sealed, &size);
    return write_bytes(path, bytes, size, error);
}

static void notify_change(const char *name)
{
    g_autoptr(GDBusConnection) bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    if (bus && g_dbus_connection_emit_signal(bus, NULL, STORE_PATH, STORE_INTERFACE, "Changed",
            g_variant_new("(ss)", g_get_user_config_dir(), name), NULL))
        g_dbus_connection_flush_sync(bus, NULL, NULL);
}

typedef struct { HostEvent event; gpointer data; } Watch;

static void store_changed(GDBusConnection *bus, const char *sender, const char *path G_GNUC_UNUSED,
                          const char *interface G_GNUC_UNUSED, const char *signal G_GNUC_UNUSED,
                          GVariant *args, gpointer data)
{
    if (!g_variant_is_of_type(args, G_VARIANT_TYPE("(ss)")) ||
        !g_strcmp0(sender, g_dbus_connection_get_unique_name(bus)))
        return;
    const char *name;
    g_variant_get_child(args, 1, "&s", &name);
    if (!valid_name(name))
        return;
    Watch *watch = data;
    JsonObject *event = json_object_new();
    JsonArray *names = json_array_new();
    json_array_add_string_element(names, name);
    json_object_set_string_member(event, "type", "storeChanged");
    json_object_set_array_member(event, "names", names);
    watch->event(event, watch->data);
}

guint storage_watch(GDBusConnection *bus, HostEvent event, gpointer data)
{
    Watch *watch = g_new(Watch, 1);
    *watch = (Watch){event, data};
    return g_dbus_connection_signal_subscribe(bus, NULL, STORE_INTERFACE, "Changed", STORE_PATH,
        g_get_user_config_dir(), G_DBUS_SIGNAL_FLAGS_NONE, store_changed, watch, g_free);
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

static gboolean recover_store(const char *root, const char *dir, const char *reason,
                              gboolean locked, const char **reset, GError **error)
{
    if (!locked) {
        *reset = reason;
        if (!*error)
            fail(error, CRYPTO, "Secret Service key is missing");
        return FALSE;
    }
    g_clear_error(error);
    g_autofree char *uuid = g_uuid_string_random();
    g_autofree char *backup = g_strdup_printf("%s/store-reset-%s-%s", root, reason, uuid);
    if (g_rename(dir, backup) < 0) {
        fail(error, IO, g_strerror(errno));
        return FALSE;
    }
    *reset = reason;
    return TRUE;
}

static gboolean store_write(const char *op)
{
    return g_str_equal(op, "store.set") || g_str_equal(op, "store.delete") ||
           g_str_equal(op, "store.compareAndSet");
}

static JsonNode *store_access(const char *root, const char *dir, const char *op, JsonArray *args,
                              gboolean locked,
                              guint8 key[KEY_SIZE], gboolean *checked, const char **reset,
                              const char **changed, GError **error)
{
    const char *name = node_string(arg(args, 0));
    gboolean list = g_str_equal(op, "store.list");
    gboolean versioned = g_str_equal(op, "store.getVersioned");
    gboolean cas = g_str_equal(op, "store.compareAndSet");
    gboolean deleted = g_str_equal(op, "store.delete");
    gboolean write = store_write(op);
    JsonNode *next = deleted ? NULL : arg(args, cas ? 2 : 1);
    JsonNode *expect = arg(args, 1);
    gint64 expected = node_int(expect);
    if ((!list && !valid_name(name)) || (write && !deleted && !next) ||
        (cas && (!expect || json_node_get_value_type(expect) != G_TYPE_INT64 ||
                 expected < 0 || expected > MAX_REV))) {
        fail(error, DENIED, "Invalid store arguments");
        return NULL;
    }

    g_autoptr(GPtrArray) names = (!*checked || list) ? record_names(dir, error) : NULL;
    if (*error)
        return NULL;
    g_autofree char *path = list ? NULL : record_path(dir, name);
    gboolean exists = path && g_file_test(path, G_FILE_TEST_EXISTS);
    gboolean have_key = FALSE;
    if (write || exists || (names && names->len)) {
        g_autoptr(GError) cause = NULL;
        have_key = key_lookup(ATLAS_SERVICE, FALSE, key, &cause);
        if (!have_key) {
            if (!g_error_matches(cause, HOST_ERROR, NOT_FOUND)) {
                g_propagate_error(error, g_steal_pointer(&cause));
                return NULL;
            }
            if (!names)
                names = record_names(dir, error);
            if (!names)
                return NULL;
            if (names->len && !recover_store(root, dir, "key-missing", locked, reset, error))
                return NULL;
        }
    }

    g_autoptr(JsonNode) value = NULL;
    gint64 rev = 0;
    g_autoptr(GPtrArray) live = list ? g_ptr_array_new_with_free_func(g_free) : NULL;
    if (!*reset && names) {
        for (guint i = 0; i < names->len; i++) {
            const char *entry = names->pdata[i];
            g_autoptr(JsonNode) item = NULL;
            gint64 entry_rev;
            if (!load_record(dir, entry, key, &entry_rev, &item, error))
                break;
            if (list && item)
                g_ptr_array_add(live, g_strdup(entry));
            if (!list && g_str_equal(entry, name)) {
                value = g_steal_pointer(&item);
                rev = entry_rev;
            }
        }
    } else if (!*reset && exists) {
        load_record(dir, name, key, &rev, &value, error);
    }
    if (g_error_matches(*error, HOST_ERROR, CRYPTO)) {
        if (!recover_store(root, dir, "corrupt", locked, reset, error))
            return NULL;
        g_clear_pointer(&value, json_node_unref);
        if (live)
            g_ptr_array_set_size(live, 0);
        rev = 0;
    }
    if (*error)
        return NULL;
    *checked = TRUE;
    if (list)
        return sorted_names(live);
    if (versioned) {
        JsonObject *record = json_object_new();
        json_object_set_int_member(record, "rev", rev);
        json_object_set_member(record, "value", value ? g_steal_pointer(&value) : json_node_new(JSON_NODE_NULL));
        return json_object_node(record);
    }
    if (!write)
        return g_steal_pointer(&value);
    if (cas && expected != rev)
        return NULL;
    if (rev == MAX_REV) {
        fail(error, IO, "Store revision exceeds JavaScript's safe integer range");
        return NULL;
    }
    if (!have_key && !key_lookup(ATLAS_SERVICE, TRUE, key, error))
        return NULL;
    if (g_mkdir_with_parents(dir, 0700) < 0) {
        fail(error, IO, g_strerror(errno));
        return NULL;
    }
    if (!save_record(dir, name, key, rev + 1, next, error))
        return NULL;
    *changed = name;
    return cas ? json_node_init_int(json_node_alloc(), rev + 1) : NULL;
}

JsonNode *storage_run(const char *op, JsonArray *args, gboolean *checked, const char **reset, GError **error)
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
    if (g_str_has_prefix(op, "store.")) {
        g_autofree char *dir = g_build_filename(root, "store", NULL);
        guint8 key[KEY_SIZE];
        const char *changed = NULL;
        if (!store_write(op)) {
            // Each rename publishes the revision and ciphertext as one record.
            const char *needs_recovery = NULL;
            JsonNode *result = store_access(root, dir, op, args, FALSE, key, checked, &needs_recovery,
                &changed, error);
            gnutls_memset(key, 0, sizeof key);
            if (!needs_recovery || !reset)
                return result;
            // Check again under the writers' lock before quarantining the store.
            g_clear_error(error);
        }
        if (g_mkdir_with_parents(root, 0700) < 0) {
            fail(error, IO, g_strerror(errno));
            return NULL;
        }
        g_autofree char *lock = g_build_filename(root, ".store-lock", NULL);
        int fd = open(lock, O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_RDWR, 0600);
        if (fd < 0 || flock(fd, LOCK_EX) < 0) {
            fail(error, IO, g_strerror(errno));
            if (fd >= 0)
                close(fd);
            return NULL;
        }
        const char *recovered = NULL;
        JsonNode *result = store_access(root, dir, op, args, TRUE, key, checked, &recovered, &changed, error);
        if (reset)
            *reset = recovered;
        gnutls_memset(key, 0, sizeof key);
        close(fd);
        if (changed)
            notify_change(changed);
        return result;
    }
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
