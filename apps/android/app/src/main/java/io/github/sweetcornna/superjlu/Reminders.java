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
import android.os.Bundle;
import android.util.Log;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

final class Reminders {
    static final String PLAN = "reminders";
    private static final String NOTICES_CHANNEL = "notice-updates";
    private static final String NEXT_CHANNEL = "next-class";
    private static final String SCHEDULED_EXTRA = "io.github.sweetcornna.superjlu.SCHEDULED";
    private static final int POST_ID = 1;
    private static final int LOCK_ID = 2;
    private static final int SCHEDULE_UPDATE_ID = 3;
    private static final long GRACE_MS = 10 * 60_000L;
    private static final long MAX_INEXACT_WINDOW_MS = 60 * 60_000L;
    private static final java.util.regex.Pattern CLASS_TIME =
            java.util.regex.Pattern.compile("^([01]\\d|2[0-3]):([0-5]\\d)(?:$| · )");

    static void createChannels(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        manager(context).createNotificationChannels(java.util.Arrays.asList(
                new NotificationChannel(PLAN, context.getString(R.string.notif_reminders), NotificationManager.IMPORTANCE_DEFAULT),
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
        replace(app, list, null);
    }

    static void replace(ShellApp app, JSONArray list, Long basis) throws Exception {
        var ids = new HashSet<String>();
        var unexpired = new HashSet<String>();
        var pending = new JSONArray();
        var late = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < list.length(); i++) {
            JSONObject reminder = list.getJSONObject(i);
            String id = reminder.getString("id");
            if (!ids.add(id)) throw new IllegalArgumentException("通知 ID 重复");
            reminder.getString("title");
            reminder.getString("body");
            boolean valid = reminder.isNull("expiresAt") || SchoolTime.parse(reminder.getString("expiresAt")) > now;
            if (valid) unexpired.add(id);
            if (SchoolTime.parse(reminder.getString("at")) > now) pending.put(reminder);
            else if (valid) late.put(reminder);
        }
        app.store.withLock(() -> {
            int futureCount = pending.length();
            // A cold WebView can publish before the first frame restores reminders.
            if (late.length() != 0 && app.store.publicationLocked(PLAN).payload() instanceof JSONArray previous) {
                var waiting = new HashSet<String>();
                for (int i = 0; i < previous.length(); i++) {
                    waiting.add(previous.getJSONObject(i).getString("id"));
                }
                for (int i = 0; i < late.length(); i++) {
                    JSONObject reminder = late.getJSONObject(i);
                    if (waiting.contains(reminder.getString("id"))) pending.put(reminder);
                }
            }
            app.store.publishLocked(PLAN, basis, pending);
            cancelRemoved(app, unexpired);
            long publishedAt = System.currentTimeMillis();
            if (pending.length() > futureCount) deliverLocked(app, publishedAt);
            else arm(app, pending, publishedAt);
            return null;
        });
    }

    private static void cancelRemoved(Context context, Set<String> retained) {
        var manager = manager(context);
        for (var item : manager.getActiveNotifications()) {
            if (item.getId() != POST_ID || item.getTag() == null || retained.contains(item.getTag())) continue;
            var notification = item.getNotification();
            boolean reminder = Build.VERSION.SDK_INT >= 26 ? PLAN.equals(notification.getChannelId())
                    : notification.extras.getBoolean(SCHEDULED_EXTRA)
                    || "class-reminders".equals(notification.getGroup()); // Posted by a previous build on API 24–25.
            if (reminder) manager.cancel(item.getTag(), POST_ID);
        }
    }

    static void deliver(ShellApp app) throws Exception {
        app.store.withLock(() -> {
            deliverLocked(app, System.currentTimeMillis());
            return null;
        });
    }

    static void deliver(ShellApp app, long now) throws Exception {
        app.store.withLock(() -> {
            deliverLocked(app, now);
            return null;
        });
    }

    private static void deliverLocked(ShellApp app, long now) throws Exception {
        var publication = app.store.publicationLocked(PLAN);
        if (!(publication.payload() instanceof JSONArray queue)) {
            app.getSystemService(AlarmManager.class).cancel(tick(app));
            return;
        }
        var future = new JSONArray();
        var due = new java.util.ArrayList<JSONObject>();
        boolean exact = exact(app.getSystemService(AlarmManager.class));
        WidgetSnapshot snapshot = null;
        for (int i = 0; i < queue.length(); i++) {
            JSONObject reminder = queue.getJSONObject(i);
            long at = SchoolTime.parse(reminder.getString("at"));
            if (at > now) {
                future.put(reminder);
                continue;
            }
            long start = classStart(reminder, at);
            boolean isClass = "class-reminders".equals(reminder.optString("threadId"));
            long last = start + GRACE_MS;
            if (!reminder.isNull("expiresAt")) {
                last = SchoolTime.parse(reminder.getString("expiresAt")) - 1;
            } else if (!exact && isClass) {
                if (snapshot == null) snapshot = Widgets.loadLocked(app);
                // Old plans may have no matching snapshot (for example, while showing demo data).
                long end = snapshot.classEnd(start, reminder.getString("title"), reminder.getString("body"));
                last = end == 0 ? Math.max(last, at + MAX_INEXACT_WINDOW_MS) : end - 1;
            }
            if (now <= last) {
                if (isClass && now > start) {
                    reminder = new JSONObject(reminder.toString()).put("body",
                            "已开课 " + (now - start) / 60_000 + " 分钟 · " + reminder.getString("body"));
                }
                due.add(reminder);
            }
        }
        // Consume each due ID on disk before alerting, so a restart cannot ring twice.
        if (publication.generation() != app.store.revisionBase()) return;
        if (future.length() != queue.length()) {
            app.store.writePublicationLocked(PLAN, new HostStore.Publication(publication.generation(), publication.basis(), future));
        }
        arm(app, future, now);
        if (manager(app).areNotificationsEnabled()) {
            for (JSONObject reminder : due) post(app, reminder, PLAN, R.color.sj_accent);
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

    private static void arm(Context context, JSONArray pending, long now) throws Exception {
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
        boolean exact = exact(alarm);
        long wake = exact ? earliest : inexactWake(earliest, now);
        if (exact) alarm.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, wake, tick);
        else alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, wake, tick);
        if (BuildConfig.DEBUG) Log.i("SuperJLUReminder", "scheduled=" + pending.length() + " exact=" + exact + " next=" + earliest);
    }

    private static boolean exact(AlarmManager alarm) {
        return Build.VERSION.SDK_INT < 31 || alarm.canScheduleExactAlarms();
    }

    private static long inexactWake(long due, long now) {
        // Android adds up to 0.75 × futurity. Solve for a wake whose window
        // ends by due + 10 min. Early wakes reread the plan without consuming it.
        long deadline = due + GRACE_MS;
        return Math.min(due, now + (deadline - now) * 4 / 7);
    }

    private static PendingIntent tick(Context context) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, ReminderReceiver.class),
                PendingIntent.FLAG_IMMUTABLE);
    }

    static void clear(Context context, JSONArray posted) throws Exception {
        context.getSystemService(AlarmManager.class).cancel(tick(context));
        var manager = manager(context);
        for (int i = 0; i < posted.length(); i++) {
            String tag = posted.getString(i);
            if (tag.startsWith("tag:")) manager.cancel(tag.substring(4), POST_ID);
            else if (tag.equals(Integer.toString(LOCK_ID))) manager.cancel(LOCK_ID);
            else if (tag.equals(Integer.toString(SCHEDULE_UPDATE_ID))) manager.cancel(SCHEDULE_UPDATE_ID);
        }
        manager.cancelAll(); // Also covers notifications posted by an older build.
    }

    static void show(ShellApp app, JSONObject data) throws Exception {
        show(app, data, null);
    }

    static void show(ShellApp app, JSONObject data, Long expectedGeneration) throws Exception {
        app.store.withLock(() -> {
            if (expectedGeneration != null && expectedGeneration != app.store.revisionBase()) {
                throw new HostFailure("conflict", "通知所属档案已更新");
            }
            if (!manager(app).areNotificationsEnabled()) throw new HostFailure("denied", "通知权限未授予");
            post(app, data, NOTICES_CHANNEL, R.color.sj_accent);
            return null;
        });
    }

    private static void post(ShellApp context, JSONObject data, String channel, int color) throws Exception {
        String id = data.getString("id");
        String title = data.getString("title"), body = data.getString("body");
        var builder = builder(context, channel, NotificationManager.IMPORTANCE_DEFAULT)
                .setColor(context.getColor(color))
                .setContentTitle(title).setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open(context, data.optString("deepLink")))
                .setOnlyAlertOnce(true).setAutoCancel(true);
        if (Build.VERSION.SDK_INT < 26 && PLAN.equals(channel)) {
            var extras = new Bundle();
            extras.putBoolean(SCHEDULED_EXTRA, true);
            builder.addExtras(extras);
        }
        if (!data.isNull("threadId")) builder.setGroup(data.getString("threadId"));
        context.store.rememberNotification("tag:" + id);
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
        context.store.rememberNotification(Integer.toString(SCHEDULE_UPDATE_ID));
        manager.notify(SCHEDULE_UPDATE_ID, notice.build());
    }

    static void lockscreen(ShellApp context, WidgetSnapshot.Session next, long now) throws Exception {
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
        context.store.rememberNotification(Integer.toString(LOCK_ID));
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
