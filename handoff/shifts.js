import { services, seats } from '../intake/service.js';
import { entry, integer, requireWhen } from './rules.js';
import { ordered } from './queue.js';

// 班次（shift）按岗位（seat）成链：一次确认交接关闭旧班并打开新班。
// 岗位 URL 不变（综合一席始终是 G1），责任边界由班次链与交接单记录。

export function freshShift(seat, no, minute, handover = null) {
  return { id: seat + '-S' + no, seat, no, opened: minute, closed: null, handover };
}

export function initialShifts() {
  return Object.fromEntries(Object.keys(seats).map(id => [id, [freshShift(id, 1, 0)]]));
}

// 兼容旧账本：补齐班次链、交接单表与交接单号计数。
export function ensureShiftState(state) {
  if (!state.shifts || typeof state.shifts !== 'object') state.shifts = initialShifts();
  for (const seat of Object.keys(seats)) {
    if (!Array.isArray(state.shifts[seat]) || state.shifts[seat].length === 0) {
      state.shifts[seat] = [freshShift(seat, 1, state.minute ?? 0)];
    }
  }
  if (!state.handovers || typeof state.handovers !== 'object') state.handovers = {};
  if (!Number.isSafeInteger(state.hnext) || state.hnext < 1) state.hnext = 1;
  return state;
}

export function currentShift(state, seat) {
  const chain = state.shifts[seat];
  return chain ? chain[chain.length - 1] : null;
}

export function shiftById(state, id) {
  if (!id) return null;
  for (const chain of Object.values(state.shifts ?? {})) {
    const row = chain.find(item => item.id === id);
    if (row) return row;
  }
  return null;
}

export function shiftNo(state, id) {
  return shiftById(state, id)?.no ?? null;
}

export function shiftLabel(state, id) {
  const row = shiftById(state, id);
  return row ? '第 ' + row.no + ' 班' : null;
}

function activeBrief(state, call) {
  const agents = call.messages.filter(row => row.actor === 'agent');
  const last = agents.at(-1);
  return {
    id: call.id,
    category: services[call.category]?.name ?? call.category,
    reason: call.reason,
    claimed: call.claimed,
    claimedShift: call.claimedShift ?? null,
    claimedShiftNo: shiftNo(state, call.claimedShift),
    messages: call.messages.length,
    agentReplies: agents.length,
    lastAgent: last ? { minute: last.minute, body: last.body, shift: last.shift ?? null } : null,
  };
}

// 班界瞬间的责任名单：正在接待的接续件 + 仍在队列的全部来件（等待一律以原入队为准）。
export function boundarySnapshot(state, seat, minute) {
  const who = entry(seats, seat, '坐席');
  const active = Object.values(state.calls)
    .find(row => row.seat === seat && row.phase === 'active') ?? null;
  const waiting = who.lanes.flatMap(lane => ordered(state, lane));
  return {
    at: minute,
    active: active ? activeBrief(state, active) : null,
    head: waiting[0]?.id ?? null,
    waiting: waiting.map(call => ({
      id: call.id,
      category: services[call.category]?.name ?? call.category,
      queued: call.queued,
      waited: minute - call.queued,
      priority: call.rank === 0,
      lane: call.lane,
    })),
  };
}

export function handoverDraftView(state, handover) {
  return {
    id: handover.id,
    seat: handover.seat,
    status: handover.status,
    no: handover.no,
    fromShift: handover.fromShift,
    note: handover.note ?? '',
    created: handover.created,
    snapshot: boundarySnapshot(state, handover.seat, state.minute),
  };
}

function shiftBrief(row) {
  if (!row) return null;
  return { id: row.id, seat: row.seat, no: row.no, opened: row.opened, closed: row.closed,
    handover: row.handover ?? null, status: row.closed == null ? 'open' : 'closed' };
}

export function handoverDetail(state, id) {
  const handover = entry(state.handovers ?? {}, id, '交接单');
  return {
    ...handover,
    from: shiftBrief(shiftById(state, handover.fromShift)),
    to: shiftBrief(shiftById(state, handover.toShift)),
  };
}

// 班次复盘：每个班实际领取（首次人工）、接续答复、办结各自归到产生事件的班。
export function shiftBoard(state) {
  const rows = [];
  for (const [seatId, who] of Object.entries(seats)) {
    for (const shift of state.shifts[seatId] ?? []) {
      const events = state.trail.filter(row => row.shift === shift.id);
      const claims = events.filter(row => row.action === 'claim');
      const replies = events.filter(row => row.action === 'reply');
      const resolves = events.filter(row => row.action === 'resolve');
      const confirm = events.find(row => row.action === 'handoffConfirm');
      const incoming = shift.handover ? state.handovers[shift.handover] : null;
      const outgoingHandover = Object.values(state.handovers)
        .find(item => item.fromShift === shift.id && item.status === 'confirmed') ?? null;
      const handover = incoming ?? outgoingHandover;
      const started = claims.map(row => row.id);
      const continued = [...new Set(replies.map(row => row.id)
        .filter(id => state.calls[id]?.claimedShift !== shift.id))];
      const inherited = incoming?.status === 'confirmed' && incoming.boundary?.active
        ? [incoming.boundary.active.id] : [];
      const outgoing = outgoingHandover?.boundary?.active
        ? [outgoingHandover.boundary.active.id] : [];
      rows.push({
        id: shift.id,
        seat: seatId,
        seatName: who.name,
        no: shift.no,
        opened: shift.opened,
        closed: shift.closed,
        status: shift.closed == null ? 'open' : 'closed',
        handoverId: handover?.id ?? null,
        handoverDirection: incoming ? 'in' : outgoingHandover ? 'out' : null,
        confirmSeq: confirm?.seq ?? null,
        started,
        claimCount: claims.length,
        replyCount: replies.length,
        inherited,
        continued,
        resolved: resolves.map(row => row.id),
        resolveCount: resolves.length,
        outgoing,
        note: handover?.note ?? '',
      });
    }
  }
  return { revision: state.revision, minute: state.minute, shifts: rows };
}

// 过去班次的原据分页：只取盖了该班次戳的事件，翻页沿用打开时的版本。
export function shiftPage(state, params) {
  const shift = shiftById(state, params.shift);
  requireWhen(Boolean(shift), 'missing', '找不到该班次的原据', 404);
  const cut = integer(params.version ?? state.revision, '证据版本', 0, state.revision);
  const after = integer(params.after ?? 0, '证据起点', 0, cut);
  const size = integer(params.size ?? 16, '页长', 1, 60);
  const select = state.trail.filter(row => row.seq > after && row.seq <= cut && row.shift === shift.id);
  const items = select.slice(0, size);
  return { items, version: cut, shift: shift.id, next: select.length > size ? items.at(-1).seq : null };
}
