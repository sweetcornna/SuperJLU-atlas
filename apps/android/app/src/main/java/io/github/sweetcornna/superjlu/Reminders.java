package io.github.sweetcornna.superjlu;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;

final class Reminders {
    private static final String CHANNEL = "reminders";
    private static final String NOTICES_CHANNEL = "notice-updates";
    private static final String NEXT_CHANNEL = "next-class";
    private static final int POST_ID = 1;
    private static final int LOCK_ID = 2;
    private static final int SCHEDULE_UPDATE_ID = 3;
    private static final long CLASS_START_GRACE_MS = 10 * 60_000L;
    private static final java.util.regex.Pattern CLASS_TIME =
            java.util.regex.Pattern.compile("^([01]\\d|2[0-3]):([0-5]\\d)(?:$| · )");

    static void createChannels(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        manager(context).createNotificationChannels(java.util.Arrays.asList(
                new NotificationChannel(CHANNEL, context.getString(R.string.notif_reminders), NotificationManager.IMPORTANCE_DEFAULT),
                new NotificationChannel(NOTICES_CHANNEL, context.getString(R.string.notif_notices), NotificationManager.IMPORTANCE_DEFAULT),
                new NotificationChannel(NEXT_CHANNEL, context.getString(R.string.notif_next_class), NotificationManager.IMPORTANCE_LOW)));
    }

    static PendingIntent open(Context context, String link) {
        var intent = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (link.startsWith("superjlu://")) intent.setAction(Intent.ACTION_VIEW).setData(Uri.parse(link));
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    static void replace(ShellApp app, JSONArray list) throws Exception {
        var ids = new java.util.HashSet<String>();
        var future = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < list.length(); i++) {
            JSONObject reminder = list.getJSONObject(i);
            if (!ids.add(reminder.getString("id"))) throw new IllegalArgumentException("通知 ID 重复");
            reminder.getString("title");
            reminder.getString("body");
            if (SchoolTime.parse(reminder.getString("at")) > now) future.put(reminder);
        }
        app.store.internal(CHANNEL, future);
        arm(app, future);
    }

    static void deliver(ShellApp app) throws Exception {
        deliver(app, System.currentTimeMillis());
    }

    static void deliver(ShellApp app, long now) throws Exception {
        Object stored = app.store.internal(CHANNEL);
        if (!(stored instanceof JSONArray queue)) return;
        var future = new JSONArray();
        var due = new java.util.ArrayList<JSONObject>();
        for (int i = 0; i < queue.length(); i++) {
            JSONObject reminder = queue.getJSONObject(i);
            long at = SchoolTime.parse(reminder.getString("at"));
            if (at > now) future.put(reminder);
            else if (now <= classStart(reminder, at) + CLASS_START_GRACE_MS) due.add(reminder);
        }
        // Consume each due ID on disk before alerting, so a restart cannot ring twice.
        if (future.length() != queue.length()) app.store.internal(CHANNEL, future);
        arm(app, future);
        if (manager(app).areNotificationsEnabled()) {
            for (JSONObject reminder : due) post(app, reminder, CHANNEL, R.color.sj_accent);
        }
    }

    private static long classStart(JSONObject reminder, long at) {
        // The core puts the Shanghai class time before the place, including in pre-upgrade queues.
        var time = CLASS_TIME.matcher(reminder.optString("body"));
        if (!"class-reminders".equals(reminder.optString("threadId")) || !time.find()) return at;
        long offset = (Integer.parseInt(time.group(1)) * 60L + Integer.parseInt(time.group(2))) * 60_000L;
        long start = SchoolTime.today(at) + offset;
        return start < at - Math.floorMod(at, 60_000L) ? SchoolTime.nextMidnight(at) + offset : start;
    }

    private static void arm(Context context, JSONArray pending) throws Exception {
        var alarm = context.getSystemService(AlarmManager.class);
        var tick = tick(context);
        long earliest = Long.MAX_VALUE;
        for (int i = 0; i < pending.length(); i++) {
            earliest = Math.min(earliest, SchoolTime.parse(pending.getJSONObject(i).getString("at")));
        }
        if (earliest == Long.MAX_VALUE) {
            alarm.cancel(tick);
            return;
        }
        boolean exact = Build.VERSION.SDK_INT < 31 || alarm.canScheduleExactAlarms();
        if (exact) alarm.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, earliest, tick);
        else alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, earliest, tick);
        if (BuildConfig.DEBUG) Log.i("SuperJLUReminder", "scheduled=" + pending.length() + " exact=" + exact + " next=" + earliest);
    }

    private static PendingIntent tick(Context context) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, ReminderReceiver.class),
                PendingIntent.FLAG_IMMUTABLE);
    }

    static void clear(Context context) {
        context.getSystemService(AlarmManager.class).cancel(tick(context));
        manager(context).cancelAll();
    }

    static void show(Context context, JSONObject data) throws Exception {
        if (!manager(context).areNotificationsEnabled()) throw new HostFailure("denied", "通知权限未授予");
        post(context, data, NOTICES_CHANNEL, R.color.sj_accent);
    }

    private static void post(Context context, JSONObject data, String channel, int color) throws Exception {
        String id = data.getString("id");
        String title = data.getString("title"), body = data.getString("body");
        var builder = builder(context, channel, NotificationManager.IMPORTANCE_DEFAULT)
                .setColor(context.getColor(color))
                .setContentTitle(title).setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open(context, data.optString("deepLink")))
                .setOnlyAlertOnce(true).setAutoCancel(true);
        if (!data.isNull("threadId")) builder.setGroup(data.getString("threadId"));
        manager(context).notify(id, POST_ID, builder.build());
    }

    static void scheduleUpdate(ShellApp context, boolean needed, long coverageEnd) throws Exception {
        var manager = manager(context);
        if (!needed || !manager.areNotificationsEnabled()
                || Build.VERSION.SDK_INT >= 26
                && manager.getNotificationChannel(NEXT_CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            manager.cancel(SCHEDULE_UPDATE_ID);
            return;
        }
        if (!context.store.recordScheduleNotice(coverageEnd)) return;
        var notice = builder(context, NEXT_CHANNEL, NotificationManager.IMPORTANCE_LOW)
                .setContentTitle(WidgetSnapshot.UPDATE_PROMPT)
                .setContentIntent(open(context, "superjlu://tab/schedule"))
                .setOnlyAlertOnce(true).setAutoCancel(true);
        manager.notify(SCHEDULE_UPDATE_ID, notice.build());
    }

    static void lockscreen(Context context, WidgetSnapshot.Session next, long now) {
        if (next == null || !manager(context).areNotificationsEnabled()) {
            manager(context).cancel(LOCK_ID);
            return;
        }
        long edge = next.start() > now ? next.start() : next.end();
        var builder = builder(context, NEXT_CHANNEL, NotificationManager.IMPORTANCE_LOW)
                .setColor(context.getColor(R.color.sj_accent))
                .setContentTitle(next.title())
                .setContentText(WidgetSnapshot.date(next.start(), "MM/dd HH:mm") + " · " + next.place())
                .setContentIntent(open(context, "superjlu://tab/schedule"))
                .setOnlyAlertOnce(true).setOngoing(true).setShowWhen(true).setWhen(edge)
                .setUsesChronometer(true).setChronometerCountDown(true);
        manager(context).notify(LOCK_ID, builder.build());
    }

    private static NotificationManager manager(Context c) {
        return c.getSystemService(NotificationManager.class);
    }

    @SuppressWarnings("deprecation")
    private static Notification.Builder builder(Context c, String channel, int priority) {
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            builder = new Notification.Builder(c, channel);
        } else {
            builder = new Notification.Builder(c)
                    .setPriority(priority == NotificationManager.IMPORTANCE_LOW ? Notification.PRIORITY_LOW : Notification.PRIORITY_DEFAULT);
        }
        return builder.setSmallIcon(R.drawable.notif_icon).setVisibility(Notification.VISIBILITY_PRIVATE);
    }
}
