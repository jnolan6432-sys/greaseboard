package app.greaseboard.speed;

/** The words in the notification. */
final class Readout {
    static final String DASH = "\u2013";
    final String title, detail, speed;

    /** mph < 0 means no current GPS speed. */
    Readout(int mph, Roads.Match m) {
        speed = mph < 0 ? DASH : String.valueOf(mph);
        int limit = m == null ? 0 : m.truck > 0 ? m.truck : m.limit;
        title = speed + " mph  \u00b7  Limit " + (limit > 0 ? String.valueOf(limit) : DASH);
        StringBuilder d = new StringBuilder();
        if (mph < 0) d.append("Waiting for GPS");
        else if (m != null) {
            d.append(m.road);
            if (limit == 0) add(d, "no limit listed");
            else if (m.truck > 0 && m.truck != m.limit) add(d, "truck limit, cars " + m.limit);
        } else d.append("No saved road here");
        detail = d.toString();
    }

    private static void add(StringBuilder d, String s) { if (d.length() > 0) d.append("  \u00b7  "); d.append(s); }
}
