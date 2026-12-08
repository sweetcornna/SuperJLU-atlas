#pragma once
#include <gio/gio.h>

#define KEY_SIZE 32
#define NONCE_SIZE 12

gboolean crypto_random(guint8 *, gsize, GError **);
GBytes *jlut_encrypt(const guint8 key[KEY_SIZE], const char *name, GBytes *, GError **);
GBytes *jlut_decrypt(const guint8 key[KEY_SIZE], const char *name, GBytes *, GError **);
