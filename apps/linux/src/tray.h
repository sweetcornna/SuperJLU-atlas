#pragma once
#include <gio/gio.h>

typedef struct Tray Tray;
typedef void (*TrayProbed)(gpointer);
Tray *tray_new(GDBusConnection *, GApplication *, GKeyFile *labels, TrayProbed probed, gpointer data);
void tray_free(Tray *);
gboolean tray_available(Tray *);
void tray_publish(Tray *, const char *text);
