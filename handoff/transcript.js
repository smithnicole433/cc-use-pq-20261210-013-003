import { authenticate } from './actions.js';
import { entry,integer } from './rules.js';

const messageEvents=new Set(['start','retry','reply']);

function messageLimit(state,id,version) {
  let count=0;
  for (const event of state.trail) {
    if (event.seq > version) break;
    if (event.id !== id || !messageEvents.has(event.action)) continue;
    count++;
    if (event.phase === 'self') count++;
  }
  return count;
}

export function transcript(state,id,options) {
  const { proof,version,after,size }=options;
  const call=proof === undefined ? entry(state.calls,id,'服务') : authenticate(state,id,proof);
  const cutoff=integer(version ?? state.revision,'查阅版本',0,state.revision);
  const limit=messageLimit(state,id,cutoff);
  const cursor=integer(after ?? 0,'对话起点',0,limit);
  const pageSize=integer(size ?? 10,'对话页长',1,30);
  const rows=call.messages.slice(cursor,Math.min(cursor+pageSize,limit));
  const seen=cursor+rows.length;
  return { id,version:cutoff,rows,total:limit,next:seen < limit ? seen : null };
}
