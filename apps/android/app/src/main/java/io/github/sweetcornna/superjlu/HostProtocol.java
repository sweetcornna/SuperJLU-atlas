package io.github.sweetcornna.superjlu;

import android.content.ActivityNotFoundException;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

final class HostProtocol {
    private final MainActivity activity;
    private final ShellApp app;
    private final SystemOperations system;
    final String storeSource = java.util.UUID.randomUUID().toString();
    private final java.util.Set<HttpExchange> requests = ConcurrentHashMap.newKeySet();
    private boolean closed;
    private volatile Long archiveGeneration;

    HostProtocol(MainActivity activity, SystemOperations system) {
        this.activity = activity;
        this.app = activity.app;
        this.system = system;
    }

    final class Reply {
        private final Object id;
        private final Consumer<JSONObject> send;

        Reply(Object id, Consumer<JSONObject> send) {
            this.id = id;
            this.send = send;
        }

        boolean isOpen() { return !closed; }

        void success(Object value) {
            success(value, null);
        }

        void success(Object value, HostStore.ResetNotice reset) {
            finish(WireJson.object("id", id, "ok", true, "result", value == null ? JSONObject.NULL : value), reset, null);
        }

        void error(Exception error) {
            error(error, null);
        }

        void error(Exception error, String rejectedReset) {
            String code, message;
            if (error instanceof HostFailure host) {
                code = host.code;
                message = host.getMessage();
            } else if (error instanceof GeneralSecurityException) {
                code = "crypto";
                message = "加密存储操作失败";
            } else if (error instanceof ActivityNotFoundException) {
                code = "unsupported";
                message = "系统没有可处理的应用";
            } else if (error instanceof IllegalArgumentException || error instanceof JSONException || error instanceof SecurityException) {
                code = "denied";
                message = "参数或权限无效";
            } else if (error instanceof IOException) {
                code = "io";
                message = "文件操作失败";
            } else {
                code = "internal";
                message = "系统操作失败";
                android.util.Log.e("SuperJLUBridge", "Host operation failed", error);
            }
            finish(WireJson.object("id", id, "ok", false, "error", WireJson.object("code", code, "message", message)),
                    null, rejectedReset);
        }

        private void finish(JSONObject result, HostStore.ResetNotice reset, String rejectedReset) {
            activity.main.post(() -> {
                if (!isOpen()) return;
                if (reset != null || rejectedReset != null) {
                    activity.beforeStoreReply(HostProtocol.this, reset, rejectedReset);
                }
                send.accept(result);
            });
        }
    }

    void receive(String message, Consumer<JSONObject> response) {
        if (closed) return;
        Reply reply = new Reply(JSONObject.NULL, response);
        try {
            var request = new JSONObject(message);
            Object id = request.get("id");
            if (!(id instanceof String || id instanceof Number)) throw new JSONException("id");
            reply = new Reply(id, response);
            String op = request.getString("op");
            JSONArray args = request.getJSONArray("args");
            dispatch(op, args, reply);
        } catch (Exception error) {
            reply.error(error);
        }
    }

    private void dispatch(String op, JSONArray a, Reply reply) throws Exception {
        switch (op) {
            case "info" -> reply.success(activity.info());
            case "http.request" -> http(a.getJSONObject(0), reply);
            case "store.get" -> readStore(reply, () -> readRecord(a.getString(0)).value());
            case "store.set" -> run(app.state, reply, () -> { app.store.set(a.getString(0), a.get(1), storeSource); return null; });
            case "store.delete" -> run(app.state, reply, () -> { app.store.delete(a.getString(0), storeSource); return null; });
            case "store.list" -> readStore(reply, () -> app.store.list());
            case "store.clearAll" -> run(app.state, reply, () -> { app.store.clearAll(); return null; });
            case "store.getVersioned" -> readStore(reply, () -> {
                var record = readRecord(a.getString(0));
                return WireJson.object("value", record.value(), "rev", record.rev());
            });
            case "store.compareAndSet" -> {
                String name = a.getString(0);
                if (!(a.get(1) instanceof Number n) || n.doubleValue() != n.longValue()
                        || n.longValue() < 0 || n.longValue() > StoreCodec.MAX_REVISION) {
                    throw new IllegalArgumentException("存储修订号无效");
                }
                Object value = a.get(2);
                String receipt = HostStore.resetReceipt(name, value);
                app.state.execute(() -> {
                    try { reply.success(app.store.compareAndSet(name, n.longValue(), value, storeSource)); }
                    catch (Exception error) { reply.error(error, receipt); }
                });
            }
            case "prefs.get" -> run(app.state, reply, () -> app.store.pref(a.getString(0)));
            case "prefs.set" -> run(app.state, reply, () -> {
                String name = a.getString(0);
                app.store.pref(name, a.get(1));
                if (name.equals("lockscreennextclass")) {
                    Widgets.refresh(app);
                    Widgets.ensureMidnight(app);
                }
                return null;
            });
            case "image.decodeGray" -> run(app.files, reply, () -> SystemOperations.decodeGray(a.getString(0), a.optJSONObject(1)));
            case "open.url" -> { system.open(a.getString(0)); reply.success(null); }
            case "file.save" -> {
                JSONObject data = a.getJSONObject(0);
                app.files.execute(() -> {
                    try {
                        byte[] buffer = WireJson.bytes(data.getString("data"));
                        activity.main.post(() -> {
                            if (!reply.isOpen()) return;
                            try { system.save(data, buffer, reply); }
                            catch (Exception error) { reply.error(error); }
                        });
                    } catch (Exception error) {
                        reply.error(error);
                    }
                });
            }
            case "file.pick" -> system.pick(a.getJSONObject(0), reply);
            case "clipboard.read" -> reply.success(system.readClipboard());
            case "clipboard.write" -> { system.writeClipboard(a.getString(0), a.optJSONObject(1)); reply.success(null); }
            case "clipboard.clear" -> { system.clearClipboard(); reply.success(null); }
            case "notify.permission" -> activity.notifyPermission(a.optBoolean(0, false), reply);
            case "notify.show" -> {
                Long generation = archiveGeneration;
                run(app.state, reply, () -> { Reminders.show(app, a.getJSONObject(0), generation); return null; });
            }
            case "notify.schedule" -> run(app.state, reply, () -> { Reminders.replace(app, a.getJSONArray(0), basis(a)); return null; });
            case "widget.publish" -> run(app.state, reply, () -> { Widgets.publish(app, a.getJSONObject(0), basis(a)); return null; });
            case "ui.setChrome" -> { activity.chrome(a.getJSONObject(0)); reply.success(null); }
            case "ui.haptic" -> { system.haptic(a.getString(0)); reply.success(null); }
            case "ui.setBack" -> { activity.setBack(a.getBoolean(0)); reply.success(null); }
            case "ui.ready" -> { activity.ready(); reply.success(null); }
            case "ui.failed" -> { activity.failed(a.getString(0), a.optString(1)); reply.success(null); }
            case "back.handled", "host.back.handled" -> { activity.handledBack(a.getBoolean(0)); reply.success(null); }
            case "legacy.list", "legacy.read", "ui.setBadge" ->
                    throw new HostFailure("unsupported", "Android 不支持此操作");
            default -> throw new HostFailure("unsupported", "未知宿主操作");
        }
    }

    private static Long basis(JSONArray args) throws JSONException {
        if (args.isNull(1)) return null;
        if (!(args.get(1) instanceof Number n) || n.doubleValue() != n.longValue()
                || n.longValue() < 0 || n.longValue() > StoreCodec.MAX_REVISION) {
            throw new IllegalArgumentException("来源修订号无效");
        }
        return n.longValue();
    }

    private HostStore.Versioned readRecord(String name) throws Exception {
        var record = app.store.getVersioned(name);
        if (name.equals("core_state")) archiveGeneration = record.generation();
        return record;
    }

    private void readStore(Reply reply, Work read) {
        app.state.execute(() -> {
            try {
                Object value = read.run();
                HostStore.ResetNotice reset = null;
                try {
                    reset = app.store.pendingReset();
                } catch (Exception error) {
                    android.util.Log.e("SuperJLUBridge", "Could not read storage reset notice", error);
                }
                reply.success(value, reset);
            } catch (Exception error) {
                reply.error(error);
            }
        });
    }

    private static void run(Executor executor, Reply reply, Work work) {
        executor.execute(() -> {
            try { reply.success(work.run()); }
            catch (Exception error) { reply.error(error); }
        });
    }

    void close() {
        closed = true;
        for (HttpExchange request : requests) {
            app.deadlines.execute(() -> request.cancel("cancelled", "页面已关闭"));
        }
    }

    private void http(JSONObject request, Reply reply) throws Exception {
        int timeout = request.getInt("timeoutMs");
        if (timeout <= 0) throw new IllegalArgumentException("超时必须大于零");
        long began = SystemClock.elapsedRealtime();
        var exchange = new HttpExchange();
        requests.add(exchange);
        var deadline = app.deadlines.schedule(() -> exchange.cancel("timeout", "HTTP 请求超时"),
                timeout, TimeUnit.MILLISECONDS);
        exchange.result.whenComplete((value, error) -> {
            deadline.cancel(false);
            requests.remove(exchange);
            if (error == null) reply.success(value);
            else reply.error((Exception) error);
        });
        app.network.execute(() -> {
            try {
                JSONObject response = RawHttp.request(request, timeout, began, activity.loopbackPort(), exchange.connection);
                if (exchange.done.compareAndSet(false, true)) exchange.result.complete(response);
            } catch (Exception error) {
                if (exchange.done.compareAndSet(false, true)) exchange.result.completeExceptionally(error);
            }
        });
    }

    private static final class HttpExchange {
        final RawHttp.Connection connection = new RawHttp.Connection();
        final CompletableFuture<JSONObject> result = new CompletableFuture<>();
        final AtomicBoolean done = new AtomicBoolean();

        void cancel(String code, String message) {
            if (!done.compareAndSet(false, true)) return;
            connection.cancel();
            result.completeExceptionally(new HostFailure(code, message));
        }
    }

    private interface Work { Object run() throws Exception; }
}
