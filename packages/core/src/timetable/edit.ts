import type { OverlayOp } from '../api.ts';
import type { SavedState } from '../state.ts';
import type { TimetableSlot } from './index.ts';
import { applyOverlay, changeOverlay, termOverlay } from './overlay.ts';

export function editOverlay(record: SavedState, term: string, base: TimetableSlot[], op: OverlayOp, id: string) {
  const before = record.overlay;
  if (op.op === 'undo') {
    if (record.overlayUndo?.term !== term) throw new Error('没有可以撤销的课表修改');
    record.overlay = record.overlayUndo.before;
    record.overlayUndo = undefined;
    return record;
  }
  const current = termOverlay(before, term);
  const visible = op.op === 'ack' ? base : applyOverlay(base, current).slots;
  let list: ReturnType<typeof changeOverlay>;
  if (op.op === 'reset') {
    list = [];
    record.edited = [...new Set([...record.edited ?? [], 'overlay:' + term])];
  } else if (op.op === 'edit' && 'week' in op && typeof op.week === 'number') {
    const { week } = op;
    const slot = visible.find(item => item.id === op.id && item.weeks.includes(week));
    if (!slot) throw new Error('所选周次没有这门课');
    const hidden = changeOverlay(current, visible, { op: 'hide', id: op.id, weeks: [week] }, id);
    list = changeOverlay(hidden, visible, { op: 'add', slot: { ...slot, ...op.patch, weeks: [week] }, original: slot }, id + 'a');
  } else list = changeOverlay(current, visible, op, id);
  record.overlay = { version: 2, terms: { ...before.terms, [term]: list } };
  record.overlayUndo = { term, before };
  return record;
}
