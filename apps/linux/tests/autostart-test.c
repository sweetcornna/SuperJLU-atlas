#include "autostart.h"
#include <glib/gstdio.h>

int main(void)
{
    g_autofree char *config = g_dir_make_tmp("superjlu-autostart-XXXXXX", NULL);
    g_setenv("XDG_CONFIG_HOME", config, TRUE);
    g_autofree char *image = g_build_filename(config, "Super JLU 100%.AppImage", NULL);
    g_setenv("APPIMAGE", image, TRUE);
    g_autofree char *path = autostart_path();
    g_assert_false(autostart_enabled(path));
    g_autoptr(GError) error = NULL;
    g_assert_true(g_file_set_contents(image, "", 0, &error));
    g_assert_cmpint(g_chmod(image, 0700), ==, 0);
    g_assert_true(autostart_set(path, TRUE, &error));
    g_assert_no_error(error);
    g_assert_true(autostart_enabled(path));
    g_autoptr(GKeyFile) file = g_key_file_new();
    g_assert_true(g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, &error));
    g_autofree char *exec = g_key_file_get_string(file, G_KEY_FILE_DESKTOP_GROUP,
        G_KEY_FILE_DESKTOP_KEY_EXEC, &error);
    g_assert_no_error(error);
    g_autofree char *expected = g_strdup_printf("\"%s/Super JLU 100%%%%.AppImage\" --background", config);
    g_assert_cmpstr(exec, ==, expected);
    g_key_file_set_boolean(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_HIDDEN, TRUE);
    g_assert_true(g_key_file_save_to_file(file, path, &error));
    g_assert_no_error(error);
    g_assert_false(autostart_enabled(path));
    g_assert_true(autostart_set(path, TRUE, &error));
    g_assert_no_error(error);
    g_assert_true(autostart_enabled(path));
    g_assert_true(g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, &error));
    g_assert_false(g_key_file_has_key(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_HIDDEN, NULL));

    // Ubuntu's Startup Applications writes this when the user unchecks SuperJLU.
    const char *gnome_enabled = "X-GNOME-Autostart-enabled";
    g_key_file_set_boolean(file, G_KEY_FILE_DESKTOP_GROUP, gnome_enabled, FALSE);
    g_assert_true(g_key_file_save_to_file(file, path, &error));
    g_assert_no_error(error);
    g_assert_false(autostart_enabled(path));
    g_assert_true(autostart_set(path, TRUE, &error));
    g_assert_no_error(error);
    g_assert_true(autostart_enabled(path));
    g_assert_true(g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, &error));
    g_assert_false(g_key_file_has_key(file, G_KEY_FILE_DESKTOP_GROUP, gnome_enabled, NULL));

    g_assert_true(autostart_set(path, FALSE, &error));
    g_assert_no_error(error);
    g_assert_false(autostart_enabled(path));
    g_autofree char *dir = g_path_get_dirname(path);
    g_unlink(image);
    g_rmdir(dir);
    g_rmdir(config);
    return 0;
}
