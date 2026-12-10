import assert from 'node:assert/strict';
import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen } from '../handoff/http.js';

async function open(t,db=':memory:') {
  const folder=await mkdtemp(join(tmpdir(),'contact-http-'));
  t.after(() => rm(folder,{ recursive:true,force:true }));
  const app=listen(folder,db);
  await new Promise((resolve,reject) => {
    app.once('error',reject);
    app.listen(0,'127.0.0.1',resolve);
  });
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin='http://127.0.0.1:'+app.address().port;
  return { folder,origin,send:(path,init) => fetch(origin+path,init) };
}

const visitor={ action:'start',category:'move',need:'ordinary',revision:0,minute:0,
  proof:'visitor-proof-001',summary:'此前的合成说明' };
function post(data,operation='operation-0001') {
  return { method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':operation },
    body:JSON.stringify(data) };
}
const owner={ 'X-Service-Proof':visitor.proof };
const inspect=async (resp,status,error) => {
  assert.equal(resp.status,status);
  const payload=await resp.json();
  if (error) assert.equal(payload.code,error);
  return payload;
};
test('客户条件读取依然验证凭证，新事件更新版本，摘要不发送整个对话',async t => {
  const { send }=await open(t);
  const home=await inspect(await send('/api/home'),200);
  assert.equal(home.minute,0);
  assert.equal(home.revision,0);
  assert.ok(home.categories.some(row => row.id === 'move'));
  const created=await inspect(await send('/api/work',post(visitor)),201);
  const root='/api/customer?id='+created.id;
  const first=await send(root,{ headers:owner });
  const tag=first.headers.get('ETag');
  const snapshot=await inspect(first,200);
  assert.ok(tag.startsWith('"customer-'));
  assert.equal(snapshot.latest.actor,'guide');
  assert.equal(snapshot.messages,undefined);
  assert.equal(snapshot.proof,undefined);
  const unchanged=await send(root,{ headers:{ ...owner,'If-None-Match':tag } });
  assert.equal(unchanged.status,304);
  assert.equal(await unchanged.text(),'');
  assert.equal(unchanged.headers.get('ETag'),tag);
  await inspect(await send(root,{ headers:{ 'If-None-Match':tag } }),403,'proof');
  await inspect(await send('/api/work',post({ action:'request',id:created.id,revision:1,minute:4,
    proof:visitor.proof },'operation-0002')),201);
  const updated=await send(root,{ headers:{ ...owner,'If-None-Match':tag } });
  assert.notEqual(updated.headers.get('ETag'),tag);
  const now=await inspect(updated,200);
  assert.equal(now.revision,2);
  assert.equal(now.queued,4);
  assert.equal(now.phase,'queued');
  const summary=await inspect(await send('/api/archive?id='+created.id),200);
  assert.equal(summary.messages,undefined);
  assert.equal(summary.trail.length,2);
  const history='/api/customer-notes?id='+created.id+'&version=1&size=1';
  await inspect(await send(history),403,'proof');
  const firstPage=await inspect(await send(history,{ headers:owner }),200);
  assert.equal(firstPage.rows[0].body,visitor.summary);
  assert.equal(firstPage.next,1);
  const pageTwo=await inspect(await send(history+'&after=1',{ headers:owner }),200);
  assert.equal(pageTwo.rows[0].actor,'guide');
  assert.equal(pageTwo.next,null);
});

test('HTTP 表单格式和整数取值错误不会消耗原操作编号',async t => {
  const { send }=await open(t);
  await inspect(await send('/api/work',{ method:'POST',body:'说明' }),415,'media');
  const broken={ ...post(visitor),body:'{' };
  await inspect(await send('/api/work',broken),400,'malformed');
  const array={ ...post(visitor),body:'[]' };
  await inspect(await send('/api/work',array),400,'malformed');
  const empty={ ...post(visitor),body:'null' };
  await inspect(await send('/api/work',empty),400,'malformed');
  await inspect(await send('/api/work',post({ ...visitor,summary:'长'.repeat(4500) })),413,'oversize');
  await inspect(await send('/api/work',post({ ...visitor,minute:1441 })),422,'number');
  const start=await inspect(await send('/api/work',post(visitor)),201);
  assert.equal(start.id,'R00001');
  assert.equal(start.revision,1);
  for (const path of ['events?version=-1','events?size=1.0','pulse?from=1e1','wait-marks?version=NaN']) {
    await inspect(await send('/api/'+path),422,'number');
  }
  await inspect(await send('/api/seat?id=P2'),404,'missing');
  await inspect(await send('/api/not-a-view'),404,'path');
});

test('HTTP 竞争同一版次只有一个胜者，错过回执可读取同一个操作结果',async t => {
  const { send }=await open(t);
  const creation=await send('/api/work',post({ ...visitor,category:'complaint' }));
  const started=await inspect(creation,201);
  const claim={ action:'claim',id:started.id,seat:'G1',minute:2,revision:1 };
  const exit={ action:'abandon',id:started.id,proof:visitor.proof,minute:2,revision:1 };
  const attempts=[post(claim,'compete-claim'),post(exit,'compete-exit')];
  const responses=await Promise.all(attempts.map(result => send('/api/work',result)));
  assert.deepEqual(responses.map(row => row.status).sort(),[201,409]);
  const won=responses.findIndex(row => row.status === 201);
  const accepted=await inspect(responses[won],201);
  const loser=await inspect(responses[1-won],409,'stale');
  assert.equal(loser.details.revision,2);
  const replay=await inspect(await send('/api/work',attempts[won]),200);
  assert.deepEqual(replay,accepted);
  const current=await inspect(await send('/api/supervision'),200);
  const queue=current.boards.find(row => row.id === 'general');
  assert.equal(queue.waiting,0);
  assert.equal(current.summary.inService+current.summary.left,1);
  assert.equal(accepted.phase,won === 0 ? 'active':'left');
  const events=await inspect(await send('/api/events?version=2'),200);
  assert.equal(events.items.length,2);
});

test('站点缓存指令使页面重新发现版本化脚本，CSV 与原据共用同一冻结版次',async t => {
  const { send,folder }=await open(t);
  await mkdir(join(folder,'js'));
  await writeFile(join(folder,'index.html'),'<title>验收页面</title>');
  await writeFile(join(folder,'js/contact-check.js'),'export const view = 1;');
  await writeFile(join(folder,'contact.css'),'body { margin: 0 }');
  for (const path of ['/','/seat/G1','/report','/evidence?id=R00001']) {
    const document=await send(path);
    assert.equal(document.status,200);
    assert.equal(document.headers.get('Cache-Control'),'no-store');
    assert.match(await document.text(),/验收页面/);
  }
  const emitted=await send('/js/contact-check.js');
  assert.match(emitted.headers.get('Cache-Control'),/immutable/);
  assert.equal(await emitted.text(),'export const view = 1;');
  const style=await send('/contact.css');
  assert.equal(style.headers.get('Content-Type'),'text/css; charset=utf-8');
  await inspect(await send('/js/missing.js'),404,'build');
  await inspect(await send('/api/home',{ method:'POST' }),405,'method');
  await inspect(await send('/api/work',post({ ...visitor,category:'complaint' })),201);
  await inspect(await send('/api/work',post({ ...visitor,category:'privacy',revision:1,minute:16 },'operation-0002')),201);
  const frozen=await inspect(await send('/api/events?version=1'),200);
  assert.deepEqual(frozen.items.map(row => row.action),['start']);
  const csv=await send('/api/shift.csv?version=1');
  assert.ok(csv.headers.get('content-disposition').includes('shift-review.csv'));
  const records=(await csv.text()).split('\r\n');
  assert.equal(records[0],'"证据版本","1","现场区间","0—0","队列","全站"');
  assert.equal(records[2],'"0","1","0","0","0","0","1"');
});
