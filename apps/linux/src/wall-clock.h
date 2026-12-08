#pragma once

#include <glib.h>

typedef struct WallClock WallClock;
typedef void (*WallClockTick)(gboolean changed, gpointer data);

WallClock *wall_clock_new(WallClockTick tick, gpointer data);
void wall_clock_arm(WallClock *clock, gint64 when);
void wall_clock_free(WallClock *clock);
gint64 wall_clock_coverage_end(const char *covered_through);
gint64 wall_clock_refresh(gint64 now, const char *generated_at, const char *term_boundary,
                          const char *covered_through);
