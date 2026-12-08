package io.github.sweetcornna.superjlu;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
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
    private final File legacyHighWater;
    private final SharedPreferences prefs;
    private final WrappingKeys wrappingKeys;
    private final SecureRandom random = new SecureRandom();
    private final HashMap<String, LocalWrite> localWrites = new HashMap<>();
    private SecretKey master;
    private byte[] loadedWrap;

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
        legacyHighWater = new File(controlDir, "storage.legacy-high-water");
        prefs = context.getSharedPreferences("host-prefs", Context.MODE_PRIVATE);
    }

    static String name(String value) throws HostFailure {
        if (!NAME.matcher(value).matches()) throw new HostFailure("denied", "存储名称无效");
        return value;
    }

    record Versioned(Object value, long rev, boolean deleted) {}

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
            long base = revisionBase();
            if (current == StoreCodec.MAX_REVISION || (base != 0 && current - base == REVISION_SPAN - 1)) {
                throw new IOException("存储修订号已用尽");
            }
            long next = current + 1;
            byte[] blob = StoreCodec.sealRecord(key(), name, nonce(), encode(value), next, deleted);
            if (base == 0 && next >= REVISION_SPAN) rememberLegacyRevision(next);
            boolean forget = name.equals(CORE_STATE) && credentialForgotten(currentRecord.value(), value);
            byte[] prefix = forget || source != null ? Arrays.copyOf(blob, StoreCodec.RECORD_PREFIX) : null;
            if (forget) {
                // The journal names this exact ciphertext commit by revision and nonce.
                write(forgetting, prefix);
                syncDirectory(controlDir);
            }
            long inode = write(file(publicDir, name), blob, source != null);
            if (source == null) localWrites.remove(name);
            else localWrites.put(name, new LocalWrite(prefix, inode, source));
            if (forget) {
                try {
                    finishForgottenAccount();
                } catch (IOException error) {
                    // The credential change has committed. The journal remains for the next storage access.
                    android.util.Log.e("SuperJLUStore", "Could not remove forgotten account archives", error);
                }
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
        return locked(() -> {
            byte[] blob = read(file(privateDir, name));
            return blob == null ? JSONObject.NULL : decode(StoreCodec.open(master, name, blob));
        });
    }

    void internal(String name, Object value) throws Exception {
        locked(() -> {
            write(file(privateDir, name), StoreCodec.seal(key(), name, nonce(), encode(value)));
            return null;
        });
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
            var result = new Versioned(decode(record.data()), record.rev(), record.deleted());
            if (record.rev() >= REVISION_SPAN && !generation.exists()) rememberLegacyRevision(record.rev());
            return result;
        } catch (JSONException invalid) {
            throw new GeneralSecurityException("存储记录内容无效", invalid);
        }
    }

    private Versioned missingRecord() throws IOException {
        return new Versioned(JSONObject.NULL, revisionBase(), true);
    }

    long revisionBase() throws IOException {
        byte[] bytes = read(generation);
        if (bytes == null) return 0;
        if (bytes.length != Long.BYTES) throw new IOException("存储代次无效");
        long base = ByteBuffer.wrap(bytes).getLong();
        if (base < REVISION_SPAN || base >= StoreCodec.MAX_REVISION) throw new IOException("存储代次无效");
        return base;
    }

    private long nextRevisionBase() throws IOException {
        long base = revisionBase();
        long next = base + REVISION_SPAN;
        if (base == 0) next = Math.max(next, legacyRevisionHighWater() + 1);
        if (next >= StoreCodec.MAX_REVISION) throw new IOException("存储代次已用尽");
        return next;
    }

    private long legacyRevisionHighWater() throws IOException {
        byte[] bytes = read(legacyHighWater);
        return bytes == null ? 0 : ByteBuffer.wrap(bytes).getLong();
    }

    private void rememberLegacyRevision(long rev) throws IOException {
        // Old writers could use more than 32 bits. Reserve any authenticated revision before returning it.
        if (rev > legacyRevisionHighWater()) {
            write(legacyHighWater, ByteBuffer.allocate(Long.BYTES).putLong(rev).array());
        }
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
        synchronized (PROCESS_LOCK) {
            mkdir(controlDir);
            // Every process locks the same stable inode, including while the archive is moved.
            try (var stream = new FileOutputStream(new File(controlDir, "storage.lock"), true);
                 var lock = stream.getChannel().lock()) {
                finishQuarantine();
                finishForgottenAccount();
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
        write(moving, encode(WireJson.object("reason", reason, "directory", directory,
                "base", nextRevisionBase())));
        syncDirectory(controlDir);
        finishQuarantine();
    }

    private void finishQuarantine() throws Exception {
        byte[] move = read(moving);
        if (move == null) return;
        var notice = new JSONObject(new String(move, StandardCharsets.UTF_8));
        var archive = new File(controlDir, notice.getString("directory"));
        if (!notice.has("base")) {
            // Finish a reset journal left by an older app, including a directory that already moved.
            notice.put("base", nextRevisionBase());
            write(moving, encode(notice));
        }
        // Replay writes the same generation even if the previous process already moved the directories.
        write(generation, ByteBuffer.allocate(Long.BYTES).putLong(notice.getLong("base")).array());
        mkdir(archive);
        if (publicDir.exists()) rename(publicDir, new File(archive, "store"));
        if (privateDir.exists()) rename(privateDir, new File(archive, "host"));
        localWrites.clear();
        if (notice.isNull("reason")) {
            unlink(sibling(pending, ".bak"));
            unlink(pending);
            removeQuarantines(Long.MAX_VALUE);
            if (!prefs.edit().remove(SCHEDULE_NOTICE_PERIODS).commit()) throw new IOException("无法清除课表通知记录");
            Reminders.clear(context);
            Widgets.clear(context);
            mkdir(publicDir.getParentFile());
            syncDirectory(publicDir.getParentFile());
            syncDirectory(controlDir);
            unlink(moving);
            syncDirectory(controlDir);
        } else {
            rename(moving, pending);
        }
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

    private void finishForgottenAccount() throws IOException {
        if (!forgetting.exists()) return;
        byte[] commit = read(forgetting);
        if (commit == null) return;
        if (Arrays.equals(commit, recordPrefix(CORE_STATE))) {
            syncDirectory(publicDir);
            removeQuarantines(Long.MAX_VALUE);
        }
        unlink(forgetting);
    }

    void pruneQuarantines() throws Exception {
        withLock(() -> {
            removeQuarantines(System.currentTimeMillis() - QUARANTINE_RETENTION_MS);
            return null;
        });
    }

    private void removeQuarantines(long cutoff) throws IOException {
        File[] archives = controlDir.listFiles((dir, name) -> name.startsWith(QUARANTINE_PREFIX));
        if (archives == null) throw new IOException("无法读取隔离目录");
        for (File archive : archives) {
            if (archive.lastModified() <= cutoff) removeTree(archive);
        }
    }

    void clearAll() throws Exception {
        withLock(() -> {
            master = null;
            loadedWrap = null;
            beginReset(null);
            return null;
        });
    }

    private static void removeTree(File file) throws IOException {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) removeTree(child);
        }
        unlink(file);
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
