package io.github.sweetcornna.superjlu;

import android.content.Intent;
import android.util.Log;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import io.github.sweetcornna.superjlu.ui.WidgetRenderer;
import java.util.Collections;
import java.util.List;

public final class WidgetRows extends RemoteViewsService {
    @Override public RemoteViewsFactory onGetViewFactory(Intent intent) {
        int kind = Integer.parseInt(intent.getData().getPathSegments().get(0));
        var app = (ShellApp) getApplication();
        return new RemoteViewsFactory() {
            private record Rows(List<WidgetSnapshot.Session> sessions, HostStore.PublicationStamp stamp) {}
            private volatile Rows rows = new Rows(Collections.emptyList(), null);
            @Override public void onCreate() {}
            @Override public void onDestroy() {}
            @Override public void onDataSetChanged() {
                try {
                    rows = app.state.submit(() -> app.store.withLock(() -> {
                        var snapshot = Widgets.loadLocked(app);
                        long now = System.currentTimeMillis();
                        var sessions = kind == WidgetRenderer.TODAY ? snapshot.today(now) : snapshot.week(now);
                        return new Rows(sessions, app.store.publicationStampLocked(Widgets.SNAPSHOT));
                    })).get();
                } catch (java.util.concurrent.ExecutionException error) {
                    Log.e("SuperJLUWidget", "Could not read widget rows", error.getCause());
                    rows = new Rows(Collections.emptyList(), null);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                }
            }
            @Override public int getCount() { return rows.sessions().size(); }
            @Override public RemoteViews getViewAt(int position) {
                Rows current = rows;
                if (position < 0 || position >= current.sessions().size()) return null;
                try {
                    return app.state.submit(() -> app.store.withLock(() -> {
                        if (!app.store.publicationStampLocked(Widgets.SNAPSHOT).equals(current.stamp())) return null;
                        var row = WidgetRenderer.row(app, kind, current.sessions().get(position), System.currentTimeMillis());
                        row.setOnClickFillInIntent(R.id.widget_course_row, new Intent());
                        return row;
                    })).get();
                } catch (java.util.concurrent.ExecutionException error) {
                    Log.e("SuperJLUWidget", "Could not render widget row", error.getCause());
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                }
                return null;
            }
            @Override public RemoteViews getLoadingView() { return WidgetRenderer.blankRow(app); }
            @Override public int getViewTypeCount() { return 1; }
            @Override public long getItemId(int position) { return position; }
            @Override public boolean hasStableIds() { return false; }
        };
    }
}
