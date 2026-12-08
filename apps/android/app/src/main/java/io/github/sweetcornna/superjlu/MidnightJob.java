package io.github.sweetcornna.superjlu;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.util.Log;

public final class MidnightJob extends JobService {
    private JobParameters current;

    @Override public boolean onStartJob(JobParameters params) {
        current = params;
        var app = (ShellApp) getApplication();
        app.state.execute(() -> {
            app.pruneQuarantines();
            try {
                Widgets.restore(app);
                Log.i("SuperJLUWidget", "refresh midnight job");
            } catch (Exception error) {
                Log.e("SuperJLUWidget", "Midnight update failed", error);
            } finally {
                new android.os.Handler(getMainLooper()).post(() -> {
                    if (current != params) return;
                    current = null;
                    jobFinished(params, false);
                    Widgets.scheduleMidnight(app);
                });
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        current = null;
        return true;
    }
}
