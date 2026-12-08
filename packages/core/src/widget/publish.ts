import { settleAll } from '../compat.ts';
import type { AppState, Calendar } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { classNotifications } from '../notify/index.ts';
import { normalizeSaved } from '../state.ts';
import type { createStateWriter, SavedState } from '../state.ts';
import { applyAdjustments, mergePeriods, termSessions } from '../timetable/index.ts';
import { applyOverlay, termOverlay } from '../timetable/overlay.ts';
import { addDays, localISO } from '../timetable/time.ts';
import { widgetSnapshot } from './index.ts';
import type { WidgetStyle } from './index.ts';

export function createPublisher(host: HostBridge, context: {
  writer: Pick<ReturnType<typeof createStateWriter>, 'load' | 'archiveAt' | 'sameRead'>;
  info(): Promise<Awaited<ReturnType<HostBridge['info']>>>;
  now(): Date;
  demo(): SavedState | undefined;
  calendar(record: SavedState): Calendar | null;
  exams(record: SavedState): AppState['exams'];
  coverage(coveredThrough: string | null | undefined): void;
  style?: WidgetStyle;
}) {
  const { writer, info, calendar } = context;
  let effects: Promise<void> = Promise.resolve();
  let lastPublishedHead: Awaited<ReturnType<typeof writer.load>> | undefined;
  let lastWidget: string | undefined;
  let lastReminders: { key: string; coveredThrough?: string | null; remaining?: number } | undefined;
  function publish(refreshRealReminders = false, resumed = false) {
    const task = effects.catch(() => {}).then(async () => {
      const capabilities = (await info()).capabilities;
      const widgets = capabilities.includes('widgets'), reminders = capabilities.includes('schedule-notifications');
      if (!widgets && !reminders) return;
      let head = await writer.load();
      for (;;) {
        if (lastPublishedHead && !writer.sameRead(lastPublishedHead, head)) {
          lastWidget = undefined;
          lastReminders = undefined;
        }
        const instant = context.now();
        const real = normalizeSaved(writer.archiveAt(head).active, instant.toISOString());
        const mode = context.demo(), record = mode ?? real;
        const dates = calendar(record);
        const confirmedWeeks = mode || record.termSyncedAt?.schedule ? dates?.weeks : undefined;
        const sessions = effectSessions(record, dates);
        const snapshot = widgets ? widgetSnapshot(instant, dates, sessions, context.exams(record), confirmedWeeks,
          holidayEnd(record, localISO(instant).slice(0, 10)), context.style) : undefined;
        const list = reminders && (!mode || refreshRealReminders) ?
          classNotifications(mode ? effectSessions(real, calendar(real)) : sessions, real.prefs.classReminderMinutes, instant) : undefined;
        const beforePublish = await writer.load();
        if (!writer.sameRead(head, beforePublish) || mode !== context.demo()) {
          head = beforePublish;
          continue;
        }
        const published = await settleAll([
          snapshot && (async () => {
            const { generatedAt, ...content } = snapshot;
            const key = JSON.stringify([generatedAt.slice(0, 10), content]);
            if (key === lastWidget) return;
            await host.widget.publish(snapshot);
            lastWidget = key;
          })(),
          list && (async () => {
            const key = JSON.stringify(list);
            if (key !== lastReminders?.key || resumed && lastReminders.remaining) {
              const coverage = await host.notify.schedule(list);
              lastReminders = { key, coveredThrough: coverage ? coverage.coveredThrough?.slice(0, 10) ?? null : undefined,
                remaining: coverage?.remaining };
            }
          })(),
        ]);
        const failed = published.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        lastPublishedHead = head;
        const latest = await writer.load();
        if (writer.sameRead(head, latest) && mode === context.demo()) {
          if (!mode) context.coverage(lastReminders?.coveredThrough);
          return;
        }
        head = latest;
        lastWidget = undefined;
        lastReminders = undefined;
        resumed = false;
      }
    });
    effects = task;
    return task;
  }
  function effectSessions(record: SavedState, dates: Calendar | null) {
    const items = record.adjustments.term === record.term && record.prefs.applyAdjustments ? record.adjustments.items : [];
    const { slots } = applyAdjustments(record.schoolSlots, items);
    const merged = applyOverlay(slots, termOverlay(record.overlay, record.term)).slots;
    if (dates) dates.weeks = merged.reduce((weeks, slot) => Math.max(weeks, ...slot.weeks), dates.weeks);
    return termSessions(merged, dates, mergePeriods(record.periods, merged));
  }
  return publish;
}

function holidayEnd(record: SavedState, today: string): string | null {
  let previous: Calendar | undefined, next: Calendar | undefined;
  const calendars = Object.values(record.history ?? {}).map(term => term.calendar);
  calendars.push(record.schoolCalendar ?? undefined);
  for (const term of calendars) {
    if (term?.source !== 'school' || !term.termStart) continue;
    if (term.termStart <= today) {
      if (!previous || term.termStart >= previous.termStart!) previous = term;
    } else if (!next || term.termStart <= next.termStart!) next = term;
  }
  if (!previous || previous.weeks <= 0 || !next || today < addDays(previous.termStart!, previous.weeks * 7)) return null;
  const [startYear, endYear, semester] = previous.termId.split('-');
  const sameYear = (semester === '1' || semester === '2') &&
    next.termId === `${startYear}-${endYear}-${Number(semester) + 1}`;
  const followingYear = (semester === '2' || semester === '3') &&
    next.termId === `${endYear}-${Number(endYear) + 1}-1`;
  return sameYear || followingYear ? addDays(next.termStart!, -1) : null;
}
