package io.github.sweetcornna.superjlu;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.UUID;
import java.util.zip.CRC32;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class StoreCodec {
    private static final byte[] DATA_MAGIC = "JLUT1".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] RECORD_MAGIC = "JLUT2".getBytes(StandardCharsets.US_ASCII);
    static final String LEGACY_ALIAS = "jlu-toolkit-storage";
    private static final byte[] BINDING_MAGIC = "JLUK2".getBytes(StandardCharsets.US_ASCII);
    private static final int BINDING_HEADER = BINDING_MAGIC.length + 2 * Long.BYTES;
    private static final byte[] KEY_MAGIC = "JLUK1".getBytes(StandardCharsets.US_ASCII);
    private static final int NONCE_SIZE = 12;
    static final int SEALED_PREFIX = DATA_MAGIC.length + NONCE_SIZE;
    private static final int TAG_SIZE = 16;
    static final int RECORD_HEADER = RECORD_MAGIC.length + Long.BYTES + 1;
    static final int RECORD_PREFIX = RECORD_HEADER + NONCE_SIZE;
    static final long MAX_REVISION = (1L << 53) - 1;

    record Record(long rev, boolean deleted, byte[] data) {}
    record Binding(String alias, byte[] envelope) {}

    static String wrappingAlias(UUID generation) {
        return LEGACY_ALIAS + "-" + generation;
    }

    static byte[] bind(UUID generation, byte[] envelope) {
        return ByteBuffer.allocate(BINDING_HEADER + envelope.length).put(BINDING_MAGIC)
                .putLong(generation.getMostSignificantBits()).putLong(generation.getLeastSignificantBits())
                .put(envelope).array();
    }

    static Binding binding(byte[] blob) throws GeneralSecurityException {
        if (Arrays.equals(BINDING_MAGIC, Arrays.copyOf(blob, BINDING_MAGIC.length))) {
            check(blob, BINDING_MAGIC, BINDING_HEADER);
            var header = ByteBuffer.wrap(blob, BINDING_MAGIC.length, 2 * Long.BYTES);
            var generation = new UUID(header.getLong(), header.getLong());
            byte[] envelope = Arrays.copyOfRange(blob, BINDING_HEADER, blob.length);
            checkWrapped(envelope);
            return new Binding(wrappingAlias(generation), envelope);
        }
        checkWrapped(blob);
        return new Binding(LEGACY_ALIAS, blob);
    }

    private static int revisionChecksum(byte[] bytes) {
        var crc = new CRC32();
        crc.update(bytes, 0, Long.BYTES);
        return (int) crc.getValue();
    }

    static long readCheckedRevision(byte[] bytes, long invalid) {
        if (bytes.length != Long.BYTES + Integer.BYTES) return invalid;
        var frame = ByteBuffer.wrap(bytes);
        long value = frame.getLong();
        return frame.getInt() == revisionChecksum(bytes) ? value : invalid;
    }

    static byte[] checkedRevision(long value) {
        var frame = ByteBuffer.allocate(Long.BYTES + Integer.BYTES).putLong(value);
        frame.putInt(revisionChecksum(frame.array()));
        return frame.array();
    }

    static Cipher cipher() throws GeneralSecurityException {
        return Cipher.getInstance("AES/GCM/NoPadding");
    }

    static byte[] seal(SecretKey key, String name, byte[] nonce, byte[] data) throws GeneralSecurityException {
        Cipher cipher = cipher();
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
        cipher.updateAAD(aad(name));
        byte[] encrypted = cipher.doFinal(data);
        return ByteBuffer.allocate(DATA_MAGIC.length + nonce.length + encrypted.length)
                .put(DATA_MAGIC).put(nonce).put(encrypted).array();
    }

    static byte[] open(SecretKey key, String name, byte[] blob) throws GeneralSecurityException {
        int offset = DATA_MAGIC.length;
        check(blob, DATA_MAGIC, offset + NONCE_SIZE + TAG_SIZE);
        Cipher cipher = cipher();
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, blob, offset, NONCE_SIZE));
        cipher.updateAAD(aad(name));
        return cipher.doFinal(blob, offset + NONCE_SIZE, blob.length - offset - NONCE_SIZE);
    }

    static byte[] sealRecord(SecretKey key, String name, byte[] nonce, byte[] data, long revision, boolean deleted)
            throws GeneralSecurityException {
        byte[] header = ByteBuffer.allocate(RECORD_HEADER).put(RECORD_MAGIC).putLong(revision)
                .put((byte) (deleted ? 1 : 0)).array();
        Cipher cipher = cipher();
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
        cipher.updateAAD(aad(name));
        cipher.updateAAD(header);
        byte[] encrypted = cipher.doFinal(data);
        return ByteBuffer.allocate(header.length + nonce.length + encrypted.length)
                .put(header).put(nonce).put(encrypted).array();
    }

    static Record openRecord(SecretKey key, String name, byte[] blob) throws GeneralSecurityException {
        if (Arrays.equals(DATA_MAGIC, Arrays.copyOf(blob, DATA_MAGIC.length))) {
            return new Record(1, false, open(key, name, blob));
        }
        check(blob, RECORD_MAGIC, RECORD_HEADER + NONCE_SIZE + TAG_SIZE);
        ByteBuffer header = ByteBuffer.wrap(blob, RECORD_MAGIC.length, Long.BYTES + 1);
        long revision = header.getLong();
        byte flags = header.get();
        if (revision < 1 || revision > MAX_REVISION || (flags != 0 && flags != 1)) {
            throw new GeneralSecurityException("存储修订头无效");
        }
        Cipher cipher = cipher();
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, blob, RECORD_HEADER, NONCE_SIZE));
        cipher.updateAAD(aad(name));
        cipher.updateAAD(blob, 0, RECORD_HEADER);
        int offset = RECORD_HEADER + NONCE_SIZE;
        return new Record(revision, flags == 1, cipher.doFinal(blob, offset, blob.length - offset));
    }

    static byte[] wrap(Cipher cipher, byte[] master) throws GeneralSecurityException {
        byte[] nonce = cipher.getIV(), encrypted = cipher.doFinal(master);
        return ByteBuffer.allocate(KEY_MAGIC.length + 1 + nonce.length + encrypted.length)
                .put(KEY_MAGIC).put((byte) nonce.length).put(nonce).put(encrypted).array();
    }

    static byte[] unwrap(SecretKey key, byte[] blob) throws GeneralSecurityException {
        int nonceSize = checkWrapped(blob), offset = KEY_MAGIC.length + 1;
        Cipher cipher = cipher();
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, blob, offset, nonceSize));
        return cipher.doFinal(blob, offset + nonceSize, blob.length - offset - nonceSize);
    }

    private static int checkWrapped(byte[] blob) throws GeneralSecurityException {
        int lengthOffset = KEY_MAGIC.length;
        check(blob, KEY_MAGIC, lengthOffset + 1);
        int nonceSize = Byte.toUnsignedInt(blob[lengthOffset]);
        if (nonceSize == 0 || blob.length != lengthOffset + 1 + nonceSize + 32 + TAG_SIZE) {
            throw new GeneralSecurityException("JLUK1 长度无效");
        }
        return nonceSize;
    }

    private static void check(byte[] blob, byte[] magic, int minimum) throws GeneralSecurityException {
        if (blob.length < minimum || !Arrays.equals(magic, Arrays.copyOf(blob, magic.length))) {
            throw new GeneralSecurityException("加密文件格式无效");
        }
    }

    private static byte[] aad(String name) {
        return ("jlu-toolkit:" + name).getBytes(StandardCharsets.UTF_8);
    }
}
