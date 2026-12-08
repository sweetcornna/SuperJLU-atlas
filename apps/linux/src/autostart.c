#include "autostart.h"
#include <gio/gio.h>
#include <glib/gstdio.h>
#include <errno.h>

char *autostart_path(void)
{
    return g_build_filename(g_get_user_config_dir(), "autostart", "io.github.sweetcornna.SuperJLU.desktop", NULL);
}

gboolean autostart_enabled(const char *path)
{
    g_autoptr(GKeyFile) file = g_key_file_new();
    if (!g_key_file_load_from_file(file, path, G_KEY_FILE_NONE, NULL))
        return FALSE;
    if (g_key_file_get_boolean(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_HIDDEN, NULL))
        return FALSE;
    const char *gnome_enabled = "X-GNOME-Autostart-enabled";
    if (g_key_file_has_key(file, G_KEY_FILE_DESKTOP_GROUP, gnome_enabled, NULL) &&
        !g_key_file_get_boolean(file, G_KEY_FILE_DESKTOP_GROUP, gnome_enabled, NULL))
        return FALSE;
    g_autofree char *exec = g_key_file_get_string(file, G_KEY_FILE_DESKTOP_GROUP,
        G_KEY_FILE_DESKTOP_KEY_EXEC, NULL);
    g_auto(GStrv) argv = NULL;
    if (!exec || !g_shell_parse_argv(exec, NULL, &argv, NULL))
        return FALSE;
    g_autoptr(GString) target = g_string_new(argv[0]);
    // Exec represents literal percent signs with the %% field code.
    g_string_replace(target, "%%", "%", 0);
    g_autofree char *program = g_find_program_in_path(target->str);
    return program != NULL;
}

gboolean autostart_set(const char *path, gboolean enabled, GError **error)
{
    if (!enabled) {
        if (g_unlink(path) == 0)
            return TRUE;
        g_set_error_literal(error, G_FILE_ERROR, g_file_error_from_errno(errno), g_strerror(errno));
        return FALSE;
    }
    const char *image = g_getenv("APPIMAGE");
    g_autofree char *exe = image ? g_strdup(image) : g_file_read_link("/proc/self/exe", error);
    if (!exe)
        return FALSE;
    g_autoptr(GString) exec = g_string_new("\"");
    for (const char *p = exe; *p; p++) {
        if (*p == '%') g_string_append_c(exec, '%');
        if (strchr("\"\\`$", *p)) g_string_append_c(exec, '\\');
        g_string_append_c(exec, *p);
    }
    g_string_append(exec, "\" --background");
    g_autoptr(GKeyFile) file = g_key_file_new();
    g_key_file_set_string(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_TYPE, "Application");
    g_key_file_set_string(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_NAME, "SuperJLU");
    g_key_file_set_string(file, G_KEY_FILE_DESKTOP_GROUP, G_KEY_FILE_DESKTOP_KEY_EXEC, exec->str);
    g_autofree char *dir = g_path_get_dirname(path);
    if (g_mkdir_with_parents(dir, 0700) < 0) {
        g_set_error_literal(error, G_FILE_ERROR, g_file_error_from_errno(errno), g_strerror(errno));
        return FALSE;
    }
    return g_key_file_save_to_file(file, path, error);
}
