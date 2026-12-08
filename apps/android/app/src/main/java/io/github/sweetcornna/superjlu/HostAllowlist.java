package io.github.sweetcornna.superjlu;

import java.net.URI;
import java.net.URL;
import java.util.Locale;

final class HostAllowlist {
    static URL requestUrl(String input, boolean debug) throws HostFailure {
        URI uri;
        try {
            uri = new URI(input);
        } catch (java.net.URISyntaxException invalid) {
            throw new HostFailure("denied", "请求 URL 无效");
        }
        String host = uri.getHost(), scheme = uri.getScheme();
        if (host != null && uri.getRawUserInfo() == null
                && (uri.getPort() == -1 || uri.getPort() > 0 && uri.getPort() <= 65535)) {
            host = host.toLowerCase(Locale.ROOT);
            boolean web = "https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme);
            boolean local = host.equals("127.0.0.1");
            if (web && (local ? debug : allowedHost(host))) {
                try {
                    return uri.toURL();
                } catch (java.net.MalformedURLException invalid) {
                    throw new HostFailure("denied", "请求 URL 无效");
                }
            }
        }
        throw new HostFailure("denied", "请求地址不在白名单");
    }

    private static boolean allowedHost(String host) {
        for (String rule : GeneratedHostAllowlist.HOSTS) {
            if (rule.startsWith("*.")
                    ? host.endsWith(rule.substring(1)) && host.length() >= rule.length()
                    : host.equals(rule)) return true;
        }
        return false;
    }
}
