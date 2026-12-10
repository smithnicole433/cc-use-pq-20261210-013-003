import { button,make,minute,stateText,table } from './ui.js';
import { get,qs } from './http-client.js';

const actionLabels = {
  start:'开始咨询', retry:'补充自助', request:'转人工', closeSelf:'自助办结',
  abandon:'离开队列', claim:'人工接待', reply:'坐席记录', resolve:'人工办结',
  handoffBegin:'发起交班', handoffConfirm:'确认交接', handoffCancel:'取消交班',
  handoverBegin:'发起交班', handoverStart:'发起交班', shiftBegin:'发起交班',
  handoverConfirm:'确认交接', confirmHandover:'确认交接', shiftConfirm:'确认交接', shiftClose:'确认交接',
  handoverCancel:'取消交班', cancelHandover:'取消交班',
};
const phaseLabels = {
  self:'自助中', queued:'等待人工', active:'人工服务中', resolved:'已办结', left:'已离队', handover:'交接边界',
};

function list(value) {
  return Array.isArray(value) && value.length ? value.join('、') : '—';
}
function boardTable(rows,onEvidence,onHandover) {
  return table('班次交接与归因',['岗位','班次','开班','闭班','状态','本班首次领取','接续件','本班办结','交接单','原据'],
    rows.map(row => {
      const evidence=button('查看'+row.seatName+'第'+row.no+'班原据');
      evidence.addEventListener('click',() => onEvidence(row,evidence));
      const handover=row.handoverId ? button('交接单 '+row.handoverId) : '—';
      if (row.handoverId) handover.addEventListener('click',() => onHandover(row,handover));
      return [row.seatName,'第 '+row.no+' 班',minute(row.opened),
        row.closed == null ? '当班' : minute(row.closed),
        row.status === 'open' ? '当班中' : '已交班',
        list(row.started),list(row.continued.length ? row.continued : row.inherited),
        list(row.resolved), row.handoverId ?? '—', handover, evidence];
    }));
}

function evidenceTable(items) {
  return table('班次原据',['版次','时点','动作','服务号','接待班次'],
    items.map(row => [row.seq,minute(row.minute),actionLabels[row.action] ?? row.action,
      row.id,row.shift ? '第 '+row.shift.split('-S')[1]+' 班' : '—']));
}

async function loadShiftEvidence(area,row,version,signal) {
  let cursor=0;
  let values=[];
  const feedback=make('div',{ 'aria-live':'polite' });
  const body=make('div');
  const info=make('p',{},row.seatName+' 第 '+row.no+' 班原据（截止第 '+version+' 版）');
  const more=button('继续核对本班原据');
  async function read() {
    more.disabled=true;
    try {
      const page=await get('events?'+qs({ shift:row.id,version,after:cursor,size:8 }),signal);
      if (signal.aborted) return;
      values=values.concat(page.items);
      cursor=page.next;
      body.replaceChildren(values.length ? evidenceTable(values) : stateText('该班没有登记事件。'));
      info.textContent=row.seatName+' 第 '+row.no+' 班原据（截止第 '+version+' 版，已显示 '+values.length+' 条）';
      more.hidden=cursor === null;
      feedback.replaceChildren();
    } catch (error) {
      feedback.replaceChildren(stateText(error.message,true));
    } finally { more.disabled=false; }
  }
  more.addEventListener('click',() => cursor !== null && read());
  area.replaceChildren(info,body,feedback,more);
  await read();
}

async function loadHandover(area,row,signal) {
  const feedback=make('div',{ 'aria-live':'polite' });
  try {
    const detail=await get('handover?'+qs({ id:row.handoverId }),signal);
    if (signal.aborted) return;
    const snap=detail.boundary;
    const rows=[];
    if (snap?.active) rows.push(['接续件',snap.active.id,snap.active.category,
      '第 '+snap.active.claimed+' 分钟首次接待（第 '+snap.active.claimedShiftNo+' 班）',
      '答复 '+snap.active.agentReplies+' 条']);
    for (const w of snap?.waiting ?? []) {
      rows.push(['未领取',w.id,w.category,'入队第 '+w.queued+' 分钟',w.waited+' 分钟（按原入队）']);
    }
    area.replaceChildren(
      make('h3',{},'交接单 '+detail.id),
      make('p',{},detail.from?.seat+' 第 '+detail.from?.no+' 班 → '+detail.to?.seat+' 第 '
        +detail.to?.no+' 班 · 班界第 '+detail.confirmed+' 分钟 · '+(detail.note ? '说明：'+detail.note : '无说明')),
      table('交接责任边界',['责任','服务号','类别','接待/入队','进度'],
        rows.length ? rows : [['无','—','—','—','—']]),
      feedback);
  } catch (error) {
    area.replaceChildren(stateText(error.message,true));
  }
}

export async function openShiftReview(place,version,signal) {
  const data=await get('shifts',signal);
  if (signal.aborted) return;
  const detailArea=make('div',{ class:'shift-detail' });
  const board=boardTable(data.shifts,
    (row,btn) => loadShiftEvidence(detailArea,row,version,signal).catch(() => {}),
    (row,btn) => loadHandover(detailArea,row,signal).catch(() => {}));
  place.replaceChildren(
    make('h2',{},'班次交接与首次人工归因'),
    make('p',{},'首次人工只归实际领取并开始接待的班；跨班接续答复与办结归产生操作的班。'),
    board,detailArea);
}
