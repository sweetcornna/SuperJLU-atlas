#pragma once

#include <glib.h>

char *autostart_path(void);
gboolean autostart_enabled(const char *path);
gboolean autostart_set(const char *path, gboolean enabled, GError **error);
