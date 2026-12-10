import { entryPanel } from './intake-page.js';
import { box,button,field,form,make,minute,panel,stateText,stats } from './ui.js';
import { get,qs,read,write } from './http-client.js';

const stored='contact-current-case';
function previous() {
  try {
    const value=JSON.parse(sessionStorage.getItem(stored) ?? 'null');
    return value && typeof value.id === 'string' && typeof value.proof === 'string' ? value : undefined;
  } catch { return undefined; }
}
function description(view) {
  if (view.phase === 'queued') return view.reason + '。当前第 '+view.position+' 位。';
  if (view.phase === 'active') return '坐席已在 '+minute(view.claimed)+' 接待。';
  if (view.phase === 'resolved' || view.phase === 'left') return view.result;
  return view.article;
}
function selfOptions(view,send) {
  const time=box('minute',view.minute,{ type:'number',min:view.minute,max:1440,step:1,required:true });
  const summary=box('summary','',{ maxlength:160,required:true });
  const data={ revision:view.revision,id:view.id };
  const human=button('转人工');
  human.addEventListener('click',() => time.reportValidity() && send({ ...data,action:'request',minute:Number(time.value) }));
  const solved=button('已经解决');
  solved.addEventListener('click',() => time.reportValidity() && send({ ...data,action:'closeSelf',minute:Number(time.value) }));
  return [
    form(button('继续补充','submit'),[field('办理分钟',time),field('补充问题',summary)],fields =>
      send({ ...data,action:'retry',summary:fields.summary,minute:Number(fields.minute) })),
    make('div',{ class:'actions' },human,solved),
  ];
}
function reading(view,credential,signal) {
  const open=button('查看本次咨询记录');
  const target=make('div');
  open.addEventListener('click',async () => {
    open.disabled=true;
    try {
      const { unfold }=await import('./transcript.js');
      if (signal.aborted) return;
      await unfold(target,{ ...credential,version:view.revision,signal });
      open.hidden=true;
    } catch (error) {
      if (!signal.aborted) target.replaceChildren(stateText(error.message,true));
    } finally { open.disabled=false; }
  });
  return [open,target];
}

function details(view,send,leave,proof,signal) {
  const controls=[];
  if (view.phase === 'self') controls.push(selfOptions(view,send));
  if (view.phase === 'queued') {
    const back=button('离开队列');
    back.addEventListener('click',() => send({ action:'abandon',id:view.id,revision:view.revision,minute:view.minute }));
    controls.push(back);
  }
  if (view.phase === 'resolved' || view.phase === 'left') {
    const start=button('开始新的咨询');
    start.addEventListener('click',leave);
    controls.push(start);
  }
  return panel(make('h2',{},view.status),make('p',{},description(view)),
    stats([['服务号',view.id],['受理方向',view.lane],['申请时间',minute(view.created)],['入队时间',minute(view.queued)]]),
    view.latest ? make('p',{ class:'latest' },view.latest.body) : null,controls,reading(view,{ id:view.id,proof },signal));
}
export async function visitor(main,signal) {
  let credential=previous();
  let pending;
  let busy=false;
  let etag;
  let readOrder=0;
  const feedback=make('div',{ 'aria-live':'polite' });
  const content=make('div',{ class:'customer-body' });
  const refresh=button('读取最新服务状态');
  main.replaceChildren(make('h1',{},'便民转接台'),feedback,content,refresh);

  async function update(force=false) {
    const turn=++readOrder;
    if (!credential) {
      const home=await get('home',signal);
      if (signal.aborted || turn !== readOrder) return;
      content.replaceChildren(entryPanel(home,submit));
      content.dataset.revision=home.revision;
      return;
    }
    const headers={ 'X-Service-Proof':credential.proof };
    if (!force && etag) headers['If-None-Match']=etag;
    const result=await read('customer?'+qs({ id:credential.id }),{ signal,headers });
    if (!result.view || signal.aborted || turn !== readOrder) return;
    etag=result.etag;
    content.dataset.revision=result.view.revision;
    content.replaceChildren(details(result.view,submit,leave,credential.proof,signal));
  }
  async function leave() {
    credential=undefined;
    etag=undefined;
    sessionStorage.removeItem(stored);
    feedback.replaceChildren();
    try { await update(); } catch (error) { problem(error); }
  }
  function problem(error) {
    if (signal.aborted) return;
    if (!(error instanceof TypeError)) pending=undefined;
    const retry=button('重试上次提交');
    retry.addEventListener('click',transmit);
    feedback.replaceChildren(stateText(pending ? '当前连接中断，原提交尚待确认。' : error.message,true),
      ...(pending ? [retry]:[]));
  }
  async function transmit() {
    if (!pending || busy) return;
    busy=true;
    try {
      const result=await write(pending.body,pending.id);
      const proof=pending.body.proof;
      pending=undefined;
      if (signal.aborted) return;
      if (!credential) {
        credential={ id:result.id,proof };
        sessionStorage.setItem(stored,JSON.stringify(credential));
      }
      feedback.replaceChildren(stateText('办理已确认 · '+result.id));
      await update(true);
    } catch (error) { problem(error); }
    finally { busy=false; }
  }
  function submit(body) {
    if (pending || busy) return;
    pending={ body:{ ...body,proof:credential?.proof ?? body.proof },id:crypto.randomUUID() };
    return transmit();
  }
  refresh.addEventListener('click',async () => {
    if (busy) return;
    refresh.disabled=true;
    try { await update(); }
    catch (error) {
      if (!signal.aborted) feedback.prepend(stateText('无法读取，请检查连接后重试。',true));
    } finally { refresh.disabled=false; }
  });
  try { await update(); } catch (error) { problem(error); }
}
