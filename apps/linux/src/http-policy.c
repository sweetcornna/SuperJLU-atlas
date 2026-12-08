#include "host.h"
#include "allowlist.h"
#include <string.h>

static gboolean host_allowed(const char *name)
{
    for (guint i = 0; i < G_N_ELEMENTS(allowed_hosts); i++) {
        const char *rule = allowed_hosts[i];
        if (rule[0] == '*' ? (strlen(name) > strlen(rule + 1) && g_str_has_suffix(name, rule + 1))
                           : g_str_equal(name, rule))
            return TRUE;
    }
    return FALSE;
}

static gboolean http_uri_allowed(Host *host G_GNUC_UNUSED, GUri *uri)
{
    const char *hostname = uri ? g_uri_get_host(uri) : NULL;
    if (!hostname || !*hostname || g_uri_get_userinfo(uri) ||
        hostname[strspn(hostname, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.-")])
        return FALSE;
    const char *scheme = g_uri_get_scheme(uri);
    if (!g_str_equal(scheme, "http") && !g_str_equal(scheme, "https"))
        return FALSE;
    g_autofree char *name = g_ascii_strdown(hostname, -1);
#if APP_DEBUG
    if (host->simulator_base)
        return g_str_equal(name, "127.0.0.1") && g_str_equal(scheme, "http") &&
            g_uri_get_port(uri) == host->simulator_port;
#endif
    return host_allowed(name);
}

GUri *http_request_uri(Host *host, const char *url)
{
    g_autoptr(GUri) uri = url ? g_uri_parse(url, SOUP_HTTP_URI_FLAGS, NULL) : NULL;
    return http_uri_allowed(host, uri) ? g_steal_pointer(&uri) : NULL;
}
