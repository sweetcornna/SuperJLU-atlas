package io.github.sweetcornna.superjlu;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.widget.RemoteViews;
import io.github.sweetcornna.superjlu.ui.WidgetRenderer;
import org.json.JSONObject;

final class Widgets {
    static final String SNAPSHOT = "widget-snapshot";
    private static final String SCHEDULE_LINK = "superjlu://tab/schedule";
    private static final int MIDNIGHT_JOB = 0x534a;
    private static final Class<?>[] PROVIDERS = {TodayWidget.class, NextWidget.class, WeekWidget.class};

    static void publish(ShellApp app, JSONObject data) throws Exception {
        publish(app, data, null);
    }

    static void publish(ShellApp app, JSONObject data, Long basis) throws Exception {
        WidgetSnapshot snapshot = WidgetSnapshot.parse(data);
        app.store.withLock(() -> {
            app.store.publishLocked(SNAPSHOT, basis, data);
            refreshLocked(app, snapshot);
            ensureMidnight(app);
            return null;
        });
    }

    static WidgetSnapshot load(ShellApp app) throws Exception {
        return app.store.withLock(() -> loadLocked(app));
    }

    static WidgetSnapshot loadLocked(ShellApp app) {
        try {
            Object stored = app.store.publicationLocked(SNAPSHOT).payload();
            if (stored instanceof JSONObject data) return WidgetSnapshot.parse(data);
        } catch (Exception error) {
            Log.e("SuperJLUWidget", "Could not read schedule snapshot", error);
        }
        return WidgetSnapshot.empty();
    }

    static void restore(ShellApp app) throws Exception {
        try {
            refresh(app);
        } finally {
            Reminders.deliver(app);
        }
    }

    static void refresh(ShellApp app) throws Exception {
        app.store.withLock(() -> {
            refreshLocked(app, loadLocked(app));
            return null;
        });
    }

    private static void refreshLocked(ShellApp app, WidgetSnapshot data) throws Exception {
        long began = SystemClock.elapsedRealtime();
        long now = System.currentTimeMillis();
        var rendered = render(app, data, now);
        var alarms = app.getSystemService(AlarmManager.class);
        var tick = tick(app);
        boolean lock = Boolean.TRUE.equals(app.store.pref("lockscreennextclass"));
        long next = data.nextBoundary(now);
        boolean hasSnapshot = data.hasSchedule() || !data.needsUpdate(now);
        if (hasSnapshot && (rendered.count() != 0 || lock)) {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, tick);
        } else alarms.cancel(tick);
        Reminders.lockscreen(app, lock ? data.next(now) : null, now);
        Reminders.scheduleUpdate(app, hasSnapshot && (rendered.needsUpdate() || lock && data.needsWeekUpdate(now)),
                data.coverageEnd());
        Log.i("SuperJLUWidget", "widgets=" + rendered.count() + " next=" + next
                + " render_ms=" + (SystemClock.elapsedRealtime() - began));
    }

    static void clear(Context context) {
        context.getSystemService(AlarmManager.class).cancel(tick(context));
        render(context, WidgetSnapshot.empty(), System.currentTimeMillis());
    }

    private static PendingIntent tick(Context context) {
        return PendingIntent.getBroadcast(context, 0,
                new Intent(context, WidgetReceiver.class).setAction(WidgetReceiver.TICK), PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent openCourseRow(Context context) {
        var intent = new Intent(context, MainActivity.class).setAction(Intent.ACTION_VIEW)
                .setData(Uri.parse(SCHEDULE_LINK)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent,
                Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
    }

    private record Rendering(int count, boolean needsUpdate) {}

    @SuppressWarnings("deprecation") // The collection service also serves API 24–30.
    private static Rendering render(Context context, WidgetSnapshot data, long now) {
        var manager = AppWidgetManager.getInstance(context);
        int total = 0;
        boolean updateForWidget = false;
        for (int kind = 0; kind < PROVIDERS.length; kind++) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(context, PROVIDERS[kind]));
            total += ids.length;
            if (ids.length != 0) {
                updateForWidget |= kind == WidgetRenderer.TODAY ? data.needsUpdate(now) : data.needsWeekUpdate(now);
            }
            for (int id : ids) {
                RemoteViews views = WidgetRenderer.render(context, kind, data, now);
                views.setOnClickPendingIntent(R.id.widget_root, Reminders.open(context, SCHEDULE_LINK));
                if (kind != WidgetRenderer.NEXT) {
                    var rows = new Intent(context, WidgetRows.class)
                            .setData(new Uri.Builder().scheme("superjlu").authority("widget")
                                    .appendPath(Integer.toString(kind)).appendPath(Integer.toString(id)).build());
                    views.setRemoteAdapter(R.id.widget_rows, rows);
                    views.setEmptyView(R.id.widget_rows, R.id.widget_empty);
                    views.setPendingIntentTemplate(R.id.widget_rows, openCourseRow(context));
                }
                manager.updateAppWidget(id, views);
                if (kind != WidgetRenderer.NEXT) manager.notifyAppWidgetViewDataChanged(id, R.id.widget_rows);
            }
        }
        return new Rendering(total, updateForWidget);
    }

    static void ensureMidnight(Context context) {
        if (context.getSystemService(JobScheduler.class).getPendingJob(MIDNIGHT_JOB) == null) scheduleMidnight(context);
    }

    static void scheduleMidnight(Context context) {
        long now = System.currentTimeMillis();
        long delay = SchoolTime.nextMidnight(now) - now;
        var service = new ComponentName(context, MidnightJob.class);
        context.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(MIDNIGHT_JOB, service)
                .setMinimumLatency(delay).setOverrideDeadline(delay + 15 * 60_000L).build());
    }
}
