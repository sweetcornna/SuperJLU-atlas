package io.github.sweetcornna.superjlu;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

/** All callers use the application's single state executor. */
final class HostStore {
    private static final String ALIAS = "jlu-toolkit-storage";
    private static final Pattern NAME = Pattern.compile("[a-z0-9_-]{1,64}");

    private final File publicDir;
    private final File privateDir;
    private final SharedPreferences prefs;
    private final SecureRandom random = new SecureRandom();
    private SecretKey master;

    HostStore(Context context) {
        publicDir = new File(context.getFilesDir(), "store");
        privateDir = new File(context.getFilesDir(), "host");
        prefs = context.getSharedPreferences("host-prefs", Context.MODE_PRIVATE);
    }

    static String name(String value) throws HostFailure {
        if (!NAME.matcher(value).matches()) throw new HostFailure("denied", "存储名称无效");
        return value;
    }

    Object get(String name) throws Exception {
        return get(publicDir, name(name));
    }

    void set(String name, Object value) throws Exception {
        set(publicDir, name(name), value);
    }

    void delete(String name) throws HostFailure, IOException {
        File target = file(publicDir, name(name));
        unlink(sibling(target, ".new"));
        unlink(sibling(target, ".bak"));
        unlink(target);
    }

    JSONArray list() {
        String[] records = publicDir.list((dir, name) -> name.endsWith(".enc") || name.endsWith(".enc.bak"));
        var names = new java.util.TreeSet<String>();
        if (records != null) {
            for (String record : records) names.add(record.substring(0, record.indexOf('.')));
        }
        return new JSONArray(names);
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

    Object internal(String name) throws Exception {
        return get(privateDir, name);
    }

    void internal(String name, Object value) throws Exception {
        set(privateDir, name, value);
    }

    private Object get(File dir, String name) throws Exception {
        File file = file(dir, name);
        byte[] blob;
        try {
            blob = read(file);
        } catch (FileNotFoundException missing) {
            if (file.exists()) throw missing;
            return JSONObject.NULL;
        }
        byte[] payload = StoreCodec.open(master(false), name, blob);
        return new JSONTokener(new String(payload, StandardCharsets.UTF_8)).nextValue();
    }

    private void set(File dir, String name, Object value) throws Exception {
        byte[] payload = WireJson.encode(value).getBytes(StandardCharsets.UTF_8);
        byte[] nonce = new byte[12];
        random.nextBytes(nonce);
        write(file(dir, name), StoreCodec.seal(master(true), name, nonce, payload));
    }

    private static File file(File dir, String name) {
        return new File(dir, name + ".enc");
    }

    private SecretKey master(boolean create) throws Exception {
        if (master != null) return master;
        var wrapped = new File(privateDir, "storage-key.wrapped");
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        var wrapping = (SecretKey) keyStore.getKey(ALIAS, null);
        byte[] raw;
        try {
            raw = read(wrapped);
        } catch (FileNotFoundException missing) {
            if (wrapped.exists()) throw missing;
            raw = null;
        }
        if (raw != null && wrapping == null || raw == null && !create) {
            throw new GeneralSecurityException("存储主密钥不可用");
        }
        byte[] key;
        if (raw != null) {
            key = StoreCodec.unwrap(wrapping, raw);
        } else {
            if (wrapping == null) {
                var generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256).build());
                wrapping = generator.generateKey();
            }
            key = new byte[32];
            random.nextBytes(key);
            Cipher cipher = StoreCodec.cipher();
            cipher.init(Cipher.ENCRYPT_MODE, wrapping);
            write(wrapped, StoreCodec.wrap(cipher, key));
        }
        master = new SecretKeySpec(key, "AES");
        Arrays.fill(key, (byte) 0);
        return master;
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
        return new AtomicFile(file).readFully();
    }

    private static void unlink(File file) throws IOException {
        try {
            Os.remove(file.getPath());
        } catch (ErrnoException error) {
            if (error.errno != OsConstants.ENOENT) throw new IOException(error);
        }
    }

    private static void write(File file, byte[] bytes) throws IOException {
        File dir = file.getParentFile();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建存储目录");
        recoverBackup(file);
        File staging = sibling(file, ".new");
        try {
            try (var stream = new FileOutputStream(staging)) {
                stream.write(bytes);
                stream.getFD().sync();
            }
            Os.rename(staging.getPath(), file.getPath());
        } catch (IOException | ErrnoException error) {
            try { unlink(staging); }
            catch (IOException cleanup) { error.addSuppressed(cleanup); }
            throw new IOException("无法提交存储文件", error);
        }
    }
}
