package io.github.sweetcornna.superjlu;

import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;

public abstract class ScheduleWidget extends AppWidgetProvider {
    @Override public void onReceive(Context context, Intent intent) {
        var app = (ShellApp) context.getApplicationContext();
        WidgetReceiver.enqueue(app, goAsync(), () -> {
            Widgets.refresh(app);
            Widgets.ensureMidnight(app);
        });
    }
}
