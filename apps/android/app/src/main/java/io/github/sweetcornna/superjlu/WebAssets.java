package io.github.sweetcornna.superjlu;

import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.webkit.RenderProcessGoneDetail;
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
            "default-src 'self'; script-src 'self'; style-src 'self'; "
                    + "img-src 'self' data: blob:; frame-src 'self'; "
                    + "base-uri 'none'; form-action 'none'; object-src 'none'");

    private final MainActivity activity;
    private final String entry;
    private final Runnable connect;
    private final SystemOperations system;

    WebAssets(MainActivity activity, String entry, Runnable connect, SystemOperations system) {
        this.activity = activity;
        this.entry = entry;
        this.connect = connect;
        this.system = system;
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (local(uri)) {
            if (request.isForMainFrame() && "/android-settings".equals(uri.getPath())) BackgroundSettings.show(activity);
            return request.isForMainFrame() && !entry.equals(uri.toString());
        }
        if (!request.isForMainFrame() && inlineFrame(uri)) return false;
        openExternal(uri);
        return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (!request.isForMainFrame() && inlineFrame(uri)) return null;
        if (!local(uri)) {
            // Android can bypass shouldOverrideUrlLoading for frame requests. Never forward subresources.
            boolean navigation = request.isForMainFrame() || request.getRequestHeaders().entrySet().stream()
                    .anyMatch(h -> h.getKey().equalsIgnoreCase("Sec-Fetch-Mode") && h.getValue().equals("navigate"));
            if (navigation) view.post(() -> openExternal(uri));
            return error(403, "Forbidden");
        }
        if (!"GET".equals(request.getMethod())) return error(403, "Forbidden");
        String path = uri.getPath();
        if (path == null || path.contains("..") || path.contains("\\") || !path.startsWith("/")) {
            return error(404, "Not Found");
        }
        String asset = path.equals("/") ? "index.html" : path.substring(1);
        String suffix = asset.substring(asset.lastIndexOf('.') + 1);
        String mime = switch (suffix) {
            case "js", "mjs" -> "text/javascript";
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
                    200, "OK", HEADERS, activity.getAssets().open(asset));
        } catch (IOException missing) {
            return error(404, "Not Found");
        }
    }

    @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
        if (entry.equals(url)) activity.reloadStarted(view);
    }

    @Override public void onPageFinished(WebView view, String url) {
        if (view == activity.web && entry.equals(url)) connect.run();
    }

    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        activity.rendererGone(view);
        return true;
    }

    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return;
        try {
            system.open(uri.toString());
        } catch (HostFailure | ActivityNotFoundException | java.net.URISyntaxException ignored) {
            // The external navigation has already been rejected by the WebView.
        }
    }

    private static boolean inlineFrame(Uri uri) {
        return "about".equals(uri.getScheme());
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
