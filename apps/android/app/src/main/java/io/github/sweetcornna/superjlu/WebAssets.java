package io.github.sweetcornna.superjlu;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Map;

final class WebAssets extends WebViewClient {
    static final String ORIGIN = "https://appassets.superjlu.invalid";
    private static final String HOST = "appassets.superjlu.invalid";
    private static final Map<String, String> HEADERS = java.util.Collections.singletonMap(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                    + "img-src 'self' data: blob:; frame-src 'self' data: blob:; "
                    + "base-uri 'none'; form-action 'none'; object-src 'none'");

    private final Context context;
    private final String entry;
    private final Runnable connect;

    WebAssets(Context context, String entry, Runnable connect) {
        this.context = context;
        this.entry = entry;
        this.connect = connect;
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return request.isForMainFrame() || !(local(request.getUrl()) || inlineFrame(request.getUrl()));
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!request.isForMainFrame() && inlineFrame(uri)) return null;
        if (!local(uri) || !"GET".equals(request.getMethod())) return error(403, "Forbidden");
        String path = uri.getPath();
        if (path == null || path.contains("..") || path.contains("\\") || !path.startsWith("/")) {
            return error(404, "Not Found");
        }
        String asset = path.equals("/") ? "index.html" : path.substring(1);
        String suffix = asset.substring(asset.lastIndexOf('.') + 1);
        String mime = switch (suffix) {
            case "js", "mjs" -> "application/javascript";
            case "css" -> "text/css";
            case "html" -> "text/html";
            case "svg" -> "image/svg+xml";
            case "json", "map" -> "application/json";
            case "woff2" -> "font/woff2";
            case "wasm" -> "application/wasm";
            default -> android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(suffix);
        };
        String encoding = mime != null && (mime.startsWith("text/") || mime.startsWith("application/j")
                || mime.equals("image/svg+xml")) ? "UTF-8" : null;
        try {
            return new WebResourceResponse(mime == null ? "application/octet-stream" : mime, encoding,
                    200, "OK", HEADERS, context.getAssets().open(asset));
        } catch (IOException missing) {
            return error(404, "Not Found");
        }
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (entry.equals(url)) connect.run();
    }

    private static boolean inlineFrame(Uri uri) {
        String scheme = uri.getScheme();
        return "data".equals(scheme) || "blob".equals(scheme) || "about".equals(scheme);
    }

    private static boolean local(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
                && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static WebResourceResponse error(int status, String message) {
        return new WebResourceResponse("text/plain", "UTF-8", status, message, HEADERS,
                new ByteArrayInputStream(new byte[0]));
    }
}
