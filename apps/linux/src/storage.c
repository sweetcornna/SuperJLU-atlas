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
        fail(error, CRYPTO, cause ? cause->message : "Secret Service key is missing");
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

static GBytes *crypt_record(const char *service, const char *name, GBytes *bytes,
                            gboolean encrypt, GError **error)
{
    guint8 key[KEY_SIZE];
    g_autoptr(GError) cause = NULL;
    GBytes *result = NULL;
    if (key_lookup(service, encrypt, key, error)) {
        result = encrypt ? jlut_encrypt(key, name, bytes, &cause) : jlut_decrypt(key, name, bytes, &cause);
        if (!result)
            fail(error, CRYPTO, cause->message);
    }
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

static JsonNode *read_json(const char *path, const char *secret_name, GError **error)
{
    g_autoptr(GBytes) bytes = read_file(path, error);
    if (!bytes)
        return NULL;
    if (secret_name) {
        g_autoptr(GBytes) plaintext = crypt_record(ATLAS_SERVICE, secret_name, bytes, FALSE, error);
        if (!plaintext)
            return NULL;
        g_clear_pointer(&bytes, g_bytes_unref);
        bytes = g_steal_pointer(&plaintext);
    }
    gsize size;
    const char *data = g_bytes_get_data(bytes, &size);
    g_autoptr(GError) cause = NULL;
    g_autoptr(JsonParser) parser = json_parser_new();
    if (!json_parser_load_from_data(parser, data ? data : "", size, &cause)) {
        fail(error, IO, cause->message);
        return NULL;
    }
    return json_node_copy(json_parser_get_root(parser));
}

static void write_json(const char *dir, const char *path, const char *secret_name,
                       JsonNode *value, GError **error)
{
    if (g_mkdir_with_parents(dir, 0700) < 0) {
        fail(error, IO, g_strerror(errno));
        return;
    }
    char *json = json_to_string(value, FALSE);
    g_autoptr(GBytes) bytes = g_bytes_new_take(json, strlen(json));
    if (secret_name) {
        /* UI and independent CLI processes must not create different master keys. */
        g_autofree char *lock_path = g_build_filename(dir, ".key-lock", NULL);
        int fd = open(lock_path, O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_RDWR, 0600);
        if (fd < 0 || flock(fd, LOCK_EX) < 0) {
            fail(error, IO, g_strerror(errno));
            if (fd >= 0)
                close(fd);
            return;
        }
        g_autoptr(GBytes) encrypted = crypt_record(ATLAS_SERVICE, secret_name, bytes, TRUE, error);
        close(fd);
        if (!encrypted)
            return;
        g_clear_pointer(&bytes, g_bytes_unref);
        bytes = g_steal_pointer(&encrypted);
    }
    gsize size;
    const char *data = g_bytes_get_data(bytes, &size);
    g_autoptr(GError) cause = NULL;
    if (!g_file_set_contents_full(path, data, size,
        G_FILE_SET_CONTENTS_CONSISTENT | G_FILE_SET_CONTENTS_DURABLE, 0600, &cause))
        fail(error, IO, cause->message);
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

static JsonNode *list_store(const char *path, GError **error)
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
    return sorted_names(names);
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
    g_autoptr(GBytes) clear = crypt_record(LEGACY_SERVICE, name, bytes, FALSE, error);
    return clear ? json_bytes(clear) : NULL;
}

JsonNode *storage_run(const char *op, JsonArray *args, GError **error)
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
    gboolean secure = g_str_has_prefix(op, "store.");
    g_autofree char *dir = g_build_filename(g_get_user_config_dir(), ATLAS_SERVICE,
                                            secure ? "store" : "prefs", NULL);
    if (g_str_equal(op, "store.list"))
        return list_store(dir, error);
    if (!valid_name(name)) {
        fail(error, DENIED, "Invalid record name");
        return NULL;
    }
    g_autofree char *file = g_strconcat(name, secure ? ".enc" : ".json", NULL);
    g_autofree char *path = g_build_filename(dir, file, NULL);
    if (g_str_has_suffix(op, ".get"))
        return read_json(path, secure ? name : NULL, error);
    if (g_str_equal(op, "store.delete")) {
        if (g_unlink(path) < 0 && errno != ENOENT)
            fail(error, IO, g_strerror(errno));
        return NULL;
    }
    JsonNode *value = arg(args, 1);
    if (value)
        write_json(dir, path, secure ? name : NULL, value, error);
    else
        fail(error, DENIED, "Missing record value");
    return NULL;
}
