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
