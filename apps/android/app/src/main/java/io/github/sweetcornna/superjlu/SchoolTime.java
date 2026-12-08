package io.github.sweetcornna.superjlu;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Pattern;

final class SchoolTime {
    private static final TimeZone ZONE = TimeZone.getTimeZone("Asia/Shanghai");
    private static final TimeZone UTC = TimeZone.getTimeZone("UTC");
    private static final ThreadLocal<GregorianCalendar> PARSER = new ThreadLocal<>() {
        @Override protected GregorianCalendar initialValue() {
            var calendar = new GregorianCalendar(ZONE, Locale.ROOT);
            calendar.setLenient(false);
            return calendar;
        }
    };
    private static final Pattern ISO = Pattern.compile(
            "(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?(Z|[+-]\\d{2}:\\d{2})?");

    static long parse(String iso) {
        var parts = ISO.matcher(iso);
        if (!parts.matches()) throw new IllegalArgumentException("需要 ISO 日期时间");
        String offset = parts.group(8);
        int minutes = 0;
        if (offset != null && !offset.equals("Z")) {
            int hours = Integer.parseInt(offset.substring(1, 3));
            int remainder = Integer.parseInt(offset.substring(4, 6));
            if (hours > 23 || remainder > 59) throw new IllegalArgumentException("ISO 时区偏移无效");
            minutes = (offset.charAt(0) == '-' ? -1 : 1) * (hours * 60 + remainder);
        }
        var date = PARSER.get();
        date.setTimeZone(offset == null ? ZONE : UTC);
        date.clear();
        date.set(Integer.parseInt(parts.group(1)), Integer.parseInt(parts.group(2)) - 1,
                Integer.parseInt(parts.group(3)), Integer.parseInt(parts.group(4)), Integer.parseInt(parts.group(5)),
                parts.group(6) == null ? 0 : Integer.parseInt(parts.group(6)));
        if (parts.group(7) != null) {
            date.set(Calendar.MILLISECOND, Integer.parseInt((parts.group(7) + "00").substring(0, 3)));
        }
        return date.getTimeInMillis() - minutes * 60_000L;
    }

    static String format(long instant, String pattern) {
        var format = new SimpleDateFormat(pattern, Locale.ROOT);
        format.setTimeZone(ZONE);
        return format.format(instant);
    }

    private static Calendar midnight(long now) {
        Calendar time = new GregorianCalendar(ZONE, Locale.ROOT);
        time.setTimeInMillis(now);
        time.set(Calendar.HOUR_OF_DAY, 0);
        time.set(Calendar.MINUTE, 0);
        time.set(Calendar.SECOND, 0);
        time.set(Calendar.MILLISECOND, 0);
        return time;
    }

    static long today(long now) {
        return midnight(now).getTimeInMillis();
    }

    static long nextMidnight(long now) {
        Calendar time = midnight(now);
        time.add(Calendar.DAY_OF_MONTH, 1);
        return time.getTimeInMillis();
    }

    static long monday(long now) {
        return monday(now, 0);
    }

    static long nextMonday(long now) {
        return monday(now, 7);
    }

    private static long monday(long now, int days) {
        Calendar time = midnight(now);
        time.add(Calendar.DAY_OF_MONTH, days - (time.get(Calendar.DAY_OF_WEEK) + 5) % 7);
        return time.getTimeInMillis();
    }
}
