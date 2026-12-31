package app.greaseboard.speed;

import android.Manifest;
import android.app.Activity;
import android.app.StatusBarManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.function.Consumer;

/** One screen: the switch, a button that adds it to the pull-down menu, and the map credit. */
public class MainActivity extends Activity {
    Button toggle; TextView note;
    private final Handler h = new Handler();
    private final Runnable draw = new Runnable() { @Override public void run() { draw(); } };

    @Override protected void onCreate(Bundle s) {
        super.onCreate(s);
        LinearLayout v = new LinearLayout(this);
        v.setOrientation(LinearLayout.VERTICAL); v.setGravity(Gravity.CENTER);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        v.setPadding(pad, pad * 2, pad, pad * 2);
        toggle = button(v, 24, new View.OnClickListener() { @Override public void onClick(View x) { flip(); } });
        if (Build.VERSION.SDK_INT >= 33) button(v, 16, new View.OnClickListener() {
            @Override public void onClick(View x) { addTile(); }
        }).setText("Add switch to pull-down menu");
        note = text(v, 16);
        text(v, 12).setText("A guide only: posted signs win. Limits are saved on the phone for Central Oregon, about Hood River to La Pine.\n"
            + "Road data \u00a9 OpenStreetMap contributors (ODbL), via Overture Maps, December 2026.");
        setContentView(v);
    }

    private Button button(ViewGroup v, int sp, View.OnClickListener l) {
        Button b = new Button(this); b.setTextSize(sp); b.setAllCaps(false); b.setOnClickListener(l);
        v.addView(b, new LinearLayout.LayoutParams(-1, -2)); return b;
    }
    private TextView text(ViewGroup v, int sp) {
        TextView t = new TextView(this); t.setTextSize(sp); t.setGravity(Gravity.CENTER);
        t.setPadding(0, 40, 0, 0); v.addView(t); return t;
    }

    void draw() {
        toggle.setText(SpeedService.running ? "Turn off" : "Turn on");
        note.setText(blocked() ? "Notifications are off for this app, so there is nothing to pull down to. Tap Turn on to fix that."
            : SpeedService.running ? "On. Pull down from the top of the screen to see your speed and the limit." : "Off.");
    }
    private boolean blocked() { return !getSystemService(android.app.NotificationManager.class).areNotificationsEnabled(); }

    void flip() {
        if (SpeedService.running) SpeedService.stop(this);
        else if (!SpeedService.allowed(this) || blocked()) {
            requestPermissions(Build.VERSION.SDK_INT >= 33
                ? new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.POST_NOTIFICATIONS }
                : new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, 1);
        } else SpeedService.start(this);
        h.postDelayed(draw, 400);
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
        if (p.length == 0) return;                   // dialog interrupted
        if (SpeedService.allowed(this) && !blocked()) { SpeedService.start(this); h.postDelayed(draw, 400); }
        else if (!shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION))
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        else note.setText("It needs precise location and notifications to work.");
    }

    private void addTile() {
        getSystemService(StatusBarManager.class).requestAddTileService(new ComponentName(this, SpeedTile.class),
            getString(R.string.tile), Icon.createWithResource(this, R.drawable.tile), getMainExecutor(),
            new Consumer<Integer>() { @Override public void accept(Integer i) { } });
    }

    @Override protected void onResume() { super.onResume(); draw(); }
    @Override protected void onPause() { h.removeCallbacks(draw); super.onPause(); }
}
