package io.github.sweetcornna.superjlu;

import android.app.Service;
import android.content.Intent;
import android.content.ContextWrapper;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;
import java.io.File;

/** Debug fixture for interleaving two independent processes on one encrypted record. */
public final class StoreRaceService extends Service {
    static final int WATCH = 1;
    private StoreEvents observer;

    @Override public IBinder onBind(Intent intent) {
        var app = (ShellApp) getApplication();
        return new Messenger(new Handler(Looper.getMainLooper(), request -> {
            Messenger response = request.replyTo;
            if (request.what == WATCH) {
                var root = new File(app.getCacheDir(), request.getData().getString("fixture"));
                var fixture = new ContextWrapper(app) {
                    @Override public File getFilesDir() { return new File(root, "files"); }
                    @Override public File getNoBackupFilesDir() { return new File(root, "no-backup"); }
                };
                observer = new StoreEvents(new HostStore(fixture), app.state, change -> {
                    if (change.sources().isEmpty() && !change.generationChanged()) return;
                    var event = new Bundle();
                    event.putStringArray("names", change.sources().keySet().toArray(new String[0]));
                    send(response, event);
                });
                app.state.execute(() -> {
                    var ready = new Bundle();
                    ready.putInt("pid", Process.myPid());
                    send(response, ready);
                });
                return true;
            }
            String name = request.getData().getString("name");
            int amount = request.arg1;
            long firstRevision = request.getData().getLong("firstRevision");
            app.state.execute(() -> {
                var result = new Bundle();
                result.putInt("pid", Process.myPid());
                try {
                    result.putInt("conflicts", increment(app.store, name, amount, firstRevision));
                    app.store.set(name + "-peer", true, "race-process");
                } catch (Exception error) {
                    result.putString("error", error.toString());
                }
                send(response, result);
            });
            return true;
        })).getBinder();
    }

    @Override public boolean onUnbind(Intent intent) {
        if (observer != null) observer.close();
        observer = null;
        return false;
    }

    private static void send(Messenger response, Bundle result) {
        var reply = Message.obtain();
        reply.setData(result);
        try {
            response.send(reply);
        } catch (android.os.RemoteException dead) {
            android.util.Log.w("StoreRaceService", "Test client disconnected", dead);
        }
    }

    static int increment(HostStore store, String name, int amount, long firstRevision) throws Exception {
        int conflicts = 0;
        if (store.compareAndSet(name, firstRevision, 1, "race-process") == null) conflicts++;
        else amount--;
        while (amount > 0) {
            var current = store.getVersioned(name);
            if (store.compareAndSet(name, current.rev(), ((Number) current.value()).intValue() + 1, "race-process") == null) {
                conflicts++;
            } else {
                amount--;
            }
        }
        return conflicts;
    }
}
