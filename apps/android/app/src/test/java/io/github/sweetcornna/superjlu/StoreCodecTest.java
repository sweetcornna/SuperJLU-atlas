package io.github.sweetcornna.superjlu;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class StoreCodecTest {
    @Test public void revisionsAndTombstonesRoundTripAndRejectTampering() throws Exception {
        var key = new SecretKeySpec(new byte[32], "AES");
        var seeded = new java.util.Random(31);
        for (int sample = 0; sample < 128; sample++) {
            var nonce = new byte[12];
            var value = new byte[sample];
            seeded.nextBytes(nonce);
            seeded.nextBytes(value);
            long revision = 1 + seeded.nextLong((1L << 53) - 1);
            boolean deleted = seeded.nextBoolean();
            byte[] blob = StoreCodec.sealRecord(key, "test", nonce, value, revision, deleted);
            var record = StoreCodec.openRecord(key, "test", blob);
            assertEquals(revision, record.rev());
            assertEquals(deleted, record.deleted());
            assertArrayEquals(value, record.data());
            for (int byteIndex = 0; byteIndex < blob.length; byteIndex++) {
                byte[] damaged = blob.clone();
                damaged[byteIndex] ^= 1;
                assertThrows(GeneralSecurityException.class, () -> StoreCodec.openRecord(key, "test", damaged));
            }
        }
        byte[] old = StoreCodec.seal(key, "test", new byte[12], new byte[]{1});
        var oldRecord = StoreCodec.openRecord(key, "test", old);
        assertEquals(1L, oldRecord.rev());
        assertFalse(oldRecord.deleted());
        assertArrayEquals(new byte[]{1}, oldRecord.data());
    }

    @Test public void wrappingBindingRoundTripsGenerationsAndRejectsTruncation() throws Exception {
        var rng = new java.util.Random(42);
        var key = new SecretKeySpec(new byte[32], "AES");
        for (int i = 0; i < 128; i++) {
            var generation = new java.util.UUID(rng.nextLong(), rng.nextLong());
            byte[] nonce = new byte[12], master = new byte[32];
            rng.nextBytes(nonce);
            rng.nextBytes(master);
            var cipher = StoreCodec.cipher();
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            byte[] envelope = StoreCodec.wrap(cipher, master);
            byte[] blob = StoreCodec.bind(generation, envelope);
            var binding = StoreCodec.binding(blob);
            assertEquals(StoreCodec.LEGACY_ALIAS + "-" + generation, binding.alias());
            assertArrayEquals(master, StoreCodec.unwrap(key, binding.envelope()));
            for (int length = 0; length < blob.length; length++) {
                byte[] truncated = Arrays.copyOf(blob, length);
                assertThrows(GeneralSecurityException.class, () -> StoreCodec.binding(truncated));
            }
            assertEquals(StoreCodec.LEGACY_ALIAS, StoreCodec.binding(envelope).alias());
        }
    }

    @Test public void generationMetadataRoundTripsAndRejectsDamagedFrames() {
        var rng = new java.util.Random(14);
        for (int i = 0; i < 128; i++) {
            long revision = rng.nextLong(StoreCodec.MAX_REVISION);
            long stored = rng.nextBoolean() ? revision : ~revision;
            byte[] frame = StoreCodec.checkedRevision(stored);
            assertEquals(stored, StoreCodec.readCheckedRevision(frame, Long.MAX_VALUE));
            for (int offset = 0; offset < frame.length; offset++) {
                byte[] damaged = frame.clone();
                damaged[offset] ^= 1;
                assertEquals(Long.MAX_VALUE, StoreCodec.readCheckedRevision(damaged, Long.MAX_VALUE));
                assertEquals(Long.MAX_VALUE, StoreCodec.readCheckedRevision(Arrays.copyOf(frame, offset), Long.MAX_VALUE));
            }
        }
    }

    private static byte[] bytes(JSONObject vector, String key) throws Exception {
        return HexFormat.of().parseHex(vector.getString(key));
    }

    @Test public void pythonAndJavaFormatsMatch() throws Exception {
        JSONObject vector;
        try (var input = getClass().getResourceAsStream("/store.json")) {
            vector = new JSONObject(new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
        }
        byte[] raw = bytes(vector, "master"), plaintext = bytes(vector, "plaintext");
        var master = new SecretKeySpec(raw, "AES");
        var wrapKey = new SecretKeySpec(bytes(vector, "wrapping"), "AES");
        String name = vector.getString("name");
        byte[] pythonData = bytes(vector, "jlut1"), pythonKey = bytes(vector, "jluk1");
        assertArrayEquals(plaintext, StoreCodec.open(master, name, pythonData));
        assertArrayEquals(raw, StoreCodec.unwrap(wrapKey, pythonKey));
        byte[] javaData = StoreCodec.seal(master, name, bytes(vector, "nonce"), plaintext);
        Cipher cipher = StoreCodec.cipher();
        cipher.init(Cipher.ENCRYPT_MODE, wrapKey, new GCMParameterSpec(128, bytes(vector, "wrap_nonce")));
        byte[] javaKey = StoreCodec.wrap(cipher, raw);
        assertArrayEquals(pythonData, javaData);
        assertArrayEquals(pythonKey, javaKey);
        Path output = Files.createDirectories(Path.of("build", "interop"));
        Files.write(output.resolve("java-jlut1.bin"), javaData);
        Files.write(output.resolve("java-jluk1.bin"), javaKey);
        assertThrows(GeneralSecurityException.class, () -> StoreCodec.open(master, "credentials", pythonData));
        for (int i = 0; i < pythonData.length; i++) {
            byte[] truncated = Arrays.copyOf(pythonData, i);
            assertThrows(GeneralSecurityException.class, () -> StoreCodec.open(master, name, truncated));
        }
        for (int i = 0; i < pythonKey.length; i++) {
            byte[] truncated = Arrays.copyOf(pythonKey, i);
            assertThrows(GeneralSecurityException.class, () -> StoreCodec.unwrap(wrapKey, truncated));
        }
        for (int i = 0; i < pythonData.length; i++) {
            byte[] tampered = pythonData.clone();
            tampered[i] ^= 1;
            assertThrows(GeneralSecurityException.class, () -> StoreCodec.open(master, name, tampered));
        }
    }
}
