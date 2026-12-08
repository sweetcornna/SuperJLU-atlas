package io.github.sweetcornna.superjlu;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.view.HapticFeedbackConstants;
import android.webkit.MimeTypeMap;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.util.Locale;
import java.util.UUID;

final class SystemOperations {
    private static final int FILE_PICK = 41, FILE_SAVE = 42;
    private static final String CLIP_TOKEN = "io.github.sweetcornna.superjlu.clip";
    private final MainActivity activity;
    private final ClipboardManager clipboard;
    private String clipToken;
    private long clipExpiry;
    private final Runnable clipExpiration = this::expireClipboard;
    private FileAction file;

    private record FileAction(HostProtocol.Reply reply, byte[] payload, int limit) {}

    SystemOperations(MainActivity activity) {
        this.activity = activity;
        clipboard = activity.getSystemService(ClipboardManager.class);
    }

    static JSONObject decodeGray(String encoded, JSONObject options) throws HostFailure {
        byte[] bytes = WireJson.bytes(encoded);
        boolean mask = options != null && options.optString("mask").equals("rgb-lt-50");
        var decoding = new BitmapFactory.Options();
        decoding.inPremultiplied = false;
        var bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decoding);
        if (bitmap == null) throw new HostFailure("io", "无法解码图片");
        try {
            int width = bitmap.getWidth(), height = bitmap.getHeight();
            int[] row = new int[width];
            byte[] gray = new byte[Math.multiplyExact(width, height)];
            for (int y = 0; y < height; y++) {
                bitmap.getPixels(row, 0, width, 0, y, width, 1);
                for (int x = 0; x < width; x++) {
                    int color = row[x];
                    int r = (color >>> 16) & 255, g = (color >>> 8) & 255, b = color & 255;
                    gray[y * width + x] = (byte) (mask ? (r < 50 && g < 50 && b < 50 ? 0 : 255)
                            : (299 * r + 587 * g + 114 * b + 500) / 1000);
                }
            }
            return WireJson.object("width", width, "height", height, "pixels", WireJson.base64(gray));
        } finally {
            bitmap.recycle();
        }
    }

    void open(String url) throws HostFailure, java.net.URISyntaxException {
        URI target = new URI(url);
        String scheme = target.getScheme();
        if (scheme == null || target.getHost() == null || target.getRawUserInfo() != null
                || !(scheme.equalsIgnoreCase("https") || scheme.equalsIgnoreCase("http"))) {
            throw new HostFailure("denied", "外链必须是 HTTP 或 HTTPS");
        }
        activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
    }

    void writeClipboard(String text, JSONObject opts) {
        var value = ClipData.newPlainText("SuperJLU", text);
        var extras = new PersistableBundle();
        if (Build.VERSION.SDK_INT >= 33 && opts != null && opts.optBoolean("sensitive")) {
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
        }
        activity.main.removeCallbacks(clipExpiration);
        clipToken = null;
        double expiry = opts == null ? 0 : opts.optDouble("expireSeconds", 0);
        if (expiry > 0) {
            clipToken = UUID.randomUUID().toString();
            clipExpiry = SystemClock.elapsedRealtime() + (long) (expiry * 1000);
            extras.putString(CLIP_TOKEN, clipToken);
            activity.main.postDelayed(clipExpiration, (long) (expiry * 1000));
        }
        value.getDescription().setExtras(extras);
        clipboard.setPrimaryClip(value);
    }

    String readClipboard() {
        expireClipboard();
        ClipData data = clipboard.getPrimaryClip();
        if (data == null || data.getItemCount() == 0) return "";
        CharSequence text = data.getItemAt(0).getText();
        return text == null ? "" : text.toString();
    }

    void clearClipboard() {
        activity.main.removeCallbacks(clipExpiration);
        clipToken = null;
        if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip();
        else clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
    }

    void expireClipboard() {
        if (clipToken == null || SystemClock.elapsedRealtime() < clipExpiry) return;
        if (Build.VERSION.SDK_INT >= 29 && !activity.hasWindowFocus()) return;
        ClipDescription description = clipboard.getPrimaryClipDescription();
        PersistableBundle extras = description == null ? null : description.getExtras();
        if (extras != null && clipToken.equals(extras.getString(CLIP_TOKEN))) clearClipboard();
        else clipToken = null;
    }

    void haptic(String kind) {
        int constant = switch (kind) {
            case "light", "selection" -> Build.VERSION.SDK_INT >= 34
                    ? HapticFeedbackConstants.SEGMENT_TICK : HapticFeedbackConstants.CLOCK_TICK;
            case "medium" -> HapticFeedbackConstants.LONG_PRESS;
            case "success" -> Build.VERSION.SDK_INT >= 30
                    ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.VIRTUAL_KEY;
            case "warning", "error" -> Build.VERSION.SDK_INT >= 30
                    ? HapticFeedbackConstants.REJECT : HapticFeedbackConstants.LONG_PRESS;
            default -> throw new IllegalArgumentException("触感类型无效");
        };
        activity.web.performHapticFeedback(constant);
    }

    @SuppressWarnings("deprecation")
    void save(JSONObject request, byte[] payload, HostProtocol.Reply reply) throws Exception {
        String name = request.getString("name"), mime = request.getString("mime");
        if (name.isEmpty() || name.equals(".") || name.equals("..")
                || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0 || name.indexOf(0) >= 0) {
            throw new HostFailure("denied", "文件名无效");
        }
        ensureNoFile();
        var intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime).putExtra(Intent.EXTRA_TITLE, name);
        try {
            activity.startActivityForResult(intent, FILE_SAVE);
            file = new FileAction(reply, payload, 0);
        } catch (ActivityNotFoundException absent) {
            activity.app.files.execute(() -> {
                try {
                    Uri uri = ExportProvider.prepare(activity, name, mime, payload);
                    activity.main.post(() -> {
                        try {
                            var send = new Intent(Intent.ACTION_SEND).setType(mime)
                                    .putExtra(Intent.EXTRA_STREAM, uri)
                                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            send.setClipData(ClipData.newRawUri(name, uri));
                            activity.startActivity(Intent.createChooser(send, name));
                            reply.success("shared");
                        } catch (ActivityNotFoundException unavailable) {
                            reply.error(unavailable);
                        }
                    });
                } catch (Exception error) {
                    reply.error(error);
                }
            });
        }
    }

    @SuppressWarnings("deprecation")
    void pick(JSONObject request, HostProtocol.Reply reply) throws Exception {
        ensureNoFile();
        int max = request.getInt("maxBytes");
        if (max < 0) throw new IllegalArgumentException("文件长度无效");
        JSONArray accept = request.getJSONArray("accept");
        var types = new java.util.LinkedHashSet<String>();
        boolean unknownType = false;
        for (int i = 0; i < accept.length(); i++) {
            String type = accept.getString(i).toLowerCase(Locale.ROOT);
            if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
            if (type != null && type.contains("/")) types.add(type);
            else unknownType = true;
        }
        var intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
        if (unknownType || types.isEmpty() || types.contains("*/*")) intent.setType("*/*");
        else if (types.size() == 1) intent.setType(types.iterator().next());
        else intent.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        activity.startActivityForResult(intent, FILE_PICK);
        file = new FileAction(reply, null, max);
    }

    private void ensureNoFile() throws HostFailure {
        if (file != null) throw new HostFailure("denied", "已有文件操作正在进行");
    }

    void fileResult(int code, int result, Intent data) {
        if (file == null || (code != FILE_PICK && code != FILE_SAVE)) return;
        FileAction action = file;
        file = null;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            action.reply().success(code == FILE_SAVE ? "cancelled" : JSONObject.NULL);
            return;
        }
        Uri uri = data.getData();
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            action.reply().error(new HostFailure("denied", "文件地址无效"));
            return;
        }
        activity.app.files.execute(() -> {
            try {
                var resolver = activity.getContentResolver();
                if (code == FILE_SAVE) {
                    try (var output = resolver.openOutputStream(uri, "wt")) {
                        if (output == null) throw new IOException("无法写入文件");
                        output.write(action.payload());
                    }
                    action.reply().success("saved");
                } else {
                    action.reply().success(readFile(resolver, uri, action.limit()));
                }
            } catch (Exception error) {
                action.reply().error(error);
            }
        });
    }

    private static JSONObject readFile(ContentResolver resolver, Uri uri, int limit) throws Exception {
        String name = uri.getLastPathSegment();
        try (var cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) name = cursor.getString(0);
        }
        try (var input = resolver.openInputStream(uri)) {
            if (input == null) throw new IOException("无法读取文件");
            var output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (count > limit - output.size()) throw new HostFailure("denied", "文件超过所选长度限制");
                output.write(buffer, 0, count);
            }
            return WireJson.object("name", name, "data", WireJson.base64(output.toByteArray()));
        }
    }
}
