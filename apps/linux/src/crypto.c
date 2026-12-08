#include "crypto.h"
#include <gnutls/crypto.h>
#include <string.h>

#define MAGIC "JLUT1"
#define PREFIX (sizeof(MAGIC) - 1 + NONCE_SIZE)
#define TAG_SIZE 16

static void crypto_error(GError **error, const char *text, int status)
{
    g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "%s: %s", text, gnutls_strerror(status));
}

gboolean crypto_random(guint8 *bytes, gsize length, GError **error)
{
    int status = gnutls_rnd(GNUTLS_RND_RANDOM, bytes, length);
    if (status < 0)
        crypto_error(error, "Random bytes", status);
    return status >= 0;
}

static GBytes *transform(const guint8 key[KEY_SIZE], const char *name, GBytes *input,
                         gboolean encrypt, GError **error)
{
    gsize size;
    const guint8 *bytes = g_bytes_get_data(input, &size);
    if (!encrypt && (size < PREFIX + TAG_SIZE || memcmp(bytes, MAGIC, sizeof(MAGIC) - 1))) {
        g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_INVALID_DATA, "Invalid JLUT1 header");
        return NULL;
    }

    gsize length = encrypt ? size + TAG_SIZE : size - PREFIX - TAG_SIZE;
    g_autofree guint8 *out = g_malloc(MAX(1, length + (encrypt ? PREFIX : 0)));
    if (encrypt) {
        memcpy(out, MAGIC, sizeof(MAGIC) - 1);
        if (!crypto_random(out + sizeof(MAGIC) - 1, NONCE_SIZE, error))
            return NULL;
    }
    gnutls_aead_cipher_hd_t cipher;
    gnutls_datum_t datum = {(unsigned char *)key, KEY_SIZE};
    int status = gnutls_aead_cipher_init(&cipher, GNUTLS_CIPHER_AES_256_GCM, &datum);
    if (status < 0) {
        crypto_error(error, "AES-GCM setup", status);
        return NULL;
    }

    g_autofree char *aad = g_strconcat("jlu-toolkit:", name, NULL);
    if (encrypt)
        status = gnutls_aead_cipher_encrypt(cipher, out + sizeof(MAGIC) - 1, NONCE_SIZE,
            aad, strlen(aad), TAG_SIZE, bytes, size, out + PREFIX, &length);
    else
        status = gnutls_aead_cipher_decrypt(cipher, bytes + sizeof(MAGIC) - 1, NONCE_SIZE,
            aad, strlen(aad), TAG_SIZE, bytes + PREFIX, size - PREFIX, out, &length);
    gnutls_aead_cipher_deinit(cipher);
    if (status < 0) {
        if (!encrypt && status == GNUTLS_E_DECRYPTION_FAILED)
            g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED, "JLUT1 authentication failed");
        else
            crypto_error(error, "JLUT1 authentication", status);
        return NULL;
    }
    return g_bytes_new_take(g_steal_pointer(&out), length + (encrypt ? PREFIX : 0));
}

GBytes *jlut_encrypt(const guint8 key[KEY_SIZE], const char *name, GBytes *data, GError **error)
{
    return transform(key, name, data, TRUE, error);
}

GBytes *jlut_decrypt(const guint8 key[KEY_SIZE], const char *name, GBytes *data, GError **error)
{
    return transform(key, name, data, FALSE, error);
}
