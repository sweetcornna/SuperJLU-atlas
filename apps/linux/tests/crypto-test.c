#include "crypto.h"
#include <json-glib/json-glib.h>

static GBytes *decode(const char *encoded)
{
    gsize size;
    guint8 *data = g_base64_decode(encoded, &size);
    return g_bytes_new_take(data, size);
}

int main(int argc, char **argv)
{
    g_assert_cmpint(argc, ==, 2);
    g_autoptr(JsonParser) parser = json_parser_new();
    g_autoptr(GError) error = NULL;
    g_assert_true(json_parser_load_from_file(parser, argv[1], &error));
    JsonArray *vectors = json_node_get_array(json_parser_get_root(parser));
    guint8 input[KEY_SIZE];
    for (unsigned i = 0; i < KEY_SIZE; i++) input[i] = i;
    for (guint i = 0; i < json_array_get_length(vectors); i++) {
        JsonObject *vector = json_array_get_object_element(vectors, i);
        const char *name = json_object_get_string_member(vector, "name");
        g_autoptr(GBytes) clear = decode(json_object_get_string_member(vector, "clear"));
        g_autoptr(GBytes) sealed = decode(json_object_get_string_member(vector, "sealed"));
        g_autoptr(GBytes) plain = jlut_decrypt(input, name, sealed, &error);
        g_assert_no_error(error);
        g_assert_true(g_bytes_equal(clear, plain));

        gsize size;
        const guint8 *bytes = g_bytes_get_data(sealed, &size);
        for (gsize j = 0; j < size; j++) {
            g_autoptr(GBytes) prefix = g_bytes_new_static(bytes, j);
            g_autoptr(GBytes) reject = jlut_decrypt(input, name, prefix, &error);
            g_assert_null(reject);
            g_assert_nonnull(error);
            g_clear_error(&error);
        }
        g_autoptr(GBytes) wrong_name = jlut_decrypt(input, "different-name", sealed, &error);
        g_assert_null(wrong_name);
        g_assert_nonnull(error);
        g_clear_error(&error);
        guint8 *modified = g_memdup2(bytes, size);
        modified[size - 1] ^= 1;
        g_autoptr(GBytes) tampered = g_bytes_new_take(modified, size);
        g_autoptr(GBytes) wrong_tag = jlut_decrypt(input, name, tampered, &error);
        g_assert_null(wrong_tag);
        g_assert_nonnull(error);
        g_clear_error(&error);
        g_autoptr(GBytes) out = jlut_encrypt(input, name, clear, &error);
        g_assert_no_error(error);
        g_autoptr(GBytes) roundtrip = jlut_decrypt(input, name, out, &error);
        g_assert_no_error(error);
        g_assert_true(g_bytes_equal(roundtrip, clear));
    }
    g_print("JLUT1: %u Python vectors, C round trips, and all truncated prefixes rejected\n",
        json_array_get_length(vectors));
    return 0;
}
