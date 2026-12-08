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
import android.os.SystemClock;
import android.util.Log;
import android.widget.RemoteViews;
import io.github.sweetcornna.superjlu.ui.WidgetRenderer;
import org.json.JSONObject;

final class Widgets {
    private static final String SNAPSHOT = "widget-snapshot";
    private static final int MIDNIGHT_JOB = 0x534a;
    private static final Class<?>[] PROVIDERS = {TodayWidget.class, NextWidget.class, WeekWidget.class};

    static void publish(ShellApp app, JSONObject data) throws Exception {
        WidgetSnapshot snapshot = WidgetSnapshot.parse(data);
        app.store.internal(SNAPSHOT, data);
        refresh(app, snapshot);
        ensureMidnight(app);
    }

    static WidgetSnapshot load(ShellApp app) {
        try {
            Object stored = app.store.internal(SNAPSHOT);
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
        refresh(app, load(app));
    }

    @SuppressWarnings("deprecation") // The collection service also serves API 24–30.
    private static void refresh(ShellApp app, WidgetSnapshot data) throws Exception {
        long began = SystemClock.elapsedRealtime();
        long now = System.currentTimeMillis();
        var manager = AppWidgetManager.getInstance(app);
        int total = 0;
        boolean updateForWidget = false;
        for (int kind = 0; kind < PROVIDERS.length; kind++) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(app, PROVIDERS[kind]));
            total += ids.length;
            if (ids.length != 0) {
                updateForWidget |= kind == WidgetRenderer.TODAY ? data.needsUpdate(now) : data.needsWeekUpdate(now);
            }
            for (int id : ids) {
                RemoteViews views = WidgetRenderer.render(app, kind, data, now);
                views.setOnClickPendingIntent(R.id.widget_root, Reminders.open(app, "superjlu://tab/schedule"));
                if (kind != WidgetRenderer.NEXT) {
                    var rows = new Intent(app, WidgetRows.class)
                            .setData(new Uri.Builder().scheme("superjlu").authority("widget")
                                    .appendPath(Integer.toString(kind)).appendPath(Integer.toString(id)).build());
                    views.setRemoteAdapter(R.id.widget_rows, rows);
                    views.setEmptyView(R.id.widget_rows, R.id.widget_empty);
                }
                manager.updateAppWidget(id, views);
                if (kind != WidgetRenderer.NEXT) manager.notifyAppWidgetViewDataChanged(id, R.id.widget_rows);
            }
        }
        var alarms = app.getSystemService(AlarmManager.class);
        var tick = PendingIntent.getBroadcast(app, 0,
                new Intent(app, WidgetReceiver.class).setAction(WidgetReceiver.TICK), PendingIntent.FLAG_IMMUTABLE);
        boolean lock = Boolean.TRUE.equals(app.store.pref("lockscreennextclass"));
        long next = data.nextBoundary(now);
        if (total != 0 || lock) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, tick);
        else alarms.cancel(tick);
        Reminders.lockscreen(app, lock ? data.next(now) : null, now);
        Reminders.scheduleUpdate(app, updateForWidget || lock && data.needsWeekUpdate(now), data.coverageEnd());
        Log.i("SuperJLUWidget", "widgets=" + total + " next=" + next + " render_ms=" + (SystemClock.elapsedRealtime() - began));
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
