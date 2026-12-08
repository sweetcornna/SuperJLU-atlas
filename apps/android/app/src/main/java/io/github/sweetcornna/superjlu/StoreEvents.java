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
    private long revisionBase;
    private boolean closed;

    private static final int CLEANUP_FINISHED = 1 << 29;
    record Change(Map<String, String> sources, HostStore.ResetNotice reset, boolean archiveChanged) {}

    StoreEvents(HostStore store, Executor worker, Consumer<Change> deliver) {
        this.store = store;
        this.worker = worker;
        this.deliver = deliver;
        worker.execute(() -> scan(null, 0, true));
    }

    void refresh() {
        worker.execute(() -> scan(null, 0, false));
    }

    private void scan(String name, int event, boolean initial) {
        if (closed) return;
        try {
            Change change = store.withLock(() -> {
                if (initial) {
                    File files = store.publicDir.getParentFile();
                    HostStore.mkdir(files);
                    parent = watch(files, (flags, path) -> {
                        if (store.publicDir.getName().equals(path)) worker.execute(() -> scan(null, flags, false));
                    });
                    control = watch(store.controlDir, (flags, path) -> {
                        boolean journal = store.cleanup.getName().equals(path) || "storage-reset.moving".equals(path);
                        if (journal || "storage-reset.pending".equals(path) || store.generation.getName().equals(path)) {
                            int completed = journal && (flags & (FileObserver.MOVED_FROM | FileObserver.DELETE)) != 0
                                    ? CLEANUP_FINISHED : 0;
                            worker.execute(() -> scan(null, completed, false));
                        }
                    });
                }
                var changed = new LinkedHashMap<String, String>();
                if (name == null) {
                    // Keep watching the same inode during marker checks and foreground refreshes.
                    if ((event & PATH_EVENTS) != 0 && records != null) {
                        records.stopWatching();
                        records = null;
                    }
                    if (records == null && store.publicDir.isDirectory()) {
                        records = watch(store.publicDir, (flags, path) -> {
                            if (path == null || (flags & FileObserver.CREATE) != 0) return;
                            String record = HostStore.recordName(path);
                            if (record != null) worker.execute(() -> scan(record, flags, false));
                        });
                    }
                    var names = HostStore.recordNames(store.publicDir);
                    names.addAll(known.keySet());
                    // A moved directory can contain files with the same headers as the last scan.
                    boolean directoryChanged = (event & (FileObserver.MOVED_TO | FileObserver.MOVED_FROM | FileObserver.DELETE)) != 0;
                    for (String record : names) collect(record, directoryChanged ? FileObserver.DELETE : 0, changed);
                } else {
                    collect(name, event, changed);
                }
                long base = store.revisionBase();
                boolean generationChanged = base != revisionBase;
                revisionBase = base;
                if (initial) return null;
                HostStore.ResetNotice reset = null;
                try {
                    reset = store.pendingResetLocked();
                } catch (Exception error) {
                    Log.e("SuperJLUStore", "Could not read storage reset notice", error);
                }
                return new Change(changed, reset, generationChanged || (event & CLEANUP_FINISHED) != 0);
            });
            if (change != null && (change.archiveChanged() || !change.sources().isEmpty() || change.reset() != null)) {
                deliver.accept(change);
            }
        } catch (Exception error) {
            Log.e("SuperJLUStore", "Could not observe store changes", error);
        }
    }

    private void collect(String name, int event, Map<String, String> changed) throws Exception {
        byte[] latest = store.recordPrefix(name);
        byte[] previous = latest == null ? known.remove(name) : known.put(name, latest);
        if (event != 0 || !Arrays.equals(previous, latest)) {
            boolean mayBeLocal = event == 0 || (event & FileObserver.MOVED_TO) != 0;
            changed.put(name, store.recordSource(name, latest, mayBeLocal));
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
