package io.github.sweetcornna.superjlu;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        var app = (ShellApp) context.getApplicationContext();
        WidgetReceiver.enqueue(app, goAsync(), () -> Reminders.deliver(app));
    }
}
