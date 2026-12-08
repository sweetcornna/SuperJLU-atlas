#include "LaunchClock.h"
#include <sys/sysctl.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static uint64_t entry_ticks;

__attribute__((constructor))
static void record_entry(void) {
    entry_ticks = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
}

double superjlu_launch_elapsed_ms(void) {
    struct kinfo_proc process;
    size_t length = sizeof(process);
    int query[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid() };
    struct timeval now;
    if (sysctl(query, 4, &process, &length, NULL, 0) == 0 && length == sizeof(process)
        && process.kp_proc.p_starttime.tv_sec > 0 && gettimeofday(&now, NULL) == 0) {
        struct timeval start = process.kp_proc.p_starttime;
        return (now.tv_sec - start.tv_sec) * 1000.0 + (now.tv_usec - start.tv_usec) / 1000.0;
    }
    return (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - entry_ticks) / 1000000.0;
}
