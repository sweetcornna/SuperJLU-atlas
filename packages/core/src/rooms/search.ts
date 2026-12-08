import type { Room, RoomSearch, SuperJLU } from '../api.ts';
import { ParseError } from '../internal.ts';
import { addDays, validDay } from '../timetable/time.ts';

export function roomWeeks(input: string): number[] {
  const weeks = new Set<number>();
  for (const part of input.split(/[,，]/)) {
    const match = /^(\d{1,2})(?:\s*-\s*(\d{1,2}))?$/.exec(part.trim());
    const first = Number(match?.[1]), last = Number(match?.[2] ?? match?.[1]);
    if (!match || first < 1 || first > last || last > 53) throw new ParseError('rooms.query', '教学周格式应为 1–53 的单周或范围，如 1-3,5。');
    for (let week = first; week <= last; week++) weeks.add(week);
  }
  return [...weeks].sort((a, b) => a - b);
}

export function roomMatches(room: Room, q: Omit<RoomSearch, 'date' | 'weeks' | 'weekday'>, typeName?: string) {
  const inRange = (count: number | null | undefined, min?: number, max?: number) =>
    count == null || (!min || count >= min) && (!max || count <= max);
  return (!q.roomType || room.type === q.roomType || room.type === typeName) &&
    inRange(room.seats, q.minSeats, q.maxSeats) && inRange(room.examSeats, q.minExamSeats, q.maxExamSeats);
}

export async function searchRooms(rooms: SuperJLU['rooms'], termStart: string | null, q: RoomSearch) {
  const { date, weeks, weekday, sort = 'name', ...filters } = q;
  let dates: string[];
  if (weeks !== undefined) {
    if (!termStart || !validDay(termStart)) throw new ParseError('rooms.query', '缺少开学周一，请先同步或设置校历。');
    if (date || !Number.isInteger(weekday) || weekday! < 1 || weekday! > 7) throw new ParseError('rooms.query', '按周次查询须提供星期 1–7。');
    dates = roomWeeks(weeks).map(week => addDays(termStart, (week - 1) * 7 + weekday! - 1));
  } else {
    if (!date || !validDay(date) || weekday !== undefined) throw new ParseError('rooms.query', '请选择有效日期。');
    dates = [date];
  }
  const typeName = filters.roomType ? (await rooms.meta()).types.find(type => type.id === filters.roomType)?.name : undefined;
  const field = sort.replace(/^-/, '');
  const direction = sort.startsWith('-') ? -1 : 1;
  const compare = (a: Room, b: Room) => {
    if (field === 'name' || field === 'building') return direction * a[field].localeCompare(b[field], 'zh-CN');
    const key = field === 'exam_seats' ? 'examSeats' : 'seats';
    const first = a[key], last = b[key];
    if (first == null || last == null) return Number(first == null) - Number(last == null);
    return direction * (first - last);
  };
  const results = [];
  let keep: Room[] | undefined;
  for (const day of dates) {
    const items = (await rooms.query({ date: day, ...filters })).filter(room => roomMatches(room, filters, typeName)).sort(compare);
    results.push({ date: day, items });
    const ids = new Set(items.map(room => room.id));
    keep = keep?.filter(room => ids.has(room.id)) ?? items;
  }
  return { periods: q.periods, items: keep ?? [], results };
}
