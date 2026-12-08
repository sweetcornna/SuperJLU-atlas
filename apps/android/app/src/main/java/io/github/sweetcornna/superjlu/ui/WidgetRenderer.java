package io.github.sweetcornna.superjlu.ui;

import android.content.Context;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;
import io.github.sweetcornna.superjlu.R;
import io.github.sweetcornna.superjlu.WidgetSnapshot;

/** Replaceable widget presentation. Keep date selection and scheduling in the host. */
public final class WidgetRenderer {
    public static final int TODAY = 0, NEXT = 1, WEEK = 2;

    public static RemoteViews render(Context app, int kind, WidgetSnapshot data, long now) {
        int layout = kind == TODAY ? R.layout.widget_today : kind == WEEK ? R.layout.widget_week : R.layout.widget_next;
        var view = new RemoteViews(app.getPackageName(), layout);
        int label = kind == TODAY ? R.string.widget_today : kind == WEEK ? R.string.widget_week : R.string.widget_next;
        String key = kind == TODAY ? "today" : kind == WEEK ? "week" : "next";
        String heading = data.text(key, app.getString(label));
        String empty = data.text("empty", app.getString(R.string.widget_empty));
        if (kind == NEXT) {
            var next = data.next(now);
            if (next != null) {
                heading = next.title();
                boolean ongoing = next.start() <= now;
                long edge = ongoing ? next.end() : next.start();
                empty = WidgetSnapshot.date(edge, "MM/dd HH:mm");
                view.setViewVisibility(R.id.widget_countdown, View.VISIBLE);
                view.setContentDescription(R.id.widget_countdown, ongoing ? "距下课" : "距开课");
                view.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + edge - now, null, true);
                view.setChronometerCountDown(R.id.widget_countdown, true);
            } else {
                view.setViewVisibility(R.id.widget_countdown, View.GONE);
                view.setChronometer(R.id.widget_countdown, 0, null, false);
            }
        } else if (kind == TODAY) {
            heading = WidgetSnapshot.date(now, "MM/dd") + " " + heading;
        } else {
            heading = WidgetSnapshot.date(now, "MM/dd") + "–"
                    + WidgetSnapshot.date(data.nextWeek(now) - 1, "MM/dd") + " " + heading;
        }
        view.setTextViewText(R.id.widget_heading, heading);
        view.setTextViewText(R.id.widget_empty, empty);
        return view;
    }

    public static RemoteViews row(Context app, WidgetSnapshot.Session session) {
        var row = new RemoteViews(app.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.widget_row_text,
                WidgetSnapshot.date(session.start(), "MM/dd HH:mm") + " " + session.title() + " " + session.place());
        return row;
    }
}
