import test from 'node:test';
import assert from 'node:assert/strict';
import { classify,guide } from '../intake/decision.js';
import { menu } from '../intake/service.js';
import { execute } from '../handoff/actions.js';
import { customer,desk,archive,supervision } from '../handoff/projections.js';
import { ordered } from '../handoff/queue.js';
import { scenario } from './scenario.js';

test('目录条目不误入人工，隐私、投诉和知识范围外直接进入各自岗位',() => {
  const rows=[
    ['account','payment',false],
    ['move','general',false],
    ['privacy','payment',true],
    ['schedule','general',false],
    ['complaint','general',true],
    ['other','general',true],
  ];
  const app=scenario();
  assert.deepEqual(menu().map(item => item.id),rows.map(row => row[0]));
  for (const [id,team,direct] of rows) {
    const expected=direct ? 'queued' : 'self';
    const chosen=classify(id,'ordinary');
    const call=app.start(id);
    const evidence=archive(app.read(),call);
    assert.equal(chosen.queue,direct);
    assert.equal(chosen.lane,team);
    assert.equal(evidence.phase,expected);
    assert.equal(evidence.lane,team);
    assert.equal(evidence.messages,undefined);
    const view=customer(app.read(),call,app.proof(call));
    if (direct) {
      assert.equal(view.latest.actor,'visitor');
      assert.equal(view.article,null);
    } else {
      assert.equal(view.latest.body,guide(id).answer);
      assert.equal(view.article,guide(id).article);
    }
  }
  assert.deepEqual(supervision(app.read()).boards.map(row => [row.id,row.total,row.waiting]),
    [['general',4,2],['payment',2,1]]);
});

test('同一咨询最多回应两轮自助，新补充带着原记录进入人工',() => {
  const app=scenario();
  const id=app.start('move','ordinary',1);
  assert.equal(customer(app.read(),id,app.proof(id)).phase,'self');
  assert.equal(app.read().calls[id].attempts,1);
  const second=app.step('retry',{ id,minute:2,summary:'地址已经准备' });
  assert.equal(second.phase,'self');
  assert.equal(app.read().calls[id].attempts,2);
  const transfer=app.step('retry',{ id,minute:4,summary:'上次仍未确认' });
  assert.equal(transfer.phase,'queued');
  assert.equal(app.read().calls[id].queued,4);
  assert.equal(customer(app.read(),id,app.proof(id)).reason,'自助两次未解决');
  assert.deepEqual(app.read().calls[id].messages.map(row => row.actor),
    ['visitor','guide','visitor','guide','visitor']);
  app.reject('retry',{ id,minute:5,summary:'已进入人工' },'phase',409);
  assert.equal(app.read().minute,4);
  assert.equal(app.read().revision,3);
  assert.equal(supervision(app.read()).summary.everQueued,1);
});

test('首次回应就可转人工，解决的自助单没有人工耗时',() => {
  const app=scenario();
  const self=app.start('schedule','ordinary',1);
  const handoff=app.start('move','ordinary',2);
  app.step('closeSelf',{ id:self,minute:3 });
  app.step('request',{ id:handoff,minute:5 });
  const completed=archive(app.read(),self);
  const requested=customer(app.read(),handoff,app.proof(handoff));
  assert.equal(completed.phase,'resolved');
  assert.equal(completed.closed,3);
  assert.equal(completed.firstWait,null);
  assert.equal(completed.closeWait,null);
  assert.equal(requested.position,1);
  assert.equal(requested.created,2);
  assert.equal(requested.queued,5);
  assert.equal(requested.attempts,1);
  assert.equal(requested.reason,'顾客选择人工');
  const count=supervision(app.read()).summary;
  assert.equal(count.selfClosed,1);
  assert.equal(count.attended,0);
  assert.equal(count.p90,null);
  assert.equal(count.waiting,1);
});

test('优先级先于入队时间，同一到达分钟按原接收先后排序',() => {
  const app=scenario();
  const first=app.start('complaint','ordinary',1);
  const urgentA=app.start('schedule','urgent',6);
  const urgentB=app.start('other','dispute',6);
  const otherLane=app.start('privacy','ordinary',6);
  assert.deepEqual(ordered(app.read(),'general').map(row => row.id),[urgentA,urgentB,first]);
  assert.deepEqual(ordered(app.read(),'payment').map(row => row.id),[otherLane]);
  for (const [rank,id] of [urgentA,urgentB,first].entries()) {
    const view=customer(app.read(),id,app.proof(id));
    assert.equal(view.position,rank+1);
  }
  app.reject('claim',{ id:urgentA,seat:'P1' },'changed',409);
  app.reject('claim',{ id:first,seat:'G1' },'changed',409);
  app.step('claim',{ id:urgentA,seat:'G2',minute:8 });
  assert.equal(desk(app.read(),'G1').next,urgentB);
  assert.equal(desk(app.read(),'G2').active.id,urgentA);
  assert.equal(desk(app.read(),'G2').active.waited,2);
  assert.equal(desk(app.read(),'P1').next,otherLane);
  assert.equal(customer(app.read(),urgentA,app.proof(urgentA)).position,null);
});

test('同一分钟抢办与离队只确认一个动作，刷新后仍不能逆转终态',() => {
  const app=scenario();
  const id=app.start('other','ordinary',10);
  const claim=app.body('claim',{ id,seat:'G1',minute:11 });
  const leave=app.body('abandon',{ id,minute:11 });
  const before=app.read();
  const won=execute(before,claim);
  assert.equal(won.state.calls[id].phase,'active');
  assert.throws(() => execute(won.state,leave),{ code:'stale' });
  assert.throws(() => execute(won.state,{ ...leave,revision:won.state.revision }),{ code:'phase' });
  const gone=execute(before,leave);
  assert.equal(gone.state.calls[id].phase,'left');
  assert.throws(() => execute(gone.state,claim),{ code:'stale' });
  assert.throws(() => execute(gone.state,{ ...claim,revision:gone.state.revision }),{ code:'empty' });
  assert.equal(before.calls[id].phase,'queued');
  assert.equal(before.calls[id].seat,null);
  assert.equal(before.trail.length,1);
  assert.equal(gone.state.calls[id].closed,11);
});

test('接待人答复后才可结束，下一笔仍需重新认领',() => {
  const app=scenario();
  const active=app.start('other','ordinary',1);
  const queued=app.start('complaint','ordinary',2);
  app.step('claim',{ id:active,seat:'G1',minute:3 });
  app.reject('claim',{ id:queued,seat:'G1',minute:3 },'busy',409);
  app.reject('reply',{ id:active,seat:'G2',summary:'并未授权' },'seat',403);
  app.reject('resolve',{ id:active,seat:'G1',summary:'还未沟通' },'reply',409);
  app.step('reply',{ id:active,seat:'G1',minute:4,summary:'已经联系住户' });
  app.step('resolve',{ id:active,seat:'G1',minute:5,summary:'办理已经核实' });
  const view=customer(app.read(),active,app.proof(active));
  assert.equal(view.phase,'resolved');
  assert.equal(view.result,'办理已经核实');
  assert.equal(view.latest.body,'已经联系住户');
  assert.equal(view.closed,5);
  assert.equal(desk(app.read(),'G1').active,undefined);
  assert.equal(desk(app.read(),'G1').next,queued);
  assert.equal(customer(app.read(),queued,app.proof(queued)).phase,'queued');
  assert.deepEqual(archive(app.read(),active).trail.map(row => row.action),['start','claim','reply','resolve']);
});

test('无效现场时间或表单不能抬高时钟、占用服务号或写下对话',() => {
  const app=scenario();
  const id=app.start('account','ordinary',100);
  app.reject('request',{ id,minute:99 },'number',422);
  app.reject('request',{ id,minute:1441 },'number',422);
  app.reject('request',{ id,minute:100.5 },'number',422);
  app.reject('request',{ id,minute:'110' },'number',422);
  app.reject('retry',{ id,summary:'    ' },'words',422);
  app.reject('retry',{ id,summary:'超'.repeat(161) },'words',422);
  app.reject('start',{ proof:'valid-proof',category:'invalid',need:'ordinary',summary:'测试' },'missing',404);
  app.reject('start',{ proof:'valid-proof',category:'move',need:'invalid',summary:'测试' },'need',422);
  assert.equal(app.read().next,2);
  assert.equal(app.read().minute,100);
  assert.equal(app.read().calls[id].messages.length,2);
  const end=app.step('request',{ id,minute:1440 });
  assert.equal(end.minute,1440);
  assert.equal(end.revision,2);
});

test('旧状态的事件、消息和承诺在复制上执行后保持不变',() => {
  const app=scenario();
  const id=app.start('other','ordinary',6);
  const old=app.read();
  app.step('claim',{ id,seat:'G1',minute:7 });
  app.step('reply',{ id,seat:'G1',minute:9,summary:'已现场说明' });
  assert.equal(old.calls[id].phase,'queued');
  assert.equal(old.calls[id].claimed,null);
  assert.equal(old.calls[id].messages.length,1);
  assert.equal(old.trail.length,1);
  assert.equal(old.revision,1);
  assert.equal(archive(app.read(),id).firstWait,1);
  assert.equal(archive(app.read(),id).closeWait,null);
  assert.equal(archive(app.read(),id).proof,undefined);
  assert.throws(() => customer(app.read(),id,'other-proof'),{ code:'proof' });
  assert.throws(() => customer(app.read(),'R99999',app.proof(id)),{ code:'missing' });
});
