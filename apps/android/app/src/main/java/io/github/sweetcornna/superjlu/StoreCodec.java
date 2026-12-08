package io.github.sweetcornna.superjlu;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class StoreCodec {
    private static final byte[] DATA_MAGIC = "JLUT1".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] KEY_MAGIC = "JLUK1".getBytes(StandardCharsets.US_ASCII);
    private static final int NONCE_SIZE = 12;
    private static final int TAG_SIZE = 16;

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

    static byte[] wrap(Cipher cipher, byte[] master) throws GeneralSecurityException {
        byte[] nonce = cipher.getIV(), encrypted = cipher.doFinal(master);
        return ByteBuffer.allocate(KEY_MAGIC.length + 1 + nonce.length + encrypted.length)
                .put(KEY_MAGIC).put((byte) nonce.length).put(nonce).put(encrypted).array();
    }

    static byte[] unwrap(SecretKey key, byte[] blob) throws GeneralSecurityException {
        int lengthOffset = KEY_MAGIC.length;
        check(blob, KEY_MAGIC, lengthOffset + 1);
        int nonceSize = Byte.toUnsignedInt(blob[lengthOffset]), offset = lengthOffset + 1;
        if (nonceSize == 0 || blob.length != offset + nonceSize + 32 + TAG_SIZE) {
            throw new GeneralSecurityException("JLUK1 长度无效");
        }
        Cipher cipher = cipher();
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, blob, offset, nonceSize));
        return cipher.doFinal(blob, offset + nonceSize, blob.length - offset - nonceSize);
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
