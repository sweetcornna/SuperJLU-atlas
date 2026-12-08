import { flatMap, settleAll } from '../compat.ts';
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
      let realRemindersStarted = refreshRealReminders;
      let repeatedConflict = 0;
      for (;;) {
        if (lastPublishedHead && !writer.sameRead(lastPublishedHead, head)) {
          lastWidget = undefined;
          lastReminders = undefined;
        }
        const instant = context.now();
        const real = normalizeSaved(writer.archiveAt(head).active, instant.toISOString());
        const demo = context.demo();
        const mode = head.value === null ? demo : undefined, record = mode ?? real;
        const publication = effectsFor(record, instant, !!mode);
        const snapshot = widgets ? widgetSnapshot(instant, publication.dates, publication.sessions, publication.exams, undefined,
          context.style, publication.window) : undefined;
        const list = reminders && (!demo || realRemindersStarted) ?
          classNotifications(mode ? effectsFor(real, instant).sessions : publication.sessions, real.prefs.classReminderMinutes, instant) : undefined;
        const beforePublish = await writer.load();
        if (!writer.sameRead(head, beforePublish) || demo !== context.demo()) {
          if (!writer.sameRead(head, beforePublish)) repeatedConflict = 0;
          head = beforePublish;
          continue;
        }
        const basis: [] | [number] = head.rev === undefined ? [] : [head.rev];
        const published = await settleAll([
          snapshot && (async () => {
            const { generatedAt, ...content } = snapshot;
            const key = JSON.stringify([generatedAt.slice(0, 10), content]);
            if (key === lastWidget) return;
            await host.widget.publish(snapshot, ...basis);
            lastWidget = key;
          })(),
          list && (async () => {
            const key = JSON.stringify(list);
            if (key !== lastReminders?.key || resumed && lastReminders.remaining) {
              realRemindersStarted = true;
              const coverage = await host.notify.schedule(list, ...basis);
              lastReminders = { key, coveredThrough: coverage ? coverage.coveredThrough?.slice(0, 10) ?? null : undefined,
                remaining: coverage?.remaining };
            }
          })(),
        ]);
        const failures = flatMap(published, result => result.status === 'rejected' ? [result.reason as unknown] : []);
        const conflict = (error: unknown) => (error as { code?: string } | null)?.code === 'conflict';
        lastPublishedHead = head;
        const latest = await writer.load();
        if (writer.sameRead(head, latest) && demo === context.demo()) {
          const failed = failures.find(error => !conflict(error));
          if (failed !== undefined) throw failed;
          if (failures.length) {
            if (++repeatedConflict === 3) throw Object.assign(new Error('宿主拒绝了当前档案的发布修订'), { code: 'internal' });
            continue;
          }
          if (!demo) context.coverage(lastReminders?.coveredThrough);
          return;
        }
        head = latest;
        repeatedConflict = 0;
        lastWidget = undefined;
        lastReminders = undefined;
        resumed = false;
      }
    });
    effects = task;
    return task;
  }
  function effectsFor(record: SavedState, now: Date, demo = false) {
    const day = localISO(now).slice(0, 10);
    const current = calendar(record);
    const currentWeeks = current?.weeks;
    const sessions = effectSessions(record, current);
    const exams = [...context.exams(record)];
    const ranges: { start: string; end: string }[] = [];
    let boundary: string | null = null;
    let dates = current;
    function addRange(cal: Calendar | null, confirmedWeeks?: number) {
      if (!cal?.termStart || !cal.weeks) return;
      const start = cal.termStart, end = addDays(start, cal.weeks * 7);
      if (end > (boundary ?? '')) boundary = end;
      if (!confirmedWeeks || end <= day) return;
      ranges.push({ start, end: addDays(start, confirmedWeeks * 7) });
      if (start <= day && (!dates?.termStart || dates.termStart > day || start > dates.termStart)) dates = cal;
    }
    addRange(current, demo || record.termSyncedAt?.schedule ? currentWeeks : undefined);
    for (const [term, archived] of Object.entries(record.history ?? {})) {
      if (term === record.term) continue;
      const old = { ...record, term, schoolCalendar: archived.calendar ?? null, schoolSlots: archived.schedule?.slots ?? [],
        adjustments: archived.adjustments ?? { term: '', items: [] }, exams: archived.exams ?? [] };
      if (archived.syncedAt?.exams) exams.push(...context.exams(old).filter(exam => !!exam.end && exam.end >= day));
      if (!archived.syncedAt?.schedule) continue;
      const cal = calendar(old);
      const weeks = cal?.weeks;
      const occurrences = effectSessions(old, cal).filter(session => session.date >= day || session.end > day);
      sessions.push(...occurrences);
      if (!cal?.termStart || addDays(cal.termStart, cal.weeks * 7) <= day) continue;
      addRange(cal, weeks);
    }
    let nextDay = day;
    for (const range of ranges.sort((a, b) => a.start.localeCompare(b.start))) {
      if (range.start > nextDay) break;
      if (range.end > nextDay) nextDay = range.end;
    }
    return { dates, sessions, exams: [...new Map(exams.map(exam => [exam.id, exam])).values()],
      window: { boundary, coveredThrough: nextDay === day ? null : addDays(nextDay, -1) } };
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
