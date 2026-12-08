package io.github.sweetcornna.superjlu;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

public final class WidgetReceiver extends BroadcastReceiver {
    static final String TICK = "io.github.sweetcornna.superjlu.WIDGET_TICK";

    @Override public void onReceive(Context context, Intent intent) {
        var app = (ShellApp) context.getApplicationContext();
        String action = intent.getAction();
        enqueue(app, goAsync(), () -> {
            if (TICK.equals(action)) {
                Widgets.refresh(app);
            } else {
                Widgets.scheduleMidnight(app);
                Widgets.restore(app);
            }
            Log.i("SuperJLUWidget", "refresh " + action);
        });
    }

    interface Work { void run() throws Exception; }

    static void enqueue(ShellApp app, PendingResult pending, Work work) {
        app.state.execute(() -> {
            try {
                work.run();
            } catch (Exception error) {
                Log.e("SuperJLUWidget", "Background update failed", error);
            } finally {
                pending.finish();
            }
        });
    }
}
