#include "host.h"
#include <string.h>

int main(int argc, char **argv)
{
    Host host = {.started = g_get_monotonic_time()};
    if (argc > 1 && (!APP_DEBUG || !g_str_equal(argv[1], "--testpage")) &&
        !g_str_has_prefix(argv[1], "superjlu://"))
        return headless_run(&host, argc - 1, argv + 1);
    host.testpage = APP_DEBUG && argc > 1 && g_str_equal(argv[1], "--testpage");
    if (host.testpage) {
        argv[1] = argv[0];
        argc--;
        argv++;
    }
    return desktop_run(&host, argc, argv);
}
