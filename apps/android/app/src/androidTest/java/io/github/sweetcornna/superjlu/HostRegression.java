package io.github.sweetcornna.superjlu;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.Notification;
import android.app.NotificationManager;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Bundle;
import android.os.Debug;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ListView;
import android.widget.TextView;
import io.github.sweetcornna.superjlu.ui.WidgetRenderer;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.InvalidKeyException;
import java.security.UnrecoverableKeyException;
import java.time.Instant;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

public final class HostRegression extends Instrumentation {
    private String name;
    private String resetFixture;
    private String resetStep;
    private MainActivity activity;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        name = arguments.getString("case");
        resetFixture = arguments.getString("resetFixture");
        resetStep = arguments.getString("resetStep");
        start();
    }

    @Override public void onStart() {
        var result = new Bundle();
        try {
            waitForIdleSync();
            switch (name) {
                case "R3A-3" -> startupFailureRevealsPage();
                case "R3A-3-timeout" -> corruptCoreStateTimesOut();
                case "R3A-4" -> corruptSnapshotDoesNotBlockReminder();
                case "R3A-5" -> termBoundaryAndSnapshotSize();
                case "R3A-6" -> bridgeReportsFailedRenameAndDelete();
                case "R3A-7" -> rendererCrashKeepsHost();
                case "R3A-9" -> expiredRemindersAreDiscarded();
                case "R3A-10" -> appLinkOpensBrowser();
                case "R3A-11" -> exportSurvivesActivityRecreation();
                case "R5A-1" -> wrappingKeyFailuresPreserveData();
                case "R5A-2" -> inexactAlarmAllowsIdle();
                case "R5A-3" -> quarantineRetentionAndExplicitRemoval();
                case "R5A-4" -> updateNoticeOncePerCoverage();
                case "R5A-5" -> resetSurvivesUnacknowledgedPage();
                case "R5A-5-restart" -> resetReachesCoreOnRestart();
                case "R6A-1" -> ambiguousLegacyKeyLookupPreservesArchive();
                case "R6A-2" -> resetPrecedesReadReply();
                case "R6A-2-replay" -> failedResetReceiptCanReplay();
                case "R6A-3" -> sameHeaderReplacementReachesPage(false);
                case "R6A-3-marker" -> sameHeaderReplacementReachesPage(true);
                case "R6A-4" -> lateReminderUsesClassStart();
                case "R6A-4-idle" -> inexactAlarmDeliversInDoze();
                case "R7A-1" -> inexactReminderSurvivesWindow();
                case "R7A-2" -> archiveCleanupDoesNotBlockStore();
                case "R8-P3-2" -> widgetCourseRowsOpenSchedule();
                case "AN9-1" -> notificationPermissionPromptsAndReturns();
                case "S8" -> publicationUsesStoreRevision();
                case "S9" -> resetSurvivesDamagedGeneration();
                case "S10-crash" -> crashDuringClearAll();
                case "S10-replay" -> replayInterruptedClearAll();
                case "S11" -> archiveCleanupCompletionIsObservable();
                case "S14", "S14-key-missing" -> resetFromProductionErrorPage();
                case "S15" -> remindersUseExplicitExpiry();
                case "S16" -> coldPublicationKeepsOnlyUnsentLateReminders();
                case "text-scale" -> textScaleFollowsSystem();
                case "R6A-5" -> commitForgottenAccount();
                case "R6A-5-restart" -> finishForgottenAccountCleanup();
                case "R6A-6" -> damagedLegacyHeaderCannotBlockManualReset();
                case "clear-all-key-missing", "clear-all-corrupt", "clear-all-empty" -> clearAllFromWebView();
                case "S3" -> staleCasCannotCrossAReset();
                case "S7" -> silentFileChangesReachPage();
                case "v13-ui-failed-reload" -> failedPageCanReloadAndReconnect();
                case "v13-store-cas" -> versionedStoreBridge();
                case "v13-store-cas-multiprocess" -> interleavedUpdatesAcrossProcesses();
                case "v13-store-changed" -> otherStoreInstanceNotifiesPage();
                case "v13-storage-reset" -> unreadableWrappedKeyIsQuarantined();
                case "v13-storage-reset-corrupt" -> corruptArchiveStartsAndNotifiesCore();
                case "v13-csp" -> frameCspMatchesUi();
                case "v13-widget-measure" -> widgetRefreshMeasurements();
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
                .putExtra("superjlu.simulatorPort", 18766)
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
        check(bridge(protocol, "ui.failed", "init", "io").getBoolean("ok"), "ui.failed was rejected");
        waitFor(this::pageVisible);
    }

    private void failedPageCanReloadAndReconnect() throws Exception {
        startupFailureRevealsPage();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("window.previousDocument = true");
        runOnMainSync(() -> activity.web.reload());
        waitFor(() -> "true".equals(webValue("!window.previousDocument && typeof fixtureCall === 'function'")));
        webValue("fixtureCall('ui.ready').then(() => document.body.dataset.reply = 'ok'); true");
        waitFor(() -> pageVisible() && "\"ok\"".equals(webValue("document.body.dataset.reply")));
    }

    private void versionedStoreBridge() throws Exception {
        app().store = new HostStore(storeFixture());
        launch();
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "info").getJSONObject("result").getJSONArray("capabilities").toString()
                .contains("\"store-cas\""), "missing CAS capability");
        String key = "v13-" + java.util.UUID.randomUUID();
        var absent = bridge(protocol, "store.getVersioned", key).getJSONObject("result");
        check(absent.getLong("rev") == 0 && absent.isNull("value"), absent.toString());
        check(bridge(protocol, "store.set", key, "one").getBoolean("ok"), "set");
        var first = bridge(protocol, "store.getVersioned", key).getJSONObject("result");
        check(first.getLong("rev") == 1 && first.getString("value").equals("one"), first.toString());
        check(bridge(protocol, "store.compareAndSet", key, 0, "stale").isNull("result"), "stale CAS wrote");
        check(bridge(protocol, "store.compareAndSet", key, 1, 2).getLong("result") == 2, "CAS revision");
        check(bridge(protocol, "store.delete", key).getBoolean("ok"), "delete");
        var removed = bridge(protocol, "store.getVersioned", key).getJSONObject("result");
        check(removed.getLong("rev") == 3 && removed.isNull("value"), removed.toString());
        check(!bridge(protocol, "store.list").getJSONArray("result").toString().contains(key), "listed tombstone");
        check(bridge(protocol, "store.compareAndSet", key, 2, "stale").isNull("result"), "ABA after delete");
        check(bridge(protocol, "store.compareAndSet", key, 3, "recreated").getLong("result") == 4, "recreate");
    }

    private void otherStoreInstanceNotifiesPage() throws Exception {
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        var other = new HostProtocol(activity, operations());
        check(bridge(other, "store.set", "v13-notice-a", 1).getBoolean("ok"), "set a");
        check(bridge(other, "store.set", "v13-notice-b", 2).getBoolean("ok"), "set b");
        check("0".equals(webValue("fixtureEvents.length")), "dispatched before ready");
        webValue("fixtureCall('ui.ready'); true");
        waitFor(() -> "true".equals(webValue("['v13-notice-a','v13-notice-b'].every(name => "
                + "fixtureEvents.some(e => e.type === 'storeChanged' && e.names.includes(name)))")));
        webValue("fixtureCall('store.set','v13-self',1).then(() => fixtureCall('store.get','v13-self'))"
                + ".then(() => document.body.dataset.wrote = 'yes'); true");
        waitFor(() -> "\"yes\"".equals(webValue("document.body.dataset.wrote")));
        check("false".equals(webValue("fixtureEvents.some(e => e.names?.includes('v13-self'))")), "self notification");
    }

    private void staleCasCannotCrossAReset() throws Exception {
        var fixture = storeFixture();
        var writer = new HostStore(fixture);
        var reader = new HostStore(fixture);
        writer.set("sample", "old", null);
        long stale = reader.getVersioned("sample").rev();
        long staleMissing = reader.getVersioned("unused").rev();
        var record = new File(fixture.getFilesDir(), "store/sample.enc");
        damageTag(record);
        check(writer.get("sample") == JSONObject.NULL, "record was not quarantined");
        writer.set("sample", "new", null);
        check(reader.compareAndSet("sample", stale, "stale", null) == null, "old CAS overwrote the new record");
        check(reader.compareAndSet("unused", staleMissing, "stale", null) == null, "old missing-record CAS wrote");
        check("new".equals(reader.get("sample")) && reader.getVersioned("sample").rev() > stale, "revision was reused");

        writer = new HostStore(fixture);
        long previous = writer.getVersioned("sample").rev();
        writer.clearAll();
        writer.set("sample", "fresh", null);
        check(reader.compareAndSet("sample", previous, "stale", null) == null, "old CAS survived manual reset");
        check(reader.getVersioned("sample").rev() > previous, "manual reset reused a revision");

        // Resume a quarantine after its generation and record-directory move have committed.
        var control = fixture.getNoBackupFilesDir();
        var archive = new File(control, "quarantine-interrupted");
        check(archive.mkdir(), "partial quarantine directory");
        long interruptedBase = writer.getVersioned("unused").rev() + (1L << 32);
        Files.write(new File(control, "storage-reset.moving").toPath(), WireJson.object(
                "reason", "corrupt", "directory", archive.getName(), "base", interruptedBase)
                .toString().getBytes(StandardCharsets.UTF_8));
        Files.write(new File(control, "storage.generation").toPath(),
                java.nio.ByteBuffer.allocate(Long.BYTES).putLong(interruptedBase).array());
        android.system.Os.rename(new File(fixture.getFilesDir(), "store").getPath(), new File(archive, "store").getPath());
        var reopened = new HostStore(fixture);
        check(reopened.getVersioned("sample").rev() == interruptedBase, "restart advanced the generation twice");
        check(new File(archive, "host/storage-key.wrapped").isFile(), "restart did not finish quarantine");

        // The old format allowed revisions beyond the first generation's normal range.
        var legacy = storeFixture();
        var keys = new FaultyKeys();
        var oldStore = new HostStore(legacy, keys);
        oldStore.set("sample", "seed", null);
        var legacyRecord = new File(legacy.getFilesDir(), "store/sample.enc");
        var key = fixtureMaster(legacy, keys);
        long legacyRevision = (1L << 32) + 50;
        Files.write(legacyRecord.toPath(), fixtureRecord(key, "sample", legacyRevision, "legacy"));
        check(oldStore.getVersioned("sample").rev() == legacyRevision, "old JLUT2 revision changed");
        damageTag(legacyRecord);
        check(oldStore.get("sample") == JSONObject.NULL, "old JLUT2 file was not isolated");
        oldStore.set("sample", "new", null);
        check(oldStore.getVersioned("sample").rev() > legacyRevision, "legacy revision reused");
    }

    private void clearAllFromWebView() throws Exception {
        String fixtureId = java.util.UUID.randomUUID().toString();
        var fixture = storeFixture(fixtureId);
        var store = new HostStore(fixture);
        boolean empty = name.equals("clear-all-empty");
        if (!empty) store.set("sample", "old account", null);
        long stale = store.getVersioned("sample").rev();
        long staleMissing = store.getVersioned("unused").rev();
        var archive = archiveFixture(fixture, "previous", 0);
        var pending = new File(fixture.getNoBackupFilesDir(), "storage-reset.pending");
        Files.write(pending.toPath(), WireJson.object("reason", "corrupt", "directory", archive.getName())
                .toString().getBytes(StandardCharsets.UTF_8));

        app().store = store;
        store.pref("lockscreennextclass", true);
        check(store.recordScheduleNotice(123L), "fixture notice history");
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(this::pageVisible);
        app().state.submit(() -> {
            Widgets.publish(app(), WireJson.object("v", 2, "timezone", "Asia/Shanghai",
                    "generatedAt", Instant.now().toString(), "termStart", "2026-01-01",
                    "sessions", new JSONArray(), "strings", new JSONObject(), "theme", new JSONObject()));
            Reminders.replace(app(), new JSONArray().put(reminder("clear-all-future", 180)));
            Reminders.show(app(), reminder("clear-all-posted", 0));
            return null;
        }).get();
        var wrapped = new File(fixture.getFilesDir(), "host/storage-key.wrapped");
        var binding = StoreCodec.binding(Files.readAllBytes(wrapped.toPath()));
        var deviceKeys = java.security.KeyStore.getInstance("AndroidKeyStore");
        deviceKeys.load(null);
        check(deviceKeys.containsAlias(binding.alias()), "fixture wrapping alias missing");
        check(alarmScheduled("ReminderReceiver") && alarmScheduled(WidgetReceiver.TICK), "fixture alarms missing");
        waitFor(() -> notification("clear-all-posted") != null);

        var sockets = new ArrayBlockingQueue<android.os.Messenger>(1);
        var events = new ArrayBlockingQueue<Bundle>(8);
        var connection = new android.content.ServiceConnection() {
            public void onServiceConnected(android.content.ComponentName name, android.os.IBinder binder) {
                sockets.add(new android.os.Messenger(binder));
            }
            public void onServiceDisconnected(android.content.ComponentName name) {}
        };
        check(activity.bindService(new Intent(activity, StoreRaceService.class), connection,
                android.content.Context.BIND_AUTO_CREATE), "bind observer process");
        try {
            var observer = sockets.poll(5, TimeUnit.SECONDS);
            check(observer != null, "observer process did not bind");
            var request = android.os.Message.obtain(null, StoreRaceService.WATCH);
            request.getData().putString("fixture", fixtureId);
            request.replyTo = new android.os.Messenger(new android.os.Handler(android.os.Looper.getMainLooper(), response -> {
                events.add(response.getData());
                return true;
            }));
            observer.send(request);
            var ready = events.poll(5, TimeUnit.SECONDS);
            check(ready != null && ready.containsKey("pid") && ready.getInt("pid") != android.os.Process.myPid(),
                    "file observer is not in a second process");

            FaultyKeys keyReads = null;
            if (name.equals("clear-all-key-missing")) {
                // API 35 would otherwise auto-isolate a missing alias, masking an accidental key lookup.
                keyReads = new FaultyKeys();
                keyReads.unavailable = true;
                app().store = new HostStore(fixture, keyReads);
                byte[] missing = StoreCodec.bind(java.util.UUID.randomUUID(), binding.envelope());
                check(!deviceKeys.containsAlias(StoreCodec.binding(missing).alias()), "bound alias exists");
                Files.write(wrapped.toPath(), missing);
            } else if (!empty) {
                Files.write(wrapped.toPath(), new byte[]{0});
            }

            webValue("fixtureEvents.length = 0; window.clearStarted = performance.now();"
                    + "fixtureCall('store.clearAll').then("
                    + "() => window.cleared = performance.now() - clearStarted, e => window.clearError = e); true");
            waitFor(() -> "true".equals(webValue("window.cleared !== undefined || window.clearError !== undefined")));
            check("null".equals(webValue("window.clearError ?? null")), "clearAll failed: " + webValue("window.clearError"));
            if (keyReads != null) check(keyReads.calls == 0, "clearAll tried to read the missing key");
            var event = events.poll(5, TimeUnit.SECONDS);
            check(event != null && event.containsKey("names"), "no storeChanged in observer process");
            var names = Arrays.asList(event.getStringArray("names"));
            check(empty ? names.isEmpty() : names.contains("sample"), "wrong changed names: " + names);
            waitFor(() -> empty ? "true".equals(webValue("fixtureEvents.some(e => e.type === 'storeChanged' && !e.names.length)"))
                    : storeEventIncludes("sample"));
            android.util.Log.i("SuperJLUClearAll", name + " bridge_ms=" + webValue("window.cleared"));

            check(!archive.exists() && !pending.exists(), "clearAll kept an archive or its reset marker");
            check(!new File(fixture.getNoBackupFilesDir(), "storage-reset.moving").exists(), "clearAll left a journal");
            check(!wrapped.exists() && !new File(fixture.getFilesDir(), "host/widget-snapshot.enc").exists()
                    && !new File(fixture.getFilesDir(), "host/reminders.enc").exists(), "clearAll kept native files");
            check(deviceKeys.containsAlias(binding.alias()), "clearAll removed the wrapping alias");
            check(!alarmScheduled("ReminderReceiver") && !alarmScheduled(WidgetReceiver.TICK), "clearAll left alarms registered");
            waitFor(() -> notification("clear-all-posted") == null);
            check(store.recordScheduleNotice(123L), "clearAll kept schedule notice history");
            var reopened = new HostStore(fixture);
            check(reopened.list().length() == 0 && reopened.pendingReset() == null, "reopened old archive or notice");
            check(reopened.getVersioned("sample").rev() > stale && reopened.getVersioned("unused").rev() > staleMissing,
                    "clearAll did not advance the archive generation");
            check(reopened.compareAndSet("sample", stale, "stale", null) == null
                    && reopened.compareAndSet("unused", staleMissing, "stale", null) == null, "stale CAS wrote after clearAll");
        } finally {
            activity.unbindService(connection);
        }
    }

    private boolean alarmScheduled(String tag) throws Exception {
        String dump = shell("dumpsys alarm");
        return dump.substring(0, dump.indexOf("Past-due non-wakeup alarms")).lines()
                .anyMatch(line -> line.contains("tag=*walarm*:") && line.contains(tag));
    }

    private static void damageTag(File record) throws Exception {
        byte[] damaged = Files.readAllBytes(record.toPath());
        damaged[damaged.length - 1] ^= 1;
        Files.write(record.toPath(), damaged);
    }

    private void silentFileChangesReachPage() throws Exception {
        var fixture = storeFixture();
        var keys = new FaultyKeys();
        var writer = new HostStore(fixture, keys);
        app().store = writer;
        writer.set("before", "initial", null);
        var parent = fixture.getFilesDir();
        var directory = new File(parent, "store");
        var before = new File(directory, "before.enc");
        var key = fixtureMaster(fixture, keys);
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(this::pageVisible);

        var staged = new File(directory, "before.enc.new");
        Files.write(staged.toPath(), fixtureRecord(key, "before", 2, "replacement"));
        long started = SystemClock.elapsedRealtime();
        silentMove(staged, before);
        waitFor(() -> storeEventIncludes("before"));
        long replaceMs = SystemClock.elapsedRealtime() - started;
        check("replacement".equals(writer.get("before")), "replacement was not readable");
        webValue("fixtureEvents.length = 0; true");

        var moved = new File(parent, "isolated");
        started = SystemClock.elapsedRealtime();
        silentMove(directory, moved);
        waitFor(() -> storeEventIncludes("before"));
        long moveMs = SystemClock.elapsedRealtime() - started;
        webValue("fixtureEvents.length = 0; true");

        check(directory.mkdir(), "recreate store directory");
        staged = new File(directory, "reborn.enc.new");
        var reborn = new File(directory, "reborn.enc");
        Files.write(staged.toPath(), fixtureRecord(key, "reborn", 1, "created"));
        silentMove(staged, reborn);
        waitFor(() -> storeEventIncludes("reborn"));
        webValue("fixtureEvents.length = 0; true");
        damageTag(reborn);
        waitFor(() -> storeEventIncludes("reborn"));
        webValue("fixtureEvents.length = 0; true");
        check(reborn.delete(), "delete fixture record");
        waitFor(() -> storeEventIncludes("reborn"));
        android.util.Log.i("SuperJLUStoreWatch", "replace_ms=" + replaceMs + " directory_move_ms=" + moveMs);
    }

    private static SecretKey fixtureMaster(android.content.Context fixture, FaultyKeys keys) throws Exception {
        var wrapped = new File(fixture.getFilesDir(), "host/storage-key.wrapped");
        var binding = StoreCodec.binding(Files.readAllBytes(wrapped.toPath()));
        return new SecretKeySpec(StoreCodec.unwrap(keys.get(binding.alias()), binding.envelope()), "AES");
    }

    private static byte[] fixtureRecord(SecretKey key, String name, long rev, String value) throws Exception {
        return StoreCodec.sealRecord(key, name, new java.security.SecureRandom().generateSeed(12),
                WireJson.encode(value).getBytes(StandardCharsets.UTF_8), rev, false);
    }

    private boolean storeEventIncludes(String key) throws Exception {
        return "true".equals(webValue("fixtureEvents.some(e => e.type === 'storeChanged' && e.names.includes('" + key + "'))"));
    }

    private void silentMove(File from, File to) throws Exception {
        // run-as performs the rename in a separate process that exits without sending a broadcast.
        shell("run-as " + app().getPackageName() + " mv " + from + " " + to);
        check(!from.exists() && to.exists(), "silent rename failed: " + from);
    }

    private void interleavedUpdatesAcrossProcesses() throws Exception {
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(this::pageVisible);
        String key = "race-" + java.util.UUID.randomUUID();
        app().store.set(key, 0, "seed");
        long initial = app().store.getVersioned(key).rev();
        var sockets = new ArrayBlockingQueue<android.os.Messenger>(1);
        var replies = new ArrayBlockingQueue<Bundle>(1);
        var connection = new android.content.ServiceConnection() {
            public void onServiceConnected(android.content.ComponentName name, android.os.IBinder binder) {
                sockets.add(new android.os.Messenger(binder));
            }
            public void onServiceDisconnected(android.content.ComponentName name) {}
        };
        var activity = this.activity;
        check(activity.bindService(new Intent(activity, StoreRaceService.class), connection,
                android.content.Context.BIND_AUTO_CREATE), "bind second process");
        try {
            var second = sockets.poll(5, TimeUnit.SECONDS);
            check(second != null, "second process did not bind");
            var request = android.os.Message.obtain();
            request.replyTo = new android.os.Messenger(new android.os.Handler(android.os.Looper.getMainLooper(), response -> {
                replies.add(response.getData());
                return true;
            }));
            request.getData().putString("name", key);
            request.getData().putLong("firstRevision", initial);
            request.arg1 = 40;
            second.send(request);
            int local = StoreRaceService.increment(app().store, key, 40, initial);
            Bundle remote = replies.poll(10, TimeUnit.SECONDS);
            check(remote != null && !remote.containsKey("error"), "worker: " + remote);
            check(remote.getInt("pid") != android.os.Process.myPid(), "same process");
            int conflicts = local + remote.getInt("conflicts");
            check(conflicts >= 1, "the two writers started with different revisions");
            var finalRecord = app().store.getVersioned(key);
            check(((Number) finalRecord.value()).intValue() == 80 && finalRecord.rev() == initial + 80, finalRecord.toString());
            waitFor(() -> "true".equals(webValue("fixtureEvents.some(e => e.names?.includes('" + key + "-peer'))")));
            android.util.Log.i("SuperJLUStoreRace", "pid=" + android.os.Process.myPid() + " worker=" + remote.getInt("pid")
                    + " value=" + finalRecord.value() + " revision=" + finalRecord.rev() + " conflicts=" + conflicts);
        } finally {
            activity.unbindService(connection);
        }
    }

    private void unreadableWrappedKeyIsQuarantined() throws Exception {
        String key = "v13-reset";
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        app().store.set(key, "encrypted", null);
        app().store.internal("v13-private", "encrypted");
        var wrapped = new File(fixture.getFilesDir(), "host/storage-key.wrapped");
        byte[] archive = java.nio.file.Files.readAllBytes(wrapped.toPath());
        byte[] intact = archive.clone();
        archive[archive.length - 1] ^= 1;
        java.nio.file.Files.write(wrapped.toPath(), archive);
        app().store = new HostStore(fixture);

        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "store.get", key).isNull("result"), "restored ciphertext is still live");
        check(bridge(protocol, "store.get", key).getBoolean("ok"), "could not start with empty store");
        check(app().store.internal("v13-private") == JSONObject.NULL, "old widget/host state is still live");
        check("0".equals(webValue("fixtureEvents.length")), "reset dispatched before ready");
        webValue("fixtureCall('ui.ready'); true");
        waitFor(() -> "1".equals(webValue("fixtureEvents.filter(e => e.type === 'storageReset' && e.reason === 'corrupt').length")));
        check(bridge(protocol, "store.set", key, "new").getBoolean("ok"), "failed to recreate archive");
        check("new".equals(bridge(protocol, "store.get", key).getString("result")), "new archive not readable");
        var deviceKeys = java.security.KeyStore.getInstance("AndroidKeyStore");
        deviceKeys.load(null);
        var originalBinding = StoreCodec.binding(intact);
        var replacement = StoreCodec.binding(Files.readAllBytes(wrapped.toPath()));
        check(!replacement.alias().equals(originalBinding.alias()), "reused the old wrapping alias");
        var wrapping = (SecretKey) deviceKeys.getKey(originalBinding.alias(), null);
        byte[] originalKey = StoreCodec.unwrap(wrapping, originalBinding.envelope());
        Arrays.fill(originalKey, (byte) 0);
        check(Arrays.stream(fixture.getNoBackupFilesDir().listFiles()).anyMatch(dir ->
                new File(dir, "store/" + key + ".enc").isFile()
                        && new File(dir, "host/storage-key.wrapped").isFile()), "quarantine missing original");
        check("1".equals(webValue("fixtureEvents.filter(e => e.type === 'storageReset').length")), "duplicate reset");
    }

    private android.content.Context storeFixture() {
        return storeFixture(java.util.UUID.randomUUID().toString());
    }

    private android.content.Context storeFixture(String directory) {
        var root = new File(app().getCacheDir(), directory);
        return new android.content.ContextWrapper(app()) {
            @Override public File getFilesDir() { return new File(root, "files"); }
            @Override public File getNoBackupFilesDir() { return new File(root, "no-backup"); }
            @Override public android.content.SharedPreferences getSharedPreferences(String name, int mode) {
                return super.getSharedPreferences(root.getName() + "-" + name, mode);
            }
        };
    }

    private static final class FaultyKeys implements HostStore.WrappingKeys {
        final SecretKey legacyKey = new SecretKeySpec(new byte[32], "AES");
        final java.util.Map<String, SecretKey> generated = new java.util.HashMap<>();
        int calls, lookupFailures, nullReads, unwrapFailures;
        boolean missing, unavailable, presentButNull, legacy;
        @Override public boolean canConfirmMissing() { return !legacy; }

        @Override public SecretKey get(String alias) throws UnrecoverableKeyException {
            calls++;
            if (unavailable || lookupFailures-- > 0) throw new UnrecoverableKeyException("fixture");
            if (missing || presentButNull || nullReads-- > 0) return null;
            return StoreCodec.LEGACY_ALIAS.equals(alias) ? legacyKey : generated.get(alias);
        }
        @Override public boolean contains(String alias) { return !missing && (presentButNull || nullReads < 0); }
        @Override public SecretKey generate(String alias) throws java.security.GeneralSecurityException {
            var generator = javax.crypto.KeyGenerator.getInstance("AES");
            generator.init(256);
            SecretKey key = generator.generateKey();
            generated.put(alias, key);
            return key;
        }
        @Override public byte[] unwrap(SecretKey key, byte[] bytes) throws java.security.GeneralSecurityException {
            if (unwrapFailures-- > 0) throw new InvalidKeyException("fixture");
            return HostStore.WrappingKeys.super.unwrap(key, bytes);
        }
    }

    private void wrappingKeyFailuresPreserveData() throws Exception {
        var fixture = storeFixture();
        var keys = new FaultyKeys();
        var store = new HostStore(fixture, keys);
        store.set("sample", "original", null);
        app().store = new HostStore(fixture, keys);
        keys.lookupFailures = 1;
        keys.unwrapFailures = 1;
        check("original".equals(app().store.get("sample")), "transient exception lost the record");
        keys.nullReads = 2;
        check("original".equals(new HostStore(fixture, keys).get("sample")), "transient false absence lost the record");
        app().store = new HostStore(fixture, keys);
        keys.unavailable = true;
        launch();
        var protocol = new HostProtocol(activity, operations());
        var error = bridge(protocol, "store.get", "sample");
        check("crypto".equals(error.getJSONObject("error").getString("code")), error.toString());
        keys.unavailable = false;
        keys.presentButNull = true;
        error = bridge(protocol, "store.get", "sample");
        check("crypto".equals(error.getJSONObject("error").getString("code")), error.toString());
        check(new File(fixture.getFilesDir(), "store/sample.enc").exists(), "failed lookup moved the record");
        check(!new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").exists(), "transient reset marker");
        keys.presentButNull = false;
        check("original".equals(bridge(protocol, "store.get", "sample").getString("result")), "could not recover data");
        var record = new File(fixture.getFilesDir(), "store/sample.enc");
        byte[] original = Files.readAllBytes(record.toPath());
        Files.write(record.toPath(), new byte[]{0});
        error = bridge(protocol, "store.get", "sample");
        check(error.has("error") && "crypto".equals(error.getJSONObject("error").getString("code")), error.toString());
        check(record.isFile(), "invalid record format triggered quarantine");
        Files.write(record.toPath(), original);
        keys.missing = true;
        app().store = new HostStore(fixture, keys);
        int before = keys.calls;
        check(app().store.get("sample") == JSONObject.NULL, "missing key did not isolate old record");
        check(keys.calls - before > 1, "alias absence was not verified again");
        var marker = new File(fixture.getNoBackupFilesDir(), "storage-reset.pending");
        check("key-missing".equals(new JSONObject(new String(Files.readAllBytes(marker.toPath()),
                StandardCharsets.UTF_8)).getString("reason")), "wrong reset reason");
    }

    private void ambiguousLegacyKeyLookupPreservesArchive() throws Exception {
        var fixture = storeFixture();
        var keys = new FaultyKeys();
        new HostStore(fixture, keys).set("sample", "saved", null);
        var master = fixtureMaster(fixture, keys);
        var wrapped = new File(fixture.getFilesDir(), "host/storage-key.wrapped");
        var cipher = StoreCodec.cipher();
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, keys.legacyKey);
        byte[] legacy = StoreCodec.wrap(cipher, master.getEncoded());
        Files.write(wrapped.toPath(), legacy);
        keys.legacy = true;
        keys.missing = true; // Legacy Android can return this same null/false pair for failed IPC.
        app().store = new HostStore(fixture, keys);
        launch();
        var response = bridge(new HostProtocol(activity, operations()), "store.get", "sample");
        check("crypto".equals(response.optJSONObject("error") == null ? "" :
                response.getJSONObject("error").getString("code")), response.toString());
        check(new File(fixture.getFilesDir(), "store/sample.enc").isFile(), "lost active record");
        check(!new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").exists(), "made a reset marker");
        keys.missing = false;
        check("saved".equals(new HostStore(fixture, keys).get("sample")), "could not read after recovery");
        app().store.clearAll();
        keys.unwrapFailures = 4;
        var failed = bridge(new HostProtocol(activity, operations()), "store.set", "sample", "new");
        check("crypto".equals(failed.getJSONObject("error").getString("code")), failed.toString());
        check(!wrapped.exists(), "unverified replacement was committed");
        app().store.set("sample", "new", null);
        check("new".equals(new HostStore(fixture, keys).get("sample")), "verified replacement did not reopen");
        check(keys.generated.size() == 3 && keys.generated.keySet().stream()
                .allMatch(alias -> alias.startsWith(StoreCodec.LEGACY_ALIAS + "-")), "alias was reused");
        check(Arrays.equals(master.getEncoded(), StoreCodec.unwrap(keys.legacyKey, legacy)), "legacy key was lost");
    }

    private void resetPrecedesReadReply() throws Exception {
        for (String op : new String[]{"store.getVersioned", "store.get", "store.list"}) {
            var fixture = storeFixture();
            app().store = new HostStore(fixture);
            app().store.set("core_state", "old", null);
            damageTag(new File(fixture.getFilesDir(), "store/core_state.enc"));
            launch();
            waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
            webValue("fixtureCall('" + op + "','core_state').then(() => document.body.dataset.seen = "
                    + "fixtureEvents.some(e => e.type === 'storageReset')); true");
            waitFor(() -> !webValue("document.body.dataset.seen").equals("null"));
            check("\"true\"".equals(webValue("document.body.dataset.seen")), op + " replied before storageReset");
            check(new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").isFile(), "delivery removed marker");
            runOnMainSync(() -> activity.finish());
            waitFor(activity::isDestroyed);
        }
    }

    private void failedResetReceiptCanReplay() throws Exception {
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        app().store.set("core_state", "old", null);
        damageTag(new File(fixture.getFilesDir(), "store/core_state.enc"));
        check(app().store.get("core_state") == JSONObject.NULL, "fixture did not reset");
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(() -> "1".equals(webValue("fixtureEvents.filter(e => e.type === 'storageReset').length")));
        var blocked = new File(fixture.getFilesDir(), "store/core_state.enc.new");
        HostStore.mkdir(blocked);
        Files.write(new File(blocked, "entry").toPath(), new byte[]{1});
        webValue("fixtureCall('store.getVersioned','core_state').then(({rev}) => {"
                + "window.resetRev = rev; window.resetRecord = {storageReset: {reason: 'corrupt'}, "
                + "_androidStorageReset: fixtureEvents.find(e => e.type === 'storageReset').resetId};"
                + "return fixtureCall('store.compareAndSet','core_state',resetRev,resetRecord);"
                + "}).catch(e => document.body.dataset.failure = e.code); true");
        waitFor(() -> "\"io\"".equals(webValue("document.body.dataset.failure")));
        check(new File(blocked, "entry").delete() && blocked.delete(), "could not restore write access");
        webValue("fixtureCall('store.get','core_state'); true");
        waitFor(() -> "2".equals(webValue("fixtureEvents.filter(e => e.type === 'storageReset').length")));
        webValue("fixtureCall('store.compareAndSet','core_state',resetRev,resetRecord); true");
        waitFor(() -> !new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").exists());
    }

    private void sameHeaderReplacementReachesPage(boolean failReadMarker) throws Exception {
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        app().store.set("observed", "old", null);
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(this::pageVisible);

        var record = new File(fixture.getFilesDir(), "store/observed.enc");
        var stage = new File(record.getPath() + ".new");
        if (failReadMarker) {
            Files.write(new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").toPath(), new byte[]{'{'});
            app().store.set("observed", "new", null);
        } else {
            Files.copy(record.toPath(), stage.toPath());
            damageTag(stage);
            silentMove(stage, record);
        }
        waitFor(() -> storeEventIncludes("observed"));
    }

    private void lateReminderUsesClassStart() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        long at = SchoolTime.parse("2030-01-01T23:55:00");
        long now = SchoolTime.parse("2030-01-02T00:15:00");
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel("still-useful", 1);
        manager.cancel("too-late", 1);
        app.state.submit(() -> {
            app.store.internal("reminders", new JSONArray()
                    .put(reminder("still-useful", 0).put("at", SchoolTime.format(at, "yyyy-MM-dd'T'HH:mm:ss"))
                            .put("threadId", "class-reminders").put("body", "00:20 · 教室"))
                    .put(reminder("too-late", 0).put("at", "2030-01-02T00:01:00")
                            .put("threadId", "class-reminders").put("body", "00:02 · 教室")));
            Reminders.deliver(app, now);
            return null;
        }).get();
        waitFor(() -> notification("still-useful") != null);
        check(notification("too-late") == null, "posted an obsolete class reminder");
    }

    private void commitForgottenAccount() throws Exception {
        var fixture = storeFixture(resetFixture);
        app().store = new HostStore(fixture);
        var quarantine = archiveFixture(fixture, "forgotten-r6", 0);
        android.system.Os.chmod(quarantine.getPath(), 0500);
        launchCore();
        waitFor(() -> pageVisible() && "true".equals(webValue("window.__androidE2E?.app.state.get().ready")));
        webValue("const {app, host} = window.__androidE2E; const setPref = host.prefs.set;"
                + "host.prefs.set = (key, ...args) => key === 'android-clear-quarantines' ? new Promise(() => {}) : setPref(key, ...args);"
                + "app.auth.forgetAccount('fixture').then(() => document.body.dataset.forgot = 'yes'); true");
        waitFor(() -> "\"yes\"".equals(webValue("document.body.dataset.forgot")));
        check(quarantine.isDirectory(), "fixture did not interrupt cleanup");
        check(app().store.cleanup.isFile(), "commit did not save cleanup intent");
    }

    private void finishForgottenAccountCleanup() throws Exception {
        var fixture = storeFixture(resetFixture);
        app().store = new HostStore(fixture);
        var quarantine = new File(fixture.getNoBackupFilesDir(), "quarantine-forgotten-r6");
        android.system.Os.chmod(quarantine.getPath(), 0700);
        var archive = (JSONObject) app().store.get("core_state"); // First access in a new app process.
        check(archive.getJSONObject("credentialRevisions").has("fixture"), "forget was not committed");
        check(!quarantine.exists() && !app().store.cleanup.exists(),
                "a committed forget left a recent quarantine after restart");
    }

    private void damagedLegacyHeaderCannotBlockManualReset() throws Exception {
        var fixture = storeFixture();
        var keys = new FaultyKeys();
        var store = new HostStore(fixture, keys);
        store.set("core_state", "old", null);
        var record = new File(fixture.getFilesDir(), "store/core_state.enc");
        byte[] blob = Files.readAllBytes(record.toPath());
        java.nio.ByteBuffer.wrap(blob).putLong(5, StoreCodec.MAX_REVISION);
        Files.write(record.toPath(), blob);
        var reopened = new HostStore(fixture, keys);
        reopened.clearAll();
        check(!record.exists(), "bad legacy record remained active");
        check(reopened.getVersioned("core_state").rev() == (1L << 32), "reset trusted an unauthenticated revision");
    }

    private void inexactAlarmAllowsIdle() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        check(!app.getSystemService(android.app.AlarmManager.class).canScheduleExactAlarms(), "run with exact alarms denied");
        long due = System.currentTimeMillis() + 180 * 60_000L;
        app.state.submit(() -> {
            Reminders.replace(app, new JSONArray().put(reminder("inexact", 180).put("at", Instant.ofEpochMilli(due).toString())));
            return null;
        }).get();
        String dump = shell("dumpsys alarm");
        String text = dump.substring(0, dump.indexOf("Past-due non-wakeup alarms") < 0
                ? dump.length() : dump.indexOf("Past-due non-wakeup alarms"));
        var alarm = java.util.regex.Pattern.compile("(?m)^.*ReminderReceiver.*\\R.*window=([^ ]+).*flags=0x([0-9a-f]+)").matcher(text);
        check(alarm.find(), "scheduled ReminderReceiver missing");
        int flags = Integer.parseInt(alarm.group(2), 16);
        check(!alarm.group(1).equals("0") && (flags & (0x4 | 0x20)) != 0,
                "inexact alarm does not allow delivery while idle: " + alarm.group());
        // The first wake may be a checkpoint. Its latest delivery must still precede the deadline.
        var times = java.util.regex.Pattern.compile("whenElapsed=(\\S+) maxWhenElapsed=(\\S+)").matcher(text.substring(alarm.end()));
        check(times.find(), "missing alarm window bounds");
        check(alarmDuration(times.group(2)) <= due - System.currentTimeMillis() + 10 * 60_000L + 2_000,
                "alarm may miss reminder window: " + times.group());

        var near = reminder("inexact-near", 12);
        Reminders.replace(app, new JSONArray().put(near));
        var finalWake = java.util.regex.Pattern.compile("(?m)^.*ReminderReceiver.*\\R.*window=([^ ]+)")
                .matcher(shell("dumpsys alarm"));
        check(finalWake.find() && alarmDuration(finalWake.group(1)) <= 10 * 60_000L, "final wake exceeds the ten-minute window");
    }

    private static long alarmDuration(String duration) {
        var parts = java.util.regex.Pattern.compile("(\\d+)(ms|s|m|h|d)").matcher(duration);
        long elapsed = 0;
        while (parts.find()) {
            elapsed += Long.parseLong(parts.group(1)) * switch (parts.group(2)) {
                case "d" -> 86_400_000L;
                case "h" -> 3_600_000L;
                case "m" -> 60_000L;
                case "s" -> 1_000L;
                default -> 1L;
            };
        }
        return elapsed;
    }

    private void inexactReminderSurvivesWindow() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        check(!app.getSystemService(android.app.AlarmManager.class).canScheduleExactAlarms(), "run with exact alarms denied");
        long now = SchoolTime.parse("2030-01-02T08:35:00");
        var session = WireJson.object("start", "2030-01-02T08:00:00", "end", "2030-01-02T08:45:00",
                "title", "upcoming", "place", "教室", "color", "#b06045");
        app.store.internal("widget-snapshot", testSnapshot().put("sessions", new JSONArray().put(session)));
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel("within-window", 1);
        app.store.internal("reminders", new JSONArray()
                .put(reminder("within-window", 0).put("at", "2030-01-02T07:50:00")
                        .put("title", "upcoming").put("threadId", "class-reminders").put("body", "08:00 · 教室")));
        Reminders.deliver(app, now);
        waitFor(() -> notification("within-window") != null);
        var body = notification("within-window").extras.getCharSequence(Notification.EXTRA_TEXT);
        check(body.toString().startsWith("已开课 35 分钟"), "late reminder text: " + body);
        manager.cancel("within-window", 1);

        app.store.internal("reminders", new JSONArray()
                .put(reminder("within-window", 0).put("at", "2030-01-02T07:50:00")
                        .put("title", "upcoming").put("threadId", "class-reminders").put("body", "08:00 · 教室")));
        Reminders.deliver(app, SchoolTime.parse("2030-01-02T08:46:00"));
        check(notification("within-window") == null, "reminder posted after class ended");
    }

    private void archiveCleanupDoesNotBlockStore() throws Exception {
        var fixture = storeFixture();
        var store = new HostStore(fixture);
        store.set("sample", "old", null);
        var archive = archiveFixture(fixture, "blocked-r7", 31);
        archiveFixture(fixture, "working-r7", 30);
        android.system.Os.chmod(archive.getPath(), 0500);
        try {
            store.set("core_state", WireJson.object("credentialRevisions", WireJson.object("account", "r1")), null);
            check("old".equals(store.get("sample")), "blocked cleanup prevented a read");
            check(store.list().length() == 2, "blocked cleanup prevented listing");
            store.set("core_state", "new record after forget", null);
            long stale = store.getVersioned("sample").rev();
            var moved = new java.util.concurrent.atomic.AtomicBoolean();
            store.resetCheckpoint = step -> {
                if (step.equals("moving")) moved.set(true);
                if (step.equals("archive-entry")) check(moved.get(), "old archive deletion ran before the active reset");
            };
            try { store.clearAll(); }
            catch (java.io.IOException expected) { check(archive.exists(), "unexpected reset failure"); }
            store.resetCheckpoint = null;
            check(!new File(fixture.getNoBackupFilesDir(), "storage-reset.moving").exists(), "active reset still moving");
            var reopened = new HostStore(fixture);
            check(reopened.list().length() == 0 && reopened.getVersioned("sample").rev() > stale, "reset did not commit");
            reopened.set("fresh", "new", null);
            check("new".equals(reopened.get("fresh")), "old archive prevented a new write");
        } finally {
            android.system.Os.chmod(archive.getPath(), 0700);
        }
        store.pruneQuarantines();
        check(!archive.exists(), "archive cleanup was not retried");
        check("new".equals(store.get("fresh")), "retry removed new data");
    }

    private static JSONObject testSnapshot() throws Exception {
        return WireJson.object("v", 2, "timezone", "Asia/Shanghai", "generatedAt", Instant.now().toString(),
                "termStart", "2026-01-01", "sessions", new JSONArray(), "strings", new JSONObject(), "theme", new JSONObject());
    }

    private void remindersUseExplicitExpiry() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel("S15-ongoing", 1);
        manager.cancel("S15-ended", 1);
        Reminders.replace(app, new JSONArray()
                .put(reminder("S15-ongoing", 0).put("at", "2030-01-02T07:50:00")
                        .put("threadId", "class-reminders").put("body", "08:00 · 教室")
                        .put("expiresAt", "2030-01-02T08:45:00"))
                .put(reminder("S15-ended", 0).put("at", "2030-01-02T08:28:00")
                        .put("threadId", "class-reminders").put("body", "08:30 · 教室")
                        .put("expiresAt", "2030-01-02T08:35:00")));
        Reminders.deliver(app, SchoolTime.parse("2030-01-02T08:35:00"));
        check(((JSONArray) app.store.internal(Reminders.PLAN)).length() == 0, "due reminders were not consumed");
        check(notification("S15-ended") == null, "posted a reminder at its expiresAt");
        check(notification("S15-ongoing") != null, "expiry was still in the future");
        var body = notification("S15-ongoing").extras.getCharSequence(Notification.EXTRA_TEXT);
        check(body.toString().startsWith("已开课 35 分钟"), "late reminder text: " + body);
    }

    private void coldPublicationKeepsOnlyUnsentLateReminders() throws Exception {
        var app = app();
        var fixture = storeFixture();
        app.store = new HostStore(fixture);
        long now = System.currentTimeMillis();
        String classTime = WidgetSnapshot.date(now - 5 * 60_000, "HH:mm");
        String upcomingExpiry = Instant.ofEpochMilli(now + 40 * 60_000).toString();
        var late = reminder("S16-late", -20).put("threadId", "class-reminders")
                .put("body", classTime + " · 教室").put("expiresAt", upcomingExpiry);
        var shown = reminder("S16-shown", -1).put("expiresAt", upcomingExpiry);
        var removed = reminder("S16-removed", -1).put("expiresAt", upcomingExpiry);
        var expired = reminder("S16-expired", -20).put("expiresAt", Instant.ofEpochMilli(now - 60_000).toString());
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel("S16-late", 1);
        app.store.internal(Reminders.PLAN, new JSONArray().put(shown).put(removed));
        Reminders.deliver(app);
        waitFor(() -> notification("S16-shown") != null && notification("S16-removed") != null);
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        check(!pageVisible(), "the first frame already restored the old plan");
        var cancelled = reminder("S16-cancelled", -20).put("expiresAt", upcomingExpiry);
        app.state.submit(() -> {
            app.store.internal(Reminders.PLAN, new JSONArray().put(late).put(expired).put(cancelled));
            app.store = new HostStore(fixture);
            return null;
        }).get();
        check(notification("S16-late") == null, "the late reminder was already displayed before republishing");

        var neverScheduled = reminder("S16-new", -20).put("expiresAt", upcomingExpiry);
        var future = reminder("S16-future", 60);
        var plan = new JSONArray().put(late).put(shown).put(expired).put(neverScheduled).put(future);
        long began = SystemClock.elapsedRealtime();
        publishFromPage(plan);
        check(!pageVisible(), "schedule was published after the first frame");
        var pending = (JSONArray) app.store.internal(Reminders.PLAN);
        check(pending.length() == 1 && "S16-future".equals(pending.getJSONObject(0).getString("id")),
                "unexpected pending reminders: " + pending);
        check(notification("S16-late") != null, "cold launch lost the persisted late reminder");
        android.util.Log.i("SuperJLURegression", "S16 bridge_to_notification_ms=" + (SystemClock.elapsedRealtime() - began));
        check(notification("S16-late").extras.getCharSequence(Notification.EXTRA_TEXT).toString()
                .startsWith("已开课 "), "late reminder did not use the S15 text");
        check(notification("S16-shown") != null, "republishing removed a displayed reminder");
        waitFor(() -> notification("S16-removed") == null);
        for (String id : new String[]{"S16-expired", "S16-cancelled", "S16-new", "S16-future"}) {
            check(notification(id) == null, "posted " + id);
        }
        manager.cancel("S16-late", 1);
        waitFor(() -> notification("S16-late") == null);
        publishFromPage(plan);
        Reminders.deliver(app);
        check(notification("S16-late") == null, "republishing duplicated a consumed reminder");
    }

    private void publishFromPage(JSONArray plan) throws Exception {
        webValue("window.planResult = null; fixtureCall('notify.schedule', " + plan
                + ").then(() => window.planResult = 'ok', e => window.planResult = e.code); true");
        waitFor(() -> !"null".equals(webValue("window.planResult")));
        check("\"ok\"".equals(webValue("window.planResult")), webValue("window.planResult"));
    }

    private void notificationPermissionPromptsAndReturns() throws Exception {
        launch();
        runOnMainSync(() -> activity.getPreferences(Activity.MODE_PRIVATE).edit().remove("notified-permission").apply());
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('notify.permission').then(value => window.permissionResult = value); true");
        waitFor(() -> "\"default\"".equals(webValue("window.permissionResult")));
        String button = "com.android.permissioncontroller:id/permission_";
        webValue("fixtureCall('notify.permission', true).then(value => window.permissionResult = value); true");
        waitFor(() -> click(button + "deny_button", null));
        waitFor(() -> "\"denied\"".equals(webValue("window.permissionResult")));
        webValue("fixtureCall('notify.permission', true).then(value => window.permissionResult = value); true");
        waitFor(() -> click(button + "allow_button", null));
        waitFor(() -> "\"granted\"".equals(webValue("window.permissionResult")));
    }

    private void publicationUsesStoreRevision() throws Exception {
        var fixture = storeFixture();
        var store = new HostStore(fixture);
        app().store = store;
        launchCore();
        waitFor(() -> pageVisible() && "true".equals(webValue("window.__androidE2E?.app.state.get().ready")));
        long current = store.getVersioned("core_state").rev();
        var plan = new JSONArray().put(reminder("basis-current", 180));
        webValue("window.publishResult = null; const {host} = window.__androidE2E; Promise.all(["
                + "host.widget.publish(" + testSnapshot() + "," + (current + 1) + "),"
                + "host.notify.schedule(" + plan + "," + (current + 1) + ")].map(p => p.then(() => 'ok', e => e.code)))"
                + ".then(result => window.publishResult = result); true");
        waitFor(() -> !"null".equals(webValue("window.publishResult")));
        check("[\"conflict\",\"conflict\"]".equals(webValue("window.publishResult")), webValue("window.publishResult"));
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "widget.publish", testSnapshot(), current).getBoolean("ok"), "current widget");
        check(bridge(protocol, "notify.schedule", plan, current).getBoolean("ok"), "current reminders");
        store.withLock(() -> {
            check(store.publicationLocked("reminders").basis() == current, "plan omitted basis");
            check(store.publicationLocked(Widgets.SNAPSHOT).basis() == current, "widget omitted basis");
            return null;
        });
        byte[] snapshot = Files.readAllBytes(new File(fixture.getFilesDir(), "host/widget-snapshot.enc").toPath());
        byte[] reminders = Files.readAllBytes(new File(fixture.getFilesDir(), "host/reminders.enc").toPath());
        store.set("core_state", "unrelated edit", null);
        Widgets.restore(app());
        check(Arrays.equals(snapshot, Files.readAllBytes(new File(fixture.getFilesDir(), "host/widget-snapshot.enc").toPath()))
                && Arrays.equals(reminders, Files.readAllBytes(new File(fixture.getFilesDir(), "host/reminders.enc").toPath())),
                "unrelated write replaced persisted publication");
        check(bridge(protocol, "store.getVersioned", "core_state").getBoolean("ok"), "read old generation");
        store.clearAll();
        check("conflict".equals(bridge(protocol, "notify.schedule", plan, current).getJSONObject("error").getString("code")),
                "old plan accepted after reset");
        check("conflict".equals(bridge(protocol, "widget.publish", testSnapshot(), current).getJSONObject("error").getString("code")),
                "old widget accepted after reset");
        var show = bridge(protocol, "notify.show", reminder("old-generation-notice", 0));
        check("conflict".equals(show.getJSONObject("error").getString("code")) && notification("old-generation-notice") == null,
                "old-generation notification posted: " + show);
        check(!alarmScheduled("ReminderReceiver"), "old reminder alarm registered after reset");
    }

    private void resetSurvivesDamagedGeneration() throws Exception {
        var fixture = storeFixture();
        var store = new HostStore(fixture);
        store.clearAll();
        store.set("core_state", "old", null);
        long stale = store.getVersioned("core_state").rev();
        Files.write(store.generation.toPath(), new byte[]{1});
        Files.write(new File(fixture.getFilesDir(), "host/storage-key.wrapped").toPath(), new byte[]{1});
        var reopened = new HostStore(fixture);
        reopened.clearAll();
        check(reopened.getVersioned("core_state").rev() > stale, "reset reused a published revision");
        check(reopened.compareAndSet("core_state", stale, "stale", null) == null, "stale CAS crossed the reset");
    }

    private void crashDuringClearAll() throws Exception {
        var fixture = storeFixture(resetFixture);
        var store = new HostStore(fixture);
        app().store = store;
        store.set("core_state", "encrypted before reset", null);
        check(store.getVersioned("core_state").rev() == 1, "fixture revision");
        damageTag(new File(fixture.getFilesDir(), "store/core_state.enc"));
        check(store.get("core_state") == JSONObject.NULL && store.pendingReset() != null, "fixture reset marker");
        store.set("core_state", "active", null);
        Files.copy(new File(fixture.getNoBackupFilesDir(), "storage-reset.pending").toPath(),
                new File(fixture.getNoBackupFilesDir(), "storage-reset.pending.bak").toPath());
        store.pref("lockscreennextclass", true);
        Widgets.publish(app(), testSnapshot());
        Reminders.replace(app(), new JSONArray().put(reminder("replay-alarm", 180)));
        Reminders.show(app(), reminder("replay-notice", 0));
        waitFor(() -> notification("replay-notice") != null);
        check(new String(Files.readAllBytes(new File(fixture.getNoBackupFilesDir(), "storage-notifications").toPath()),
                StandardCharsets.UTF_8).contains("tag:replay-notice"), "posted notification ID was not persisted");
        check(store.recordScheduleNotice(123L), "fixture history");
        var removed = new java.util.concurrent.atomic.AtomicInteger();
        store.resetCheckpoint = step -> {
            String numbered = step.equals("archive-entry") ? step + ":" + removed.incrementAndGet() : step;
            if (numbered.equals(resetStep)) {
                android.util.Log.i("SuperJLUResetReplay", "killed step=" + numbered + " pid=" + android.os.Process.myPid());
                android.os.Process.killProcess(android.os.Process.myPid());
                throw new AssertionError("process kill returned");
            }
        };
        store.clearAll();
        throw new AssertionError("never reached checkpoint " + resetStep);
    }

    private void replayInterruptedClearAll() throws Exception {
        var fixture = storeFixture(resetFixture);
        var store = new HostStore(fixture);
        app().store = store;
        check(store.list().length() == 0, "reopened a deleted store");
        check(store.getVersioned("core_state").rev() == (2L << 32), "replay did not preserve the assigned generation");
        check(store.compareAndSet("core_state", (1L << 32) + 1, "stale", null) == null, "stale CAS crossed reset");
        check(store.pendingReset() == null && !new File(fixture.getNoBackupFilesDir(), "storage-reset.pending.bak").exists(),
                "reset marker survived");
        check(Arrays.stream(fixture.getNoBackupFilesDir().list()).noneMatch(file -> file.startsWith("quarantine-")
                || file.endsWith(".moving") || file.endsWith(".pending")), "clearAll journal or archive survived replay");
        check(!new File(fixture.getFilesDir(), "host").exists(), "native archives survived");
        check(!alarmScheduled("ReminderReceiver") && !alarmScheduled(WidgetReceiver.TICK), "old alarms survived");
        waitFor(() -> notification("replay-notice") == null);
        check(store.recordScheduleNotice(123L), "notification history survived");
        store.set("fresh", true, null);
        check(Boolean.TRUE.equals(store.get("fresh")), "reopened store cannot write");
        android.util.Log.i("SuperJLUResetReplay", "reopened step=" + resetStep + " pid=" + android.os.Process.myPid());
    }

    private void archiveCleanupCompletionIsObservable() throws Exception {
        var fixture = storeFixture();
        var writer = new HostStore(fixture);
        var other = new HostStore(fixture);
        var archive = archiveFixture(fixture, "observed-r7", 0);
        android.system.Os.chmod(archive.getPath(), 0500);
        try {
            writer.clearAll();
            throw new AssertionError("explicit cleanup failure was hidden");
        } catch (java.io.IOException expected) {
            check(writer.cleanup.exists() && archive.isDirectory(), "cleanup intent not retained");
        }
        long generation = writer.getVersioned("core_state").rev();
        var events = new ArrayBlockingQueue<StoreEvents.Change>(8);
        var observer = new StoreEvents(other, app().state, events::add);
        try {
            app().state.submit(() -> null).get();
            android.system.Os.chmod(archive.getPath(), 0700);
            check(writer.getVersioned("core_state").rev() == generation, "cleanup changed revision");
            var event = events.poll(5, TimeUnit.SECONDS);
            check(event != null && event.archiveChanged() && event.sources().isEmpty(), "no same-generation completion event");
            check(!archive.exists() && !writer.cleanup.exists(), "archive cleanup did not finish");
        } finally {
            observer.close();
            if (archive.exists()) android.system.Os.chmod(archive.getPath(), 0700);
        }
    }

    private void resetFromProductionErrorPage() throws Exception {
        var fixture = storeFixture();
        boolean missing = name.equals("S14-key-missing");
        var keys = new FaultyKeys();
        var store = missing ? new HostStore(fixture, keys) : new HostStore(fixture);
        store.set("core_state", "encrypted", null);
        long stale = store.getVersioned("core_state").rev();
        var record = new File(fixture.getFilesDir(), "store/core_state.enc");
        if (missing) {
            // API 35 auto-isolates confirmed misses; reproduce API 24–30's ambiguous missing alias.
            keys.legacy = true;
            keys.generated.clear();
            store = new HostStore(fixture, keys);
        } else {
            Files.write(record.toPath(), new byte[]{1});
        }
        app().store = store;
        launchCore();
        waitFor(() -> pageVisible() && "\"init\"".equals(webValue("document.documentElement.dataset.failed")));
        check(record.isFile(), "fixture was already auto-isolated");
        check("true".equals(webValue("typeof fixtureCall === 'undefined'")), "test page was loaded");
        long began = SystemClock.elapsedRealtime();
        webValue("[...document.querySelectorAll('button')].find(b => b.textContent === '重置本地数据…').click(); true");
        webValue("[...document.querySelectorAll('button')].find(b => b.textContent === '确认重置').click(); true");
        waitFor(() -> pageVisible() && "true".equals(webValue("document.documentElement.hasAttribute('data-ready')")));
        var fresh = store.getVersioned("core_state");
        check(fresh.rev() > stale && !"encrypted".equals(fresh.value())
                && (!record.exists() || Files.size(record.toPath()) > 1), "confirmed reset did not clear the unreadable archive");
        android.util.Log.i("SuperJLUClearAll", name + " production_reset_ready_ms=" + (SystemClock.elapsedRealtime() - began));
    }

    private void textScaleFollowsSystem() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        check(bridge(protocol, "info").getJSONObject("result").getDouble("textScale")
                == activity.getResources().getConfiguration().fontScale, "wrong system font scale");
        runOnMainSync(() -> check(activity.web.getSettings().getTextZoom() == 100, "WebView applies a second font scale"));

    }

    private void inexactAlarmDeliversInDoze() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        check(!app.getSystemService(android.app.AlarmManager.class).canScheduleExactAlarms(), "run with exact alarms denied");
        String id = "doze-" + java.util.UUID.randomUUID();
        long due = System.currentTimeMillis() + 15_000;
        var reminder = reminder(id, 0).put("at", Instant.ofEpochMilli(due).toString());
        app.state.submit(() -> {
            Reminders.replace(app, new JSONArray().put(reminder));
            return null;
        }).get();
        try {
            shell("dumpsys deviceidle force-idle deep");
            check("IDLE".equals(shell("dumpsys deviceidle get deep").strip()), "device did not enter deep Doze");
            waitFor(45_000, () -> notification(id) != null);
            check("IDLE".equals(shell("dumpsys deviceidle get deep").strip()), "device left deep Doze before delivery");
            android.util.Log.i("SuperJLUReminder", "doze_delivery_ms=" + (System.currentTimeMillis() - due));
        } finally {
            shell("dumpsys deviceidle unforce");
            app.getSystemService(NotificationManager.class).cancel(id, 1);
        }
    }

    private void quarantineRetentionAndExplicitRemoval() throws Exception {
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        File oldCorrupt = archiveFixture(fixture, "old-corrupt", 31);
        File oldMissing = archiveFixture(fixture, "old-missing", 30);
        File recent = archiveFixture(fixture, "recent", 29);
        launchCore();
        waitFor(() -> pageVisible() && !oldCorrupt.exists() && !oldMissing.exists());
        check(recent.isDirectory(), "discarded an archive before its retention period");
        webValue("window.__androidE2E.app.auth.forgetAccount('fixture').then(() => document.body.dataset.forgot = 'yes'); true");
        waitFor(() -> "\"yes\"".equals(webValue("document.body.dataset.forgot")));
        check(!recent.exists(), "forgetAccount left an archive");

        var resetArchive = archiveFixture(fixture, "reset", 0);
        app().store.set("core_state", "fixture", null);
        app().store.set("previous-data", "fixture", null);
        var record = new File(fixture.getFilesDir(), "store/core_state.enc");
        check(record.delete() && record.mkdir(), "fixture IO failure");
        runOnMainSync(() -> activity.web.reload());
        waitFor(() -> pageVisible() && webValue("document.body.innerText").contains("重置本地数据"));
        webValue("[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('重置本地数据')).click(); true");
        webValue("[...document.querySelectorAll('button')].find(b => b.textContent === '确认重置').click(); true");
        waitFor(() -> !resetArchive.exists() && "true".equals(webValue("document.documentElement.hasAttribute('data-ready')")));
        check(!record.isDirectory() && app().store.get("previous-data") == JSONObject.NULL,
                "confirmed reset left active data");
    }

    private File archiveFixture(android.content.Context fixture, String suffix, long ageDays) throws Exception {
        var archive = new File(fixture.getNoBackupFilesDir(), "quarantine-" + suffix);
        var records = new File(archive, "store");
        check(records.mkdirs(), "fixture archive");
        Files.write(new File(records, "credentials.enc").toPath(), new byte[]{0});
        check(archive.setLastModified(System.currentTimeMillis() - ageDays * 86_400_000L - 1000), "fixture age");
        return archive;
    }

    private void updateNoticeOncePerCoverage() throws Exception {
        var app = app();
        var fixture = storeFixture();
        app.store = new HostStore(fixture);
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel(3);
        var stale = new JSONObject("""
                {"v":2,"timezone":"Asia/Shanghai","generatedAt":"2026-12-01T00:00",
                 "termStart":"2026-08-31","termBoundary":"2026-12-02","coveredThrough":"2026-12-01",
                 "sessions":[],"strings":{},"theme":{}}
                """);
        app.state.submit(() -> {
            app.store.pref("lockscreennextclass", true);
            Widgets.publish(app, stale);
            return null;
        }).get();
        waitFor(() -> notification(null) != null);
        manager.cancel(3);
        waitFor(() -> notification(null) == null);
        app.state.submit(() -> {
            app.store = new HostStore(fixture);
            Widgets.publish(app, stale.put("generatedAt", "2026-12-03T00:00"));
            return null;
        }).get();
        check(notification(null) == null, "same coverage posted again after dismissal");
        var laterCoverage = new JSONObject(stale.toString())
                .put("coveredThrough", "2026-12-02").put("termBoundary", "2026-12-03");
        app.state.submit(() -> { Widgets.publish(app, laterCoverage); return null; }).get();
        waitFor(() -> notification(null) != null);
        manager.cancel(3);
        waitFor(() -> notification(null) == null);
        app.state.submit(() -> { Widgets.publish(app, stale); return null; }).get();
        check(notification(null) == null, "returning to a previous coverage posted again");

        long now = SchoolTime.parse("2026-12-07T10:00");
        var data = new JSONObject(stale.toString());
        data.remove("coveredThrough");
        data.remove("termBoundary");
        var unknown = WidgetSnapshot.parse(data);
        var partial = WidgetSnapshot.parse(data.put("coveredThrough", "2026-12-09"));
        var labels = new String[6];
        runOnMainSync(() -> {
            var parent = new FrameLayout(app);
            for (int kind = WidgetRenderer.TODAY; kind <= WidgetRenderer.WEEK; kind++) {
                labels[kind] = widgetEmptyText(parent, kind, unknown, now);
                labels[3 + kind] = widgetEmptyText(parent, kind, partial, now);
            }
        });
        for (int i = 0; i < labels.length; i++) {
            String expected = i == 3 + WidgetRenderer.TODAY ? app.getString(R.string.widget_no_class_today)
                    : WidgetSnapshot.UPDATE_PROMPT;
            check(expected.equals(labels[i]), "unexpected widget text: " + labels[i]);
        }
        data.put("coveredThrough", "2026-12-06").getJSONArray("sessions").put(new JSONObject("""
                {"title":"个人课程","place":"A101","start":"2026-12-07T11:00","end":"2026-12-07T12:00","color":"#a05030"}
                """));
        var knownCourses = WidgetSnapshot.parse(data);
        runOnMainSync(() -> {
            var parent = new FrameLayout(app);
            for (int kind = WidgetRenderer.TODAY; kind <= WidgetRenderer.WEEK; kind++) {
                var view = WidgetRenderer.render(app, kind, knownCourses, now).apply(app, parent);
                String heading = ((TextView) view.findViewById(R.id.widget_heading)).getText().toString();
                check(!WidgetSnapshot.UPDATE_PROMPT.equals(heading), heading);
                if (kind == WidgetRenderer.NEXT) {
                    check("个人课程".equals(heading), heading);
                    String detail = ((TextView) view.findViewById(R.id.widget_empty)).getText().toString();
                    check(detail.contains("11:00 A101"), detail);
                }
            }
        });
    }

    private static String widgetEmptyText(FrameLayout parent, int kind, WidgetSnapshot snapshot, long now) {
        var view = WidgetRenderer.render(parent.getContext(), kind, snapshot, now).apply(parent.getContext(), parent);
        return ((TextView) view.findViewById(R.id.widget_empty)).getText().toString();
    }

    private void resetSurvivesUnacknowledgedPage() throws Exception {
        var fixture = resetFixture == null ? storeFixture() : storeFixture(resetFixture);
        app().store = new HostStore(fixture);
        app().store.set("core_state", "fixture", null);
        damageTag(new File(fixture.getFilesDir(), "store/core_state.enc"));
        check(app().store.get("core_state") == JSONObject.NULL, "fixture was not isolated");
        launch();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("fixtureCall('ui.ready'); true");
        waitFor(() -> "1".equals(webValue("fixtureEvents.filter(e => e.type === 'storageReset').length")));
        var marker = new File(fixture.getNoBackupFilesDir(), "storage-reset.pending");
        check(marker.exists(), "delivery without page acknowledgement removed the marker");
        if (resetFixture != null) return; // The shell force-stops this process before the next phase.
        runOnMainSync(() -> activity.finish());
        waitFor(activity::isDestroyed);
        confirmReset(fixture);
    }

    private void resetReachesCoreOnRestart() throws Exception {
        confirmReset(storeFixture(resetFixture));
    }

    private void confirmReset(android.content.Context fixture) throws Exception {
        var marker = new File(fixture.getNoBackupFilesDir(), "storage-reset.pending");
        byte[] pending = Files.readAllBytes(marker.toPath());
        app().store = new HostStore(fixture);
        launchCore();
        waitFor(() -> "\"corrupt\"".equals(webValue("window.__androidE2E?.app.state.get().storageReset?.reason")));
        waitFor(() -> !marker.exists());
        check(((JSONObject) app().store.get("core_state")).getJSONObject("storageReset").getString("reason").equals("corrupt"),
                "acknowledgement preceded durable state");
        // Recreate the crash window between the core's commit and the marker unlink.
        Files.write(marker.toPath(), pending);
        check(new HostStore(fixture).pendingReset() == null && !marker.exists(), "already committed notice would replay");
    }

    private void corruptArchiveStartsAndNotifiesCore() throws Exception {
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        app().store.set("core_state", "encrypted", null);
        var record = new File(fixture.getFilesDir(), "store/core_state.enc");
        damageTag(record);
        launchCore();
        waitFor(() -> pageVisible() && "\"corrupt\"".equals(webValue(
                "window.__androidE2E?.app.state.get().storageReset?.reason")));
        check(Arrays.stream(fixture.getNoBackupFilesDir().listFiles()).anyMatch(dir ->
                new File(dir, "store/core_state.enc").isFile()), "corrupt ciphertext was not isolated");
    }

    private void frameCspMatchesUi() throws Exception {
        launch();
        var request = new android.webkit.WebResourceRequest() {
            public android.net.Uri getUrl() { return android.net.Uri.parse(WebAssets.ORIGIN + "/"); }
            public boolean isForMainFrame() { return true; }
            public boolean isRedirect() { return false; }
            public boolean hasGesture() { return false; }
            public String getMethod() { return "GET"; }
            public java.util.Map<String, String> getRequestHeaders() { return java.util.Collections.emptyMap(); }
        };
        var assets = new WebAssets(activity, WebAssets.ORIGIN, () -> {}, operations());
        var response = assets.shouldInterceptRequest(activity.web, request);
        String csp = response.getResponseHeaders().get("Content-Security-Policy");
        response.getData().close();
        check(csp.contains("frame-src 'self';"), csp);
    }

    private boolean pageVisible() {
        var result = new boolean[1];
        runOnMainSync(() -> {
            var splash = ((ViewGroup) activity.web.getParent()).getChildAt(1);
            result[0] = splash.getVisibility() == View.GONE;
        });
        return result[0];
    }

    private void corruptCoreStateTimesOut() throws Exception {
        var fixture = storeFixture();
        app().store = new HostStore(fixture);
        app().store.set("core_state", "encrypted", null);
        var record = new File(fixture.getFilesDir(), "store/core_state.enc");
        check(record.delete() && record.mkdir(), "fixture IO failure");
        long start = SystemClock.elapsedRealtime();
        launchCore();
        waitFor(4200, () -> pageVisible() && webValue("document.body.innerText").contains("重新启动"));
        check(SystemClock.elapsedRealtime() - start < 5000, "page used the startup timeout");
        check(record.delete(), "remove injected directory");
        webValue("[...document.querySelectorAll('button')].find(b => b.textContent === '重新启动').click(); true");
        waitFor(() -> pageVisible() && "true".equals(webValue("document.documentElement.hasAttribute('data-ready')")));
    }

    private void launchCore() {
        activity = (MainActivity) startActivitySync(new Intent(getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("superjlu.simulatorPort", 18779));
    }

    private void widgetCourseRowsOpenSchedule() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        launchCore();
        waitFor(() -> pageVisible() && "true".equals(webValue("window.__androidE2E?.app.state.get().ready")));

        long now = System.currentTimeMillis();
        String title = "R8 课程行";
        var session = WireJson.object("start", Instant.ofEpochMilli(SchoolTime.today(now)).toString(),
                "end", Instant.ofEpochMilli(SchoolTime.nextMidnight(now)).toString(),
                "title", title, "place", "教室", "color", "#b06045");
        var snapshot = testSnapshot().put("sessions", new JSONArray().put(session))
                .put("coveredThrough", SchoolTime.format(SchoolTime.nextMonday(now) - 1, "yyyy-MM-dd"));
        app.state.submit(() -> { Widgets.publish(app, snapshot); return null; }).get();

        var manager = AppWidgetManager.getInstance(app);
        var host = new AppWidgetHost(activity, 808);
        host.startListening();
        try {
            for (Class<?> provider : new Class<?>[]{TodayWidget.class, WeekWidget.class}) {
                webValue("document.querySelector('nav[aria-label=\"主导航\"] button[data-tab=\"grades\"]').click(); true");
                waitFor(() -> activeTab("grades"));

                int id = host.allocateAppWidgetId();
                var automation = getUiAutomation();
                automation.adoptShellPermissionIdentity("android.permission.BIND_APPWIDGET");
                try {
                    check(manager.bindAppWidgetIdIfAllowed(id, new ComponentName(app, provider)), "bind " + provider);
                } finally {
                    automation.dropShellPermissionIdentity();
                }

                var widget = new AppWidgetHostView[1];
                runOnMainSync(() -> {
                    widget[0] = host.createView(activity, id, manager.getAppWidgetInfo(id));
                    activity.addContentView(widget[0], new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 400));
                });
                app.state.submit(() -> { Widgets.refresh(app); return null; }).get();
                var point = new int[2];
                waitFor(() -> {
                    runOnMainSync(() -> findCourseRow(widget[0], title, point));
                    return point[0] != 0;
                });
                long started = SystemClock.elapsedRealtime();
                shell("input tap " + point[0] + " " + point[1]);
                waitFor(() -> activeTab("schedule"));
                check("superjlu://tab/schedule".equals(activity.getIntent().getDataString()), provider + " sent the wrong link");
                android.util.Log.i("SuperJLUWidgetMeasure", "provider=" + provider.getSimpleName() + " tap_to_schedule_ms="
                        + (SystemClock.elapsedRealtime() - started));
                runOnMainSync(() -> ((ViewGroup) widget[0].getParent()).removeView(widget[0]));
                host.deleteAppWidgetId(id);
            }
        } finally {
            host.deleteHost();
        }
    }

    private boolean activeTab(String tab) throws Exception {
        return "true".equals(webValue("!!document.querySelector('section.tabview[data-tab=\"" + tab
                + "\"]:not([hidden]):not([aria-busy]) .stack-page[data-depth=\"0\"]:not([hidden])')"));
    }

    private static void findCourseRow(AppWidgetHostView widget, String title, int[] point) {
        ListView list = widget.findViewById(R.id.widget_rows);
        View row = list == null ? null : list.getChildAt(0);
        TextView text = row == null ? null : row.findViewById(R.id.widget_row_text);
        if (text == null || !title.contentEquals(text.getText())) return;
        row.getLocationOnScreen(point);
        point[0] += row.getWidth() / 2;
        point[1] += row.getHeight() / 2;
    }

    private void widgetRefreshMeasurements() throws Exception {
        var app = app();
        var manager = android.appwidget.AppWidgetManager.getInstance(app);
        int count = 0;
        for (Class<?> provider : new Class<?>[]{TodayWidget.class, NextWidget.class, WeekWidget.class}) {
            count += manager.getAppWidgetIds(new android.content.ComponentName(app, provider)).length;
        }
        check(count > 0, "the emulator needs a pinned SuperJLU widget");
        check(app.state.submit(() -> Widgets.load(app).hasSchedule()).get(), "sync the fixture schedule first");
        for (int trial = 1; trial <= 5; trial++) {
            long elapsed = app.state.submit(() -> {
                long start = SystemClock.elapsedRealtimeNanos();
                Widgets.refresh(app);
                return (SystemClock.elapsedRealtimeNanos() - start) / 1000;
            }).get();
            android.util.Log.i("SuperJLUWidgetMeasure", "trial=" + trial + " widgets=" + count + " total_us=" + elapsed);
        }
    }

    private String webValue(String expression) throws Exception {
        var result = new ArrayBlockingQueue<String>(1);
        runOnMainSync(() -> activity.web.evaluateJavascript(expression, result::add));
        return result.poll(3, TimeUnit.SECONDS);
    }

    private ShellApp app() {
        return (ShellApp) getTargetContext().getApplicationContext();
    }

    private void corruptSnapshotDoesNotBlockReminder() throws Exception {
        var app = app();
        var file = new File(app.getFilesDir(), "host/widget-snapshot.enc");
        byte[] previous = file.exists() ? java.nio.file.Files.readAllBytes(file.toPath()) : null;
        app.getSystemService(NotificationManager.class).cancel("restore", 1);
        app.state.submit(() -> {
            app.store.internal("reminders", new JSONArray().put(reminder("restore", -1)));
            try (var out = new FileOutputStream(file)) { out.write(0); }
            return null;
        }).get();
        try {
            app.sendBroadcast(new Intent(app, WidgetReceiver.class).setAction("local-test-restore"));
            waitFor(() -> notification("restore") != null);
        } finally {
            if (previous == null) check(file.delete(), "failed to clean up test snapshot");
            else java.nio.file.Files.write(file.toPath(), previous);
        }
    }

    private void termBoundaryAndSnapshotSize() throws Exception {
        var app = app();
        app.store = new HostStore(storeFixture());
        app.getSystemService(NotificationManager.class).cancel(3);
        app.store.pref("lockscreennextclass", true);
        long now = System.currentTimeMillis();
        var raw = new JSONArray();
        var data = new JSONObject().put("v", 2).put("timezone", "Asia/Shanghai")
                .put("generatedAt", Instant.ofEpochMilli(now).toString())
                .put("termStart", "2026-01-01").put("termBoundary", WidgetSnapshot.date(now, "yyyy-MM-dd"))
                .put("coveredThrough", WidgetSnapshot.date(now, "yyyy-MM-dd"))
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
        check(shell("cmd jobscheduler run -f " + app.getPackageName() + " 21322").contains("Running"),
                "could not trigger midnight job");
        waitFor(() -> notification(null) != null);
    }

    private void bridgeReportsFailedRenameAndDelete() throws Exception {
        launch();
        var protocol = new HostProtocol(activity, operations());
        var sample = "regression-sync";
        check(bridge(protocol, "store.set", sample, "old").getBoolean("ok"), "seed record");
        var stage = new File(activity.getFilesDir(), "store/" + sample + ".enc.new");
        android.system.Os.symlink("/dev/null", stage.getPath());
        try {
            var sync = bridge(protocol, "store.set", sample, "new");
            check(!sync.getBoolean("ok") && "io".equals(sync.getJSONObject("error").getString("code")), sync.toString());
            check("old".equals(bridge(protocol, "store.get", sample).getString("result")), "lost original");
        } finally {
            bridge(protocol, "store.delete", sample);
        }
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
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        String token = "renderer-" + SystemClock.elapsedRealtime();
        webValue("void fixtureCall('http.request', {method:'GET', headers:[], timeoutMs:3000,"
                + "url:'http://127.0.0.1:18766/stall/" + token + "'})");
        waitFor(() -> "body".equals(socketState(token)));
        runOnMainSync(() -> old.loadUrl("chrome://crash"));
        waitFor(() -> activity.web != old);
        long rebuilt = SystemClock.elapsedRealtime();
        waitFor(350, () -> socketState(token).matches("\\d+"));
        long afterRebuild = SystemClock.elapsedRealtime() - rebuilt;
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("void fixtureCall('info').then(info => window.platform = info.platform)");
        waitFor(() -> "\"android\"".equals(webValue("window.platform")));
        String closed = socketState(token);
        check(Integer.parseInt(closed) < 2900, "renderer teardown waited for original deadline: " + closed);
        android.util.Log.i("SuperJLURegression", "renderer socket closed after " + closed
                + " ms from request, observed within " + afterRebuild + " ms of replacement");
    }

    private String socketState(String token) throws Exception {
        var url = new java.net.URL("http://127.0.0.1:18766/closure/" + token);
        try (var input = url.openConnection(java.net.Proxy.NO_PROXY).getInputStream()) {
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
        }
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
        var manager = app.getSystemService(NotificationManager.class);
        manager.cancel("expired", 1);
        manager.cancel("due", 1);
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
                return top.toLowerCase(java.util.Locale.ROOT).contains("browser") || top.contains("chrome");
            }
        });
    }

    private void exportSurvivesActivityRecreation() throws Exception {
        String filename = "R3A-11-" + SystemClock.elapsedRealtime() + ".txt";
        String payload = "回归测试\n";
        try {
            launch();
            waitFor(activity::hasWindowFocus);
            var request = WireJson.object("name", filename, "mime", "text/plain",
                    "data", WireJson.base64(payload.getBytes(StandardCharsets.UTF_8)));
            MainActivity previous = activity;
            var recreated = addMonitor(MainActivity.class.getName(), null, false);
            waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
            webValue("void fixtureCall('file.save', " + request + ")");
            waitFor(() -> !previous.hasWindowFocus());
            runOnMainSync(previous::recreate);
            waitFor(previous::isDestroyed);
            waitFor(() -> click("android:id/button1", null));
            MainActivity fresh = (MainActivity) waitForMonitorWithTimeout(recreated, 5000);
            check(fresh != null && previous != fresh, "Activity was not recreated");
            waitFor(() -> shell("cat /sdcard/Download/" + filename).strip().equals(payload.strip()));
            activity = fresh;
            pickSurvivesActivityRecreation(filename, payload);
        } finally {
            shell("rm -f /sdcard/Download/" + filename);
        }
    }

    private void pickSurvivesActivityRecreation(String filename, String payload) throws Exception {
        MainActivity previous = activity;
        waitFor(previous::hasWindowFocus);
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        var monitor = addMonitor(MainActivity.class.getName(), null, false);
        String pick = "fixtureCall('file.pick', {accept:['.txt'], maxBytes:100})";
        webValue("void " + pick);
        waitFor(() -> !previous.hasWindowFocus());
        runOnMainSync(previous::recreate);
        waitFor(previous::isDestroyed);
        waitFor(() -> click(null, filename));
        activity = (MainActivity) waitForMonitorWithTimeout(monitor, 5000);
        check(activity != null && activity != previous, "picker Activity was not recreated");
        waitFor(activity::hasWindowFocus);
        app().files.submit(() -> null).get();
        waitForIdleSync();
        waitFor(() -> "\"function\"".equals(webValue("typeof fixtureCall")));
        webValue("void " + pick + ".then(file => window.picked = file)");
        waitFor(() -> click("android:id/button1", "继续"));
        String expected = JSONObject.quote(WireJson.base64(payload.getBytes(StandardCharsets.UTF_8)));
        waitFor(() -> expected.equals(webValue("window.picked?.data")));
    }

    private boolean click(String id, String text) {
        var root = getUiAutomation().getRootInActiveWindow();
        if (root == null) return false;
        var nodes = id == null ? root.findAccessibilityNodeInfosByText(text)
                : root.findAccessibilityNodeInfosByViewId(id);
        for (var node : nodes) {
            if (text != null && !android.text.TextUtils.equals(text, node.getText())) continue;
            for (var target = node; target != null; target = target.getParent()) {
                if (target.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)) return true;
            }
        }
        return false;
    }

    private String shell(String command) throws Exception {
        try (var file = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
                getUiAutomation().executeShellCommand(command))) {
            return new String(file.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private void waitFor(Callable<Boolean> predicate) throws Exception {
        waitFor(5000, predicate);
    }

    private void waitFor(int timeout, Callable<Boolean> predicate) throws Exception {
        long end = SystemClock.elapsedRealtime() + timeout;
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
