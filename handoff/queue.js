import { lanes, seats } from '../intake/service.js';
import { entry, requireWhen } from './rules.js';

export function ordered(state,lane) {
  entry(lanes,lane,'接待队列');
  return Object.values(state.calls).filter(row => row.lane === lane && row.phase === 'queued')
    .sort((a,b) => a.rank-b.rank || a.queued-b.queued || a.serial-b.serial);
}
export function taskLane(state,id) {
  const who=entry(seats,id,'坐席');
  const active=Object.values(state.calls).find(row => row.seat === id && row.phase === 'active');
  const waiting=who.lanes.flatMap(lane => ordered(state,lane));
  return { active, waiting, who };
}
export function selectable(state,seat) {
  const view=taskLane(state,seat);
  requireWhen(!view.active,'busy','当前接待尚未办结',409,{ id:view.active?.id });
  requireWhen(view.waiting.length > 0,'empty','当前技能队列没有待办',409);
  return view.waiting[0];
}
export function placement(state,call) {
  if (call.phase !== 'queued') return null;
  return 1+ordered(state,call.lane).findIndex(item => item.id === call.id);
}
