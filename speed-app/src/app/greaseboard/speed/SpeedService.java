package app.greaseboard.speed;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.Icon;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.service.quicksettings.TileService;
import android.util.Log;

/** Runs while the switch is on: reads GPS once a second and keeps one notification up to date. */
public class SpeedService extends Service implements LocationListener {
    static final String STOP = "stop", CHANNEL = "speed";
    static final int ID = 1;
    static final long STALE_MS = 5000, PARKED_OFF_MS = 2 * 60 * 60 * 1000L;
    static volatile boolean running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private LocationManager gps;
    private volatile Roads roads;
    private long lastFix, lastMoved;
    private String shown = "";

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            long now = SystemClock.elapsedRealtime();
            if (now - lastMoved > PARKED_OFF_MS) { stopSelf(); return; }   // left on after work
            if (now - lastFix > STALE_MS) show(new Readout(-1, null));     // never leave an old speed up
            main.postDelayed(this, 1000);
        }
    };

    static boolean allowed(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }
    static void start(Context c) { c.startForegroundService(new Intent(c, SpeedService.class)); }
    static void stop(Context c) { c.stopService(new Intent(c, SpeedService.class)); }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i != null && STOP.equals(i.getAction())) { stopSelf(); return START_NOT_STICKY; }
        if (running) return START_NOT_STICKY;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Speed and limit", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setSound(null, null); ch.enableVibration(false); ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm().createNotificationChannel(ch);
        try {
            Notification n = build(new Readout(-1, null));
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ID, n);
            gps = (LocationManager) getSystemService(LOCATION_SERVICE);
            gps.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
        } catch (RuntimeException e) {               // permission taken away, or Android refused the start
            Log.w("GreaseboardSpeed", "could not start", e);
            stopSelf(); return START_NOT_STICKY;
        }
        running = true;
        lastMoved = SystemClock.elapsedRealtime();
        refreshTile();
        new Thread(new Runnable() {
            @Override public void run() {
                try { roads = new Roads(getAssets().open("limits.bin")); }
                catch (Exception e) { Log.e("GreaseboardSpeed", "limits not loaded", e); }
            }
        }).start();
        main.postDelayed(tick, 1000);
        return START_NOT_STICKY;
    }

    @Override public void onLocationChanged(Location l) {
        lastFix = SystemClock.elapsedRealtime();
        double mps = l.hasSpeed() ? l.getSpeed() : -1;
        if (mps > 1.5) lastMoved = lastFix;
        int mph = mps < 0 ? -1 : mps < 0.5 ? 0 : (int) Math.round(mps * 2.236936);
        double bearing = l.hasBearing() && mps > 3 ? l.getBearing() : -1;
        Roads r = roads;
        show(new Readout(mph, r == null ? null : r.match(l.getLatitude(), l.getLongitude(), bearing, l.hasAccuracy() ? l.getAccuracy() : 20)));
    }
    @Override public void onProviderDisabled(String p) { show(new Readout(-1, null)); }
    @Override public void onProviderEnabled(String p) { }
    @Override public void onStatusChanged(String p, int s, Bundle b) { }

    private void show(Readout r) {
        String s = r.title + r.detail;
        if (!running || s.equals(shown)) return;
        shown = s;
        nm().notify(ID, build(r));
    }

    Notification build(Readout r) {
        PendingIntent off = PendingIntent.getService(this, 1, new Intent(this, SpeedService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Icon tile = Icon.createWithResource(this, R.drawable.tile);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(icon(r.speed)).setContentTitle(r.title).setContentText(r.detail)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false).setCategory(Notification.CATEGORY_NAVIGATION)
            .setVisibility(Notification.VISIBILITY_PUBLIC).setContentIntent(open)
            .setDeleteIntent(off)                    // swiping it away turns it off
            .addAction(new Notification.Action.Builder(tile, "Turn off", off).build());
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= 36) {           // Android 16: keeps it at the top, with the speed in the status bar
            Bundle x = new Bundle(); x.putBoolean("android.requestPromotedOngoing", true);
            b.addExtras(x).setShortCriticalText(r.speed + " mph");
        }
        return b.build();
    }

    /** The status bar icon is the speed itself, so it can be read without pulling down. */
    private static Icon icon(String s) {
        Bitmap bmp = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(Color.WHITE); p.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        p.setTextAlign(Paint.Align.CENTER); p.setTextSize(s.length() > 2 ? 62 : 88);
        Rect box = new Rect(); p.getTextBounds("8", 0, 1, box);
        new Canvas(bmp).drawText(s, 48, 48 - box.exactCenterY(), p);
        return Icon.createWithBitmap(bmp);
    }

    private NotificationManager nm() { return (NotificationManager) getSystemService(NOTIFICATION_SERVICE); }
    private void refreshTile() { TileService.requestListeningState(this, new ComponentName(this, SpeedTile.class)); }

    @Override public void onDestroy() {
        running = false;
        main.removeCallbacks(tick);
        if (gps != null) gps.removeUpdates(this);
        stopForeground(true);
        refreshTile();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
