package io.github.sweetcornna.superjlu;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Debug;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;

public final class HostRegression extends Instrumentation {
    private String name;
    private MainActivity activity;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        name = arguments.getString("case");
        start();
    }

    @Override public void onStart() {
        var result = new Bundle();
        try {
            switch (name) {
                case "R3A-3" -> startupFailureRevealsPage();
                case "R3A-4" -> corruptSnapshotDoesNotBlockReminder();
                case "R3A-5" -> termBoundaryAndSnapshotSize();
                case "R3A-6" -> bridgeReportsFailedRenameAndDelete();
                case "R3A-7" -> rendererCrashKeepsHost();
                case "R3A-9" -> expiredRemindersAreDiscarded();
                case "R3A-10" -> appLinkOpensBrowser();
                case "R3A-11" -> exportSurvivesActivityRecreation();
                default -> throw new AssertionError("Unknown case " + name);
            }
            result.putString("stream", "\nPASS " + name + "\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("stream", "\nFAIL " + name + "\n" + android.util.Log.getStackTraceString(error));
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private MainActivity launch() {
        activity = (MainActivity) startActivitySync(new Intent(getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra("superjlu.simulatorPort", 18767)
                .putExtra("superjlu.testCase", "quiet"));
        return activity;
    }

    private SystemOperations operations() {
        return new SystemOperations(activity);
    }

    private JSONObject bridge(HostProtocol protocol, String op, Object... args) throws Exception {
        var responses = new ArrayBlockingQueue<JSONObject>(1);
        String request = new JSONObject().put("id", 1).put("op", op)
                .put("args", new JSONArray(Arrays.asList(args))).toString();
        runOnMainSync(() -> protocol.receive(request, responses::add));
        JSONObject reply = responses.poll(5, TimeUnit.SECONDS);
        check(reply != null, "Bridge did not reply to " + op);
        return reply;
    }

    private void startupFailureRevealsPage() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "ui.failed").getBoolean("ok"), "ui.failed was rejected");
        waitFor(() -> {
            var result = new boolean[1];
            runOnMainSync(() -> {
                var splash = ((ViewGroup) activity.web.getParent()).getChildAt(1);
                result[0] = splash.getVisibility() == View.GONE;
            });
            return result[0];
        });
    }

    private ShellApp app() {
        return (ShellApp) getTargetContext().getApplicationContext();
    }

    private void corruptSnapshotDoesNotBlockReminder() throws Exception {
        var app = app();
        var file = new File(app.getFilesDir(), "host/widget-snapshot.enc");
        app.state.submit(() -> {
            app.store.internal("reminders", new JSONArray().put(reminder("restore", -1)));
            try (var out = new FileOutputStream(file)) { out.write(0); }
            return null;
        }).get();
        try {
            app.sendBroadcast(new Intent(app, WidgetReceiver.class).setAction("local-test-restore"));
            waitFor(() -> notification("restore") != null);
        } finally {
            check(file.delete(), "failed to clean up test snapshot");
        }
    }

    private void termBoundaryAndSnapshotSize() throws Exception {
        var app = app();
        long now = System.currentTimeMillis();
        var raw = new JSONArray();
        var data = new JSONObject().put("v", 2).put("timezone", "Asia/Shanghai")
                .put("generatedAt", Instant.ofEpochMilli(now).toString())
                .put("termStart", "2026-01-01").put("termBoundary", WidgetSnapshot.date(now, "yyyy-MM-dd"))
                .put("theme", new JSONObject()).put("strings", new JSONObject()).put("exams", new JSONArray())
                .put("sessions", raw);
        var row = new JSONObject().put("title", "数据库系统").put("place", "教室")
                .put("color", "#a05030").put("teacher", "测试教师")
                .put("periods", new JSONArray().put(1).put(2)).put("week", 15)
                .put("start", Instant.ofEpochMilli(now + 60_000).toString())
                .put("end", Instant.ofEpochMilli(now + 120_000).toString());
        int regularRows = (256 * 1024 - data.toString().getBytes(StandardCharsets.UTF_8).length - 512)
                / (row.toString().getBytes(StandardCharsets.UTF_8).length + 1);
        for (int i = 0; i < regularRows; i++) raw.put(row);
        row = new JSONObject(row.toString()).put("title", "");
        raw.put(row);
        row.put("title", "x".repeat(256 * 1024 - data.toString().getBytes(StandardCharsets.UTF_8).length));
        check(data.toString().getBytes(StandardCharsets.UTF_8).length == 256 * 1024, "fixture size");
        app.state.submit(() -> { Widgets.publish(app, data); return null; }).get();
        var elapsed = new long[11];
        long allocated = 0;
        WidgetSnapshot snapshot = null;
        for (int i = 0; i <= elapsed.length; i++) {
            if (i == 1) allocated = Long.parseLong(Debug.getRuntimeStat("art.gc.bytes-allocated"));
            long start = SystemClock.elapsedRealtimeNanos();
            snapshot = app.state.submit(() -> Widgets.load(app)).get();
            if (i > 0) elapsed[i - 1] = (SystemClock.elapsedRealtimeNanos() - start) / 1000;
        }
        allocated = (Long.parseLong(Debug.getRuntimeStat("art.gc.bytes-allocated")) - allocated) / elapsed.length;
        Arrays.sort(elapsed);
        android.util.Log.i("SuperJLURegression", "snapshot bytes=262144 rows=" + raw.length()
                + " median_us=" + elapsed[elapsed.length / 2] + " max_us=" + elapsed[elapsed.length - 1]
                + " allocated_per_read_bytes=" + allocated);
        check(snapshot.next(now) == null && snapshot.today(now).isEmpty(), "expired snapshot still displayed");
        waitFor(() -> notification(null) != null);
    }

    private void bridgeReportsFailedRenameAndDelete() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        var directory = new File(activity.getFilesDir(), "store/regression-io.enc");
        var child = new File(directory, "child");
        check(directory.mkdirs(), "test directory already exists");
        check(child.createNewFile(), "fixture child");
        try {
            var write = bridge(protocol, "store.set", "regression-io", 123);
            var delete = bridge(protocol, "store.delete", "regression-io");
            check(!write.getBoolean("ok") && "io".equals(write.getJSONObject("error").getString("code")), write.toString());
            check(!delete.getBoolean("ok") && "io".equals(delete.getJSONObject("error").getString("code")), delete.toString());
        } finally {
            check(child.delete() && directory.delete(), "fixture cleanup");
        }
    }

    private void rendererCrashKeepsHost() throws Exception {
        launch();
        WebView old = activity.web;
        runOnMainSync(() -> old.loadUrl("chrome://crash"));
        waitFor(() -> activity.web != old);
        waitFor(() -> {
            var result = new boolean[1];
            runOnMainSync(() -> result[0] = activity.web != null && activity.web.getTitle() != null);
            return result[0];
        });
    }

    private JSONObject reminder(String id, long minutes) throws Exception {
        return new JSONObject().put("id", id).put("title", id).put("body", "本地回归")
                .put("at", Instant.ofEpochMilli(System.currentTimeMillis() + minutes * 60_000).toString());
    }

    private Notification notification(String tag) {
        var manager = app().getSystemService(NotificationManager.class);
        for (var item : manager.getActiveNotifications()) {
            if (tag == null ? "打开 SuperJLU 更新课表".contentEquals(item.getNotification().extras
                    .getCharSequence(Notification.EXTRA_TITLE, "")) : tag.equals(item.getTag())) {
                return item.getNotification();
            }
        }
        return null;
    }

    private void expiredRemindersAreDiscarded() throws Exception {
        var app = app();
        app.state.submit(() -> {
            app.store.internal("reminders", new JSONArray().put(reminder("expired", -120)).put(reminder("due", -1)));
            Reminders.deliver(app);
            return null;
        }).get();
        waitFor(() -> notification("due") != null);
        check(notification("expired") == null, "posted two-hour-old reminder");
        check((notification("due").flags & Notification.FLAG_ONLY_ALERT_ONCE) != 0, "same reminder may alert again");
        check(app.state.submit(() -> ((JSONArray) app.store.internal("reminders")).length()).get() == 0,
                "due notifications are still queued");
    }

    private void appLinkOpensBrowser() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "open.url", "http://127.0.0.1:18766/external").getBoolean("ok"), "open.url failed");
        waitFor(() -> {
            try (var file = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
                    getUiAutomation().executeShellCommand("dumpsys activity activities"))) {
                var top = new String(file.readAllBytes(), StandardCharsets.UTF_8).lines()
                        .filter(line -> line.contains("topResumedActivity")).findFirst().orElse("");
                return top.contains("browser") || top.contains("chrome");
            }
        });
    }

    private void exportSurvivesActivityRecreation() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        var recreated = addMonitor(MainActivity.class.getName(), null, false);
        byte[] payload = "回归测试\n".getBytes(StandardCharsets.UTF_8);
        var request = WireJson.object("id", 13, "op", "file.save", "args", new JSONArray().put(
                WireJson.object("name", "R3A-11.txt", "mime", "text/plain", "data", WireJson.base64(payload))));
        runOnMainSync(() -> protocol.receive(request.toString(), ignored -> {}));
        waitFor(() -> !activity.hasWindowFocus());
        runOnMainSync(activity::recreate);
        MainActivity fresh = (MainActivity) waitForMonitorWithTimeout(recreated, 5000);
        check(fresh != null && activity != fresh, "Activity was not recreated");
        // The instrumentation provider offers a writable destination inside Atlas's sandbox.
        var target = Uri.parse("content://" + getContext().getPackageName() + ".fixture/output");
        runOnMainSync(() -> fresh.onActivityResult(42, Activity.RESULT_OK, new Intent().setData(target)));
        waitFor(() -> {
            try (var input = app().getContentResolver().openInputStream(target)) {
                return Arrays.equals(payload, input.readAllBytes());
            }
        });
    }

    private void waitFor(Callable<Boolean> predicate) throws Exception {
        long end = SystemClock.elapsedRealtime() + 5000;
        do {
            if (predicate.call()) return;
            SystemClock.sleep(50);
        } while (SystemClock.elapsedRealtime() < end);
        throw new AssertionError(name + " condition did not become true");
    }

    private static void check(boolean condition, String error) {
        if (!condition) throw new AssertionError(error);
    }
}
