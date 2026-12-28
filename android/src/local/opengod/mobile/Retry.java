package local.opengod.mobile;
import android.app.job.*;
public final class Retry extends JobService {
    public boolean onStartJob(JobParameters p){
        Bridge.worker.execute(()->jobFinished(p,!Bridge.flush(getApplicationContext())));
        return true;
    }
    public boolean onStopJob(JobParameters p){return true;}
}
