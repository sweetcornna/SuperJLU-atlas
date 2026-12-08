#include "host.h"

/* Exercise only the URL policy; this executable never sends an HTTP request. */
static gboolean allowed(const char *url)
{
    Host host = {0};
    g_autoptr(GUri) uri = http_request_uri(&host, url);
    return uri != NULL;
}

int main(void)
{
    g_assert_true(allowed("https://IEDU.JLU.EDU.CN:443/a%2Fb"));
    g_assert_false(allowed("https://example.invalid/"));
    g_assert_false(allowed("https://jlu.edu.cn.example.invalid/"));
    for (unsigned byte = 0; byte < 128; byte++) {
        if (g_ascii_isalnum(byte) || byte == '.' || byte == '-')
            continue;
        g_autofree char *url = g_strdup_printf("https://name%%%02x.jlu.edu.cn/", byte);
        g_assert_false(allowed(url));
    }
    return 0;
}
