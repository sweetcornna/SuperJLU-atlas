package io.github.sweetcornna.superjlu;

import android.app.AlarmManager;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import java.util.Locale;

final class BackgroundSettings {
    record Guide(int hint, String component) { }

    static Guide guide(String brand) {
        return switch (brand) {
            case "xiaomi", "redmi", "poco", "blackshark" -> new Guide(R.string.background_miui,
                    "com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity");
            case "huawei" -> new Guide(R.string.background_huawei,
                    "com.huawei.systemmanager/com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity");
            case "honor" -> new Guide(R.string.background_huawei,
                    "com.hihonor.systemmanager/com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity");
            case "oppo", "realme", "oneplus" -> new Guide(R.string.background_oppo,
                    "com.oplus.safecenter/com.oplus.safecenter.permission.startup.StartupAppListActivity");
            case "vivo", "iqoo" -> new Guide(R.string.background_vivo,
                    "com.vivo.permissionmanager/com.vivo.permissionmanager.activity.BgStartUpManagerActivity");
            case "samsung" -> new Guide(R.string.background_samsung,
                    "com.samsung.android.lool/com.samsung.android.sm.battery.ui.BatteryActivity");
            case "meizu" -> new Guide(R.string.background_meizu,
                    "com.meizu.safe/com.meizu.safe.permission.SmartBGActivity");
            default -> new Guide(R.string.background_android, null);
        };
    }

    static void show(MainActivity activity) {
        Guide guide = guide(Build.BRAND.toLowerCase(Locale.ROOT));
        if (guide.component() == null) guide = guide(Build.MANUFACTURER.toLowerCase(Locale.ROOT));
        Guide selected = guide;
        var dialog = new AlertDialog.Builder(activity).setTitle(R.string.background_title)
                .setMessage(guide.hint())
                .setPositiveButton(R.string.background_open, (d, which) -> openBackground(activity, selected))
                .setNegativeButton(android.R.string.cancel, null);
        if (Build.VERSION.SDK_INT >= 31 && !activity.getSystemService(AlarmManager.class).canScheduleExactAlarms()) {
            dialog.setMessage(activity.getString(guide.hint()) + "\n\n" + activity.getString(R.string.background_exact_hint))
                    .setNeutralButton(R.string.background_exact, (d, which) -> activity.startActivity(
                            new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, packageUri(activity))));
        }
        dialog.show();
    }

    private static void openBackground(MainActivity activity, Guide guide) {
        if (guide.component() != null) {
            try {
                activity.startActivity(new Intent().setComponent(android.content.ComponentName.unflattenFromString(guide.component())));
                return;
            } catch (ActivityNotFoundException | SecurityException changedOnThisRom) {
                // Vendors can move or restrict the settings activity between releases.
            }
        }
        activity.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri(activity)));
    }

    private static Uri packageUri(MainActivity activity) {
        return Uri.fromParts("package", activity.getPackageName(), null);
    }
}
