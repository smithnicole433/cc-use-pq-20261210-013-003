import { lanes, services } from '../intake/service.js';
import { integer } from './rules.js';

const WAIT_CLASSES=[
  { name:'0 至 4 分钟', upper:4 },
  { name:'5 至 14 分钟', upper:14 },
  { name:'15 至 29 分钟', upper:29 },
  { name:'30 分钟及以上', upper:Infinity },
];

function waitingAt(state,version) {
  const pending=new Map();
  let minute=0;
  for (const event of state.trail) {
    if (event.seq > version) break;
    minute=event.minute;
    if (event.phase === 'queued') {
      pending.set(event.id,{ id:event.id,lane:event.lane,arrived:event.minute, sequence:event.seq });
    }
    if (event.action === 'claim' || event.action === 'abandon') pending.delete(event.id);
  }
  return { pending,minute };
}
function cohorts(queue) {
  const groups=WAIT_CLASSES.map(item => ({ name:item.name,count:0 }));
  for (const row of queue) {
    const index=WAIT_CLASSES.findIndex(item => row.waited <= item.upper);
    groups[index].count++;
  }
  return groups;
}
function pendingView(state,mark,clock) {
  const call=state.calls[mark.id];
  return { ...mark,category:services[call.category].name,team:lanes[mark.lane],
    priority:call.rank === 0,waited:clock-mark.arrived };
}

export function waitMarks(state,options={}) {
  const version=integer(options.version ?? state.revision,'工作量时点',0,state.revision);
  const { pending,minute }=waitingAt(state,version);
  const queue=[...pending.values()].map(row => pendingView(state,row,minute))
    .sort((a,b) => b.waited-a.waited || a.sequence-b.sequence);
  return {
    version,minute,bands:cohorts(queue),
    lanes:Object.entries(lanes).map(([id, name]) => {
      const subset=queue.filter(row => row.lane === id);
      return { id,name,count:subset.length,oldest:subset[0]?.waited ?? null };
    }),
    queue,
  };
}
