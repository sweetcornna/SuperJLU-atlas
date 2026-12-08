package io.github.sweetcornna.superjlu;

import org.junit.Test;
import static org.junit.Assert.*;

public class HostAllowlistTest {
    @Test public void checksSchemeHostCredentialsAndDebugLocally() throws Exception {
        for (String url : new String[]{"https://cas.jlu.edu.cn/x", "http://a.b.jlu.edu.cn",
                "http://jdyy.cn", "https://www.jdyy.cn", "https://API.GITHUB.COM",
                "http://github.com", "https://objects.githubusercontent.com"}) {
            assertNotNull(HostAllowlist.requestUrl(url, 0));
        }
        for (String url : new String[]{"http://127.0.0.1:8000", "http://localhost",
                "https://jlu.edu.cn.attacker.invalid", "https://notjlu.edu.cn",
                "https://jdyy.cn.attacker.invalid", "https://notjdyy.cn",
                "https://cas.jlu.edu.cn@elsewhere.invalid", "https://user@cas.jlu.edu.cn",
                "https://%63as.jlu.edu.cn", "https://cas.jlu.edu.cn:65536",
                "file://cas.jlu.edu.cn/foo", "data:text/html,test"}) {
            assertEquals("denied", assertThrows(HostFailure.class,
                    () -> HostAllowlist.requestUrl(url, 0)).code);
        }
        assertNotNull(HostAllowlist.requestUrl("http://127.0.0.1:8000", 8000));
        for (String url : new String[]{"https://127.0.0.1:8000", "http://127.0.0.1:8001",
                "http://127.0.0.2:8000", "https://cas.jlu.edu.cn/", "https://api.github.com/"}) {
            assertThrows(HostFailure.class, () -> HostAllowlist.requestUrl(url, 8000));
        }
    }
}
