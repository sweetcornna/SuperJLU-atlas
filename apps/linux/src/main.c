#include "host.h"
#include <string.h>

int main(int argc, char **argv)
{
    Host host = {.started = g_get_monotonic_time(), .seen_storage_generation = -1};
    if (argc == 2 && g_str_equal(argv[1], "--sandbox-help"))
        return desktop_sandbox_help();
#if APP_DEBUG
    host.simulator_base = g_getenv("SUPERJLU_SIMULATOR_BASE");
    if (host.simulator_base) {
        g_autoptr(GUri) uri = g_uri_parse(host.simulator_base, G_URI_FLAGS_NONE, NULL);
        if (!uri || g_strcmp0(g_uri_get_scheme(uri), "http") ||
            g_strcmp0(g_uri_get_host(uri), "127.0.0.1") || g_uri_get_port(uri) <= 0 ||
            g_uri_get_userinfo(uri) || g_uri_get_query(uri) || g_uri_get_fragment(uri) ||
            (*g_uri_get_path(uri) && !g_str_equal(g_uri_get_path(uri), "/"))) {
            g_printerr("SUPERJLU_SIMULATOR_BASE requires http://127.0.0.1:<port>\n");
            return 2;
        }
        host.simulator_port = g_uri_get_port(uri);
    }
    host.testpage = argc > 1 && g_str_equal(argv[1], "--testpage");
    host.test_online = argc > 1 && g_str_equal(argv[1], "--test-online");
    if (host.test_online && !host.simulator_base) {
        g_printerr("--test-online requires SUPERJLU_SIMULATOR_BASE\n");
        return 2;
    }
    if (host.testpage || host.test_online) {
        argv[1] = argv[0];
        return desktop_run(&host, argc - 1, argv + 1);
    }
#endif
    if (argc > 1 && !g_str_has_prefix(argv[1], "superjlu://") &&
        !g_str_equal(argv[1], "--background") && !g_str_equal(argv[1], "--settings"))
        return headless_run(&host, argc - 1, argv + 1);
    return desktop_run(&host, argc, argv);
}
