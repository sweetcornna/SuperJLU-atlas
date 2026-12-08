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
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

final class RawHttp {
    private static final int DEFAULT_MAX_BYTES = 24 * 1024 * 1024;

    static final class Connection {
        private HttpURLConnection active;
        private boolean cancelled;

        synchronized void attach(HttpURLConnection connection) throws SocketTimeoutException {
            if (cancelled) throw new SocketTimeoutException();
            active = connection;
        }

        synchronized void cancel() {
            cancelled = true;
            if (active != null) active.disconnect();
        }

        synchronized void detach() {
            active = null;
        }
    }

    static JSONObject request(JSONObject req, int timeout, long began, int loopbackPort, Connection exchange) throws Exception {
        var url = HostAllowlist.requestUrl(req.getString("url"), loopbackPort);
        long maxBytes = req.optLong("maxBytes", DEFAULT_MAX_BYTES);
        if (maxBytes < 0) throw new IllegalArgumentException("响应大小限制无效");
        String method = req.getString("method");
        if (!"GET".equals(method) && !"POST".equals(method) && !"HEAD".equals(method)) {
            throw new HostFailure("denied", "HTTP 方法无效");
        }
        if (!req.optBoolean("tlsFallback", true) && "https".equals(url.getProtocol())) {
            throw new HostFailure("unsupported", "Android HTTP 仅提供系统 TLS");
        }
        var connection = (HttpURLConnection) (BuildConfig.DEBUG && loopbackPort != 0
                ? url.openConnection(java.net.Proxy.NO_PROXY) : url.openConnection());
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            long deadline = began + timeout;
            long remainingMs = deadline - SystemClock.elapsedRealtime();
            if (remainingMs <= 0) throw new SocketTimeoutException();
            int remaining = (int) remainingMs;
            connection.setConnectTimeout(remaining);
            connection.setReadTimeout(remaining);
            connection.setRequestMethod(method);
            JSONArray headers = req.getJSONArray("headers");
            for (int i = 0; i < headers.length(); i++) {
                JSONArray pair = headers.getJSONArray(i);
                connection.addRequestProperty(pair.getString(0), pair.getString(1));
            }
            // Set the header ourselves so HttpURLConnection does not transparently rewrite the response.
            if (connection.getRequestProperty("Accept-Encoding") == null) {
                connection.setRequestProperty("Accept-Encoding", "gzip, deflate");
            }
            byte[] upload = null;
            if (!req.isNull("body")) {
                if (!method.equals("POST")) throw new HostFailure("unsupported", "Android 仅支持 POST 请求体");
                upload = WireJson.bytes(req.getString("body"));
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(upload.length);
            }
            exchange.attach(connection);
            if (SystemClock.elapsedRealtime() >= deadline) throw new SocketTimeoutException();
            if (upload != null) {
                try (var output = connection.getOutputStream()) {
                    output.write(upload);
                }
            }

            int status = connection.getResponseCode();
            long ttfb = SystemClock.elapsedRealtime() - began;
            var rawHeaders = new JSONArray();
            var codings = new ArrayList<String>();
            for (int i = 0; ; i++) {
                String value = connection.getHeaderField(i);
                String name = connection.getHeaderFieldKey(i);
                if (name == null && value == null) break;
                if (name != null) {
                    name = name.toLowerCase(Locale.ROOT);
                    rawHeaders.put(new JSONArray().put(name).put(value));
                    if (name.equals("content-encoding")) {
                        for (String coding : value.toLowerCase(Locale.ROOT).split(",")) {
                            if (!coding.trim().equals("identity")) codings.add(coding.trim());
                        }
                    }
                }
            }
            byte[] body = new byte[0];
            if (!method.equals("HEAD")) {
                try (InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream()) {
                    if (input != null) {
                        try (InputStream decoded = decode(input, codings)) {
                            body = readBody(decoded, maxBytes, deadline);
                        }
                    }
                }
            }
            var responseHeaders = rawHeaders;
            if (!codings.isEmpty() && !method.equals("HEAD")) {
                responseHeaders = new JSONArray();
                for (int i = 0; i < rawHeaders.length(); i++) {
                    JSONArray pair = rawHeaders.getJSONArray(i);
                    String name = pair.getString(0);
                    if (!name.equals("content-encoding") && !name.equals("content-length")) responseHeaders.put(pair);
                }
            }
            if (SystemClock.elapsedRealtime() >= deadline) throw new SocketTimeoutException();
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
        } catch (java.util.zip.ZipException | java.io.EOFException decodeError) {
            throw new HostFailure("io", "无法解压 HTTP 响应");
        } catch (IOException error) {
            throw new HostFailure("network", "HTTP 连接失败");
        } finally {
            connection.disconnect();
            exchange.detach();
        }
    }

    private static InputStream decode(InputStream input, List<String> codings) throws IOException, HostFailure {
        for (int i = codings.size() - 1; i >= 0; i--) {
            input = switch (codings.get(i)) {
                case "gzip", "x-gzip" -> new GZIPInputStream(input);
                case "deflate" -> new InflaterInputStream(input);
                default -> throw new HostFailure("io", "不支持的 HTTP 响应压缩格式");
            };
        }
        return input;
    }

    private static byte[] readBody(InputStream input, long limit, long deadline) throws IOException, HostFailure {
        var output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (SystemClock.elapsedRealtime() >= deadline || Thread.currentThread().isInterrupted()) {
                throw new SocketTimeoutException();
            }
            if (count > limit - output.size()) throw new HostFailure("io", "HTTP 响应超过大小限制");
            output.write(buffer, 0, count);
        }
        return output.toByteArray();
    }
}
