#include "autostart.h"
#include <glib/gstdio.h>

int main(void)
{
    g_autofree char *config = g_dir_make_tmp("superjlu-autostart-XXXXXX", NULL);
    g_setenv("XDG_CONFIG_HOME", config, TRUE);
    g_setenv("APPIMAGE", "/tmp/Super JLU 100%.AppImage", TRUE);
    g_autofree char *path = autostart_path();
    g_assert_false(g_file_test(path, G_FILE_TEST_EXISTS));
    g_autoptr(GError) error = NULL;
    g_assert_true(autostart_set(path, TRUE, &error));
    g_assert_no_error(error);
    g_autoptr(GKeyFile) file = g_key_file_new();
    g_assert_true(g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, &error));
    g_autofree char *exec = g_key_file_get_string(file, G_KEY_FILE_DESKTOP_GROUP,
        G_KEY_FILE_DESKTOP_KEY_EXEC, &error);
    g_assert_no_error(error);
    g_assert_cmpstr(exec, ==, "\"/tmp/Super JLU 100%%.AppImage\" --background");
    g_assert_true(autostart_set(path, FALSE, &error));
    g_assert_no_error(error);
    g_assert_false(g_file_test(path, G_FILE_TEST_EXISTS));
    g_autofree char *dir = g_path_get_dirname(path);
    g_rmdir(dir);
    g_rmdir(config);
    return 0;
}
