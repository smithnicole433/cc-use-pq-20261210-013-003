import { createHash } from 'node:crypto';
import { classify, guide, neededAfter } from '../intake/decision.js';
import { events,services,seats } from '../intake/service.js';
import { entry,integer,requestId,requireWhen,text } from './rules.js';
import { selectable } from './queue.js';
import {
  boundarySnapshot,currentShift,ensureShiftState,freshShift,initialShifts,
} from './shifts.js';

export function initial() {
  return { minute:0,revision:0,next:1,calls:{},trail:[],
    shifts:initialShifts(),handovers:{},hnext:1 };
}

export const digest = value => createHash('sha256').update(value).digest('hex');

export function authenticate(state,id,proof) {
  const call=entry(state.calls,id,'服务凭证');
  requireWhen(typeof proof === 'string' && digest(proof) === call.proof,'proof','服务凭证不匹配',403);
  return call;
}

function recordMessage(call,actor,minute,body,shift=null) {
  call.messages.push({ serial:call.messages.length+1,actor,minute,body,...(shift ? { shift } : {}) });
}
function route(call,minute,reason) {
  call.queued=minute;
  call.phase='queued';
  call.reason=reason;
}
function expect(call,phase) {
  requireWhen(call.phase === phase,'phase','这笔服务已经推进，请刷新',409,{ current:call.phase });
}

function start(state,raw) {
  entry(services,raw.category,'服务类别');
  requireWhen(['ordinary','urgent','dispute'].includes(raw.need),'need','请选择咨询情形');
  requestId(raw.proof);
  const serial=state.next++;
  const id='R'+String(serial).padStart(5,'0');
  const choice=classify(raw.category,raw.need);
  const call={ id,serial,proof:digest(raw.proof),category:raw.category,lane:choice.lane,rank:choice.rank,
    phase:'self',created:raw.minute,queued:null,claimed:null,closed:null,seat:null,reason:null,
    attempts:0, messages:[],result:null };
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'咨询说明'));
  if (choice.queue) route(call,raw.minute,choice.reason);
  else {
    call.attempts=1;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  state.calls[id]=call;
  return call;
}

function retry(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  recordMessage(call,'visitor',raw.minute,text(raw.summary,'补充说明'));
  if (neededAfter(call.attempts)) route(call,raw.minute,'自助两次未解决');
  else {
    call.attempts++;
    recordMessage(call,'guide',raw.minute,guide(call.category).answer);
  }
  return call;
}

function request(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  route(call,raw.minute,'顾客选择人工');
  return call;
}

function closeSelf(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'self');
  call.phase='resolved';
  call.closed=raw.minute;
  call.result='自助问题已解决';
  return call;
}

function abandon(state,raw) {
  const call=authenticate(state,raw.id,raw.proof);
  expect(call,'queued');
  call.phase='left';
  call.closed=raw.minute;
  call.result='访客主动离队';
  return call;
}

function claim(state,raw) {
  const call=selectable(state,raw.seat);
  requireWhen(call.id === raw.id,'changed','队首已更新，请重新读取',409,{ next:call.id });
  call.phase='active';
  call.seat=raw.seat;
  call.claimed=raw.minute;
  call.claimedShift=currentShift(state,raw.seat).id;
  return call;
}

function byAgent(state,raw) {
  const call=entry(state.calls,raw.id,'接待项');
  expect(call,'active');
  requireWhen(call.seat === raw.seat,'seat','本服务由另一坐席接待',403);
  return call;
}
function reply(state,raw) {
  const call=byAgent(state,raw);
  recordMessage(call,'agent',raw.minute,text(raw.summary,'接待回复'),currentShift(state,raw.seat).id);
  return call;
}
function resolve(state,raw) {
  const call=byAgent(state,raw);
  requireWhen(call.messages.some(row => row.actor === 'agent'),'reply','需要先记录一次人工答复',409);
  call.result=text(raw.summary,'处理结果');
  call.phase='resolved';
  call.closed=raw.minute;
  call.resolvedShift=currentShift(state,raw.seat).id;
  return call;
}

function handoverNote(value) {
  if (value === undefined || value === null || value === '') return '';
  requireWhen(typeof value === 'string' && value.trim().length <= 500
    && !/[\u0000-\u001f\u007f]/.test(value),'words','交班说明需要 0 至 500 个可见字符');
  return value.trim();
}
function draftHandover(state,seat) {
  return Object.values(state.handovers).find(item => item.seat === seat && item.status === 'draft') ?? null;
}
// 旧班在确认前发起交接单：只是立单，班界尚未切断，仍可继续记录答复。
function handoffBegin(state,raw) {
  entry(seats,raw.seat,'坐席');
  const shift=currentShift(state,raw.seat);
  requireWhen(shift && shift.closed === null,'shift','当前岗位没有当班班次',409);
  const existing=draftHandover(state,raw.seat);
  requireWhen(!existing,'handover-open','该岗位已有待确认的交接单，请先确认或取消',409,{ id:existing?.id });
  const id='H'+String(state.hnext++).padStart(4,'0');
  const handover={ id,seat:raw.seat,no:shift.no,fromShift:shift.id,status:'draft',
    note:handoverNote(raw.note),created:raw.minute,confirmed:null,cancelled:null,
    boundary:null,toShift:null };
  state.handovers[id]=handover;
  return { id, lane:null, phase:'handover', seat:raw.seat };
}
// 确认交接即班界：关闭旧班、开出新班、固定责任名单；此后旧版次动作一律被修订号拒绝。
function handoffConfirm(state,raw) {
  entry(seats,raw.seat,'坐席');
  const shift=currentShift(state,raw.seat);
  const handover=draftHandover(state,raw.seat);
  const handoverId=raw.handover ?? raw.handoverId;
  const shiftId=raw.shift ?? raw.shiftId ?? raw.fromShift ?? null;
  requireWhen(handover,'handover-missing','没有待确认的交接单，请重新发起交班',409);
  requireWhen(handoverId === handover.id,'handover-changed',
    '交接单已更新，请读取最新名单后再确认',409,{ id:handover.id });
  requireWhen(shiftId === handover.fromShift,'shift-stale',
    '名单还没读到最新的当班岗位，请刷新后再确认交接',409,{ current:shift?.id ?? null });
  const note=handoverNote(raw.note);
  if (note) handover.note=note;
  handover.boundary=boundarySnapshot(state,raw.seat,raw.minute);
  handover.status='confirmed';
  handover.confirmed=raw.minute;
  shift.closed=raw.minute;
  const next=freshShift(raw.seat,shift.no+1,raw.minute,handover.id);
  state.shifts[raw.seat].push(next);
  handover.toShift=next.id;
  if (handover.boundary.active) {
    const call=entry(state.calls,handover.boundary.active.id,'接待项');
    call.handover={ handover:handover.id, from:handover.fromShift, to:next.id, at:raw.minute };
  }
  return { id:handover.id, lane:null, phase:'handover', seat:raw.seat, trailShift:handover.fromShift,
    receiptExtra:{ shift:next.id, fromShift:handover.fromShift, boundary:raw.minute } };
}
function handoffCancel(state,raw) {
  entry(seats,raw.seat,'坐席');
  const handover=draftHandover(state,raw.seat);
  const handoverId=raw.handover ?? raw.handoverId;
  requireWhen(handover,'handover-missing','没有待取消的交接单',409);
  requireWhen(handoverId === handover.id,'handover-changed','交接单已更新，请重新读取',409,{ id:handover.id });
  const note=handoverNote(raw.note);
  if (note) handover.note=note;
  handover.status='cancelled';
  handover.cancelled=raw.minute;
  return { id:handover.id, lane:null, phase:'handover', seat:raw.seat };
}

const work={ start,retry,request,closeSelf,abandon,claim,reply,resolve,
  handoffBegin,handoffConfirm,handoffCancel,
  // 常见同义入口，保持同一状态机与责任语义
  handoverBegin:handoffBegin, handoverStart:handoffBegin, shiftBegin:handoffBegin,
  handoverConfirm:handoffConfirm, confirmHandover:handoffConfirm,
  shiftConfirm:handoffConfirm, shiftClose:handoffConfirm,
  handoverCancel:handoffCancel, cancelHandover:handoffCancel };
export function execute(before,raw) {
  requireWhen(raw.revision === before.revision,'stale','办理状态有更新，请读取最新结果',409,{ revision:before.revision });
  integer(raw.minute,'现场分钟',before.minute,1440);
  const command=entry(work,raw.action,'办理入口');
  const state=structuredClone(before);
  ensureShiftState(state);
  const call=command(state,raw);
  state.minute=raw.minute;
  const seq=++state.revision;
  const actorShift=raw.seat && state.shifts[raw.seat] ? currentShift(state,raw.seat).id : null;
  state.trail.push({ seq,id:call.id,minute:state.minute,action:raw.action,label:events[raw.action],
    lane:call.lane ?? null,phase:call.phase,seat:call.seat ?? raw.seat ?? null,
    shift:call.trailShift ?? actorShift });
  return { state, receipt:{ revision:seq,id:call.id,phase:call.phase,minute:raw.minute,
    ...(call.receiptExtra ?? {}) } };
}
