import { flatMap } from '../compat.ts';
import type { Session } from '../api.ts';
import type { NotificationSpec } from '../host.ts';
import { hashText } from '../timetable/index.ts';
import { localISO } from '../timetable/time.ts';

export function classNotifications(sessions: Session[], minutes: number | null, now: Date): NotificationSpec[] {
  if (minutes === null) return [];
  return flatMap(sessions, session => {
    if (!session.start || session.adjusted?.kind === 'cancelled') return [];
    const at = new Date(Date.parse(session.start + '+08:00') - minutes * 60_000);
    const end = session.end ? Date.parse(session.end + '+08:00') : NaN;
    return (Number.isFinite(end) ? end > now.getTime() : at > now) ? [{
      id: 'class-' + hashText(JSON.stringify([session.slotId, session.start])), at: localISO(at),
      ...(Number.isFinite(end) ? { expiresAt: localISO(new Date(end)) } : {}),
      title: session.name, body: [session.start.slice(11, 16), session.place].filter(Boolean).join(' · '),
      threadId: 'class-reminders', deepLink: 'superjlu://tab/schedule',
    }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at));
}
