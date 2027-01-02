package app.greaseboard.speed;
import java.io.*;
/** Drives known roads near Redmond through the real limits file. Run: see README. */
public class RoadsTest {
    static int bad;
    static void eq(String what, Object got, Object want) { boolean ok = String.valueOf(got).equals(String.valueOf(want)); if (!ok) bad++; System.out.println((ok ? "ok   " : "FAIL ") + what + ": " + got + (ok ? "" : "  wanted " + want)); }
    public static void main(String[] a) throws Exception {
        long t = System.nanoTime(); Roads r = new Roads(new FileInputStream(a[0]));
        System.out.println("loaded in " + (System.nanoTime() - t) / 1000000 + " ms");
        eq("gps lost", new Readout(-1, null).title, "\u2013 mph  \u00b7  Limit \u2013");
        eq("truck line", new Readout(58, new Roads.Match("US-97", 65, 60)).title + "|" + new Readout(58, new Roads.Match("US-97", 65, 60)).detail, "58 mph  \u00b7  Limit 60|US-97  \u00b7  truck limit, cars 65");
        eq("unlisted", new Readout(40, new Roads.Match("OR-27", 0, 0)).detail, "OR-27  \u00b7  no limit listed");
        if (a.length > 1) {                        // lat,lon,bearing,expected road,expected limit
            BufferedReader f = new BufferedReader(new FileReader(a[1])); String l; int n = 0, road = 0, lim = 0; long t0 = System.nanoTime();
            java.util.Map<String,Integer> miss = new java.util.TreeMap<>();
            while ((l = f.readLine()) != null) { String[] c = l.split("\t", -1); n++;
                Roads.Match m = r.match(Double.parseDouble(c[0]), Double.parseDouble(c[1]), Double.parseDouble(c[2]), 8);
                String got = m == null ? "none" : m.road; int gl = m == null ? 0 : m.truck > 0 ? m.truck : m.limit;
                if (got.equals(c[3])) road++; else miss.merge(c[3] + " -> " + got, 1, Integer::sum);
                if (gl == Integer.parseInt(c[4])) lim++; else miss.merge("limit " + c[4] + " -> " + gl, 1, Integer::sum); }
            System.out.println(n + " fixes, road right " + road + ", limit right " + lim + ", " + (System.nanoTime() - t0) / n / 1000 + " us each " + miss);
            if (road < n * 0.97 || lim < n * 0.97) bad++;
        }
        System.exit(bad == 0 ? 0 : 1);
    }
}
