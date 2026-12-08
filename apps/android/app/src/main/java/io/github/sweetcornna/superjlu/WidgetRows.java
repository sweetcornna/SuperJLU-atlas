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
            private List<WidgetSnapshot.Session> rows = Collections.emptyList();
            @Override public void onCreate() {}
            @Override public void onDestroy() {}
            @Override public void onDataSetChanged() {
                try {
                    rows = app.state.submit(() -> {
                        var snapshot = Widgets.load(app);
                        long now = System.currentTimeMillis();
                        return kind == WidgetRenderer.TODAY ? snapshot.today(now) : snapshot.week(now);
                    }).get();
                } catch (java.util.concurrent.ExecutionException error) {
                    Log.e("SuperJLUWidget", "Could not read widget rows", error.getCause());
                    rows = Collections.emptyList();
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                }
            }
            @Override public int getCount() { return rows.size(); }
            @Override public RemoteViews getViewAt(int position) { return WidgetRenderer.row(app, rows.get(position)); }
            @Override public RemoteViews getLoadingView() { return null; }
            @Override public int getViewTypeCount() { return 1; }
            @Override public long getItemId(int position) { return position; }
            @Override public boolean hasStableIds() { return false; }
        };
    }
}
