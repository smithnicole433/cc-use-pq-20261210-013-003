import { box,button,field,form,make,stateText,table } from './ui.js';

// 交班交接面板：接待员点开“交班交接”时才随懒加载块下载。
// 冷开综合席只加载入口与坐席主块；当前班状态和名单由 /api/seat 给出。

function noteControl(value) {
  return make('textarea', { name:'note', rows:3, maxlength:500,
    placeholder:'交代已经做过的答复、住户诉求与待办（0 至 500 字）' }, value ?? '');
}
function minuteControl(value) {
  return box('minute',value,{ type:'number',min:value,max:1440,step:1,required:true });
}

function responsibilityRows(snapshot) {
  const rows = [];
  if (snapshot.active) {
    const a = snapshot.active;
    rows.push(['接续办理',a.id,a.category,
      '首次第 '+a.claimed+' 分钟 · 第 '+a.claimedShiftNo+' 班',
      '人工答复 '+a.agentReplies+' 条', '确认后由新班接完']);
  }
  for (const w of snapshot.waiting ?? []) {
    rows.push(['仍在排队',w.id,w.category,'入队第 '+w.queued+' 分钟',
      w.waited+' 分钟（按原入队）', w.priority ? '优先来件' : '普通来件']);
  }
  return rows;
}
function snapshotTable(snapshot,caption) {
  const rows = responsibilityRows(snapshot);
  return table(caption,['责任','服务号','类别','首次/入队','已交代进度','边界归属'],
    rows.length ? rows : [['无','—','—','—','—','当前岗位没有在办或排队来件']]);
}

function chainBlock(view) {
  return make('div',{ class:'shift-chain' },
    ...(view.shiftChain ?? []).map(row => make('span',
      { class:'shift-chip'+(row.id === view.shift?.id ? ' current' : '') },
      '第 '+row.no+' 班'+(row.closed == null ? '（当班）' : '（已于第 '+row.closed+' 分钟交班）'))));
}

function receivedBlock(view) {
  const r = view.received;
  if (!r) return null;
  const fromNo = r.fromShift?.split('-S')[1] ?? '?';
  const toNo = r.toShift?.split('-S')[1] ?? '?';
  return make('div',{ class:'handoff-received' },
    make('h3',{},'本班接手的交接单 '+r.id),
    make('p',{},'第 '+fromNo+' 班于第 '+r.confirmed+' 分钟确认，第 '+toNo+' 班负责接续；'
      +(r.note ? '交班说明：'+r.note : '无交班说明。')),
    r.boundary ? snapshotTable(r.boundary,'上次班界责任名单') : null);
}

function beginScreen(view,commit) {
  const ready = form(button('发起交班','submit'),[],() =>
    commit({ action:'handoffBegin',seat:view.seat,revision:view.revision,minute:view.minute }));
  return [
    make('h3',{},'发起交班'),
    make('p',{},'立单后旧班仍可记录答复；核对下面的责任名单，再由“确认交接”切断班界。'),
    snapshotTable({ active:view.active ? {
      id:view.active.id,category:view.active.category,claimed:view.active.claimed,
      claimedShiftNo:view.active.claimedShiftNo,
      agentReplies:view.active.messages.filter(row => row.actor === 'agent').length,
    } : null, waiting:view.waiting }, '当前工作台责任名单'),
    ready,
  ];
}

function draftScreen(view,commit) {
  const h = view.handover;
  const confirm = form(button('确认交接','submit'),[
    field('交班说明（确认时固定）',noteControl(h.note)),
    field('班界分钟',minuteControl(view.minute)),
  ],data => commit({ action:'handoffConfirm',seat:view.seat,revision:view.revision,
    handover:h.id,shift:h.fromShift,note:data.note ?? '',minute:Number(data.minute) }));
  const cancel = button('取消交班');
  cancel.addEventListener('click',async () => {
    cancel.disabled = true;
    try {
      await commit({ action:'handoffCancel',seat:view.seat,revision:view.revision,
        handover:h.id,minute:view.minute });
    } finally { cancel.disabled = false; }
  });
  return [
    make('h3',{},'交接单 '+h.id+' · 第 '+h.no+' 班 → 下一班'),
    make('p',{ class:'handoff-hint' },
      '确认前旧班仍可继续记录答复；确认后第 '+h.no+' 班不能再领取新件，名单按下方班界快照固定。'),
    snapshotTable(h.snapshot,'班界责任名单（确认时固定）'),
    confirm,
    make('div',{ class:'actions' },cancel,
      stateText('交接确认会同时关闭旧班并开出新班。')),
  ];
}

export function mount(host,view,commit) {
  const nodes = [chainBlock(view), receivedBlock(view),
    ...(view.handover ? draftScreen(view,commit) : beginScreen(view,commit))];
  host.replaceChildren(...nodes.filter(Boolean));
}
