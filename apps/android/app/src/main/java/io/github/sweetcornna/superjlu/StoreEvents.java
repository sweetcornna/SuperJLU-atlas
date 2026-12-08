package io.github.sweetcornna.superjlu;

import android.os.FileObserver;
import android.util.Log;

import java.io.File;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

final class StoreEvents {
    private static final int PATH_EVENTS = FileObserver.CREATE | FileObserver.MOVED_FROM | FileObserver.MOVED_TO
            | FileObserver.CLOSE_WRITE | FileObserver.DELETE;

    private final HostStore store;
    private final Executor worker;
    private final Consumer<Change> deliver;
    // Accessed only on the state executor.
    private final Map<String, byte[]> known = new HashMap<>();
    private FileObserver parent, records, control;
    private boolean closed;

    record Change(Map<String, String> sources, HostStore.ResetNotice reset) {}

    StoreEvents(HostStore store, Executor worker, Consumer<Change> deliver) {
        this.store = store;
        this.worker = worker;
        this.deliver = deliver;
        worker.execute(() -> scan(null, false, true));
    }

    void refresh() {
        worker.execute(() -> scan(null, false, false));
    }

    private void scan(String name, boolean inPlace, boolean initial) {
        if (closed) return;
        try {
            Change change = store.withLock(() -> {
                if (initial) {
                    File files = store.publicDir.getParentFile();
                    HostStore.mkdir(files);
                    parent = watch(files, (event, path) -> {
                        if (store.publicDir.getName().equals(path)) refresh();
                    });
                    control = watch(store.controlDir, (event, path) -> {
                        if ("storage-reset.moving".equals(path) || "storage-reset.pending".equals(path)) {
                            worker.execute(() -> scan(null, false, false));
                        }
                    });
                }
                var changed = new LinkedHashMap<String, String>();
                if (name == null) {
                    // Watch the new inode before listing it. The parent watch survives directory moves.
                    if (records != null) records.stopWatching();
                    records = watch(store.publicDir, (event, path) -> {
                        if (path == null || (event & FileObserver.CREATE) != 0) return;
                        String record = HostStore.recordName(path);
                        if (record != null) worker.execute(() -> scan(record, (event & FileObserver.CLOSE_WRITE) != 0, false));
                    });
                    var names = HostStore.recordNames(store.publicDir);
                    names.addAll(known.keySet());
                    for (String record : names) collect(record, false, changed);
                } else {
                    collect(name, inPlace, changed);
                }
                return initial ? null : new Change(changed, store.pendingResetLocked());
            });
            if (change != null && (!change.sources().isEmpty() || change.reset() != null)) deliver.accept(change);
        } catch (Exception error) {
            Log.e("SuperJLUStore", "Could not observe store changes", error);
        }
    }

    private void collect(String name, boolean inPlace, Map<String, String> changed) throws Exception {
        byte[] latest = store.recordPrefix(name);
        byte[] previous = latest == null ? known.remove(name) : known.put(name, latest);
        if (!Arrays.equals(previous, latest) || inPlace) {
            changed.put(name, inPlace ? null : store.recordSource(name, latest));
        }
    }

    @SuppressWarnings("deprecation")
    private static FileObserver watch(File directory, BiConsumer<Integer, String> onEvent) {
        var observer = new FileObserver(directory.getPath(), PATH_EVENTS) {
            @Override public void onEvent(int event, String path) {
                onEvent.accept(event, path);
            }
        };
        observer.startWatching();
        return observer;
    }

    void close() {
        worker.execute(() -> {
            closed = true;
            if (parent != null) parent.stopWatching();
            if (records != null) records.stopWatching();
            if (control != null) control.stopWatching();
        });
    }
}
