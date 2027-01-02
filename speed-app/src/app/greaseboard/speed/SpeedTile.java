package app.greaseboard.speed;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/** The on/off switch in the pull-down menu. */
public class SpeedTile extends TileService {
    @Override public void onStartListening() { draw(SpeedService.running); }

    private void draw(boolean on) {
        Tile t = getQsTile();
        if (t == null) return;
        t.setState(on ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        t.updateTile();
    }

    @Override public void onClick() {
        if (SpeedService.running) { SpeedService.stop(this); draw(false); return; }
        // Android only lets an app start GPS while one of its screens is up, so this opens an invisible one.
        Intent i = new Intent(this, StartActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 3, i, PendingIntent.FLAG_IMMUTABLE));
        else startActivityAndCollapse(i);
    }
}
