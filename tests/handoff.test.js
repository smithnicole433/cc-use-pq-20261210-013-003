import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execute, initial } from '../handoff/actions.js';
import { desk, archive } from '../handoff/projections.js';
import { shiftBoard, shiftPage, handoverDetail } from '../handoff/shifts.js';
import { listen } from '../handoff/http.js';
import { scenario } from './scenario.js';

// 综合一席收工叙事：R00001 已被旧班问过情况、等待结果；R00002 刚到队首未领取。
function narrative() {
  const app = scenario();
  const b = app.start('other', 'ordinary', 5);            // R00001 直接进综合队列
  app.step('claim', { id: b, seat: 'G1', minute: 10 }); // 旧班首次人工
  app.step('reply', { id: b, seat: 'G1', minute: 12, summary: '已询问住户情况' });
  const a = app.start('schedule', 'urgent', 15);          // R00002 紧急优先，刚到队首
  assert.equal(a, 'R00002');
  return { app, a, b };
}

test('交班单在确认前只是立单，旧班仍可补答复，名单同时交出接续件与未领队首', () => {
  const { app, a, b } = narrative();
  app.step('handoffBegin', { seat: 'G1', minute: 16, note: '材料已口头说明' });
  const view = desk(app.read(), 'G1');
  assert.equal(view.shift.id, 'G1-S1');
  assert.equal(view.handover.id, 'H0001');
  assert.equal(view.handover.status, 'draft');
  assert.equal(view.handover.snapshot.active.id, b);
  assert.deepEqual(view.handover.snapshot.waiting.map(row => row.id), [a]);
  assert.equal(view.handover.snapshot.waiting[0].queued, 15);
  assert.equal(view.handover.snapshot.waiting[0].waited, 1); // 第 16 分钟以原入队计
  // 确认前旧班可以继续把已经做过的答复交代清楚
  app.step('reply', { id: b, seat: 'G1', minute: 17, summary: '补充核对地址材料' });
  assert.equal(app.read().calls[b].messages.at(-1).shift, 'G1-S1');
  // 重复立单被拒绝
  app.reject('handoffBegin', { seat: 'G1', minute: 17 }, 'handover-open', 409);
});

test('确认交接切断班界：旧班关闭、新班开出，交接单固定责任边界', () => {
  const { app, a, b } = narrative();
  app.step('handoffBegin', { seat: 'G1', minute: 16 });
  app.step('handoffConfirm', {
    seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18, note: '请接续核实结果',
  });
  const state = app.read();
  assert.equal(state.shifts.G1[0].closed, 18);
  assert.equal(state.shifts.G1[1].id, 'G1-S2');
  assert.equal(state.shifts.G1[1].opened, 18);
  assert.equal(state.handovers.H0001.status, 'confirmed');
  assert.equal(state.handovers.H0001.toShift, 'G1-S2');
  assert.deepEqual(state.handovers.H0001.boundary.waiting.map(row => row.id), [a]);
  assert.equal(state.handovers.H0001.boundary.active.id, b);
  assert.equal(state.calls[b].handover.to, 'G1-S2');
  const view = desk(state, 'G1');
  assert.equal(view.shift.id, 'G1-S2');
  assert.equal(view.handover, null);
  assert.equal(view.received.id, 'H0001');
  assert.equal(view.received.boundary.active.id, b);
  assert.equal(view.active.claimedShift, 'G1-S1'); // 首次接待不被交接改写
  assert.equal(view.active.shift, 'G1-S2');        // 当下责任班是新班
  assert.equal(view.waiting[0].id, a);             // 交班瞬间未领取来件在新班待办
});

test('新班接完半谈咨询再领队首，等待时长始终以原入队为准', () => {
  const { app, a, b } = narrative();
  app.step('handoffBegin', { seat: 'G1', minute: 16 });
  app.step('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18 });
  // 新班接续 B：答复与办结都盖 G1-S2
  app.step('reply', { id: b, seat: 'G1', minute: 19, summary: '新班接续沟通' });
  app.step('resolve', { id: b, seat: 'G1', minute: 20, summary: '跨班办理完成' });
  assert.equal(app.read().calls[b].resolvedShift, 'G1-S2');
  const evidenceB = archive(app.read(), b);
  assert.equal(evidenceB.claimedShiftNo, 1);
  assert.equal(evidenceB.resolvedShiftNo, 2);
  assert.deepEqual(evidenceB.trail.filter(row => ['reply', 'resolve'].includes(row.action))
    .map(row => [row.action, row.shiftNo]), [['reply', 1], ['reply', 2], ['resolve', 2]]);
  // B 办结后队首 A 才能领取（一席同时只接待一件的既有边界不变）
  assert.equal(desk(app.read(), 'G1').next, a);
  app.step('claim', { id: a, seat: 'G1', minute: 21 });
  assert.equal(app.read().calls[a].claimedShift, 'G1-S2');
  assert.equal(app.read().calls[a].claimed - app.read().calls[a].queued, 6); // 21-15
  app.step('reply', { id: a, seat: 'G1', minute: 21, summary: '新班接待队首' });
  app.step('resolve', { id: a, seat: 'G1', minute: 22, summary: 'A 办理完成' });
  const evidenceA = archive(app.read(), a);
  assert.equal(evidenceA.firstWait, 6);
  assert.equal(evidenceA.claimedShiftNo, 2);
  const board = shiftBoard(app.read()).shifts.filter(row => row.seat === 'G1');
  const [oldShift, newShift] = board;
  assert.equal(oldShift.id, 'G1-S1');
  assert.deepEqual(oldShift.started, [b]);          // 首次人工只归实际开始接待的旧班
  assert.equal(oldShift.claimCount, 1);
  assert.equal(oldShift.replyCount, 1);
  assert.deepEqual(oldShift.resolved, []);
  assert.deepEqual(oldShift.outgoing, [b]);
  assert.equal(oldShift.status, 'closed');
  assert.equal(newShift.id, 'G1-S2');
  assert.deepEqual(newShift.started, [a]);         // A 的首次人工归新班
  assert.deepEqual(newShift.inherited, [b]);        // B 作为交接接续件进入新班
  assert.deepEqual(newShift.continued, [b]);        // B 的接续答复归新班
  assert.deepEqual(newShift.resolved, [b, a]);      // 办结按发生顺序查到自己的班次
  assert.equal(newShift.resolveCount, 2);
});

test('班界竞争：领取先于确认时，首次人工归旧班且交接单带走这件', () => {
  const app = scenario();
  const id = app.start('other', 'ordinary', 5);
  // 同一版次 R=1 上，领取与确认竞争（确认单先在 R=1 前立好）
  app.step('handoffBegin', { seat: 'G1', minute: 6 }); // rev 2，draft H0001
  const claimBody = app.body('claim', { id, seat: 'G1', minute: 7, revision: 2 });
  const confirmBody = app.body('handoffConfirm',
    { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 8, revision: 2 });
  const claimWon = execute(app.read(), claimBody);
  const afterClaim = claimWon.state;
  assert.equal(afterClaim.calls[id].phase, 'active');
  assert.equal(afterClaim.calls[id].claimedShift, 'G1-S1');
  // 确认拿旧版次必须失败，且不改变状态
  assert.throws(() => execute(afterClaim, confirmBody), error => error.code === 'stale');
  // 用新版次重新确认：边界快照带走刚被旧班领取的件，新班接续
  const reconfirm = execute(afterClaim,
    { ...confirmBody, revision: afterClaim.revision, minute: 8 });
  const finalState = reconfirm.state;
  assert.equal(finalState.shifts.G1[0].closed, 8);
  assert.equal(finalState.shifts.G1[1].id, 'G1-S2');
  assert.equal(finalState.handovers.H0001.boundary.active.id, id);
  assert.equal(finalState.calls[id].claimedShift, 'G1-S1');
  const board = shiftBoard(finalState).shifts.filter(row => row.seat === 'G1');
  assert.deepEqual(board[0].started, [id]);
  assert.deepEqual(board[1].inherited, [id]);
  assert.deepEqual(board[1].continued, []); // 确认时新班尚未接续答复
  assert.equal(app.read().revision, 2); // scenario 未采纳这些手动结果，保持自身状态不变
});

test('班界竞争：确认先于领取时，旧版次领单被拒，未领件出现在新班待办', () => {
  const app = scenario();
  const id = app.start('other', 'ordinary', 5);
  app.step('handoffBegin', { seat: 'G1', minute: 6 });
  const claimBody = app.body('claim', { id, seat: 'G1', minute: 7, revision: 2 });
  const confirmBody = app.body('handoffConfirm',
    { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 8, revision: 2 });
  const confirmed = execute(app.read(), confirmBody);
  assert.equal(confirmed.state.shifts.G1.at(-1).id, 'G1-S2');
  // 旧班名单（旧版次）在截止后不能领取新件
  assert.throws(() => execute(confirmed.state, claimBody),
    error => error.code === 'stale' && error.status === 409);
  // 即便用新版次重发领取，服务仍在队列，由新班领取并归 G1-S2
  const claimed = execute(confirmed.state, { ...claimBody, revision: confirmed.state.revision, minute: 9 });
  assert.equal(claimed.state.calls[id].claimedShift, 'G1-S2');
  assert.deepEqual(desk(claimed.state, 'G1').waiting.map(row => row.id), []);
  assert.equal(desk(claimed.state, 'G1').active.id, id);
});

test('原席继续与确认竞争：答复先赢则完整进入交接快照，确认先赢则旧答复被版次拒绝', () => {
  const { app, b } = narrative(); // rev 4，B active S1，A 排队
  app.step('handoffBegin', { seat: 'G1', minute: 16 }); // rev 5
  const replyBody = app.body('reply', { id: b, seat: 'G1', minute: 17, summary: '竞争中的旧班答复', revision: 5 });
  const confirmBody = app.body('handoffConfirm',
    { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18, revision: 5 });
  const replyWon = execute(app.read(), replyBody);
  assert.equal(replyWon.state.calls[b].messages.at(-1).shift, 'G1-S1');
  assert.throws(() => execute(replyWon.state, confirmBody), e => e.code === 'stale');
  const confirmed = execute(replyWon.state, { ...confirmBody, revision: replyWon.state.revision });
  const lastReply = confirmed.state.calls[b].messages.at(-1);
  assert.equal(lastReply.body, '竞争中的旧班答复');
  assert.equal(lastReply.shift, 'G1-S1');
  assert.equal(confirmed.state.handovers.H0001.boundary.active.agentReplies, 2);

  // 反向：确认先赢，旧版次答复被拒
  const { app: app2, b: b2 } = narrative();
  app2.step('handoffBegin', { seat: 'G1', minute: 16 }); // 当前第 5 版
  const staleReply = app2.body('reply', { id: b2, seat: 'G1', minute: 17, summary: '旧班迟到答复', revision: 5 });
  app2.step('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18 }); // 第 6 版
  assert.throws(() => execute(app2.read(), staleReply), error =>
    error.code === 'stale' && error.status === 409);
  assert.equal(app2.read().calls[b2].messages.length, 2); // 访客说明 + 旧班首条答复
});

test('陈旧名单不能替别人确认：交接单号或班次岗位不匹配一律 409', () => {
  const { app } = narrative();
  app.step('handoffBegin', { seat: 'G1', minute: 16 });
  app.reject('handoffConfirm', { seat: 'G1', handover: 'H9999', shift: 'G1-S1', minute: 18 },
    'handover-changed', 409);
  app.reject('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S2', minute: 18 },
    'shift-stale', 409);
  // 确认成功后，重复确认不能悄悄再开一个班
  app.step('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18 });
  app.reject('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S2', minute: 19 },
    'handover-missing', 409);
  assert.equal(app.read().shifts.G1.length, 2);
  // 取消交接后该单不再可确认
  const app2 = scenario();
  app2.start('other', 'ordinary', 1);
  app2.step('handoffBegin', { seat: 'G2', minute: 2 });
  app2.step('handoffCancel', { seat: 'G2', handover: 'H0001', minute: 3, note: '暂缓' });
  assert.equal(app2.read().handovers.H0001.status, 'cancelled');
  app2.reject('handoffConfirm', { seat: 'G2', handover: 'H0001', shift: 'G2-S1', minute: 4 },
    'handover-missing', 409);
  assert.equal(app2.read().shifts.G2.length, 1);
});

test('班次原据按班次过滤分页，交接单详情含边界名单', () => {
  const { app, a, b } = narrative();
  app.step('handoffBegin', { seat: 'G1', minute: 16 });
  app.step('reply', { id: b, seat: 'G1', minute: 17, summary: '再交代一句' });
  app.step('handoffConfirm', { seat: 'G1', handover: 'H0001', shift: 'G1-S1', minute: 18 });
  app.step('reply', { id: b, seat: 'G1', minute: 19, summary: '新班接续' });
  const state = app.read();
  const oldPage = shiftPage(state, { shift: 'G1-S1', size: 2 });
  assert.deepEqual(oldPage.items.map(row => [row.seq, row.action]),
    [[2, 'claim'], [3, 'reply']]);
  assert.equal(oldPage.next, 3);
  const pageTwo = shiftPage(state, { shift: 'G1-S1', size: 2, after: oldPage.next, version: oldPage.version });
  assert.deepEqual(pageTwo.items.map(row => row.action), ['handoffBegin', 'reply']);
  assert.equal(pageTwo.next, 6);
  const pageThree = shiftPage(state, { shift: 'G1-S1', size: 2, after: pageTwo.next, version: oldPage.version });
  assert.deepEqual(pageThree.items.map(row => row.action), ['handoffConfirm']);
  assert.equal(pageThree.next, null);
  const oldAll = shiftPage(state, { shift: 'G1-S1', size: 10, after: 0, version: oldPage.version });
  assert.deepEqual(oldAll.items.map(row => row.action),
    ['claim', 'reply', 'handoffBegin', 'reply', 'handoffConfirm']);
  const newPage = shiftPage(state, { shift: 'G1-S2' });
  assert.deepEqual(newPage.items.map(row => row.action), ['reply']);
  assert.throws(() => shiftPage(state, { shift: 'G1-S9' }), e => e.code === 'missing');
  const detail = handoverDetail(state, 'H0001');
  assert.equal(detail.from.id, 'G1-S1');
  assert.equal(detail.to.id, 'G1-S2');
  assert.equal(detail.boundary.active.id, b);
  assert.deepEqual(detail.boundary.waiting.map(row => row.id), [a]);
});

test('HTTP 暴露班次看板、交接单与按班次原据，竞争请求只有一个胜者', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'contact-handoff-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const app = listen(folder, ':memory:');
  await new Promise((resolve, reject) => { app.once('error', reject); app.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin = 'http://127.0.0.1:' + app.address().port;
  const post = (data, operation) => fetch(origin + '/api/work', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Operation-Id': operation },
    body: JSON.stringify(data),
  });
  const json = async (path, init) => {
    const response = await fetch(origin + path, init);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const started = await (await post({ action: 'start', category: 'other', need: 'ordinary',
    revision: 0, minute: 5, proof: 'http-proof-0001', summary: 'HTTP 交班叙事' }, 'op-start')).json();
  const id = started.id;
  await post({ action: 'claim', id, seat: 'G1', revision: 1, minute: 10 }, 'op-claim');
  await post({ action: 'reply', id, seat: 'G1', revision: 2, minute: 12, summary: '已问情况' }, 'op-reply');
  await post({ action: 'handoffBegin', seat: 'G1', revision: 3, minute: 16 }, 'op-begin');
  const seatBefore = await json('/api/seat?id=G1');
  assert.equal(seatBefore.handover.id, 'H0001');
  assert.equal(seatBefore.shift.id, 'G1-S1');
  // 同版次并发：确认交接 vs 旧班答复，序列化后只有一个胜者，败者拿 409 与最新版次
  const confirmBody = { action: 'handoffConfirm', seat: 'G1', handover: 'H0001',
    shift: 'G1-S1', revision: 4, minute: 18 };
  const replyBody = { action: 'reply', id, seat: 'G1', revision: 4, minute: 17,
    summary: '并发旧答复' };
  const [confirmResp, replyResp] = await Promise.all([
    post(confirmBody, 'op-confirm'), post(replyBody, 'op-late-reply')]);
  assert.deepEqual([confirmResp.status, replyResp.status].sort(), [201, 409]);
  const confirmWon = confirmResp.status === 201;
  if (!confirmWon) {
    // 答复先赢：确认以最新版次补做，班界仍然成立
    const seatNow = await json('/api/seat?id=G1');
    const done = await post({ ...confirmBody, revision: seatNow.revision, minute: 18 }, 'op-confirm-2');
    assert.equal(done.status, 201);
  }
  const board = await json('/api/shifts');
  const g1 = board.shifts.filter(row => row.seat === 'G1');
  assert.equal(g1[0].status, 'closed');
  assert.equal(g1[1].status, 'open');
  const evidence = await json('/api/events?shift=G1-S1');
  assert.ok(evidence.items.some(row => row.action === 'handoffConfirm'));
  assert.ok(evidence.items.every(row => row.shift === 'G1-S1'));
  const handover = await json('/api/handover?id=H0001');
  assert.equal(handover.status, 'confirmed');
  const seatAfter = await json('/api/seat?id=G1');
  assert.equal(seatAfter.shift.id, 'G1-S2');
  assert.equal(seatAfter.received.id, 'H0001');
  // 胜者的原操作编号可重放同一回执
  const replay = await post(confirmWon ? confirmBody : replyBody,
    confirmWon ? 'op-confirm' : 'op-late-reply');
  assert.equal(replay.status, 200);
});

test('同义动作名与字段别名走同一状态机，轨迹标签仍为中文交接', () => {
  const app = scenario();
  const id = app.start('other', 'ordinary', 5);
  // 用别名动作发起，再用 handoverId/shiftId 别名确认
  app.step('handoverStart', { seat: 'G1', minute: 6 });
  assert.equal(app.read().handovers.H0001.status, 'draft');
  const confirmBody = app.body('confirmHandover', {
    seat: 'G1', handoverId: 'H0001', shiftId: 'G1-S1', minute: 8,
  });
  const result = execute(app.read(), confirmBody);
  assert.equal(result.state.shifts.G1.length, 2);
  assert.equal(result.state.handovers.H0001.status, 'confirmed');
  const labels = result.state.trail.filter(row => row.id === 'H0001').map(row => row.label);
  assert.deepEqual(labels, ['发起交班', '确认交接']);
  assert.equal(result.receipt.shift, 'G1-S2');
  // HTTP 读取别名由 HTTP 测试覆盖路由存在性；这里确认看板别名同源
  const board = shiftBoard(result.state);
  assert.ok(board.shifts.some(row => row.id === 'G1-S2'));
  assert.equal(desk(result.state, 'G1').shiftId, 'G1-S2');
  assert.equal(desk(result.state, 'G1').shiftNo, 2);
  assert.equal(desk(result.state, 'G1').currentHandover, null); // 已确认后无草稿
  assert.equal(desk(result.state, 'G1').received.id, 'H0001');
  assert.equal(id, 'R00001');
});

test('全新账本默认每个岗位已有第一班，旧形状状态可补齐班次字段', () => {
  const state = initial();
  assert.equal(state.shifts.G1[0].id, 'G1-S1');
  assert.equal(state.shifts.P1[0].no, 1);
  assert.deepEqual(state.handovers, {});
  const legacy = { minute: 3, revision: 2, next: 3, calls: {}, trail: [] };
  const result = execute(legacy, { action: 'start', category: 'other', need: 'ordinary',
    revision: 2, minute: 4, proof: 'legacy-proof-0001', summary: '旧账本' });
  assert.equal(result.state.shifts.G1[0].id, 'G1-S1');
  assert.equal(legacy.shifts, undefined); // 复制执行不回写旧对象
});
