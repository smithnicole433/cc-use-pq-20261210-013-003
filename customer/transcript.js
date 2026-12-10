import { button,make,minute,stateText,table } from './ui.js';
import { qs,read } from './http-client.js';

const origins={ visitor:'访客',guide:'自助指引',agent:'人工接待' };
export function conversation(rows) {
  return table('咨询上下文',['时点','来源','说明'],rows.map(row =>
    [minute(row.minute),origins[row.actor],row.body]));
}

export async function unfold(target,{ id,version,proof,signal }) {
  const heading=make('p',{},'咨询记录 · 第 '+version+' 版');
  const records=make('div');
  const feedback=make('div',{ 'aria-live':'polite' });
  const next=button('继续读取咨询记录');
  const headers=proof ? { 'X-Service-Proof':proof } : {};
  const endpoint=proof ? 'customer-notes' : 'archive-notes';
  let cursor=0;
  let rows=[];
  async function load() {
    next.disabled=true;
    try {
      const { view }=await read(endpoint+'?'+qs({ id,version,after:cursor,size:4 }),{ headers,signal });
      if (signal.aborted) return;
      rows=rows.concat(view.rows);
      cursor=view.next;
      heading.textContent='咨询记录 · 第 '+view.version+' 版 · '+rows.length+' / '+view.total+' 条';
      records.replaceChildren(rows.length ? conversation(rows) : stateText('此版本尚无对话。'));
      feedback.replaceChildren();
      next.hidden=cursor === null;
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true));
      throw error;
    } finally { next.disabled=false; }
  }
  next.addEventListener('click',() => load().catch(() => {}));
  target.replaceChildren(heading,records,feedback,next);
  await load();
}

