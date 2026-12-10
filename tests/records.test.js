import assert from 'node:assert/strict';
import test from 'node:test';
import { archive,pageFrom,supervision } from '../handoff/projections.js';
import { pulse,exportPulse } from '../handoff/review.js';
import { waitMarks } from '../handoff/wait-marks.js';
import { transcript } from '../handoff/transcript.js';
import { scenario } from './scenario.js';

test('等候分组按冻结时点重建，已领取和主动退出不占后续队尾',() => {
  const app=scenario();
  const left=app.start('other','ordinary',1);
  const served=app.start('privacy','ordinary',15);
  const waiting=app.start('schedule','urgent',16);
  const permanent=app.start('move','urgent',31);
  const version=app.read().revision;
  const before=waitMarks(app.read(),{ version });
  assert.deepEqual(before.queue.map(row => [row.id,row.arrived,row.waited]),[
    [left,1,30],[served,15,16],[waiting,16,15],[permanent,31,0],
  ]);
  assert.deepEqual(before.bands.map(row => row.count),[1,0,2,1]);
  assert.deepEqual(before.lanes.map(row => [row.id,row.count,row.oldest]),[
    ['general',3,30],['payment',1,16],
  ]);
  app.step('abandon',{ id:left,minute:34 });
  app.step('claim',{ id:served,seat:'P1',minute:35 });
  const after=waitMarks(app.read());
  assert.deepEqual(after.queue.map(row => row.id),[waiting,permanent]);
  assert.equal(after.version,6);
  assert.equal(after.minute,35);
  assert.equal(after.lanes[1].oldest,null);
  assert.deepEqual(waitMarks(app.read(),{ version }),before);
  assert.deepEqual(waitMarks(app.read(),{ version:0 }).queue,[]);
});

test('过滤时间窗跨分段时保留段首存量及人工终态的各自计数',() => {
  const app=scenario();
  const earlier=app.start('other','ordinary',2);
  const won=app.start('schedule','urgent',11);
  const payment=app.start('privacy','ordinary',14);
  app.step('claim',{ id:won,seat:'G1',minute:19 });
  app.step('reply',{ id:won,seat:'G1',minute:20,summary:'已经核验' });
  const firstVersion=app.read().revision;
  app.step('resolve',{ id:won,seat:'G1',minute:24,summary:'已完成办理' });
  app.step('abandon',{ id:earlier,minute:30 });
  app.step('claim',{ id:payment,seat:'P1',minute:40 });
  const whole=pulse(app.read(),{ from:12,until:40 });
  assert.deepEqual(whole.bins,[
    { start:0,requests:1,claims:0,left:0,resolved:0,waitingBefore:2,waitingAfter:3 },
    { start:15,requests:0,claims:1,left:0,resolved:1,waitingBefore:3,waitingAfter:2 },
    { start:30,requests:0,claims:1,left:1,resolved:0,waitingBefore:2,waitingAfter:0 },
  ]);
  const prior=pulse(app.read(),{ version:firstVersion,from:12,lane:'general' });
  assert.equal(prior.through,20);
  assert.equal(prior.bins[0].waitingBefore,2);
  assert.equal(prior.bins[1].resolved,0);
  assert.equal(prior.bins[1].waitingAfter,1);
  const oneMinute=pulse(app.read(),{ from:30,until:30,lane:'general' });
  assert.deepEqual(oneMinute.bins,[
    { start:30,requests:0,claims:0,left:1,resolved:0,waitingBefore:1,waitingAfter:0 },
  ]);
  const lines=exportPulse(whole).split('\r\n');
  assert.equal(lines[0],'﻿"证据版本","8","现场区间","12—40","队列","全站"');
  assert.equal(lines[3],'"15","0","1","0","1","3","2"');
  assert.equal(lines[4],'"30","0","1","1","0","2","0"');
  assert.throws(() => pulse(app.read(),{ lane:'missing' }),{ code:'missing' });
  assert.throws(() => pulse(app.read(),{ from:16,until:9 }),{ code:'number' });
});

test('人工领取等待分位数排除仍排队、自助办结和未领取离队',() => {
  const app=scenario();
  const low=app.start('complaint','ordinary',0);
  const away=app.start('other','ordinary',1);
  const self=app.start('move','ordinary',2);
  const high=app.start('privacy','ordinary',3);
  app.step('closeSelf',{ id:self,minute:4 });
  app.step('claim',{ id:low,seat:'G1',minute:5 });
  app.step('abandon',{ id:away,minute:6 });
  const h=app.start('move','urgent',8);
  app.step('claim',{ id:high,seat:'P1',minute:26 });
  const report=supervision(app.read());
  assert.equal(report.summary.p90,23);
  assert.equal(report.summary.longestOpen,18);
  assert.equal(report.summary.total,5);
  assert.equal(report.summary.everQueued,4);
  assert.equal(report.summary.waiting,1);
  assert.equal(report.summary.inService,2);
  assert.equal(report.summary.left,1);
  assert.equal(report.summary.selfClosed,1);
  assert.deepEqual(report.boards[0].queued,[h]);
  assert.equal(report.boards[0].p90,5);
  assert.equal(report.boards[1].p90,23);
  assert.equal(archive(app.read(),away).firstWait,null);
  assert.equal(archive(app.read(),away).closeWait,5);
});

test('事件游标是全站版次，查单页跨越其他服务且不会混进新办理',() => {
  const app=scenario();
  const id=app.start('move','ordinary',1);
  app.start('schedule','ordinary',2);
  app.step('request',{ id,minute:3 });
  const other=app.start('privacy','ordinary',4);
  app.step('claim',{ id,seat:'G2',minute:5 });
  const initial=pageFrom(app.read(),{ id,size:2 });
  assert.deepEqual(initial.items.map(row => row.seq),[1,3]);
  assert.equal(initial.next,3);
  assert.equal(initial.version,5);
  app.step('claim',{ id:other,seat:'P1',minute:6 });
  app.step('reply',{ id,seat:'G2',minute:7,summary:'已经记录在案' });
  const next=pageFrom(app.read(),{ id,size:2,version:initial.version,after:initial.next });
  assert.deepEqual(next.items.map(row => row.seq),[5]);
  assert.equal(next.next,null);
  assert.equal(next.version,5);
  assert.deepEqual(pageFrom(app.read(),{ id,after:5 }).items.map(row => row.seq),[7]);
  assert.throws(() => pageFrom(app.read(),{ size:61 }),{ code:'number' });
  assert.throws(() => pageFrom(app.read(),{ version:8 }),{ code:'number' });
  assert.throws(() => pageFrom(app.read(),{ version:2,after:3 }),{ code:'number' });
});

test('查阅本人早前对话时保留原版，后续人工回复在新版才可分页看到',() => {
  const app=scenario();
  const id=app.start('account','ordinary',1);
  const proof=app.proof(id);
  assert.throws(() => transcript(app.read(),id,{ proof:'invalid-proof' }),{ code:'proof' });
  assert.deepEqual(transcript(app.read(),id,{ proof,version:0 }).rows,[]);
  app.step('retry',{ id,minute:2,summary:'仍然需要说明' });
  app.step('retry',{ id,minute:3,summary:'请转人工' });
  const first=transcript(app.read(),id,{ proof,size:3 });
  assert.equal(first.total,5);
  assert.equal(first.next,3);
  assert.deepEqual(first.rows.map(row => row.serial),[1,2,3]);
  app.step('claim',{ id,seat:'P1',minute:3 });
  app.step('reply',{ id,seat:'P1',minute:4,summary:'人员已经核验' });
  const next=transcript(app.read(),id,{ proof,size:3,after:first.next,version:first.version });
  assert.equal(next.total,5);
  assert.equal(next.next,null);
  assert.deepEqual(next.rows.map(row => row.actor),['guide','visitor']);
  const revised=transcript(app.read(),id,{ proof,after:5 });
  assert.equal(revised.total,6);
  assert.equal(revised.rows[0].body,'人员已经核验');
  assert.throws(() => transcript(app.read(),id,{ proof,after:6,version:first.version }),{ code:'number' });
});
