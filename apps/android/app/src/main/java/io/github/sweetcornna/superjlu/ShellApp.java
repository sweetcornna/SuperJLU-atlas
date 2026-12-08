package io.github.sweetcornna.superjlu;

import android.app.Application;
import java.net.CookieHandler;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;

public final class ShellApp extends Application {
    final ExecutorService state = Executors.newSingleThreadExecutor();
    final ExecutorService network = Executors.newFixedThreadPool(6);
    final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor();
    final ExecutorService files = Executors.newSingleThreadExecutor();
    HostStore store;

    @Override public void onCreate() {
        super.onCreate();
        CookieHandler.setDefault(null);
        store = new HostStore(this);
    }
}
