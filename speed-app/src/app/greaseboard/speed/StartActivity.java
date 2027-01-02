package app.greaseboard.speed;

import android.app.Activity;
import android.content.Intent;

/** Invisible: starts the readout, then closes and leaves you in the app you were using. */
public class StartActivity extends Activity {
    @Override protected void onResume() {
        super.onResume();
        if (SpeedService.allowed(this)) SpeedService.start(this);
        else startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }
}
