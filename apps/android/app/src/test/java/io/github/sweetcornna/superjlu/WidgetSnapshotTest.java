package io.github.sweetcornna.superjlu;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class WidgetSnapshotTest {
    private static JSONObject snapshot() throws Exception {
        return new JSONObject("""
            {"v":2,"generatedAt":"2026-12-05T12:00:00+08:00","timezone":"Asia/Shanghai",
             "termStart":"2026-08-31","coveredThrough":"2026-12-13",
             "theme":{"light":{},"dark":{}},"strings":{},"exams":[],
             "sessions":[
               {"title":"周日晚课","place":"A","start":"2026-12-06T23:30","end":"2026-12-07T00:15",
                "periods":[11,12],"color":"#a05030","week":14},
               {"title":"周一早课","place":"B","start":"2026-12-07T08:00","end":"2026-12-07T09:30",
                "periods":[1,2],"color":"#a05030","week":15}
             ]}
            """);
    }

    @Test public void rejectsUnknownVersionBeforeReplacingLastGoodData() throws Exception {
        for (Object invalid : new Object[]{1, 3, 2.5, "2", JSONObject.NULL}) {
            JSONObject data = snapshot().put("v", invalid);
            assertThrows(org.json.JSONException.class, () -> WidgetSnapshot.parse(data));
        }
    }

    @Test public void fullDaySurvivesMissedCourseTransitionsAndWeekRollsOnMonday() throws Exception {
        WidgetSnapshot data = WidgetSnapshot.parse(snapshot());
        long sunday = SchoolTime.parse("2026-12-06T23:50");
        long monday = SchoolTime.parse("2026-12-07T00:00");
        long end = SchoolTime.parse("2026-12-07T00:15");
        assertEquals("周日晚课", data.next(sunday).title());
        assertEquals("周日晚课", data.next(monday).title());
        assertEquals("周一早课", data.next(end).title());
        assertEquals(monday, data.nextBoundary(sunday));
        assertEquals(end, data.nextBoundary(monday));
        assertEquals("周日晚课", data.today(sunday).get(0).title());
        assertEquals("周一早课", data.today(monday).get(0).title());
        assertEquals(1, data.week(sunday).size());
        assertEquals(1, data.week(monday).size());
        assertTrue(data.week(SchoolTime.parse("2026-12-07T10:00")).isEmpty());
        assertEquals(1, data.today(SchoolTime.parse("2026-12-07T10:00")).size());
    }

    @Test public void unknownCoverageKeepsKnownCoursesWhileRequestingAnUpdate() throws Exception {
        var missing = snapshot();
        missing.remove("coveredThrough");
        long now = SchoolTime.parse("2026-12-07T07:00");
        for (var input : new JSONObject[]{missing, snapshot().put("coveredThrough", JSONObject.NULL)}) {
            WidgetSnapshot data = WidgetSnapshot.parse(input);
            assertTrue(data.needsUpdate(now));
            assertTrue(data.needsWeekUpdate(now));
            assertEquals("周一早课", data.next(now).title());
            assertEquals("周一早课", data.today(now).get(0).title());
            assertEquals("周一早课", data.week(now).get(0).title());
            assertEquals(SchoolTime.parse("2026-12-07T08:00"), data.nextBoundary(now));
        }
    }

    @Test public void syncedCoursesRemainVisibleAcrossAGapInCoverage() throws Exception {
        var input = snapshot().put("coveredThrough", "2026-12-06").put("termBoundary", "2027-01-18");
        input.getJSONArray("sessions").getJSONObject(1).put("title", "新学期第一节")
                .put("start", "2026-12-21T08:00").put("end", "2026-12-21T09:30");
        WidgetSnapshot data = WidgetSnapshot.parse(input);
        long beforeGap = SchoolTime.parse("2026-12-06T23:55");
        long holiday = SchoolTime.parse("2026-12-13T07:00");
        long newTerm = SchoolTime.parse("2026-12-21T07:00");
        assertEquals("周日晚课", data.next(beforeGap).title());
        assertEquals("新学期第一节", data.next(holiday).title());
        assertTrue(data.today(holiday).isEmpty());
        assertTrue(data.week(holiday).isEmpty());
        assertTrue(data.needsUpdate(newTerm));
        assertTrue(data.needsWeekUpdate(newTerm));
        assertEquals("新学期第一节", data.today(newTerm).get(0).title());
        assertEquals("新学期第一节", data.next(newTerm).title());
        assertEquals("新学期第一节", data.week(newTerm).get(0).title());
        assertEquals(SchoolTime.parse("2026-12-21T08:00"), data.nextBoundary(newTerm));
    }

    @Test public void localAndOffsetTimesAgreeAcrossManyCalendarBoundaries() {
        for (int year = 1999; year <= 2040; year++) {
            for (int month = 1; month <= 12; month++) {
                String date = String.format(java.util.Locale.ROOT, "%04d-%02d-01", year, month);
                long at = SchoolTime.parse(date + "T00:01:02.123456");
                assertEquals(at, SchoolTime.parse(date + "T00:01:02.123+08:00"));
                assertEquals(date, SchoolTime.format(at, "yyyy-MM-dd"));
                assertEquals(86_340_000L - 2_123L, SchoolTime.nextMidnight(at) - at);
            }
        }
        assertThrows(IllegalArgumentException.class, () -> SchoolTime.parse("2026-02-29T12:00"));
    }

    @Test public void coveredThroughIsInclusiveInShanghai() throws Exception {
        WidgetSnapshot data = WidgetSnapshot.parse(snapshot()
                .put("termBoundary", "2027-01-18").put("coveredThrough", "2026-12-07"));
        long last = SchoolTime.parse("2026-12-07T15:59:59Z");
        long stale = SchoolTime.parse("2026-12-07T16:00:00Z");
        assertFalse(data.needsUpdate(last));
        assertEquals(stale, data.nextBoundary(last));
        assertTrue(data.needsUpdate(stale));
        assertNull(data.next(stale));
        assertTrue(data.today(stale).isEmpty());
        assertTrue(data.week(stale).isEmpty());
    }
}
