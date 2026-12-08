package io.github.sweetcornna.superjlu;

import android.app.Application;
import java.net.CookieHandler;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledThreadPoolExecutor;

public final class ShellApp extends Application {
    final ExecutorService state = Executors.newSingleThreadExecutor();
    final ExecutorService network = Executors.newCachedThreadPool();
    final ScheduledThreadPoolExecutor deadlines = new ScheduledThreadPoolExecutor(1);
    final ExecutorService files = Executors.newSingleThreadExecutor();
    HostStore store;

    @Override public void onCreate() {
        super.onCreate();
        CookieHandler.setDefault(null);
        deadlines.setRemoveOnCancelPolicy(true);
        store = new HostStore(this);
        Reminders.createChannels(this);
    }

    void pruneQuarantines() {
        try {
            store.pruneQuarantines();
        } catch (Exception error) {
            android.util.Log.e("SuperJLUStore", "Could not prune storage archives", error);
        }
    }
}
