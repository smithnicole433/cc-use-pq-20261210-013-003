import { lanes, phases, services } from '../intake/service.js';
import { guide } from '../intake/decision.js';
import { authenticate } from './actions.js';
import { ordered,placement,taskLane } from './queue.js';
import { entry,integer } from './rules.js';
import { handoverDraftView,shiftNo } from './shifts.js';

function title(call) {
  return services[call.category].name;
}

export function customer(state,id,proof) {
  const call=authenticate(state,id,proof);
  return {
    revision:state.revision,minute:state.minute,id,
    category:title(call),status:phases[call.phase],phase:call.phase,lane:lanes[call.lane],
    reason:call.reason, position:placement(state,call), created:call.created, queued:call.queued,
    claimed:call.claimed,closed:call.closed,result:call.result,attempts:call.attempts,
    article:call.phase === 'self' ? guide(call.category).article : null,
    latest:call.messages.at(-1),
  };
}

export function desk(state,seat) {
  const { active,waiting,who }=taskLane(state,seat);
  const chain=state.shifts[seat] ?? [];
  const shift=chain.at(-1) ?? null;
  const draft=Object.values(state.handovers).find(row => row.seat === seat && row.status === 'draft') ?? null;
  const receivedRecord=shift?.handover ? state.handovers[shift.handover] : null;
  return {
    revision:state.revision,minute:state.minute,seat,name:who.name,
    shiftId:shift?.id ?? null,shiftNo:shift?.no ?? null,
    shift:shift ? { id:shift.id,no:shift.no,opened:shift.opened,status:'open' } : null,
    shiftChain:chain.map(row => ({ id:row.id,no:row.no,opened:row.opened,closed:row.closed })),
    handover:draft ? handoverDraftView(state,draft) : null,
    currentHandover:draft ? handoverDraftView(state,draft) : null,
    received:receivedRecord && receivedRecord.status === 'confirmed' ? {
      id:receivedRecord.id,note:receivedRecord.note ?? '',confirmed:receivedRecord.confirmed,
      fromShift:receivedRecord.fromShift,toShift:receivedRecord.toShift,boundary:receivedRecord.boundary,
    } : null,
    next:waiting[0]?.id ?? null,
    active:active && {
      id:active.id, category:title(active),reason:active.reason,claimed:active.claimed,
      waited:active.claimed-active.queued,messages:active.messages,
      claimedShift:active.claimedShift ?? null,claimedShiftNo:shiftNo(state,active.claimedShift),
      shift:shift?.id ?? null,shiftNo:shift?.no ?? null,handover:active.handover ?? null,
    },
    waiting:waiting.map(call => ({
      id:call.id,category:title(call),queued:call.queued,priority:call.rank === 0,waited:state.minute-call.queued,
    })),
  };
}

function stats(calls,now) {
  const queued=calls.filter(row => row.queued !== null);
  const attended=queued.filter(row => row.claimed !== null);
  const waits=attended.map(row => row.claimed-row.queued).sort((a,b) => a-b);
  return {
    total:calls.length,everQueued:queued.length,waiting:calls.filter(row => row.phase === 'queued').length,
    inService:calls.filter(row => row.phase === 'active').length,
    resolved:calls.filter(row => row.phase === 'resolved').length,
    selfClosed:calls.filter(row => row.phase === 'resolved' && row.queued === null).length,
    left:calls.filter(row => row.phase === 'left').length,attended:attended.length,
    p90:waits.length ? waits[Math.ceil(waits.length*.9)-1] : null,
    longestOpen:queued.reduce((max,row) => row.phase === 'queued' ? Math.max(max,now-row.queued) : max,0),
  };
}
export function supervision(state) {
  const calls=Object.values(state.calls);
  const summary=stats(calls,state.minute);
  const boards=Object.entries(lanes).map(([id,name]) => ({
    id,name,...stats(calls.filter(row => row.lane === id),state.minute),
    queued:ordered(state,id).map(row => row.id),
  }));
  return { revision:state.revision,minute:state.minute,summary,boards };
}

export function archive(state,id) {
  const call=entry(state.calls,id,'服务');
  const { proof,messages,...document }=call;
  const trail=state.trail.filter(row => row.id === id).map(row => ({
    ...row, shiftNo:shiftNo(state,row.shift),
  }));
  return { ...document, title:title(call), status:phases[call.phase],
    firstWait:call.claimed === null ? null : call.claimed-call.queued,
    closeWait:call.closed === null || call.queued === null ? null : call.closed-call.queued,
    claimedShiftNo:shiftNo(state,call.claimedShift),
    resolvedShiftNo:shiftNo(state,call.resolvedShift),
    handover:call.handover ?? null, trail, revision:state.revision };
}

export function pageFrom(state,params) {
  const version=integer(params.version ?? state.revision,'证据版本',0,state.revision);
  const after=integer(params.after ?? 0,'证据起点',0,version);
  const size=integer(params.size ?? 16,'页长',1,60);
  if (params.id) entry(state.calls,params.id,'服务');
  const select=state.trail.filter(row => row.seq > after && row.seq <= version
    && (!params.id || row.id === params.id));
  const items=select.slice(0,size);
  return { items,version,id:params.id ?? null,next:select.length > size ? items.at(-1).seq : null };
}
