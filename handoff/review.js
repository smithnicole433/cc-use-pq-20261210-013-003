import { lanes } from '../intake/service.js';
import { entry,integer } from './rules.js';

const SCALE=15;
export function pulse(state,options) {
  const version=integer(options.version ?? state.revision,'证据版本',0,state.revision);
  const through=version ? state.trail[version-1].minute : 0;
  if (options.lane) entry(lanes,options.lane,'接待队列');
  const from=integer(options.from ?? Math.max(0,through-90),'统计起点',0,through);
  const until=integer(options.until ?? through,'统计终点',from,through);
  const first=Math.floor(from/SCALE)*SCALE;
  const bins=Array.from({ length:Math.floor((until-first)/SCALE)+1 },(_,i) => ({
    start:first+i*SCALE,requests:0,claims:0,left:0,resolved:0,
  }));
  const inScope=state.trail.filter(row => row.seq <= version && (!options.lane || row.lane === options.lane));
  const activeQueue=new Set();
  let starting=0;
  const transfers={ request:'requests',claim:'claims',abandon:'left',resolve:'resolved' };
  for (const event of inScope) {
    if (event.minute > until) break;
    const name=event.phase === 'queued' && ['start','retry'].includes(event.action)
      ? 'requests' : transfers[event.action];
    if (name === 'requests') activeQueue.add(event.id);
    if (name === 'claims' || name === 'left') activeQueue.delete(event.id);
    if (event.minute < from) {
      starting=activeQueue.size;
      continue;
    }
    if (name) bins[Math.floor((event.minute-first)/SCALE)][name]++;
  }
  let carrying=starting;
  for (const item of bins) {
    item.waitingBefore=carrying;
    carrying+=item.requests-item.claims-item.left;
    item.waitingAfter=carrying;
  }
  return { version,from,until,through,lane:options.lane ?? null,bins };
}
function outputCell(value) {
  return '"' + String(value ?? '').replaceAll('"','""') + '"';
}
export function exportPulse(values) {
  const rows=[
    ['证据版本',values.version,'现场区间',values.from+'—'+values.until,'队列',lanes[values.lane] ?? '全站'],
    ['时间段起点（分钟）','新入队','领取','离队','人工办结','段首等待','段尾等待'],
    ...values.bins.map(row => [row.start,row.requests,row.claims,row.left,row.resolved,row.waitingBefore,row.waitingAfter]),
  ];
  return '\ufeff'+rows.map(row => row.map(outputCell).join(',')).join('\r\n')+'\r\n';
}
