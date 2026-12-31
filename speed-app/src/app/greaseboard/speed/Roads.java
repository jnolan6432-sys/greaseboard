package app.greaseboard.speed;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/** Road lines and posted limits saved on the phone, and the match from a GPS fix to the road it is on. */
final class Roads {
    /** limit/truck are mph; 0 = not listed. truck is only set where trucks get a different number. */
    static final class Match {
        final String road; final int limit, truck;
        Match(String road, int limit, int truck) { this.road = road; this.limit = limit; this.truck = truck; }
    }

    private static final double CELL = 500;          // grid cell, in 1e-5 degrees (about 0.4 x 0.55 km)
    private final String[] names;
    private final int[] pieceName;
    private final byte[] limits;                     // 4 per piece: forward car, truck; backward car, truck
    private final int[] xs, ys;                      // 1e-5 degrees
    private final int[] edgePt, edgePiece;           // edge i runs from point edgePt[i] to the next one
    private final long[] grid;                       // sorted (cell << 32 | edge)
    private int lastName = -1;

    private byte[] b; private int at;
    private int vi() { int r = 0, s = 0, c; do { c = b[at++]; r |= (c & 127) << s; s += 7; } while (c < 0); return r; }
    private int zz() { int n = vi(); return (n >>> 1) ^ -(n & 1); }

    Roads(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream(1 << 20);
        byte[] buf = new byte[65536]; int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        in.close();
        b = o.toByteArray();
        if (b[0] != 'G' || b[1] != 'B' || b[2] != 'S' || b[3] != '1') throw new IOException("bad limits file");
        at = 4;
        names = new String[vi()];
        for (int i = 0; i < names.length; i++) { int l = vi(); names[i] = new String(b, at, l, "UTF-8"); at += l; }
        int pieces = vi();
        pieceName = new int[pieces]; limits = new byte[pieces * 4];
        int[] x = new int[1 << 16], y = new int[1 << 16], ep = new int[1 << 16], eq = new int[1 << 16];
        int pts = 0, edges = 0, lx = 0, ly = 0;
        for (int p = 0; p < pieces; p++) {
            pieceName[p] = vi();
            System.arraycopy(b, at, limits, p * 4, 4); at += 4;
            for (int c = vi(), i = 0; i < c; i++) {
                if (pts == x.length) { x = Arrays.copyOf(x, pts * 2); y = Arrays.copyOf(y, pts * 2); }
                if (i + 1 < c) {
                    if (edges == ep.length) { ep = Arrays.copyOf(ep, edges * 2); eq = Arrays.copyOf(eq, edges * 2); }
                    ep[edges] = pts; eq[edges++] = p;
                }
                x[pts] = lx += zz(); y[pts++] = ly += zz();
            }
        }
        b = null;
        xs = x; ys = y; edgePt = ep; edgePiece = eq;
        long[] g = new long[edges * 2]; int k = 0;
        for (int e = 0; e < edges; e++) {
            int i = ep[e];
            int x0 = cell(Math.min(x[i], x[i + 1])), x1 = cell(Math.max(x[i], x[i + 1]));
            int y0 = cell(Math.min(y[i], y[i + 1])), y1 = cell(Math.max(y[i], y[i + 1]));
            for (int cx = x0; cx <= x1; cx++) for (int cy = y0; cy <= y1; cy++) {
                if (k == g.length) g = Arrays.copyOf(g, k * 2);
                g[k++] = key(cx, cy) | e;
            }
        }
        grid = Arrays.copyOf(g, k);
        Arrays.sort(grid);
    }

    private static int cell(double v) { return (int) Math.floor(v / CELL); }
    private static long key(int cx, int cy) { return ((long) ((cx + 40000) * 80000 + cy + 40000)) << 32; }

    /** bearing < 0 means unknown (stopped or crawling). Returns null when no saved road is close enough. */
    Match match(double lat, double lon, double bearing, double accuracy) {
        double mx = Math.cos(Math.toRadians(lat)) * 1.1132, my = 1.1095;   // metres per 1e-5 degree
        double px = lon * 1e5, py = lat * 1e5, reach = 30 + Math.min(20, Math.max(0, accuracy));
        double best = 1e9; int edge = -1; boolean back = false;
        int rx = (int) Math.ceil(reach / mx), ry = (int) Math.ceil(reach / my);
        for (int cx = cell(px - rx); cx <= cell(px + rx); cx++) for (int cy = cell(py - ry); cy <= cell(py + ry); cy++) {
            long lo = key(cx, cy);
            int i = Arrays.binarySearch(grid, lo);
            for (i = i < 0 ? -i - 1 : i; i < grid.length && (grid[i] >> 32) == (lo >> 32); i++) {
                int e = (int) grid[i], a = edgePt[e];
                double ax = (xs[a] - px) * mx, ay = (ys[a] - py) * my;
                double dx = (xs[a + 1] - xs[a]) * mx, dy = (ys[a + 1] - ys[a]) * my, l = dx * dx + dy * dy;
                double u = l == 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l));
                double d = Math.hypot(ax + u * dx, ay + u * dy);
                if (d > reach) continue;
                double score = d; boolean rev = false;
                if (bearing >= 0) {
                    double off = Math.abs(bearing - Math.toDegrees(Math.atan2(dx, dy))) % 360;
                    if (off > 180) off = 360 - off;
                    rev = off > 90;
                    if (rev) off = 180 - off;
                    if (off > 40) continue;          // a cross street or overpass, not the road being driven
                    score += off * 0.4;
                }
                if (pieceName[edgePiece[e]] == lastName) score -= 10;   // don't hop to a parallel road on GPS wobble
                if (score < best) { best = score; edge = e; back = rev; }
            }
        }
        if (edge < 0) return null;
        int p = edgePiece[edge], o = p * 4 + (back ? 2 : 0);
        lastName = pieceName[p];
        return new Match(names[lastName], limits[o], limits[o + 1]);
    }
}
