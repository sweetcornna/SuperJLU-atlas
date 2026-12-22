package io.github.sweetcornna.superjlu.ui;

import android.content.Context;
import android.os.Build;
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
            int text = R.color.widget_text, detail = R.color.sj_ink2;
            if (next != null) {
                heading = next.title();
                boolean ongoing = next.start() <= now;
                long edge = ongoing ? next.end() : next.start();
                String day = WidgetSnapshot.sameDay(now, edge) ? "" : weekday(edge) + " ";
                empty = ongoing ? next.place() : day + WidgetSnapshot.date(edge, "HH:mm") + " " + next.place();
                view.setTextViewText(R.id.widget_label, app.getString(ongoing ? R.string.widget_now : R.string.widget_next_label));
                view.setViewVisibility(R.id.widget_top, View.VISIBLE);
                view.setViewVisibility(R.id.widget_countdown, View.VISIBLE);
                view.setContentDescription(R.id.widget_countdown, ongoing ? "距下课" : "距开课");
                view.setChronometer(R.id.widget_countdown, SystemClock.elapsedRealtime() + edge - now, null, true);
                view.setChronometerCountDown(R.id.widget_countdown, true);
                view.setImageViewResource(R.id.widget_card, R.drawable.widget_card);
                color(app, view, R.id.widget_card, "setColorFilter", course(app, R.array.course_bg, next));
                text = detail = course(app, R.array.course_ink, next);
            } else {
                if (data.needsWeekUpdate(now)) empty = WidgetSnapshot.UPDATE_PROMPT;
                view.setViewVisibility(R.id.widget_top, View.GONE);
                view.setViewVisibility(R.id.widget_countdown, View.GONE);
                view.setChronometer(R.id.widget_countdown, 0, null, false);
                view.setImageViewResource(R.id.widget_card, 0);
            }
            color(app, view, R.id.widget_heading, "setTextColor", text);
            color(app, view, R.id.widget_label, "setTextColor", detail);
            color(app, view, R.id.widget_countdown, "setTextColor", detail);
            color(app, view, R.id.widget_empty, "setTextColor", detail);
        } else if (kind == TODAY) {
            view.setTextViewText(R.id.widget_date, WidgetSnapshot.date(now, "M/d") + " " + weekday(now));
            if (data.needsUpdate(now)) empty = WidgetSnapshot.UPDATE_PROMPT;
        } else {
            view.setTextViewText(R.id.widget_date, WidgetSnapshot.date(now, "M/d") + "–"
                    + WidgetSnapshot.date(data.nextWeek(now) - 1, "M/d"));
            if (data.needsWeekUpdate(now)) empty = WidgetSnapshot.UPDATE_PROMPT;
        }
        view.setTextViewText(R.id.widget_heading, heading);
        view.setTextViewText(R.id.widget_empty, empty);
        return view;
    }

    public static RemoteViews row(Context app, int kind, WidgetSnapshot.Session session, long now) {
        var row = new RemoteViews(app.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.widget_row_text, session.title());
        row.setTextViewText(R.id.widget_row_detail, (kind == WEEK ? weekday(session.start()) + " " : "")
                + WidgetSnapshot.date(session.start(), "HH:mm")
                + (session.place().isEmpty() ? "" : " · " + session.place()));
        // A finished class keeps its line but gives up its colour, so the next one stands out.
        boolean over = session.end() <= now;
        row.setViewVisibility(R.id.widget_row_block, over ? View.INVISIBLE : View.VISIBLE);
        if (!over) color(app, row, R.id.widget_row_block, "setColorFilter", course(app, R.array.course_bg, session));
        int ink = over ? R.color.sj_ink3 : course(app, R.array.course_ink, session);
        color(app, row, R.id.widget_row_text, "setTextColor", ink);
        color(app, row, R.id.widget_row_detail, "setTextColor", ink);
        return row;
    }

    /** Shown while the launcher reloads the list, instead of its own "Loading…" text. */
    public static RemoteViews blankRow(Context app) {
        var row = new RemoteViews(app.getPackageName(), R.layout.widget_row);
        row.setViewVisibility(R.id.widget_row_block, View.INVISIBLE);
        return row;
    }

    private static String weekday(long instant) {
        return "周" + "一二三四五六日".charAt(Integer.parseInt(WidgetSnapshot.date(instant, "u")) - 1);
    }

    /** Android 12+ resolves the colour in the launcher, so it follows dark mode without a refresh. */
    private static void color(Context app, RemoteViews view, int id, String method, int color) {
        if (Build.VERSION.SDK_INT >= 31) view.setColor(id, method, color);
        else view.setInt(id, method, app.getColor(color));
    }

    /** Palette keys are c0–c11. Without one, hash the title like the page does, so a course has one colour everywhere. */
    private static int course(Context app, int palette, WidgetSnapshot.Session session) {
        var colors = app.getResources().obtainTypedArray(palette);
        try {
            int index = colors.length();
            if (session.color().matches("c\\d{1,2}")) index = Integer.parseInt(session.color().substring(1));
            if (index >= colors.length()) {
                int hash = 0x811c9dc5;
                for (char c : session.title().toCharArray()) hash = (hash ^ c) * 16777619;
                index = Integer.remainderUnsigned(hash, colors.length());
            }
            return colors.getResourceId(index, R.color.widget_text);
        } finally {
            colors.recycle();
        }
    }
}
