package app.greaseboard.speed;

import static org.junit.Assert.*;
import android.Manifest;
import android.app.*;
import android.content.Intent;
import android.location.Location;
import android.location.LocationManager;
import android.os.SystemClock;
import java.io.*;
import java.util.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.android.controller.*;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLooper;

/** The real service, tile and screen on Robolectric's Android 16. */
@RunWith(RobolectricTestRunner.class) @Config(sdk = 36)
public class ServiceTest {
    Application app; NotificationManager nm; ServiceController<SpeedService> c;

    @Before public void up() {
        app = RuntimeEnvironment.getApplication(); nm = app.getSystemService(NotificationManager.class);
        Shadows.shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.POST_NOTIFICATIONS);
        Shadows.shadowOf(app.getSystemService(LocationManager.class)).setProviderEnabled("gps", true);
    }
    @After public void down() { if (c != null && SpeedService.running) c.destroy(); }

    void start() throws Exception {
        c = Robolectric.buildService(SpeedService.class, new Intent()).create().startCommand(0, 1);
        java.lang.reflect.Field f = SpeedService.class.getDeclaredField("roads"); f.setAccessible(true);
        for (int i = 0; i < 100 && f.get(c.get()) == null; i++) Thread.sleep(50);
        assertNotNull("limits load from the APK", f.get(c.get()));
    }
    Notification n() { List<Notification> l = Shadows.shadowOf(nm).getAllNotifications(); assertEquals(1, l.size()); return l.get(0); }
    String title() { return String.valueOf(n().extras.getCharSequence(Notification.EXTRA_TITLE)); }
    String text() { return String.valueOf(n().extras.getCharSequence(Notification.EXTRA_TEXT)); }
    void fix(double lat, double lon, float mph, float bearing) {
        Location l = new Location("gps"); l.setLatitude(lat); l.setLongitude(lon); l.setSpeed(mph / 2.236936f); l.setBearing(bearing); l.setAccuracy(6);
        l.setTime(System.currentTimeMillis()); l.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
        Shadows.shadowOf(app.getSystemService(LocationManager.class)).simulateLocation(l); ShadowLooper.idleMainLooper();
    }

    @Test public void drivesUs97() throws Exception {
        start();
        assertEquals("\u2013 mph  \u00b7  Limit \u2013", title());
        BufferedReader r = new BufferedReader(new FileReader(System.getProperty("drive"))); String l; Set<String> seen = new LinkedHashSet<>(); int i = 0;
        while ((l = r.readLine()) != null) { if (i++ % 40 != 0) continue;
            String[] t = l.split("\t"); fix(Double.parseDouble(t[0]), Double.parseDouble(t[1]), 54, Float.parseFloat(t[2]));
            ShadowLooper.idleMainLooper(1, java.util.concurrent.TimeUnit.SECONDS); seen.add(title() + " | " + text()); }
        for (String s : seen) System.out.println(s);
        assertTrue(seen.contains("54 mph  \u00b7  Limit 60 | US-97  \u00b7  truck limit, cars 65"));
        assertTrue(seen.contains("54 mph  \u00b7  Limit 55 | US-97"));
        Notification n = n();
        assertTrue((n.flags & Notification.FLAG_ONGOING_EVENT) != 0);
        assertTrue("asks for the status bar chip", n.extras.getBoolean("android.requestPromotedOngoing"));
        assertEquals("54 mph", n.getShortCriticalText());
        ShadowLooper.idleMainLooper(7, java.util.concurrent.TimeUnit.SECONDS);
        assertEquals("a lost signal must not leave an old speed up", "\u2013 mph  \u00b7  Limit \u2013", title());
    }

    @Test public void turnOffButtonStops() throws Exception {
        start();
        Intent off = Shadows.shadowOf(n().actions[0].actionIntent).getSavedIntent();
        c.withIntent(off).startCommand(0, 2);
        assertTrue(Shadows.shadowOf(c.get()).isStoppedBySelf());
        c.destroy(); assertFalse(SpeedService.running);
    }

    @Test public void parkedTwoHoursTurnsItselfOff() throws Exception {
        start();
        ShadowLooper.idleMainLooper(119, java.util.concurrent.TimeUnit.MINUTES);
        assertFalse(Shadows.shadowOf(c.get()).isStoppedBySelf());
        ShadowLooper.idleMainLooper(2, java.util.concurrent.TimeUnit.MINUTES);
        assertTrue(Shadows.shadowOf(c.get()).isStoppedBySelf());
    }

    @Test public void tileStartsThroughInvisibleScreen() {
        Robolectric.buildActivity(StartActivity.class).setup();
        assertEquals(SpeedService.class.getName(), Shadows.shadowOf(app).getNextStartedService().getComponent().getClassName());
    }
    @Test public void withoutPermissionItAsks() {
        Shadows.shadowOf(app).denyPermissions(Manifest.permission.ACCESS_FINE_LOCATION);
        Robolectric.buildActivity(StartActivity.class).setup();
        assertNull(Shadows.shadowOf(app).getNextStartedService());
        assertEquals(MainActivity.class.getName(), Shadows.shadowOf(app).getNextStartedActivity().getComponent().getClassName());
    }
    @Test public void screenSwitch() {
        MainActivity m = Robolectric.buildActivity(MainActivity.class).setup().get();
        assertEquals("Turn on", m.toggle.getText().toString());
        m.toggle.performClick();
        assertEquals(SpeedService.class.getName(), Shadows.shadowOf(app).getNextStartedService().getComponent().getClassName());
    }
}
