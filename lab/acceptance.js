import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { listen } from '../handoff/http.js';
import { browserView } from './capture.js';

const action=(page,name) => page.getByRole('button',{ name,exact:true });
const title=(page,name) => page.getByRole('heading',{ name,exact:true });
const dataAvailable=(page,revision) => page.locator('.customer-body[data-revision="'+revision+'"]').waitFor();
const seatAvailable=(page,revision) => page.locator('[data-seat-revision="'+revision+'"]').waitFor();

async function visit(page,category,need,minute,summary) {
  await page.getByLabel('咨询类别').selectOption(category);
  await page.getByLabel('办理情形').selectOption(need);
  await page.getByLabel('现场分钟').fill(String(minute));
  await page.getByLabel('咨询说明').fill(summary);
  await action(page,'开始咨询').click();
}
async function showOrigin(app) {
  await new Promise((ready,fail) => {
    app.once('error',fail);
    app.listen(0,'127.0.0.1',ready);
  });
  return 'http://127.0.0.1:'+app.address().port;
}
async function query(origin,path,options) {
  const response=await fetch(origin+'/api/'+path,options);
  assert.equal(response.status,200,path);
  return response.json();
}
async function begin(mobile,origin) {
  await mobile.step('低速手机冷开',async page => {
    await page.goto(origin);
    await dataAvailable(page,0);
    await title(page,'描述服务问题').waitFor();
  },{ navigation:true });
  await mobile.step('账单自助内容和人工入口',async page => {
    await visit(page,'account','ordinary',0,'本地样例账单需要核看');
    await dataAvailable(page,1);
    await title(page,'自助中').waitFor();
    await page.getByText('查月账单',{ exact:true }).waitFor();
  });
  await mobile.step('确认丢失后重试原转人工',async page => {
    let first;
    await page.route('**/api/work',async route => {
      first=route.request().headers()['x-operation-id'];
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('connectionreset');
    },{ times:1 });
    await page.getByLabel('办理分钟').fill('3');
    await action(page,'转人工').click();
    await action(page,'重试上次提交').waitFor();
    const accepted=page.waitForResponse(response => response.url().endsWith('/api/work'));
    await action(page,'重试上次提交').click();
    const response=await accepted;
    assert.equal(response.status(),200);
    assert.equal(response.request().headers()['x-operation-id'],first);
    await dataAvailable(page,2);
    await page.getByText('顾客选择人工。当前第 1 位。',{ exact:true }).waitFor();
  });
}
async function reception(urgent,seat,mobile,origin) {
  await urgent.step('争议优先直达人工',async page => {
    await page.goto(origin);
    await dataAvailable(page,2);
    await visit(page,'account','dispute',12,'本地样例发生账务争议');
    await dataAvailable(page,3);
    await page.getByText('业务争议需要人工。当前第 1 位。',{ exact:true }).waitFor();
  },{ navigation:true });
  await mobile.step('普通用户读取新的顺位',async page => {
    await action(page,'读取最新服务状态').click();
    await dataAvailable(page,3);
    await page.getByText('顾客选择人工。当前第 2 位。',{ exact:true }).waitFor();
  });
  await seat.step('账务席领取优先来件',async page => {
    await page.goto(origin+'/seat/P1');
    await seatAvailable(page,3);
    assert.equal((await query(origin,'seat?id=G1')).next,null);
    await action(page,'领取队首').click();
    await seatAvailable(page,4);
    await title(page,'正在接待 R00002').waitFor();
  },{ navigation:true });
  await seat.step('答复与办结后接普通来件',async page => {
    await page.getByLabel('人工回复').fill('已复核账务争议');
    await page.getByLabel('答复分钟').fill('15');
    await action(page,'记录人工答复').click();
    await seatAvailable(page,5);
    await page.getByLabel('办理结果').fill('争议单核对完成');
    await page.getByLabel('办结分钟').fill('18');
    await action(page,'确认办结').click();
    await seatAvailable(page,6);
    await action(page,'领取队首').click();
    await seatAvailable(page,7);
    await title(page,'正在接待 R00001').waitFor();
    await page.getByLabel('人工回复').fill('普通账单已经人工核验');
    await page.getByLabel('答复分钟').fill('19');
    await action(page,'记录人工答复').click();
    await seatAvailable(page,8);
    await page.getByLabel('办理结果').fill('同一服务号下确认核验');
    await page.getByLabel('办结分钟').fill('20');
    await action(page,'确认办结').click();
    await seatAvailable(page,9);
  });
  return mobile.step('刷新后按需查原对话',async page => {
    await page.reload();
    await dataAvailable(page,9);
    await title(page,'已办结').waitFor();
    await action(page,'查看本次咨询记录').click();
    const table=page.getByRole('table',{ name:'咨询上下文' });
    await table.getByText('普通账单已经人工核验').waitFor();
    return table.innerText();
  },{ navigation:true });
}
async function reports(audit,origin) {
  await audit.step('复盘先显示摘要',async page => {
    await page.goto(origin+'/report');
    await title(page,'班次复盘').waitFor();
    assert.equal(await page.getByRole('table',{ name:'冻结后的查证范围' }).count(),0);
  },{ navigation:true });
  await audit.step('查询时段和绘制趋势',async page => {
    await action(page,'查看各时段').click();
    await action(page,'绘制接待走势').click();
    await page.locator('canvas').waitFor();
  });
  await audit.step('查看领取前版本与分页证据',async page => {
    await action(page,'查看当时尚未领取').click();
    await title(page,'未领取时间核查').waitFor();
    await action(page,'分页查看班次原据').click();
    await action(page,'继续核对原据').click();
    await page.getByText('原据截止第 9 版，已显示 9 条。').waitFor();
  });
  const csv=await audit.step('下载复盘口径的 CSV',async page => {
    const response=page.waitForEvent('download');
    await page.getByRole('link',{ name:'下载此范围 CSV' }).click();
    const artifact=await response;
    const parts=[];
    for await (const piece of await artifact.createReadStream()) parts.push(piece);
    return Buffer.concat(parts).toString();
  });
  const pulse=await query(origin,'pulse?version=9');
  assert.deepEqual(pulse.bins.map(row => [row.requests,row.claims,row.resolved,row.waitingAfter]),
    [[2,1,0,1],[0,1,2,0]]);
  const initialWait=await query(origin,'wait-marks?version=3');
  assert.deepEqual(initialWait.queue.map(row => [row.id,row.waited]),[['R00001',9],['R00002',0]]);
  return { csv,pulse,initialWait,final:await query(origin,'supervision') };
}
async function track(browser,mode) {
  const server=listen(resolve('dist',mode));
  const origin=await showOrigin(server);
  const clients=[];
  try {
    for (const mobile of [true,true,false,false]) clients.push(await browserView(browser,{ mobile }));
    const [visitor,urgent,desk,review]=clients;
    await begin(visitor,origin);
    const history=await reception(urgent,desk,visitor,origin);
    const result=await reports(review,origin);
    const captures=await Promise.all(clients.map(client => client.finish()));
    for (const report of captures) {
      assert.deepEqual(report.faults,[]);
      assert.equal(report.steps.some(row => row.overflow),false);
      assert.ok(report.execution.length);
    }
    return { outcome:{ history,...result },captures };
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(done => server.close(done));
  }
}
function checkBudget(manifest,measured) {
  const [visitor,,,report]=measured.captures;
  const first=visitor.steps[0];
  const loaded=manifest.chunks.filter(row => first.scripts.paths.includes(row.file));
  assert.ok(loaded.length > 0);
  const blocked=/\/(?:seat|report|pulse-view|wait-review|series|event-trace|transcript)\.js$/;
  assert.equal(loaded.some(row => row.modules.some(file => blocked.test(file))),false);
  const trend=report.steps.find(row => row.title === '查询时段和绘制趋势');
  assert.ok(trend.scripts.paths.some(path => path.includes('/series-')));
  assert.ok(trend.data.paths.includes('/api/pulse'));
  assert.ok(first.scripts.body > 0);
}

const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
try {
  const manifest=JSON.parse(await readFile('dist/split/manifest.json','utf8'));
  const split=await track(browser,'split');
  const single=await track(browser,'single');
  assert.deepEqual(split.outcome,single.outcome);
  checkBudget(manifest,split);
  const compact=split.captures[0].steps[0].scripts.body;
  const full=single.captures[0].steps[0].scripts.body;
  assert.ok(compact < full*.72,`首屏脚本正文：拆包 ${compact}，整包 ${full}`);
  console.log(JSON.stringify({ chromium:browser.version(),coldScriptBytes:{ split:compact,single:full },
    split:split.captures,single:single.captures,business:split.outcome },null,2));
} finally {
  await browser.close();
}
