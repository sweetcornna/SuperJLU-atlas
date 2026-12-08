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
        int label = kind == TODAY ? R.string.widget_today_label : kind == WEEK ? R.string.widget_week_label : R.string.widget_next_label;
        String key = kind == TODAY ? "today" : kind == WEEK ? "restOfWeek" : "next";
        String heading = data.text(key, app.getString(label));
        int emptyText = kind == TODAY ? R.string.widget_no_class_today : kind == WEEK ? R.string.widget_no_class_week : R.string.widget_no_class_next;
        String empty = data.hasSchedule() ? app.getString(emptyText) : data.text("empty", app.getString(R.string.widget_empty));
        if (kind == NEXT) {
            var next = data.next(now);
            if (next != null) {
                heading = next.title();
                boolean ongoing = next.start() <= now;
                long edge = ongoing ? next.end() : next.start();
                String labelText = ongoing ? data.text("now", app.getString(R.string.widget_now)) : data.text("next", app.getString(label));
                empty = labelText + " · " + (ongoing ? "" : WidgetSnapshot.date(edge, "HH:mm") + " ") + next.place();
                view.setViewVisibility(R.id.widget_countdown, View.VISIBLE);
                view.setContentDescription(R.id.widget_countdown, ongoing ? "距下课" : "距开课");
                view.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + edge - now, null, true);
                view.setChronometerCountDown(R.id.widget_countdown, true);
            } else {
                view.setViewVisibility(R.id.widget_countdown, View.GONE);
                view.setChronometer(R.id.widget_countdown, 0, null, false);
            }
        } else if (kind == TODAY) {
            heading += " · " + WidgetSnapshot.date(now, "MM/dd");
        } else {
            heading += " · " + WidgetSnapshot.date(now, "MM/dd") + "–"
                    + WidgetSnapshot.date(data.nextWeek(now) - 1, "MM/dd");
        }
        if (kind == TODAY ? data.needsUpdate(now) : data.needsWeekUpdate(now)) {
            empty = WidgetSnapshot.UPDATE_PROMPT;
            if ((kind == TODAY && !data.today(now).isEmpty()) || (kind == WEEK && !data.week(now).isEmpty())) {
                heading = empty;
            }
        }
        view.setTextViewText(R.id.widget_heading, heading);
        view.setTextViewText(R.id.widget_empty, empty);
        return view;
    }

    public static RemoteViews row(Context app, WidgetSnapshot.Session session) {
        var row = new RemoteViews(app.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.widget_row_text, session.title());
        row.setTextViewText(R.id.widget_row_detail,
                WidgetSnapshot.date(session.start(), "MM/dd HH:mm") + " · " + session.place());
        return row;
    }
}
