package io.github.sweetcornna.superjlu;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

public final class WidgetSnapshot {
    public static final String UPDATE_PROMPT = "打开 SuperJLU 更新课表";

    public record Session(long start, long end, String title, String place, String color) {}

    private final List<Session> sessions;
    private final JSONObject strings;
    private final JSONObject theme;
    private final boolean hasSchedule;
    private final long refreshAfter;
    private final long termBoundary;

    private WidgetSnapshot(List<Session> sessions, JSONObject strings, JSONObject theme, boolean hasSchedule,
                           long refreshAfter, long termBoundary) {
        this.sessions = sessions;
        this.strings = strings;
        this.theme = theme;
        this.hasSchedule = hasSchedule;
        this.refreshAfter = refreshAfter;
        this.termBoundary = termBoundary;
    }

    static WidgetSnapshot empty() {
        return new WidgetSnapshot(Collections.emptyList(), new JSONObject(), new JSONObject(), false,
                Long.MIN_VALUE, Long.MAX_VALUE);
    }

    static WidgetSnapshot parse(JSONObject data) throws JSONException {
        if (!(data.opt("v") instanceof Number n) || n.doubleValue() != 2
                || !"Asia/Shanghai".equals(data.optString("timezone"))) {
            throw new JSONException("只支持 Asia/Shanghai 的 v2 小组件快照");
        }
        SchoolTime.parse(data.getString("generatedAt"));
        JSONArray raw = data.getJSONArray("sessions");
        long termBoundary = data.isNull("termBoundary") ? Long.MAX_VALUE
                : SchoolTime.parse(data.getString("termBoundary") + "T00:00:00");
        long coverageEnd = data.isNull("coveredThrough") ? Long.MIN_VALUE
                : SchoolTime.nextMidnight(SchoolTime.parse(data.getString("coveredThrough") + "T00:00:00"));
        var sessions = new ArrayList<Session>(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            JSONObject row = raw.getJSONObject(i);
            long start = SchoolTime.parse(row.getString("start"));
            long end = SchoolTime.parse(row.getString("end"));
            if (end <= start) throw new JSONException("课程结束时间须晚于开始时间");
            sessions.add(new Session(start, end, row.getString("title"), row.getString("place"), row.getString("color")));
        }
        sessions.sort(Comparator.comparingLong(Session::start));
        return new WidgetSnapshot(sessions, data.getJSONObject("strings"), data.getJSONObject("theme"),
                !data.isNull("termStart") || !sessions.isEmpty(), Math.min(termBoundary, coverageEnd), termBoundary);
    }

    public boolean needsUpdate(long now) { return now >= refreshAfter; }

    public boolean needsWeekUpdate(long now) { return nextWeek(now) > refreshAfter; }

    long coverageEnd() { return refreshAfter; }

    public boolean hasSchedule() { return hasSchedule; }

    public String text(String name, String defaultValue) {
        return strings.optString(name, defaultValue);
    }

    public JSONObject theme(boolean dark) {
        return theme.optJSONObject(dark ? "dark" : "light");
    }

    long classEnd(long start, String title, String body) {
        long end = 0;
        for (Session session : sessions) {
            if (session.start() > start) break;
            if (session.start() == start && session.title().equals(title)
                    && (session.place().isEmpty() || body.endsWith(" · " + session.place()))) {
                end = Math.max(end, session.end());
            }
        }
        return end;
    }

    public Session next(long now) {
        boolean knownCourses = showCoursesWithoutCoverage(now);
        if (needsWeekUpdate(now) && !knownCourses) return null;
        long end = knownCourses ? termBoundary : refreshAfter;
        for (Session session : sessions) {
            if (session.start() >= end) break;
            if (session.end() > now) return session;
        }
        return null;
    }

    public List<Session> today(long now) {
        if (needsUpdate(now) && !showCoursesWithoutCoverage(now)) return Collections.emptyList();
        long start = SchoolTime.today(now), end = Math.min(SchoolTime.nextMidnight(now), termBoundary);
        var result = new ArrayList<Session>();
        for (Session session : sessions) {
            if (session.start() >= start && session.start() < end) result.add(session);
        }
        return result;
    }

    public long nextWeek(long now) {
        return SchoolTime.nextMonday(now);
    }

    public List<Session> week(long now) {
        if (needsWeekUpdate(now) && !showCoursesWithoutCoverage(now)) return Collections.emptyList();
        long start = SchoolTime.monday(now), end = Math.min(SchoolTime.nextMonday(now), termBoundary);
        var result = new ArrayList<Session>();
        for (Session session : sessions) {
            if (session.end() > now && session.start() >= start && session.start() < end) result.add(session);
        }
        return result;
    }

    public long nextBoundary(long now) {
        long boundary = SchoolTime.nextMidnight(now);
        if (showCoursesWithoutCoverage(now)) boundary = Math.min(boundary, termBoundary);
        else if (needsUpdate(now)) return boundary;
        else boundary = Math.min(boundary, refreshAfter);
        for (Session session : sessions) {
            if (session.start() > now) boundary = Math.min(boundary, session.start());
            if (session.end() > now) boundary = Math.min(boundary, session.end());
        }
        return boundary;
    }

    private boolean showCoursesWithoutCoverage(long now) {
        return refreshAfter == Long.MIN_VALUE && now < termBoundary;
    }

    public static String date(long instant, String pattern) {
        return SchoolTime.format(instant, pattern);
    }
}
