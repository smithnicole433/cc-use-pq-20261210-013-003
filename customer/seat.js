import { box,button,field,form,make,minute,panel,stateText,stats,table } from './ui.js';
import { get,qs,write } from './http-client.js';

function shiftNumberOf(view,shiftId) {
  return view.shiftChain?.find(row => row.id === shiftId)?.no ?? null;
}
function shiftTag(view,shiftId) {
  const no = shiftNumberOf(view,shiftId);
  return no ? '第 '+no+' 班' : '—';
}
function seatConversation(item,view) {
  return table('咨询上下文',['时点','来源','说明','接待班次'],item.messages.map(row =>
    [minute(row.minute),row.actor === 'agent' ? '人工接待'
      : row.actor === 'guide' ? '自助指引' : '访客',row.body,
      row.actor === 'agent' ? shiftTag(view,row.shift) : '—']));
}

function current(view,commit) {
  const item=view.active;
  if (!item) return panel(make('h2',{},'当前接待'),stateText('本坐席暂未接待。'));
  const base={ id:item.id,seat:view.seat,revision:view.revision };
  const clock=() => box('minute',view.minute,{ type:'number',min:view.minute,max:1440,step:1,required:true });
  const response=form(button('记录人工答复','submit'),[
    field('人工回复',box('summary','',{ required:true,maxlength:160 })),
    field('答复分钟',clock()),
  ],data => commit({ ...base,action:'reply',minute:Number(data.minute),summary:data.summary }));
  const finish=form(button('确认办结','submit'),[
    field('办理结果',box('summary','',{ required:true,maxlength:160 })),
    field('办结分钟',clock()),
  ],data => commit({ ...base,action:'resolve',minute:Number(data.minute),summary:data.summary }));
  const boundary = item.handover
    ? make('p',{ class:'handover-boundary',role:'note' },
      '跨班接续：本件首次人工归第 '+item.claimedShiftNo+' 班，第 '+view.shiftNo
      +' 班接续并办结（交接单 '+item.handover.handover+'，班界第 '+item.handover.at+' 分钟）。')
    : make('p',{ class:'shift-note' },'本件由第 '+item.claimedShiftNo+' 班首次接待，后续答复与办结按当前班次归因。');
  return panel(make('h2',{},'正在接待 '+item.id),make('p',{},item.category+' · '+item.reason),
    stats([['首次办理',minute(item.claimed)],['首次人工班次',item.claimedShiftNo ? '第 '+item.claimedShiftNo+' 班':'—'],
      ['排队时间',item.waited+' 分钟'],['当前责任班',view.shift ? '第 '+view.shift.no+' 班':'—']]),
    boundary,seatConversation(item,view),make('div',{ class:'fields' },response,finish));
}
function waiting(view,commit) {
  const pick=button('领取队首');
  pick.disabled=Boolean(view.active || !view.next);
  pick.addEventListener('click',async () => {
    if (pick.disabled) return;
    pick.disabled=true;
    try { await commit({ id:view.next,action:'claim',revision:view.revision,minute:view.minute,seat:view.seat }); }
    finally { pick.disabled=false; }
  });
  const rows=view.waiting.map(row => [row.id,row.category,row.priority ? '优先':'普通',
    minute(row.queued),row.waited+' 分钟']);
  const hint = view.active
    ? stateText('本席有接续件在办；办结当前咨询后即可领取队首，等候时长仍按原入队计算。')
    : stateText(view.next ? '队首已可领取。' : '没有待接咨询。');
  return panel(make('h2',{},'等待接待'),
    rows.length ? table('待接待队列',['服务号','类别','顺序','入队','已等待'],rows) : stateText('没有待接咨询。'),
    hint,pick);
}

function handoverSection(view,commit,handoffOpen) {
  const host=make('div',{ class:'handoff-slot' });
  const open=button('交班交接');
  const close=button('收起交接单');
  close.hidden=true;
  const shiftLine=make('p',{ class:'shift-badge' },
    '当班 '+view.name+' · 第 '+view.shift?.no+' 班 · 第 '+view.shift?.opened+' 分钟开班');
  async function mountPanel() {
    handoffOpen.value=true;
    open.hidden=true;
    close.hidden=false;
    close.disabled=true;
    try {
      const mod=await import('./handoff-panel.js');
      if (host.isConnected) mod.mount(host,view,commit);
    } catch (error) {
      handoffOpen.value=false;
      open.hidden=false;
      close.hidden=true;
      if (host.isConnected) host.replaceChildren(stateText('交接面板加载失败：'+error.message,true));
    } finally { close.disabled=false; }
  }
  open.addEventListener('click',mountPanel);
  close.addEventListener('click',() => {
    handoffOpen.value=false;
    host.replaceChildren();
    open.hidden=false;
    close.hidden=true;
  });
  const received = view.received ? make('p',{ class:'handover-received-line' },
    '已接手交接单 '+view.received.id+'：班界第 '+view.received.confirmed+' 分钟，'
    +(view.received.boundary?.active ? '接续 '+view.received.boundary.active.id+'；' : '')
    +'待领 '+(view.received.boundary?.waiting.map(row => row.id).join('、') || '无')+'。') : null;
  const section=panel(make('h2',{},'班次交接'),shiftLine,received,
    make('div',{ class:'actions' },open,close),host);
  return { section,host,mountPanel };
}

export async function show(main,seat,signal) {
  const feedback=make('div',{ 'aria-live':'polite' });
  const content=make('div');
  const refresh=button('更新坐席');
  main.replaceChildren(content,feedback,refresh);
  const handoffOpen={ value:false };
  let busy=false;
  async function update() {
    const view=await get('seat?'+qs({ id:seat }),signal);
    if (signal.aborted) return;
    content.dataset.seatRevision=view.revision;
    content.dataset.shift=view.shift?.id ?? '';
    const handover=handoverSection(view,commit,handoffOpen);
    content.replaceChildren(make('h1',{},view.name),
      make('p',{},'演练时钟 '+minute(view.minute)),
      handover.section,current(view,commit),waiting(view,commit));
    if (handoffOpen.value) await handover.mountPanel();
  }
  async function commit(body) {
    if (busy) return;
    busy=true;
    try {
      const result=await write(body);
      if (signal.aborted) return;
      feedback.replaceChildren(stateText('第 '+result.revision+' 版已确认 · '+result.id));
      await update();
    } catch (error) {
      if (signal.aborted) return;
      feedback.replaceChildren(stateText(error.message,true));
      // 名单落后于班界或他人办理时，自动重读最新岗位，避免拿着旧名单替别人确认。
      if (['stale','shift-stale','handover-changed','handover-missing','handover-open'].includes(error.code)) {
        try { await update(); } catch { /* 保留错误提示 */ }
      }
    } finally { busy=false; }
  }
  refresh.addEventListener('click',async () => {
    refresh.disabled=true;
    try { await update(); }
    catch (error) { if (!signal.aborted) feedback.replaceChildren(stateText(error.message,true)); }
    finally { refresh.disabled=false; }
  });
  await update();
}
