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
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.ProviderException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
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
    private static final String ALIAS = "jlu-toolkit-storage";
    private static final String CORE_STATE = "core_state";
    private static final String RESET_RECEIPT = "_androidStorageReset";
    private static final int KEY_READ_ATTEMPTS = 4;
    private static final String QUARANTINE_PREFIX = "quarantine-";
    private static final long QUARANTINE_RETENTION_MS = 30 * 24 * 60 * 60_000L;
    private static final Pattern NAME = Pattern.compile("[a-z0-9_-]{1,64}");
    private static final Pattern RECORD_FILE = Pattern.compile("([a-z0-9_-]{1,64})\\.enc(?:\\.bak)?");
    private static final Object PROCESS_LOCK = new Object();

    private final Context context;
    private final File publicDir;
    private final File privateDir;
    private final File controlDir;
    private final File wrapped;
    private final File moving;
    private final File pending;
    private final SharedPreferences prefs;
    private final WrappingKeys wrappingKeys;
    private final SecureRandom random = new SecureRandom();
    private SecretKey master;
    private byte[] loadedWrap;

    HostStore(Context context) {
        this(context, new WrappingKeys() {
            @Override public SecretKey get() throws GeneralSecurityException, IOException {
                return (SecretKey) androidKeys().getKey(ALIAS, null);
            }

            @Override public boolean contains() throws GeneralSecurityException, IOException {
                return androidKeys().containsAlias(ALIAS);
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
        prefs = context.getSharedPreferences("host-prefs", Context.MODE_PRIVATE);
    }

    static String name(String value) throws HostFailure {
        if (!NAME.matcher(value).matches()) throw new HostFailure("denied", "存储名称无效");
        return value;
    }

    record Versioned(Object value, long rev, boolean deleted) {}
    private static final Versioned MISSING = new Versioned(JSONObject.NULL, 0, true);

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
            long current = publicRecord(name).rev();
            if (expected != null && expected != current) return null;
            if (current == StoreCodec.MAX_REVISION) throw new IOException("存储修订号已用尽");
            long next = current + 1;
            write(file(publicDir, name), StoreCodec.sealRecord(key(), name, nonce(), encode(value), next, deleted));
            if (name.equals(CORE_STATE) && value instanceof JSONObject archive && archive.has(RESET_RECEIPT)) {
                try {
                    acknowledgeReset(readReset(), archive);
                } catch (IOException | JSONException error) {
                    // The archive has committed. A later delivery check can finish this acknowledgement.
                    android.util.Log.e("SuperJLUStore", "Could not clear delivered storage reset", error);
                }
            }
            StoreEvents.send(context, name, source);
            return next;
        });
    }

    JSONArray list() throws Exception {
        return locked(() -> {
            var live = new JSONArray();
            for (String name : recordNames(publicDir)) {
                try {
                    if (!readPublic(name).deleted()) live.put(name);
                } catch (GeneralSecurityException | JSONException corrupt) {
                    quarantine("corrupt");
                    return new JSONArray();
                }
            }
            return live;
        });
    }

    record ResetNotice(String id, String reason) {}

    ResetNotice pendingReset() throws Exception {
        return locked(() -> {
            if (!pending.exists()) return null;
            Object archive = publicRecord(CORE_STATE).value();
            ResetNotice reset = readReset();
            return acknowledgeReset(reset, archive) ? null : reset;
        });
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
        String name = "schedule-update-periods";
        var previous = prefs.getStringSet(name, Collections.emptySet());
        String period = Long.toString(coverageEnd);
        if (previous.contains(period)) return false;
        var periods = new HashSet<>(previous);
        periods.add(period);
        if (!prefs.edit().putStringSet(name, periods).commit()) throw new IOException("无法保存课表通知");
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
        } catch (GeneralSecurityException | JSONException corrupt) {
            quarantine("corrupt");
            return MISSING;
        }
    }

    private Versioned readPublic(String name) throws Exception {
        byte[] blob = read(file(publicDir, name));
        if (blob == null) return MISSING;
        StoreCodec.Record record = StoreCodec.openRecord(master, name, blob);
        return new Versioned(decode(record.data()), record.rev(), record.deleted());
    }

    private static TreeSet<String> recordNames(File directory) {
        var names = new TreeSet<String>();
        String[] files = directory.list();
        if (files != null) {
            for (String filename : files) {
                var match = RECORD_FILE.matcher(filename);
                if (match.matches()) names.add(match.group(1));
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

    private <T> T withLock(Work<T> operation) throws Exception {
        synchronized (PROCESS_LOCK) {
            mkdir(controlDir);
            // Every process locks the same stable inode, including while the archive is moved.
            try (var stream = new FileOutputStream(new File(controlDir, "storage.lock"), true);
                 var lock = stream.getChannel().lock()) {
                finishQuarantine();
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
            byte[] raw = readWrappingKey(wrapping -> wrappingKeys.unwrap(wrapping, bytes));
            if (raw == null) quarantine("key-missing");
            else setKey(raw, bytes);
        } catch (AEADBadTagException corrupt) {
            quarantine("corrupt");
        }
    }

    private <T> T readWrappingKey(KeyRead<T> operation) throws HostFailure, AEADBadTagException {
        boolean consistentlyMissing = true;
        for (int attempt = 0; attempt < KEY_READ_ATTEMPTS; attempt++) {
            if (attempt > 0) SystemClock.sleep(20L << (attempt - 1));
            try {
                SecretKey key = wrappingKeys.get();
                if (key != null) return operation.read(key);
                // On API 24–30 both calls can report absence during a binder failure.
                if (wrappingKeys.contains()) consistentlyMissing = false;
            } catch (AEADBadTagException corrupt) {
                throw corrupt;
            } catch (GeneralSecurityException | IOException | ProviderException | IllegalStateException | SecurityException unavailable) {
                consistentlyMissing = false;
            }
        }
        if (consistentlyMissing) return null;
        throw new HostFailure("crypto", "暂时无法读取设备加密密钥，请重新启动");
    }

    private SecretKey key() throws Exception {
        if (master != null) return master;
        var wrapping = readWrappingKey(key -> key);
        if (wrapping == null) {
            var generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256).build());
            wrapping = generator.generateKey();
        }
        byte[] raw = new byte[32];
        random.nextBytes(raw);
        try {
            Cipher cipher = StoreCodec.cipher();
            cipher.init(Cipher.ENCRYPT_MODE, wrapping);
            byte[] blob = StoreCodec.wrap(cipher, raw);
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
        String directory = QUARANTINE_PREFIX + UUID.randomUUID();
        write(moving, encode(WireJson.object("reason", reason, "directory", directory)));
        finishQuarantine();
    }

    private void finishQuarantine() throws Exception {
        byte[] move = read(moving);
        if (move == null) return;
        var notice = new JSONObject(new String(move, StandardCharsets.UTF_8));
        var archive = new File(controlDir, notice.getString("directory"));
        mkdir(archive);
        if (publicDir.exists()) rename(publicDir, new File(archive, "store"));
        if (privateDir.exists()) rename(privateDir, new File(archive, "host"));
        rename(moving, pending);
        StoreEvents.send(context, null, null);
    }

    void pruneQuarantines() throws Exception {
        cleanQuarantines(System.currentTimeMillis() - QUARANTINE_RETENTION_MS);
    }

    void clearQuarantines() throws Exception {
        cleanQuarantines(Long.MAX_VALUE);
    }

    private void cleanQuarantines(long cutoff) throws Exception {
        withLock(() -> {
            removeQuarantines(cutoff);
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

    void resetLocal() throws Exception {
        withLock(() -> {
            removeQuarantines(Long.MAX_VALUE);
            removeTree(publicDir);
            removeTree(privateDir);
            master = null;
            loadedWrap = null;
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

    private static void mkdir(File directory) throws IOException {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法创建存储目录");
    }

    private static void write(File file, byte[] bytes) throws IOException {
        mkdir(file.getParentFile());
        recoverBackup(file);
        File staging = sibling(file, ".new");
        try {
            try (var stream = new FileOutputStream(staging)) {
                stream.write(bytes);
                stream.getFD().sync();
            }
            rename(staging, file);
        } catch (IOException error) {
            try { unlink(staging); }
            catch (IOException cleanup) { error.addSuppressed(cleanup); }
            throw new IOException("无法提交存储文件", error);
        }
    }

    interface WrappingKeys {
        SecretKey get() throws GeneralSecurityException, IOException;
        boolean contains() throws GeneralSecurityException, IOException;
        default byte[] unwrap(SecretKey key, byte[] bytes) throws GeneralSecurityException {
            return StoreCodec.unwrap(key, bytes);
        }
    }

    private interface KeyRead<T> { T read(SecretKey key) throws GeneralSecurityException; }
    private interface Work<T> { T run() throws Exception; }
}
