package io.github.sweetcornna.superjlu;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;

final class StoreEvents {
    static final String NAME = "name";
    static final String SOURCE = "source";

    private static String action(Context context) { return context.getPackageName() + ".STORE_EVENT"; }
    private static String permission(Context context) { return context.getPackageName() + ".STORE_EVENTS"; }

    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    static void register(Context context, BroadcastReceiver receiver) {
        var filter = new IntentFilter(action(context));
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(receiver, filter, permission(context), null, Context.RECEIVER_NOT_EXPORTED);
        } else {
            context.registerReceiver(receiver, filter, permission(context), null);
        }
    }

    static void send(Context context, String name, String source) {
        var event = new Intent(action(context)).setPackage(context.getPackageName())
                .putExtra(NAME, name).putExtra(SOURCE, source);
        context.sendBroadcast(event, permission(context));
    }
}
