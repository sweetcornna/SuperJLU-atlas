package io.github.sweetcornna.superjlu;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;

public final class MainActivity extends Activity {
    private static final int NOTIFICATION_REQUEST = 40;
    private static final long SPLASH_TIMEOUT_MS = 5000;
    private static final String PORT_MESSAGE = "superjlu:port";

    final Handler main = new Handler(android.os.Looper.getMainLooper());
    ShellApp app;
    WebView web;
    private FrameLayout root;
    private View splash;
    private boolean dark;
    private boolean systemWasDark;
    private float fontScale;
    private boolean backPending;
    private Object backCallback;
    private boolean uiReady;
    private WebMessagePort port;
    private String inFlightResetId;
    private final LinkedHashMap<String, JSONObject> pendingEvents = new LinkedHashMap<>();
    private final LinkedHashSet<String> pendingStoreNames = new LinkedHashSet<>();
    private boolean pendingStoreGeneration;
    private JSONObject network;
    private ConnectivityManager connectivity;
    private HostProtocol bridge;
    private StoreEvents storeEvents;
    private SystemOperations system;
    private HostProtocol.Reply notificationPermission;
    private int top, left, right, bottom;
    private int loopbackPort;
    private String entry;
    private String deepLink;
    private boolean resumed;
    private int background;
    private final Runnable startupFallback = () -> {
        showPage();
        if (!uiReady) resumeSchedules();
    };

    private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network active) { networkChanged(); }
        @Override public void onLost(Network active) { networkChanged(); }
        @Override public void onCapabilitiesChanged(Network active, NetworkCapabilities caps) { networkChanged(); }
    };

    @SuppressWarnings("deprecation")
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        app = (ShellApp) getApplication();
        app.state.execute(app::pruneQuarantines);
        dark = systemWasDark = systemDark();
        fontScale = getResources().getConfiguration().fontScale;
        system = new SystemOperations(this);
        system.restore(saved);

        root = new FrameLayout(this);
        splash = new View(this);
        splash.setClickable(true);
        splash.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        root.addView(splash, new FrameLayout.LayoutParams(-1, -1));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                var bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = bars.top;
                left = bars.left;
                right = bars.right;
                int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
                bottom = keyboard > 0 ? 0 : bars.bottom; // the keyboard already covers the navigation bar
                root.setPadding(0, 0, 0, keyboard);
                if (port != null) web.evaluateJavascript("dispatchEvent(new CustomEvent('superjlu:safe-area',{detail:"
                        + safeArea() + "}))", null);
            }
            return insets;
        });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 29) { // after setContentView, which resets both from the theme
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }
        paint(dark, getColor(R.color.sj_bg), dark);

        if (saved != null) deepLink = saved.getString("deepLink");
        if (saved == null) receiveLink(getIntent());
        if (saved != null && saved.containsKey("entry")) {
            entry = saved.getString("entry");
            loopbackPort = saved.getInt("loopbackPort");
        } else {
            String path = "/";
            if (BuildConfig.DEBUG) {
                int port = getIntent().getIntExtra("superjlu.simulatorPort", 0);
                if (port > 0 && port <= 65535) loopbackPort = port;
                if ("quiet".equals(getIntent().getStringExtra("superjlu.testCase"))) path = "/testpage/quiet.html";
                else if (getIntent().getBooleanExtra("superjlu.testpage", false)) path = "/testpage/index.html";
                else if (loopbackPort != 0) path += "?androidSimulatorPort=" + loopbackPort;
            }
            entry = WebAssets.ORIGIN + path;
        }
        createWebView();
        storeEvents = new StoreEvents(app.store, app.state, change -> main.post(() -> onStoreChanged(change)));
        connectivity = getSystemService(ConnectivityManager.class);
        connectivity.registerDefaultNetworkCallback(networkCallback);
        networkChanged();
    }

    private void createWebView() {
        web = new WebView(this);
        bridge = new HostProtocol(this, system);
        var settings = web.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " SuperJLU-Android");
        settings.setJavaScriptEnabled(true);
        settings.setTextZoom(100);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        android.webkit.CookieManager.getInstance().setAcceptCookie(false);
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        web.setBackgroundColor(background);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
        splash.setVisibility(View.VISIBLE);
        web.setWebViewClient(new WebAssets(this, entry, this::connectPort, system));
        if (deepLink != null) event(WireJson.object("type", "deepLink", "url", deepLink));
        web.loadUrl(entry);
        main.postDelayed(startupFallback, SPLASH_TIMEOUT_MS);
    }

    private void destroyWebView() {
        main.removeCallbacks(startupFallback);
        disconnectPort();
        root.removeView(web);
        web.destroy();
        web = null;
    }

    private void disconnectPort() {
        setBack(false);
        bridge.close();
        if (port != null) port.close();
        port = null;
        inFlightResetId = null;
        uiReady = false;
        backPending = false;
    }

    void reloadStarted(WebView page) {
        if (page != web || port == null) return;
        disconnectPort();
        bridge = new HostProtocol(this, system);
        splash.setVisibility(View.VISIBLE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        event(WireJson.object("type", resumed ? "resume" : "pause"));
        event(WireJson.object("type", "colorScheme", "value", dark ? "dark" : "light"));
        if (network != null) event(network);
        main.removeCallbacks(startupFallback);
        main.postDelayed(startupFallback, SPLASH_TIMEOUT_MS);
    }

    void rendererGone(WebView failed) {
        if (failed != web) return;
        destroyWebView();
        event(WireJson.object("type", resumed ? "resume" : "pause"));
        event(WireJson.object("type", "colorScheme", "value", dark ? "dark" : "light"));
        if (network != null) event(network);
        createWebView();
    }

    private void connectPort() {
        if (port != null) return;
        WebMessagePort[] endpoints = web.createWebMessageChannel();
        WebMessagePort mine = endpoints[0];
        port = mine;
        mine.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort endpoint, WebMessage message) {
                if (port != mine) return;
                bridge.receive(message.getData(), response -> {
                    if (port == mine) mine.postMessage(new WebMessage(response.toString()));
                });
            }
        });
        web.postWebMessage(new WebMessage(PORT_MESSAGE, new WebMessagePort[]{endpoints[1]}), Uri.parse(WebAssets.ORIGIN));
    }

    private int dp(int pixels) {
        return Math.round(pixels / getResources().getDisplayMetrics().density);
    }

    private JSONObject safeArea() {
        return WireJson.object("top", dp(top), "left", dp(left), "right", dp(right), "bottom", dp(bottom));
    }

    int loopbackPort() { return loopbackPort; }

    JSONObject info() {
        var capabilities = new JSONArray(java.util.Arrays.asList("widgets", "notifications", "schedule-notifications",
                "file-save", "file-pick", "share", "haptics", "store-cas"));
        if (Build.VERSION.SDK_INT >= 33) capabilities.put("predictive-back");
        JSONObject info = WireJson.object("platform", "android", "osVersion", Build.VERSION.RELEASE,
                "appVersion", BuildConfig.VERSION_NAME, "build", String.valueOf(BuildConfig.VERSION_CODE),
                "locale", Locale.getDefault().toLanguageTag(), "colorScheme", dark ? "dark" : "light",
                "reduceMotion", Settings.Global.getFloat(getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1) == 0,
                "safeArea", safeArea(), "textScale", getResources().getConfiguration().fontScale,
                "capabilities", capabilities, "debug", BuildConfig.DEBUG);
        if (Build.VERSION.SDK_INT >= 31) try {
            info.put("tones", tones());
        } catch (org.json.JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return info;
    }

    /** Material You containers. Text and course colours stay with the brand; see AppInfo.tones. */
    @android.annotation.TargetApi(31)
    private JSONArray tones() {
        var tones = new JSONArray();
        for (int color : new int[]{android.R.color.system_neutral1_50, android.R.color.system_accent2_100,
                android.R.color.system_neutral1_800, android.R.color.system_neutral1_900, android.R.color.system_accent2_700}) {
            tones.put(String.format(Locale.ROOT, "#%06x", getColor(color) & 0xffffff));
        }
        return tones;
    }

    private boolean systemDark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    void chrome(JSONObject config) throws Exception {
        String scheme = config.getString("colorScheme");
        if (!scheme.equals("dark") && !scheme.equals("light")) throw new IllegalArgumentException("颜色模式无效");
        boolean useDark = scheme.equals("dark");
        paint(useDark, android.graphics.Color.parseColor(config.getString("background")),
                "light".equals(config.optString("statusBar", useDark ? "light" : "dark")));
    }

    @SuppressWarnings("deprecation")
    private void paint(boolean useDark, int background, boolean lightIcons) {
        dark = useDark;
        this.background = background;
        setTheme(useDark ? R.style.AppDark : R.style.AppLight); // date pickers and dialogs follow the page, not only the system
        root.setBackgroundColor(background);
        splash.setBackgroundColor(background);
        if (web != null) web.setBackgroundColor(background);
        var window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            var bars = window.getInsetsController();
            if (bars != null) {
                int status = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS;
                int nav = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                bars.setSystemBarsAppearance((lightIcons ? 0 : status) | (dark ? 0 : nav), status | nav);
            }
            // Still needed on Android 15+: three-button navigation keeps honouring the navigation bar color.
            window.setStatusBarColor(android.graphics.Color.TRANSPARENT);
            window.setNavigationBarColor(android.graphics.Color.TRANSPARENT);
        } else {
            window.setStatusBarColor(background);
            window.setNavigationBarColor(Build.VERSION.SDK_INT >= 26 ? background : android.graphics.Color.BLACK);
            window.getDecorView().setSystemUiVisibility((lightIcons ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                    | (Build.VERSION.SDK_INT >= 26 && !dark ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
        }
    }

    void ready() {
        if (uiReady) return;
        uiReady = true;
        for (JSONObject event : pendingEvents.values()) sendEvent(event);
        pendingEvents.clear();
        dispatchStorageReset();
        Log.i("SuperJLUStartup", "ui.ready process_ms=" + (SystemClock.elapsedRealtime() - android.os.Process.getStartElapsedRealtime()));
        showAfterFrame(true);
    }

    void failed(String code, String reason) {
        switch (code) {
            case "host", "core-load", "init", "render" -> Log.w("SuperJLUStartup",
                    "ui.failed " + code + (reason.matches("[a-z][a-z0-9-]{0,31}") ? " " + reason : ""));
            default -> throw new IllegalArgumentException("启动阶段无效");
        }
        showAfterFrame(false);
    }

    private void showAfterFrame(boolean ready) {
        WebView page = web;
        HostProtocol source = bridge;
        page.postVisualStateCallback(0, new WebView.VisualStateCallback() {
            @Override public void onComplete(long id) {
                if (web != page || bridge != source) return;
                main.removeCallbacks(startupFallback);
                showPage();
                if (ready) reportFullyDrawn();
                if (resumed) resumeSchedules();
            }
        });
    }

    private void showPage() {
        splash.setVisibility(View.GONE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (fontScale != newConfig.fontScale) {
            fontScale = newConfig.fontScale;
            web.getSettings().setTextZoom(100);
            if (resumed) event(WireJson.object("type", "resume"));
        }
        boolean useDark = systemDark();
        if (useDark == systemWasDark) return;
        systemWasDark = useDark;
        paint(useDark, getColor(R.color.sj_bg), useDark);
        refreshWidgets();
        event(WireJson.object("type", "colorScheme", "value", useDark ? "dark" : "light"));
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        storeEvents.refresh();
        event(WireJson.object("type", "resume"));
        if (splash.getVisibility() == View.GONE) resumeSchedules();
    }

    private void resumeSchedules() {
        app.state.execute(() -> {
            try {
                Widgets.ensureMidnight(app);
                Widgets.restore(app);
            } catch (Exception error) {
                Log.e("SuperJLUWidget", "Resume reschedule failed", error);
            }
        });
    }

    @Override protected void onPause() {
        resumed = false;
        event(WireJson.object("type", "pause"));
        super.onPause();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        receiveLink(intent);
    }

    private void receiveLink(Intent intent) {
        Uri url = intent.getData();
        if (url != null && Intent.ACTION_VIEW.equals(intent.getAction()) && "superjlu".equals(url.getScheme())) {
            deepLink = url.toString();
            event(WireJson.object("type", "deepLink", "url", deepLink));
        }
    }

    private void networkChanged() {
        main.post(() -> {
            if (isDestroyed()) return;
            NetworkCapabilities caps = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
            boolean online = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            String kind = caps == null ? "other" : caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi"
                    : caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "cellular"
                    : caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ? "ethernet" : "other";
            if (network != null && network.optBoolean("online") == online && network.optString("kind").equals(kind)) return;
            network = WireJson.object("type", "network", "online", online, "kind", kind);
            event(network);
        });
    }

    private void event(JSONObject value) {
        if (uiReady) sendEvent(value);
        else {
            String type = value.optString("type");
            String key = type.equals("resume") || type.equals("pause") ? "visibility" : type;
            pendingEvents.remove(key);
            pendingEvents.put(key, value);
        }
    }

    private void sendEvent(JSONObject value) {
        if (port != null) port.postMessage(new WebMessage(WireJson.object("event", value).toString()));
    }

    private void onStoreChanged(StoreEvents.Change change) {
        if (isDestroyed()) return;
        if (uiReady) sendStorageReset(change.reset());
        pendingStoreGeneration |= change.archiveChanged();
        if (change.archiveChanged() || change.sources().values().stream().anyMatch(source -> !bridge.storeSource.equals(source))) {
            resumeSchedules();
        }
        change.sources().forEach((name, source) -> {
            if (!bridge.storeSource.equals(source)) pendingStoreNames.add(name);
        });
        flushStoreNames();
    }

    private void flushStoreNames() {
        if (!uiReady || pendingStoreNames.isEmpty() && !pendingStoreGeneration) return;
        sendEvent(WireJson.object("type", "storeChanged", "names", new JSONArray(pendingStoreNames)));
        pendingStoreNames.clear();
        pendingStoreGeneration = false;
    }

    private void dispatchStorageReset() {
        WebMessagePort target = port;
        app.state.execute(() -> {
            try {
                var reset = app.store.pendingReset();
                main.post(() -> {
                    if (isDestroyed() || !uiReady || port != target) return;
                    sendStorageReset(reset);
                    flushStoreNames();
                });
            } catch (Exception error) {
                Log.e("SuperJLUBridge", "Could not deliver storage reset", error);
            }
        });
    }

    void beforeStoreReply(HostProtocol source, HostStore.ResetNotice reset, String rejectedReset) {
        if (bridge != source) return;
        if (rejectedReset != null && rejectedReset.equals(inFlightResetId)) inFlightResetId = null;
        sendStorageReset(reset);
    }

    private void sendStorageReset(HostStore.ResetNotice reset) {
        if (port == null || reset == null || reset.id().equals(inFlightResetId)) return;
        sendEvent(WireJson.object("type", "storageReset", "reason", reset.reason(), "resetId", reset.id()));
        // Suppress duplicates while the page can still commit its receipt. Only disk confirms delivery.
        inFlightResetId = reset.id();
    }

    /** Registered only while the page can go back, so at the root the system can preview the launcher. */
    void setBack(boolean canGoBack) {
        if (Build.VERSION.SDK_INT < 33 || canGoBack == (backCallback != null)) return;
        var dispatcher = getOnBackInvokedDispatcher();
        if (canGoBack) {
            var callback = Build.VERSION.SDK_INT >= 34 ? new BackGesture() : (android.window.OnBackInvokedCallback) this::sendBack;
            dispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            backCallback = callback;
        } else {
            dispatcher.unregisterOnBackInvokedCallback((android.window.OnBackInvokedCallback) backCallback);
            backCallback = null;
        }
    }

    /** Forwards the gesture so the page can shrink the layer that is about to close. */
    @android.annotation.TargetApi(34)
    private final class BackGesture implements android.window.OnBackAnimationCallback {
        @Override public void onBackStarted(android.window.BackEvent gesture) { onBackProgressed(gesture); }
        @Override public void onBackProgressed(android.window.BackEvent gesture) {
            if (uiReady && !backPending) sendEvent(WireJson.object("type", "backProgress", "progress", (double) gesture.getProgress(),
                    "edge", gesture.getSwipeEdge() == android.window.BackEvent.EDGE_RIGHT ? "right" : "left"));
        }
        @Override public void onBackCancelled() {
            if (uiReady) sendEvent(WireJson.object("type", "backProgress", "progress", JSONObject.NULL));
        }
        @Override public void onBackInvoked() { sendBack(); }
    }

    // API 33 and later use the callback registered in setBack.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        sendBack();
    }

    private void sendBack() {
        if (port == null || !uiReady) {
            performDefaultBack();
        } else if (!backPending) {
            backPending = true;
            event(WireJson.object("type", "back"));
        }
    }

    void handledBack(boolean handled) {
        if (!backPending) return;
        backPending = false;
        if (!handled) performDefaultBack();
    }

    private void performDefaultBack() {
        if (!isTaskRoot() || !moveTaskToBack(false)) finishAfterTransition();
    }

    void notifyPermission(boolean request, HostProtocol.Reply reply) throws HostFailure {
        String status = notificationStatus();
        if (!request || status.equals("granted") || Build.VERSION.SDK_INT < 33) {
            reply.success(status);
            return;
        }
        if (notificationPermission != null) throw new HostFailure("denied", "通知授权正在进行");
        notificationPermission = reply;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
    }

    private String notificationStatus() {
        if (getSystemService(NotificationManager.class).areNotificationsEnabled()) return "granted";
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !getPreferences(MODE_PRIVATE).getBoolean("notified-permission", false)) return "default";
        return "denied";
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != NOTIFICATION_REQUEST || notificationPermission == null) return;
        if (results.length != 0) getPreferences(MODE_PRIVATE).edit().putBoolean("notified-permission", true).apply();
        notificationPermission.success(notificationStatus());
        notificationPermission = null;
        refreshWidgets();
    }

    void refreshWidgets() {
        app.state.execute(() -> {
            try {
                Widgets.refresh(app);
            } catch (Exception error) {
                Log.e("SuperJLUWidget", "Widget refresh failed", error);
            }
        });
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && system != null) system.expireClipboard();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        system.fileResult(requestCode, resultCode, data);
    }

    @Override protected void onDestroy() {
        storeEvents.close();
        connectivity.unregisterNetworkCallback(networkCallback);
        destroyWebView();
        super.onDestroy();
    }

    @Override protected void onSaveInstanceState(Bundle saved) {
        super.onSaveInstanceState(saved);
        saved.putString("entry", entry);
        saved.putInt("loopbackPort", loopbackPort);
        saved.putString("deepLink", deepLink);
        system.saveState(saved);
    }
}
