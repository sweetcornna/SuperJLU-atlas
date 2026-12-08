package io.github.sweetcornna.superjlu;

import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLPeerUnverifiedException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Locale;

final class RawHttp {
    static JSONObject request(JSONObject req, int timeout, long began) throws Exception {
        var url = HostAllowlist.requestUrl(req.getString("url"), BuildConfig.DEBUG);
        String method = req.getString("method");
        if (!"GET".equals(method) && !"POST".equals(method) && !"HEAD".equals(method)) {
            throw new HostFailure("denied", "HTTP 方法无效");
        }
        if (!req.optBoolean("tlsFallback", true) && "https".equals(url.getProtocol())) {
            throw new HostFailure("unsupported", "Android HTTP 仅提供系统 TLS");
        }
        var connection = (HttpURLConnection) url.openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            int remaining = (int) Math.max(1, began + timeout - SystemClock.elapsedRealtime());
            connection.setConnectTimeout(remaining);
            connection.setReadTimeout(remaining);
            connection.setRequestMethod(method);
            JSONArray headers = req.getJSONArray("headers");
            for (int i = 0; i < headers.length(); i++) {
                JSONArray pair = headers.getJSONArray(i);
                connection.addRequestProperty(pair.getString(0), pair.getString(1));
            }
            // A caller-supplied Accept-Encoding wins. This prevents Android from rewriting the body and headers.
            if (connection.getRequestProperty("Accept-Encoding") == null) {
                connection.setRequestProperty("Accept-Encoding", "identity");
            }
            if (!req.isNull("body")) {
                if (!method.equals("POST")) throw new HostFailure("unsupported", "Android 仅支持 POST 请求体");
                byte[] body = WireJson.bytes(req.getString("body"));
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                try (var output = connection.getOutputStream()) {
                    output.write(body);
                }
            }

            int status = connection.getResponseCode();
            long ttfb = SystemClock.elapsedRealtime() - began;
            var responseHeaders = new JSONArray();
            for (int i = 0; ; i++) {
                String value = connection.getHeaderField(i);
                String name = connection.getHeaderFieldKey(i);
                if (name == null && value == null) break;
                if (name != null) {
                    responseHeaders.put(new JSONArray().put(name.toLowerCase(Locale.ROOT)).put(value));
                }
            }
            byte[] body = new byte[0];
            if (!method.equals("HEAD")) {
                try (InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                    if (input != null) {
                        var output = new ByteArrayOutputStream();
                        byte[] buffer = new byte[8192];
                        int count;
                        while ((count = input.read(buffer)) != -1) {
                            if (SystemClock.elapsedRealtime() - began >= timeout || Thread.currentThread().isInterrupted()) {
                                throw new SocketTimeoutException();
                            }
                            output.write(buffer, 0, count);
                        }
                        body = output.toByteArray();
                    }
                }
            }
            return WireJson.object("status", status, "headers", responseHeaders, "body", WireJson.base64(body),
                    "url", req.getString("url"), "timing", WireJson.object("ttfbMs", ttfb,
                            "totalMs", SystemClock.elapsedRealtime() - began));
        } catch (SocketTimeoutException timeoutError) {
            throw new HostFailure("timeout", "HTTP 请求超时");
        } catch (SSLException tls) {
            boolean certificate = tls instanceof SSLPeerUnverifiedException
                    || tls.getCause() instanceof java.security.cert.CertificateException;
            throw new HostFailure("tls", certificate ? "TLS 证书校验失败" : "TLS 连接失败");
        } catch (UnknownHostException dns) {
            throw new HostFailure("network", "域名解析失败");
        } catch (IOException error) {
            throw new HostFailure("network", "HTTP 连接失败");
        } finally {
            connection.disconnect();
        }
    }
}
