#include "host.h"
#include <glib/gstdio.h>
#include <glib-unix.h>
#include <fcntl.h>
#include <dlfcn.h>
#include <sys/stat.h>
#include <unistd.h>
#include <stdio.h>
#include <string.h>

static void watch_event(JsonObject *object, gpointer data G_GNUC_UNUSED)
{
    g_autoptr(JsonNode) node = json_object_node(object);
    g_autofree char *json = json_to_string(node, FALSE);
    puts(json);
    fflush(stdout);
}

// Test executable only: age the archive without altering the machine's clock.
int lstat(const char *path, struct stat *st)
{
    int result = fstatat(AT_FDCWD, path, st, AT_SYMLINK_NOFOLLOW);
    if (!result && g_getenv("SUPERJLU_TEST_EXPIRE_ARCHIVES") && strstr(path, "/store-reset-"))
        st->st_ctime = 0;
    return result;
}

// Pause between the old monitor and attachment to the newly created active directory.
GFileMonitor *g_file_monitor_directory(GFile *file, GFileMonitorFlags flags,
                                       GCancellable *cancel, GError **error)
{
    GFileMonitor *(*attach)(GFile *, GFileMonitorFlags, GCancellable *, GError **) =
        dlsym(RTLD_NEXT, "g_file_monitor_directory");
    const char *target = g_getenv("SUPERJLU_TEST_WATCH_ATTACH");
    g_autofree char *path = g_file_get_path(file);
    if (target && g_str_equal(path, target) && g_file_test(path, G_FILE_TEST_IS_DIR)) {
        puts("reattaching");
        fflush(stdout);
        char byte;
        g_assert_cmpint(read(STDIN_FILENO, &byte, 1), ==, 1);
    }
    return attach(file, flags, cancel, error);
}

static gboolean drained(gpointer data G_GNUC_UNUSED)
{
    puts("drained");
    fflush(stdout);
    return G_SOURCE_REMOVE;
}

static gboolean watch_command(int fd, GIOCondition condition, gpointer data G_GNUC_UNUSED)
{
    char buffer[32];
    if (condition & G_IO_HUP || read(fd, buffer, sizeof buffer) <= 0)
        return G_SOURCE_REMOVE;
    g_timeout_add(300, drained, NULL);
    return G_SOURCE_CONTINUE;
}

static void increment(void)
{
    g_autoptr(JsonNode) name = json_from_string("[\"interleaved\"]", NULL);
    g_autoptr(JsonNode) args = json_from_string("[\"interleaved\",0,0]", NULL);
    gboolean checked = FALSE;
    StorageReset reset = {0};
    for (guint i = 0; i < 20;) {
        g_autoptr(GError) error = NULL;
        g_autoptr(JsonNode) result = storage_run("store.getVersioned", node_array(name), &checked, &reset, &error);
        g_assert_no_error(error);
        JsonObject *record = node_object(result);
        g_assert_nonnull(record);
        json_node_set_int(arg(node_array(args), 1), node_int(member(record, "rev")));
        json_node_set_int(arg(node_array(args), 2), node_int(member(record, "value")) + 1);
        g_usleep(5000);
        g_autoptr(JsonNode) rev = storage_run("store.compareAndSet", node_array(args), &checked, &reset, &error);
        g_assert_no_error(error);
        if (rev && !JSON_NODE_HOLDS_NULL(rev))
            i++;
    }
}

int main(int argc, char **argv)
{
    if (argc == 2 && g_str_equal(argv[1], "--watch")) {
        StorageWatch *watch = storage_watch(watch_event, NULL);
        g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
        g_unix_fd_add(STDIN_FILENO, G_IO_IN | G_IO_HUP, watch_command, NULL);
        puts("watching");
        fflush(stdout);
        g_main_loop_run(loop);
        storage_unwatch(watch);
        return 0;
    }
    if (argc == 4) {
        gboolean checked = FALSE;
        StorageReset reset = {0};
        g_autoptr(GError) error = NULL;
        g_autoptr(JsonNode) args = json_from_string(argv[3], NULL);
        g_autoptr(JsonNode) value = storage_run(argv[2], node_array(args), &checked, &reset, &error);
        JsonObject *reply = json_object_new();
        json_object_set_string_member(reply, "reset", reset.pending ? reset.reason : NULL);
        json_object_set_string_member(reply, "error", error ? error->message : NULL);
        json_object_set_int_member(reply, "errorCode", error ? error->code : -1);
        json_object_set_member(reply, "value", value ? g_steal_pointer(&value) : json_node_new(JSON_NODE_NULL));
        g_autoptr(JsonNode) node = json_object_node(reply);
        g_autofree char *json = json_to_string(node, FALSE);
        puts(json);
        return 0;
    }
    if (argc > 1 && g_str_equal(argv[1], "--increment")) {
        increment();
        return 0;
    }
    if (argc > 1 && g_str_equal(argv[1], "--read-old-atlas")) {
        gboolean checked = FALSE;
        StorageReset reset = {0};
        g_autoptr(GError) error = NULL;
        g_autoptr(JsonNode) args = json_from_string("[\"old-atlas\",1,\"committed\"]", NULL);
        g_autoptr(JsonNode) read = storage_run("store.getVersioned", node_array(args), &checked, &reset, &error);
        g_assert_no_error(error);
        g_assert_null(reset.reason);
        g_assert_cmpint(node_int(member(node_object(read), "rev")), ==, 1);
        g_assert_cmpstr(node_string(member(node_object(read), "value")), ==, "previous");
        g_autoptr(JsonNode) rev = storage_run("store.compareAndSet", node_array(args), &checked, &reset, &error);
        g_assert_no_error(error);
        g_assert_cmpint(node_int(rev), ==, 2);
        return 0;
    }
    g_autofree char *config = g_dir_make_tmp("superjlu-keyring-XXXXXX", NULL);
    g_setenv("XDG_CONFIG_HOME", config, TRUE);
    g_autofree char *bus = g_strdup_printf("unix:path=%s/no-bus", config);
    gboolean default_missing = argc > 1 && g_str_equal(argv[1], "--no-default");
    if (!default_missing)
        g_setenv("DBUS_SESSION_BUS_ADDRESS", bus, TRUE);
    g_autoptr(JsonNode) node = json_from_string("[\"example\",42]", NULL);
    g_autoptr(GError) error = NULL;
    gboolean checked = FALSE;
    StorageReset reset = {0};
    g_autoptr(JsonNode) result = storage_run("store.set", node_array(node), &checked, &reset, &error);
    g_assert_null(result);
    g_assert_error(error, HOST_ERROR, CRYPTO);
    g_assert_nonnull(strstr(error->message, default_missing ? "默认钥匙串" : "Secret Service"));
    g_assert_nonnull(strstr(error->message, "解锁"));

    g_autofree char *root = g_build_filename(config, "superjlu-atlas", NULL);
    g_autofree char *store = g_build_filename(root, "store", NULL);
    g_autofree char *record = g_build_filename(store, "example.enc", NULL);
    g_autofree char *lock = g_build_filename(root, ".store-lock", NULL);
    g_assert_false(g_file_test(record, G_FILE_TEST_EXISTS));
    g_unlink(lock);
    g_rmdir(store);
    g_rmdir(root);
    g_rmdir(config);
    return 0;
}
