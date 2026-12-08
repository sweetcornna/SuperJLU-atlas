#include "wall-clock.h"
#include <errno.h>
#include <glib-unix.h>
#include <stdint.h>
#include <sys/timerfd.h>
#include <unistd.h>

struct WallClock {
    int fd;
    guint source, changed_source;
    WallClockTick tick;
    gpointer data;
};

static gboolean elapsed(int fd, GIOCondition condition G_GNUC_UNUSED, gpointer data)
{
    WallClock *clock = data;
    uint64_t expirations;
    ssize_t count = read(fd, &expirations, sizeof expirations);
    if (count == sizeof expirations)
        clock->tick(FALSE, clock->data);
    else if (count < 0 && errno == ECANCELED)
        clock->tick(TRUE, clock->data);
    return G_SOURCE_CONTINUE;
}

static gboolean clock_changed(gpointer data)
{
    WallClock *clock = data;
    clock->changed_source = 0;
    clock->tick(TRUE, clock->data);
    return G_SOURCE_REMOVE;
}

WallClock *wall_clock_new(WallClockTick tick, gpointer data)
{
    int fd = timerfd_create(CLOCK_REALTIME, TFD_CLOEXEC | TFD_NONBLOCK);
    if (fd < 0)
        g_error("Could not create a Linux wall-clock timer: %s", g_strerror(errno));
    WallClock *clock = g_new(WallClock, 1);
    *clock = (WallClock){.fd = fd, .source = g_unix_fd_add(fd, G_IO_IN, elapsed, clock),
        .tick = tick, .data = data};
    return clock;
}

void wall_clock_arm(WallClock *clock, gint64 when)
{
    struct itimerspec spec = {.it_value = {when / G_USEC_PER_SEC, when % G_USEC_PER_SEC * 1000}};
    if (timerfd_settime(clock->fd, TFD_TIMER_ABSTIME | TFD_TIMER_CANCEL_ON_SET, &spec, NULL) < 0) {
        if (errno != ECANCELED)
            g_error("Could not set the Linux wall-clock timer: %s", g_strerror(errno));
        /* settime has armed the new deadline and consumed a pending clock-change notice. */
        if (!clock->changed_source)
            clock->changed_source = g_idle_add(clock_changed, clock);
    }
}

void wall_clock_free(WallClock *clock)
{
    g_source_remove(clock->source);
    g_clear_handle_id(&clock->changed_source, g_source_remove);
    close(clock->fd);
    g_free(clock);
}

static GDateTime *midnight(GDateTime *time, GTimeZone *zone)
{
    return g_date_time_new(zone, g_date_time_get_year(time), g_date_time_get_month(time),
        g_date_time_get_day_of_month(time), 0, 0, 0);
}

static GDateTime *shanghai_date(const char *date, GTimeZone *zone)
{
    if (!date)
        return NULL;
    g_autofree char *iso = g_strconcat(date, "T00:00:00", NULL);
    return g_date_time_new_from_iso8601(iso, zone);
}

gint64 wall_clock_coverage_end(const char *covered_through)
{
    if (!covered_through)
        return 0;
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    g_autoptr(GDateTime) last = shanghai_date(covered_through, zone);
    g_autoptr(GDateTime) expires = last ? g_date_time_add_days(last, 1) : NULL;
    return expires ? g_date_time_to_unix_usec(expires) : 0;
}

gint64 wall_clock_refresh(gint64 now, const char *generated_at, const char *term_boundary,
                          const char *covered_through)
{
    g_autoptr(GTimeZone) zone = g_time_zone_new_identifier("Asia/Shanghai");
    g_autoptr(GDateTime) utc = g_date_time_new_from_unix_utc(now / G_USEC_PER_SEC);
    g_autoptr(GDateTime) local = g_date_time_to_timezone(utc, zone);
    g_autoptr(GDateTime) generated = generated_at ? g_date_time_new_from_iso8601(generated_at, zone) : NULL;
    g_autoptr(GDateTime) generated_local = generated ? g_date_time_to_timezone(generated, zone) : NULL;
    g_autoptr(GDateTime) today = midnight(local, zone);
    g_autoptr(GDateTime) start = midnight(generated_local ? generated_local : local, zone);
    /* Older snapshots lacked an explicit date and covered 14 calendar days. */
    g_autoptr(GDateTime) renewal = g_date_time_add_days(start, 13);
    g_autoptr(GDateTime) tomorrow = g_date_time_add_days(today, 1);
    gint64 refresh = MAX(g_date_time_to_unix_usec(tomorrow), g_date_time_to_unix_usec(renewal));
    gint64 expires = wall_clock_coverage_end(covered_through);
    if (expires)
        refresh = expires > now ? expires : g_date_time_to_unix_usec(tomorrow);
    g_autoptr(GDateTime) date = shanghai_date(term_boundary, zone);
    gint64 boundary = date ? g_date_time_to_unix_usec(date) : 0;
    if (boundary > now)
        refresh = MIN(refresh, boundary);
    return refresh;
}
