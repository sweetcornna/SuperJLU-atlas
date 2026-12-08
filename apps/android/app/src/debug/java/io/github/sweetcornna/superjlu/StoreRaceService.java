package io.github.sweetcornna.superjlu;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;

/** Debug fixture for interleaving two independent processes on one encrypted record. */
public final class StoreRaceService extends Service {
    @Override public IBinder onBind(Intent intent) {
        var app = (ShellApp) getApplication();
        return new Messenger(new Handler(Looper.getMainLooper(), request -> {
            String name = request.getData().getString("name");
            int amount = request.arg1;
            long firstRevision = request.getData().getLong("firstRevision");
            Messenger response = request.replyTo;
            app.state.execute(() -> {
                var result = new Bundle();
                result.putInt("pid", Process.myPid());
                try {
                    result.putInt("conflicts", increment(app.store, name, amount, firstRevision));
                    app.store.set(name + "-peer", true, "race-process");
                } catch (Exception error) {
                    result.putString("error", error.toString());
                }
                var reply = Message.obtain();
                reply.setData(result);
                try {
                    response.send(reply);
                } catch (android.os.RemoteException dead) {
                    android.util.Log.w("StoreRaceService", "Test client disconnected", dead);
                }
            });
            return true;
        })).getBinder();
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
