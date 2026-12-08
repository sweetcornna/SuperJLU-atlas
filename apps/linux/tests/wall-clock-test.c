#include "wall-clock.h"

static void tick(gboolean changed, gpointer data)
{
    g_assert_false(changed);
    g_main_loop_quit(data);
}

static gint64 instant(const char *iso)
{
    g_autoptr(GDateTime) date = g_date_time_new_from_iso8601(iso, NULL);
    return g_date_time_to_unix_usec(date);
}

int main(void)
{
    g_autoptr(GMainLoop) loop = g_main_loop_new(NULL, FALSE);
    WallClock *clock = wall_clock_new(tick, loop);
    gint64 when = g_get_real_time() + 20000;
    wall_clock_arm(clock, when);
    g_main_loop_run(loop);
    g_assert_cmpint(g_get_real_time(), >=, when);
    wall_clock_free(clock);

    gint64 before = instant("2026-12-31T15:59:00Z");
    gint64 boundary = instant("2026-12-31T16:00:00Z");
    const char *generated = "2026-12-31T23:59:00+08:00";
    g_assert_cmpint(wall_clock_refresh(before, generated, "2027-01-01", NULL), ==, boundary);
    g_assert_cmpint(wall_clock_refresh(boundary, generated, "2027-01-01", NULL), ==, boundary + 12 * G_TIME_SPAN_DAY);
    g_assert_cmpint(wall_clock_refresh(before, generated, "2027-02-01", NULL), ==, boundary + 12 * G_TIME_SPAN_DAY);
    g_assert_cmpint(wall_clock_coverage_end("2026-12-31"), ==, boundary);
    g_assert_cmpint(wall_clock_refresh(before, generated, NULL, "2026-12-31"), ==, boundary);
    g_assert_cmpint(wall_clock_refresh(boundary, generated, NULL, "2026-12-31"), ==, boundary + G_TIME_SPAN_DAY);
    g_assert_cmpint(wall_clock_refresh(before, generated, "2027-01-01", "2027-02-01"), ==, boundary);
    return 0;
}
