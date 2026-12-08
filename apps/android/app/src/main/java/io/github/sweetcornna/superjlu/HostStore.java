package io.github.sweetcornna.superjlu;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

final class HostStore {
    private static final String CORE_STATE = "core_state";
    private static final String RESET_RECEIPT = "_androidStorageReset";
    private static final String SCHEDULE_NOTICE_PERIODS = "android.schedule-update-periods";
    private static final int KEY_READ_ATTEMPTS = 4;
    private static final String QUARANTINE_PREFIX = "quarantine-";
    private static final long QUARANTINE_RETENTION_MS = 30 * 24 * 60 * 60_000L;
    private static final long REVISION_SPAN = 1L << 32;
    private static final Pattern NAME = Pattern.compile("[a-z0-9_-]{1,64}");
    private static final Pattern RECORD_FILE = Pattern.compile("([a-z0-9_-]{1,64})\\.enc(?:\\.bak)?");
    private static final Object PROCESS_LOCK = new Object();

    private final Context context;
    final File publicDir;
    private final File privateDir;
    final File controlDir;
    private final File wrapped;
    private final File moving;
    private final File pending;
    private final File forgetting;
    final File generation;
    final File cleanup;
    private final File generationHighWater;
    private final File notificationIds;
    Consumer<String> resetCheckpoint;
    private final File legacyHighWater;
    private final SharedPreferences prefs;
    private final WrappingKeys wrappingKeys;
    private final SecureRandom random = new SecureRandom();
    private final HashMap<String, LocalWrite> localWrites = new HashMap<>();
    private SecretKey master;
    private byte[] loadedWrap;
    private long verifiedBase = -1;

    HostStore(Context context) {
        this(context, new WrappingKeys() {
            @Override public SecretKey get(String alias) throws GeneralSecurityException, IOException {
                return (SecretKey) androidKeys().getKey(alias, null);
            }

            @Override public boolean contains(String alias) throws GeneralSecurityException, IOException {
                return androidKeys().containsAlias(alias);
            }

            @Override public SecretKey generate(String alias) throws GeneralSecurityException {
                var generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(alias,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256).build());
                return generator.generateKey();
            }
        });
    }

    HostStore(Context context, WrappingKeys wrappingKeys) {
        this.context = context;
        this.wrappingKeys = wrappingKeys;
        publicDir = new File(context.getFilesDir(), "store");
        privateDir = new File(context.getFilesDir(), "host");
        controlDir = context.getNoBackupFilesDir();
        wrapped = new File(privateDir, "storage-key.wrapped");
        moving = new File(controlDir, "storage-reset.moving");
        pending = new File(controlDir, "storage-reset.pending");
        forgetting = new File(controlDir, "storage-forget.pending");
        generation = new File(controlDir, "storage.generation");
        generationHighWater = new File(controlDir, "storage.generation-high-water");
        cleanup = new File(controlDir, "storage-cleanup.pending");
        notificationIds = new File(controlDir, "storage-notifications");
        legacyHighWater = new File(controlDir, "storage.legacy-high-water");
        prefs = context.getSharedPreferences("host-prefs", Context.MODE_PRIVATE);
    }

    static String name(String value) throws HostFailure {
        if (!NAME.matcher(value).matches()) throw new HostFailure("denied", "存储名称无效");
        return value;
    }

    record Versioned(Object value, long rev, boolean deleted, long generation) {}

    Object get(String name) throws Exception {
        return getVersioned(name).value();
    }

    Versioned getVersioned(String name) throws Exception {
        name(name);
        return locked(() -> publicRecord(name));
    }

    void set(String name, Object value, String source) throws Exception {
        change(name, null, value, false, source);
    }

    void delete(String name, String source) throws Exception {
        change(name, null, JSONObject.NULL, true, source);
    }

    Long compareAndSet(String name, long expected, Object value, String source) throws Exception {
        return change(name, expected, value, false, source);
    }

    private Long change(String name, Long expected, Object value, boolean deleted, String source) throws Exception {
        name(name);
        return locked(() -> {
            var currentRecord = publicRecord(name);
            long current = currentRecord.rev();
            if (expected != null && expected != current) return null;
            long base = currentRecord.generation();
            if (current == StoreCodec.MAX_REVISION || (base != 0 && current - base == REVISION_SPAN - 1)) {
                throw new IOException("存储修订号已用尽");
            }
            boolean forget = name.equals(CORE_STATE) && credentialForgotten(currentRecord.value(), value);
            long next = forget ? nextRevisionBase() + 1 : current + 1;
            byte[] blob = StoreCodec.sealRecord(key(), name, nonce(), encode(value), next, deleted);
            if (!forget && base == 0 && next >= REVISION_SPAN) rememberHighWater(next, false);
            byte[] prefix = forget || source != null ? Arrays.copyOf(blob, StoreCodec.RECORD_PREFIX) : null;
            if (forget) {
                persistIntent(forgetting, WireJson.object("prefix", Base64.encodeToString(prefix, Base64.NO_WRAP),
                        "base", next - 1, "archives", new JSONArray(quarantines(Long.MAX_VALUE)),
                        "notifications", notificationsToWithdraw()));
            }
            long inode = write(file(publicDir, name), blob, source != null);
            if (source == null) localWrites.remove(name);
            else localWrites.put(name, new LocalWrite(prefix, inode, source));
            if (forget) {
                maintainForgottenAccount();
                maintainArchives();
            }
            if (name.equals(CORE_STATE) && value instanceof JSONObject archive && archive.has(RESET_RECEIPT)) {
                try {
                    acknowledgeReset(readReset(), archive);
                } catch (IOException | JSONException error) {
                    // The archive has committed. A later delivery check can finish this acknowledgement.
                    android.util.Log.e("SuperJLUStore", "Could not clear delivered storage reset", error);
                }
            }
            return next;
        });
    }

    JSONArray list() throws Exception {
        return locked(() -> {
            var live = new JSONArray();
            for (String name : recordNames(publicDir)) {
                try {
                    if (!readPublic(name).deleted()) live.put(name);
                } catch (AEADBadTagException corrupt) {
                    quarantine("corrupt");
                    return new JSONArray();
                }
            }
            return live;
        });
    }

    record ResetNotice(String id, String reason) {}

    static String resetReceipt(String name, Object value) {
        return name.equals(CORE_STATE) && value instanceof JSONObject archive
                ? archive.optString(RESET_RECEIPT, null) : null;
    }

    ResetNotice pendingReset() throws Exception {
        return pending.exists() ? withLock(this::pendingResetLocked) : null;
    }

    ResetNotice pendingResetLocked() throws Exception {
        if (!pending.exists()) return null;
        loadKey();
        Object archive = publicRecord(CORE_STATE).value();
        ResetNotice reset = readReset();
        return acknowledgeReset(reset, archive) ? null : reset;
    }

    private ResetNotice readReset() throws IOException, JSONException {
        byte[] bytes = read(pending);
        if (bytes == null) return null;
        var notice = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        return new ResetNotice(notice.getString("directory"), notice.getString("reason"));
    }

    private boolean acknowledgeReset(ResetNotice reset, Object value) throws IOException {
        if (reset == null || !(value instanceof JSONObject archive)
                || !reset.id().equals(archive.optString(RESET_RECEIPT))) return false;
        JSONObject notice = archive.optJSONObject("storageReset");
        if (notice == null || !reset.reason().equals(notice.optString("reason"))) return false;
        unlink(pending);
        return true;
    }

    Object pref(String name) throws Exception {
        String stored = prefs.getString(name(name), null);
        return stored == null ? JSONObject.NULL : new JSONTokener(stored).nextValue();
    }

    void pref(String name, Object value) throws Exception {
        if (!prefs.edit().putString(name(name), WireJson.encode(value)).commit()) {
            throw new IOException("偏好写入失败");
        }
    }

    boolean recordScheduleNotice(long coverageEnd) throws IOException {
        var previous = prefs.getStringSet(SCHEDULE_NOTICE_PERIODS, Collections.emptySet());
        String period = Long.toString(coverageEnd);
        if (previous.contains(period)) return false;
        var periods = new HashSet<>(previous);
        periods.add(period);
        if (!prefs.edit().putStringSet(SCHEDULE_NOTICE_PERIODS, periods).commit()) throw new IOException("无法保存课表通知");
        return true;
    }

    Object internal(String name) throws Exception {
        return withLock(() -> publicationLocked(name).payload());
    }

    void internal(String name, Object value) throws Exception {
        withLock(() -> {
            publishLocked(name, null, value);
            return null;
        });
    }

    record Publication(long generation, Long basis, Object payload) {}

    // Callers keep the store lock through the synchronous AlarmManager or AppWidgetManager update.
    void publishLocked(String name, Long basis, Object payload) throws Exception {
        loadKey();
        if (basis != null && publicRecord(CORE_STATE).rev() != basis) {
            throw new HostFailure("conflict", "课表档案已更新");
        }
        writePublicationLocked(name, new Publication(revisionBase(), basis, payload));
    }

    Publication publicationLocked(String name) throws Exception {
        byte[] blob = read(file(privateDir, name));
        if (blob == null) return new Publication(revisionBase(), null, JSONObject.NULL);
        loadKey();
        long base = revisionBase();
        if (master == null) return new Publication(base, null, JSONObject.NULL);
        Object decoded = decode(StoreCodec.open(master, name, blob));
        if (!(decoded instanceof JSONObject envelope) || !envelope.has("_androidPublication")) {
            return new Publication(base, null, decoded);
        }
        if (envelope.getLong("_androidPublication") != base) return new Publication(base, null, JSONObject.NULL);
        return new Publication(base, envelope.isNull("basis") ? null : envelope.getLong("basis"), envelope.get("payload"));
    }

    void writePublicationLocked(String name, Publication publication) throws Exception {
        var envelope = WireJson.object("_androidPublication", publication.generation(),
                "basis", publication.basis(), "payload", publication.payload());
        write(file(privateDir, name), StoreCodec.seal(key(), name, nonce(), encode(envelope)));
        syncDirectory(privateDir);
    }

    record PublicationStamp(long generation, String noncePrefix) {}

    PublicationStamp publicationStampLocked(String name) throws IOException {
        var record = file(privateDir, name);
        var backup = sibling(record, ".bak");
        byte[] prefix = readPrefix(backup.isFile() ? backup : record, StoreCodec.SEALED_PREFIX);
        return new PublicationStamp(revisionBase(), prefix == null ? null : WireJson.base64(prefix));
    }

    private Versioned publicRecord(String name) throws Exception {
        try {
            return readPublic(name);
        } catch (AEADBadTagException corrupt) {
            quarantine("corrupt");
            return missingRecord();
        }
    }

    private Versioned readPublic(String name) throws Exception {
        byte[] blob = read(file(publicDir, name));
        if (blob == null) return missingRecord();
        StoreCodec.Record record = StoreCodec.openRecord(master, name, blob);
        try {
            long base = revisionBase();
            if (base == 0 && record.rev() >= REVISION_SPAN) rememberHighWater(record.rev(), false);
            var result = new Versioned(decode(record.data()), Math.max(base, record.rev()), record.deleted(), base);
            return result;
        } catch (JSONException invalid) {
            throw new GeneralSecurityException("存储记录内容无效", invalid);
        }
    }

    private Versioned missingRecord() throws IOException {
        long base = revisionBase();
        return new Versioned(JSONObject.NULL, base, true, base);
    }

    long revisionBase() throws IOException {
        long base = readGeneration();
        if (base < 0) throw new IOException("存储代次无效");
        if (base != verifiedBase || base == 0) {
            var water = highWater();
            if (water.generation() && water.revision() > base) throw new IOException("存储代次缺失或已回退");
            if (base != 0) rememberHighWater(base, true);
            verifiedBase = base;
        }
        return base;
    }

    private long readGeneration() throws IOException {
        if (generation.isDirectory()) return -1;
        byte[] bytes = read(generation);
        if (bytes == null) return 0;
        long base = bytes.length == Long.BYTES ? readLong(bytes) : StoreCodec.readCheckedRevision(bytes, -1);
        return base >= REVISION_SPAN && base < StoreCodec.MAX_REVISION ? base : -1;
    }

    private long nextRevisionBase() throws IOException {
        long legacy = legacyHighWater.isFile() ? readLong(read(legacyHighWater)) : 0;
        var water = highWater();
        long floor = water.generation() ? water.revision() + REVISION_SPAN : water.revision() + 1;
        long next = Math.max(Math.max(0, readGeneration()) + REVISION_SPAN, Math.max(floor, legacy + 1));
        if (next >= StoreCodec.MAX_REVISION) throw new IOException("存储代次已用尽");
        return next;
    }

    private static long readLong(byte[] bytes) {
        if (bytes == null || bytes.length != Long.BYTES) return -1;
        long value = ByteBuffer.wrap(bytes).getLong();
        return value >= 0 && value < StoreCodec.MAX_REVISION ? value : -1;
    }

    // The complemented value reserves a whole generation. A nonnegative value reserves a legacy revision.
    private record GenerationWater(long revision, boolean generation) {}

    private GenerationWater highWater() throws IOException {
        byte[] bytes = read(generationHighWater);
        if (bytes == null) return new GenerationWater(0, false);
        long value = StoreCodec.readCheckedRevision(bytes, Long.MAX_VALUE);
        long revision = value < 0 ? ~value : value;
        if (revision >= StoreCodec.MAX_REVISION) throw new IOException("存储代次高水位校验失败");
        return new GenerationWater(revision, value < 0);
    }

    private void rememberHighWater(long rev, boolean generation) throws IOException {
        var previous = highWater();
        if (rev <= previous.revision()) return;
        write(generationHighWater, StoreCodec.checkedRevision(generation ? ~rev : rev));
        syncDirectory(controlDir);
    }

    private void commitGeneration(long base) throws IOException {
        rememberHighWater(base, true);
        if (readGeneration() != base) {
            write(generation, StoreCodec.checkedRevision(base));
            syncDirectory(controlDir);
        }
        verifiedBase = base;
    }

    static String recordName(String filename) {
        var match = RECORD_FILE.matcher(filename);
        return match.matches() ? match.group(1) : null;
    }

    static TreeSet<String> recordNames(File directory) {
        var names = new TreeSet<String>();
        String[] files = directory.list();
        if (files != null) {
            for (String filename : files) {
                String name = recordName(filename);
                if (name != null) names.add(name);
            }
        }
        return names;
    }

    private <T> T locked(Work<T> operation) throws Exception {
        return withLock(() -> {
            loadKey();
            return operation.run();
        });
    }

    <T> T withLock(Work<T> operation) throws Exception {
        return withFileLock(() -> {
            finishQuarantine();
            maintainForgottenAccount();
            maintainArchives();
            return operation.run();
        });
    }

    private <T> T withFileLock(Work<T> operation) throws Exception {
        synchronized (PROCESS_LOCK) {
            mkdir(controlDir);
            // Every process locks the same stable inode, including while the archive is moved.
            try (var stream = new FileOutputStream(new File(controlDir, "storage.lock"), true);
                 var lock = stream.getChannel().lock()) {
                return operation.run();
            }
        }
    }

    private void loadKey() throws Exception {
        byte[] bytes = read(wrapped);
        if (master != null && Arrays.equals(loadedWrap, bytes)) return;
        master = null;
        loadedWrap = null;
        if (bytes == null) {
            if (!recordNames(publicDir).isEmpty() || !recordNames(privateDir).isEmpty()) quarantine("key-missing");
            return;
        }

        try {
            var binding = StoreCodec.binding(bytes);
            byte[] raw = readWrappingKey(binding.alias(), wrapping -> wrappingKeys.unwrap(wrapping, binding.envelope()));
            if (raw == null) quarantine("key-missing");
            else setKey(raw, bytes);
        } catch (AEADBadTagException corrupt) {
            quarantine("corrupt");
        }
    }

    private <T> T readWrappingKey(String alias, KeyRead<T> operation) throws HostFailure, AEADBadTagException {
        boolean consistentlyMissing = true;
        for (int attempt = 0; attempt < KEY_READ_ATTEMPTS; attempt++) {
            if (attempt > 0) SystemClock.sleep(20L << (attempt - 1));
            try {
                SecretKey key = wrappingKeys.get(alias);
                if (key != null) return operation.read(key);
                // On API 24–30 both calls can report absence during a binder failure.
                if (wrappingKeys.contains(alias)) consistentlyMissing = false;
            } catch (AEADBadTagException corrupt) {
                throw corrupt;
            } catch (GeneralSecurityException | IOException | RuntimeException unavailable) {
                consistentlyMissing = false;
            }
        }
        if (consistentlyMissing && wrappingKeys.canConfirmMissing()) return null;
        throw new HostFailure("crypto", "暂时无法读取设备加密密钥，请重新启动");
    }

    private SecretKey key() throws Exception {
        if (master != null) return master;
        // AndroidKeyStore generation can replace a same-name entry, so each binding gets a new name.
        UUID bindingGeneration = UUID.randomUUID();
        String alias = StoreCodec.wrappingAlias(bindingGeneration);
        var wrapping = wrappingKeys.generate(alias);
        byte[] raw = new byte[32];
        random.nextBytes(raw);
        try {
            Cipher cipher = StoreCodec.cipher();
            cipher.init(Cipher.ENCRYPT_MODE, wrapping);
            byte[] envelope = StoreCodec.wrap(cipher, raw);
            byte[] verified = readWrappingKey(alias, key -> wrappingKeys.unwrap(key, envelope));
            try {
                if (!Arrays.equals(raw, verified)) {
                    throw new GeneralSecurityException("设备加密密钥回读验证失败");
                }
            } finally {
                if (verified != null) Arrays.fill(verified, (byte) 0);
            }
            byte[] blob = StoreCodec.bind(bindingGeneration, envelope);
            write(wrapped, blob);
            setKey(raw, blob);
            return master;
        } finally {
            Arrays.fill(raw, (byte) 0);
        }
    }

    private void setKey(byte[] raw, byte[] blob) {
        master = new SecretKeySpec(raw, "AES");
        Arrays.fill(raw, (byte) 0);
        loadedWrap = blob;
    }

    private static KeyStore androidKeys() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    private void quarantine(String reason) throws Exception {
        master = null;
        loadedWrap = null;
        beginReset(reason);
    }

    private void beginReset(String reason) throws Exception {
        String directory = QUARANTINE_PREFIX + UUID.randomUUID();
        var archives = reason == null ? quarantines(Long.MAX_VALUE) : new TreeSet<String>();
        if (reason == null) archives.add(directory);
        persistIntent(moving, WireJson.object("reason", reason, "directory", directory,
                "base", nextRevisionBase(), "archives", new JSONArray(archives),
                "notifications", notificationsToWithdraw()));
        checkpoint("intent");
        finishQuarantine();
    }

    private void finishQuarantine() throws Exception {
        byte[] move = read(moving);
        if (move == null) return;
        var notice = new JSONObject(new String(move, StandardCharsets.UTF_8));
        var archive = new File(controlDir, notice.getString("directory"));
        boolean explicit = notice.isNull("reason");
        if (!notice.has("base") || !notice.has("archives") || !notice.has("notifications")) {
            // Upgrade an interrupted reset from a previous Android build.
            if (!notice.has("base")) notice.put("base", nextRevisionBase());
            var archives = explicit ? quarantines(Long.MAX_VALUE) : new TreeSet<String>();
            if (explicit) archives.add(archive.getName());
            notice.put("archives", new JSONArray(archives)).put("notifications", notificationsToWithdraw());
            persistIntent(moving, notice);
        }
        mkdir(archive);
        if (publicDir.exists()) rename(publicDir, new File(archive, "store"));
        checkpoint("store-moved");
        if (privateDir.exists()) rename(privateDir, new File(archive, "host"));
        checkpoint("host-moved");
        if (readGeneration() < 0) rename(generation, new File(archive, generation.getName()));
        localWrites.clear();
        master = null;
        loadedWrap = null;
        mkdir(publicDir.getParentFile());
        syncDirectory(publicDir.getParentFile());
        syncDirectory(archive);
        syncDirectory(controlDir);
        commitGeneration(notice.getLong("base"));
        checkpoint("generation");
        clearEffects(notice.getJSONArray("notifications"), false);
        if (explicit) {
            unlink(sibling(pending, ".bak"));
            checkpoint("pending-backup");
            unlink(pending);
            checkpoint("pending");
            // An explicit reset already captured every existing archive under this lock.
            persistIntent(cleanup, notice.getJSONArray("archives"));
            unlink(moving);
        } else {
            rename(moving, pending);
        }
        syncDirectory(controlDir);
        checkpoint("moving");
    }

    private void clearEffects(JSONArray notifications, boolean activeDirectories) throws Exception {
        if (activeDirectories) {
            for (String name : new String[]{Reminders.PLAN, Widgets.SNAPSHOT}) {
                File record = file(privateDir, name);
                unlink(sibling(record, ".bak"));
                unlink(record);
            }
            if (privateDir.isDirectory()) syncDirectory(privateDir);
        }
        if (!prefs.edit().remove(SCHEDULE_NOTICE_PERIODS).commit()) throw new IOException("无法清除课表通知记录");
        checkpoint("history");
        Reminders.clear(context, notifications);
        checkpoint("notifications");
        unlink(notificationIds);
        checkpoint("notification-ids");
        Widgets.clear(context);
        checkpoint("widgets");
    }

    private JSONArray postedNotifications() throws JSONException, IOException {
        byte[] raw = read(notificationIds);
        return raw == null ? new JSONArray() : new JSONArray(new String(raw, StandardCharsets.UTF_8));
    }

    private JSONArray notificationsToWithdraw() {
        try {
            return postedNotifications();
        } catch (IOException | JSONException invalid) {
            // Android can still withdraw this app's entire notification namespace.
            Log.w("SuperJLUStore", "Could not read posted notification IDs", invalid);
            return new JSONArray();
        }
    }

    void rememberNotification(String id) throws Exception {
        var ids = notificationsToWithdraw();
        for (int i = 0; i < ids.length(); i++) if (id.equals(ids.getString(i))) return;
        ids.put(id);
        persistIntent(notificationIds, ids);
    }

    private void checkpoint(String step) {
        if (BuildConfig.DEBUG && resetCheckpoint != null) resetCheckpoint.accept(step);
    }

    private void persistIntent(File path, Object intent) throws IOException {
        write(path, encode(intent));
        syncDirectory(controlDir);
    }

    private static boolean credentialForgotten(Object current, Object proposed) {
        if (!(proposed instanceof JSONObject archive)) return false;
        var next = archive.optJSONObject("credentialRevisions");
        if (next == null) return false;
        var previous = current instanceof JSONObject old ? old.optJSONObject("credentialRevisions") : null;
        var accounts = next.keys();
        while (accounts.hasNext()) {
            String account = accounts.next();
            String revision = next.optString(account, "");
            if (!revision.isEmpty() && (previous == null || !revision.equals(previous.optString(account)))) return true;
        }
        return false;
    }

    private void finishForgottenAccount() throws Exception {
        byte[] bytes = read(forgetting);
        if (bytes == null) return;
        // R6 wrote the ciphertext prefix alone.
        if (bytes.length == StoreCodec.RECORD_PREFIX) {
            if (Arrays.equals(bytes, recordPrefix(CORE_STATE))) queueArchives(new JSONArray(quarantines(Long.MAX_VALUE)));
        } else {
            var intent = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
            byte[] prefix = Base64.decode(intent.getString("prefix"), Base64.NO_WRAP);
            long base = intent.getLong("base");
            long active = readGeneration();
            if (active <= base && (active == base || Arrays.equals(prefix, recordPrefix(CORE_STATE)))) {
                syncDirectory(publicDir);
                commitGeneration(base);
                clearEffects(intent.getJSONArray("notifications"), true);
                queueArchives(intent.getJSONArray("archives"));
            }
        }
        unlink(forgetting);
        syncDirectory(controlDir);
    }

    private void maintainForgottenAccount() {
        try {
            finishForgottenAccount();
        } catch (Exception error) {
            Log.w("SuperJLUStore", "Could not finish forgotten account cleanup; will retry", error);
        }
    }

    void pruneQuarantines() throws Exception {
        withLock(() -> {
            queueArchives(new JSONArray(quarantines(System.currentTimeMillis() - QUARANTINE_RETENTION_MS)));
            maintainArchives();
            return null;
        });
    }

    private TreeSet<String> quarantines(long cutoff) throws IOException {
        File[] archives = controlDir.listFiles((dir, name) -> name.startsWith(QUARANTINE_PREFIX));
        if (archives == null) throw new IOException("无法读取隔离目录");
        var names = new TreeSet<String>();
        for (File archive : archives) if (archive.lastModified() <= cutoff) names.add(archive.getName());
        return names;
    }

    private TreeSet<String> cleanupArchives() throws IOException, JSONException {
        byte[] stored = read(cleanup);
        var result = new TreeSet<String>();
        if (stored != null) appendArchives(result, new JSONArray(new String(stored, StandardCharsets.UTF_8)));
        return result;
    }

    private static void appendArchives(TreeSet<String> names, JSONArray list) throws JSONException {
        for (int i = 0; i < list.length(); i++) {
            String name = list.getString(i);
            if (!name.startsWith(QUARANTINE_PREFIX) || name.contains("/")) throw new JSONException("隔离目录无效");
            names.add(name);
        }
    }

    private void queueArchives(JSONArray archives) throws IOException, JSONException {
        if (archives.length() == 0) return;
        var names = cleanupArchives();
        appendArchives(names, archives);
        persistIntent(cleanup, new JSONArray(names));
    }

    private void finishArchiveCleanup() throws IOException, JSONException {
        if (!cleanup.exists()) return;
        IOException failure = null;
        for (String name : cleanupArchives()) {
            try {
                removeTree(new File(controlDir, name));
            } catch (IOException error) {
                if (failure == null) failure = error;
                else failure.addSuppressed(error);
            }
        }
        if (failure != null) throw failure;
        syncDirectory(controlDir);
        unlink(cleanup);
        syncDirectory(controlDir);
        checkpoint("cleanup");
    }

    private void maintainArchives() {
        try {
            finishArchiveCleanup();
        } catch (IOException | JSONException error) {
            Log.w("SuperJLUStore", "Could not remove storage archives; will retry", error);
        }
    }

    void clearAll() throws Exception {
        withFileLock(() -> {
            finishQuarantine();
            maintainForgottenAccount();
            beginReset(null);
            finishArchiveCleanup();
            return null;
        });
    }

    private void removeTree(File file) throws IOException {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) removeTree(child);
            // Persist child removals before deleting the directory entry.
            syncDirectory(file);
        }
        unlink(file);
        checkpoint("archive-entry");
    }

    private byte[] nonce() {
        byte[] nonce = new byte[12];
        random.nextBytes(nonce);
        return nonce;
    }

    private static Object decode(byte[] bytes) throws JSONException {
        return new JSONTokener(new String(bytes, StandardCharsets.UTF_8)).nextValue();
    }

    private static byte[] encode(Object value) {
        return WireJson.encode(value).getBytes(StandardCharsets.UTF_8);
    }

    private static File file(File directory, String name) {
        return new File(directory, name + ".enc");
    }

    private static File sibling(File file, String suffix) {
        return new File(file.getPath() + suffix);
    }

    private record LocalWrite(byte[] prefix, long inode, String source) {}

    byte[] recordPrefix(String name) throws IOException {
        File record = file(publicDir, name);
        File backup = sibling(record, ".bak");
        return readPrefix(backup.isFile() ? backup : record, StoreCodec.RECORD_PREFIX);
    }

    String recordSource(String name, byte[] prefix, boolean mayBeLocal) {
        var local = localWrites.get(name);
        if (local == null) return null;
        if (mayBeLocal && Arrays.equals(local.prefix(), prefix)) {
            try {
                if (Os.stat(file(publicDir, name).getPath()).st_ino == local.inode()) return local.source();
            } catch (ErrnoException changed) {
                // An external writer moved the file again between the scan and source check.
            }
        }
        localWrites.remove(name);
        return null;
    }

    private static void recoverBackup(File file) throws IOException {
        try {
            Os.rename(sibling(file, ".bak").getPath(), file.getPath());
        } catch (ErrnoException error) {
            if (error.errno != OsConstants.ENOENT) throw new IOException(error);
        }
    }

    private static byte[] read(File file) throws IOException {
        recoverBackup(file);
        try (var input = new FileInputStream(file)) {
            byte[] bytes = new byte[Math.toIntExact(input.getChannel().size())];
            new DataInputStream(input).readFully(bytes);
            return bytes;
        } catch (FileNotFoundException missing) {
            if (file.exists()) throw missing;
            return null;
        }
    }

    private static byte[] readPrefix(File file, int length) throws IOException {
        if (!file.isFile()) return null;
        try (var input = new FileInputStream(file)) {
            int count = (int) Math.min(length, input.getChannel().size());
            byte[] bytes = new byte[count];
            new DataInputStream(input).readFully(bytes);
            return bytes;
        } catch (FileNotFoundException missing) {
            if (file.exists()) throw missing;
            return null;
        }
    }

    private static void unlink(File file) throws IOException {
        try {
            Os.remove(file.getPath());
        } catch (ErrnoException error) {
            if (error.errno != OsConstants.ENOENT) throw new IOException(error);
        }
    }

    private static void rename(File from, File to) throws IOException {
        try {
            Os.rename(from.getPath(), to.getPath());
        } catch (ErrnoException error) {
            throw new IOException(error);
        }
    }

    static void mkdir(File directory) throws IOException {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法创建存储目录");
    }

    private static void syncDirectory(File directory) throws IOException {
        try {
            var fd = Os.open(directory.getPath(), OsConstants.O_RDONLY, 0);
            try {
                Os.fsync(fd);
            } finally {
                Os.close(fd);
            }
        } catch (ErrnoException error) {
            throw new IOException(error);
        }
    }

    private static void write(File file, byte[] bytes) throws IOException {
        write(file, bytes, false);
    }

    private static long write(File file, byte[] bytes, boolean trackSource) throws IOException {
        mkdir(file.getParentFile());
        recoverBackup(file);
        File staging = sibling(file, ".new");
        try {
            long inode;
            try (var stream = new FileOutputStream(staging)) {
                stream.write(bytes);
                stream.getFD().sync();
                inode = trackSource ? Os.fstat(stream.getFD()).st_ino : 0;
            }
            rename(staging, file);
            return inode;
        } catch (IOException | ErrnoException error) {
            try { unlink(staging); }
            catch (IOException cleanup) { error.addSuppressed(cleanup); }
            throw new IOException("无法提交存储文件", error);
        }
    }

    interface WrappingKeys {
        default boolean canConfirmMissing() { return android.os.Build.VERSION.SDK_INT >= 31; }
        SecretKey get(String alias) throws GeneralSecurityException, IOException;
        boolean contains(String alias) throws GeneralSecurityException, IOException;
        SecretKey generate(String alias) throws GeneralSecurityException;
        default byte[] unwrap(SecretKey key, byte[] bytes) throws GeneralSecurityException {
            return StoreCodec.unwrap(key, bytes);
        }
    }

    private interface KeyRead<T> { T read(SecretKey key) throws GeneralSecurityException; }
    interface Work<T> { T run() throws Exception; }
}
