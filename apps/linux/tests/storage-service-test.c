#include "host.h"
#include <glib/gstdio.h>
#include <string.h>

int main(int argc, char **argv)
{
    g_autofree char *config = g_dir_make_tmp("superjlu-keyring-XXXXXX", NULL);
    g_setenv("XDG_CONFIG_HOME", config, TRUE);
    g_autofree char *bus = g_strdup_printf("unix:path=%s/no-bus", config);
    gboolean default_missing = argc > 1 && g_str_equal(argv[1], "--no-default");
    if (!default_missing)
        g_setenv("DBUS_SESSION_BUS_ADDRESS", bus, TRUE);
    g_autoptr(JsonNode) node = json_from_string("[\"example\",42]", NULL);
    g_autoptr(GError) error = NULL;
    g_autoptr(JsonNode) result = storage_run("store.set", json_node_get_array(node), &error);
    g_assert_null(result);
    g_assert_error(error, HOST_ERROR, CRYPTO);
    g_assert_nonnull(strstr(error->message, default_missing ? "默认钥匙串" : "Secret Service"));
    g_assert_nonnull(strstr(error->message, "解锁"));

    g_autofree char *root = g_build_filename(config, "superjlu-atlas", NULL);
    g_autofree char *store = g_build_filename(root, "store", NULL);
    g_autofree char *record = g_build_filename(store, "example.enc", NULL);
    g_autofree char *lock = g_build_filename(store, ".key-lock", NULL);
    g_assert_false(g_file_test(record, G_FILE_TEST_EXISTS));
    g_unlink(lock);
    g_rmdir(store);
    g_rmdir(root);
    g_rmdir(config);
    return 0;
}
