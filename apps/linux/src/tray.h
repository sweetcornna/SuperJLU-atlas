#pragma once
#include <gio/gio.h>

typedef struct Tray Tray;
Tray *tray_new(GDBusConnection *, GApplication *, GKeyFile *labels);
void tray_free(Tray *);
gboolean tray_available(Tray *);
void tray_publish(Tray *, const char *text);
