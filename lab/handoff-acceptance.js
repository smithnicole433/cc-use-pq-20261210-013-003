import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { listen } from '../handoff/http.js';
import { browserView } from './capture.js';
import { seedHandoff } from './handoff-seed.js';

const LIMIT = 18 * 1024; // 18 KiB
const ORIGIN_PORT = 0;

async function openServer(mode, phase) {
  const app = listen(resolve('dist', mode));
  await new Promise((ready, fail) => { app.once('error', fail); app.listen(ORIGIN_PORT, '127.0.0.1', ready); });
  const origin = 'http://127.0.0.1:' + app.address().port;
  const timeline = phase ? await seedHandoff(origin, phase) : null;
  return { app, origin, timeline, close: () => new Promise(done => app.close(done)) };
}
const btn = (page, name, exact = true) => page.getByRole('button', { name, exact });
const api = async (origin, path, init) => {
  const response = await fetch(origin + path, init);
  assert.equal(response.status, 200, path + ' -> ' + response.status);
  return response.json();
};
function metric(step, readyAt) {
  return {
    title: step.title, elapsedMs: step.elapsed, readyAtMs: readyAt ?? null,
    cls: step.cls, overflow: step.overflow, longTasks: step.long,
    scripts: { requests: step.scripts.requests, body: step.scripts.body, wire: step.scripts.wire, paths: step.scripts.paths },
    data: { requests: step.data.requests, body: step.data.body, paths: step.data.paths },
    otherBody: step.other.body,
  };
}

// 固定低速手机冷开综合席，等到第一个有效操作（接续答复按钮）可用为止。
async function coldMeasure(browser, origin, revision, label) {
  const view = await browserView(browser, { mobile: true });
  let readyAt;
  const step = await view.step(label, async page => {
    await page.goto(origin + '/seat/G1');
    await page.locator('[data-seat-revision="' + revision + '"]').waitFor();
    await btn(page, '记录人工答复').waitFor({ state: 'visible' });
    assert.equal(await btn(page, '记录人工答复').isEnabled(), true);
    await btn(page, '交班交接').waitFor({ state: 'visible' });
    readyAt = await page.evaluate(() => Math.round(performance.now()));
  }, { navigation: true });
  const report = await view.finish();
  await view.close();
  assert.deepEqual(report.faults, []);
  const m = metric(report.steps[0], readyAt);
  assert.equal(m.overflow, false, label + ' 出现横向溢出');
  assert.ok(m.cls < 0.1, label + ' 布局偏移过大: ' + m.cls);
  assert.ok(m.scripts.body <= LIMIT, label + ' 冷开脚本正文 ' + m.scripts.body + ' 超过 18 KiB');
  assert.ok(!m.scripts.paths.some(p => /\/js\/(handoff-panel|shift-review)-/.test(p)),
    label + ' 冷开时不应加载交班/复盘详情块: ' + m.scripts.paths);
  assert.ok(!m.data.paths.some(p => p === '/api/handover' || p === '/api/shifts'),
    label + ' 冷开时不应读取过去班次详情');
  assert.deepEqual(m.data.paths, ['/api/seat']);
  return m;
}

async function main() {
  const manifest = JSON.parse(await readFile(resolve('dist/split/manifest.json'), 'utf8'));
  const entryChunk = manifest.chunks.find(row => row.file === manifest.entry);
  assert.ok(entryChunk.raw <= LIMIT, '入口脚本 ' + entryChunk.raw + ' 字节超过 18 KiB');
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const summary = { budget: { entryRaw: entryChunk.raw, limit: LIMIT }, coldComparison: {}, uiFlow: {}, attribution: {}, reportLazy: {}, singleSmoke: {} };
  const servers = [];
  try {
    // 1) 班界前 / 班界后两张对称快照，固定低速网络冷开比较
    const beforeServer = await openServer('split', 'before'); servers.push(beforeServer);
    const afterServer = await openServer('split', 'after'); servers.push(afterServer);
    const before = await coldMeasure(browser, beforeServer.origin, 5, '班界前低速手机冷开综合席');
    const after = await coldMeasure(browser, afterServer.origin, 7, '班界后低速手机冷开综合席');
    summary.coldComparison = {
      before, after,
      delta: {
        elapsedMs: after.elapsedMs - before.elapsedMs,
        readyAtMs: (after.readyAtMs ?? 0) - (before.readyAtMs ?? 0),
        scriptsBody: after.scripts.body - before.scripts.body,
        dataBody: after.data.body - before.data.body,
        cls: Number((after.cls - before.cls).toFixed(5)),
      },
    };
    console.log('\n== 低速手机冷开综合席（390px / 85ms / 250KB·s / CPU×3）==');
    console.table([
      { 时点: '班界前', 到首操作_ms: before.readyAtMs, 总耗时_ms: before.elapsedMs, 脚本正文_B: before.scripts.body,
        数据_B: before.data.body, 请求数: before.scripts.requests + before.data.requests, CLS: Number(before.cls.toFixed(4)) },
      { 时点: '班界后', 到首操作_ms: after.readyAtMs, 总耗时_ms: after.elapsedMs, 脚本正文_B: after.scripts.body,
        数据_B: after.data.body, 请求数: after.scripts.requests + after.data.requests, CLS: Number(after.cls.toFixed(4)) },
    ]);

    // 2) 同一服务上用真实页面走完可操作交班 + 跨班接续 + 领单
    const desk = await openServer('split', 'before'); servers.push(desk);
    const stale = await browserView(browser, { mobile: false });
    await stale.step('旧班名单在班界前打开并保持', async page => {
      await page.goto(desk.origin + '/seat/G1');
      await page.locator('[data-seat-revision="5"]').waitFor();
      await btn(page, '记录人工答复').waitFor();
    }, { navigation: true });

    const phone = await browserView(browser, { mobile: true });
    const coldStep = await phone.step('手机冷开综合席', async page => {
      await page.goto(desk.origin + '/seat/G1');
      await page.locator('[data-seat-revision="5"]').waitFor();
      await btn(page, '记录人工答复').waitFor();
      await btn(page, '交班交接').waitFor();
    }, { navigation: true });
    await phone.step('点开交班面板并发起交班', async page => {
      await btn(page, '交班交接').click();
      await btn(page, '发起交班').waitFor();
      await btn(page, '发起交班').click();
      await page.locator('[data-seat-revision="6"]').waitFor();
      await btn(page, '确认交接').waitFor();
    });
    await phone.step('填写说明并确认交接（班界 18 分钟）', async page => {
      await page.locator('.handoff-slot textarea[name="note"]').fill(
        '旧班已答复两轮，B 在等转接结果；队首 A 为紧急咨询，请新班先接续 B 再领 A。');
      await page.locator('.handoff-slot input[name="minute"]').fill('18');
      await btn(page, '确认交接').click();
      await page.locator('[data-seat-revision="7"]').waitFor();
      const badge = await page.locator('.shift-badge').textContent();
      assert.match(badge, /第 2 班/);
      await page.getByText('本班接手的交接单 H0001').waitFor();
      const line = await page.locator('.handover-received-line').textContent();
      assert.ok(line.includes('R00001') && line.includes('R00002'), line);
    });
    await phone.step('新班接续半谈咨询 B 并记录答复', async page => {
      await page.getByLabel('人工回复').fill('新班接续：已核实转接结果，继续办理');
      await page.getByLabel('答复分钟').fill('19');
      await btn(page, '记录人工答复').click();
      await page.locator('[data-seat-revision="8"]').waitFor();
      const table = page.getByRole('table', { name: '咨询上下文' });
      await table.getByText('新班接续：已核实转接结果，继续办理').waitFor();
      assert.ok((await table.innerText()).includes('第 2 班'));
    });
    await phone.step('新班办结 B', async page => {
      await page.getByLabel('办理结果').fill('跨班接续完成，转接结果已告知住户');
      await page.getByLabel('办结分钟').fill('20');
      await btn(page, '确认办结').click();
      await page.locator('[data-seat-revision="9"]').waitFor();
      await btn(page, '领取队首').waitFor({ state: 'visible' });
      assert.equal(await btn(page, '领取队首').isEnabled(), true);
    });
    await phone.step('新班领取队首 A 并办结', async page => {
      await btn(page, '领取队首').click();
      await page.locator('[data-seat-revision="10"]').waitFor();
      await page.getByRole('heading', { name: '正在接待 R00002' }).waitFor();
      await page.getByLabel('人工回复').fill('队首紧急咨询已受理并答复时间安排');
      await page.getByLabel('答复分钟').fill('21');
      await btn(page, '记录人工答复').click();
      await page.locator('[data-seat-revision="11"]').waitFor();
      await page.getByLabel('办理结果').fill('时间与服务安排已答复');
      await page.getByLabel('办结分钟').fill('22');
      await btn(page, '确认办结').click();
      await page.locator('[data-seat-revision="12"]').waitFor();
      await page.getByText('本坐席暂未接待。').waitFor();
    });
    const phoneReport = await phone.finish();
    await phone.close();
    assert.deepEqual(phoneReport.faults, []);
    assert.ok(phoneReport.steps.every(row => !row.overflow));
    const panelStep = phoneReport.steps.find(row => row.title === '点开交班面板并发起交班');
    assert.ok(panelStep.scripts.paths.some(p => /\/js\/handoff-panel-/.test(p)), '交班面板块应在点击后才加载');
    assert.ok(!phoneReport.steps[0].scripts.paths.some(p => /handoff-panel/.test(p)), '冷开不应加载交班面板块');
    summary.uiFlow = {
      phoneSteps: phoneReport.steps.map(row => ({ title: row.title, elapsedMs: row.elapsed, cls: row.cls, overflow: row.overflow })),
      handoffChunkLoadedOnClick: panelStep.scripts.paths.filter(p => /handoff-panel/.test(p)),
    };

    // 3) 班界前打开的旧名单在最新版次后提交：必须被版次围栏拒绝并自动重读
    await stale.step('陈旧名单提交旧答复被拒并自动刷新', async page => {
      await page.getByLabel('人工回复').fill('旧班迟到答复-不得入账');
      await page.getByLabel('答复分钟').fill('17');
      await btn(page, '记录人工答复').click();
      await page.getByRole('alert').filter({ hasText: '请读取最新结果' }).waitFor({ timeout: 10000 });
      await page.locator('[data-seat-revision="12"]').waitFor();
    });
    const staleReport = await stale.finish();
    await stale.close();
    assert.deepEqual(staleReport.faults, []);
    const notes = await api(desk.origin, '/api/archive-notes?id=R00001&size=30');
    assert.ok(!notes.rows.some(row => row.body.includes('旧班迟到答复')), '陈旧答复不得入账');
    summary.staleRoster = { rejected: true, autoRefreshedRevision: 12, faults: staleReport.faults };

    // 4) 服务端归因核对
    const bArchive = await api(desk.origin, '/api/archive?id=R00001');
    const aArchive = await api(desk.origin, '/api/archive?id=R00002');
    const board = await api(desk.origin, '/api/shifts');
    const g1 = board.shifts.filter(row => row.seat === 'G1');
    assert.equal(bArchive.claimedShiftNo, 1);
    assert.equal(bArchive.resolvedShiftNo, 2);
    assert.equal(bArchive.handover.handover, 'H0001');
    assert.equal(aArchive.claimedShiftNo, 2);
    assert.equal(aArchive.firstWait, 5); // 领取第 20 分钟 - 原入队第 15 分钟
    assert.deepEqual(g1[0].started, ['R00001']);
    assert.equal(g1[0].closed, 18);
    assert.deepEqual(g1[1].started, ['R00002']);
    assert.deepEqual(g1[1].continued, ['R00001']);
    assert.deepEqual(g1[1].resolved, ['R00001', 'R00002']);
    const s1Evidence = await api(desk.origin, '/api/events?shift=G1-S1&version=12&size=20');
    assert.ok(s1Evidence.items.some(row => row.action === 'handoffConfirm'));
    assert.ok(s1Evidence.items.every(row => row.shift === 'G1-S1'));
    summary.attribution = {
      B: { claimedShiftNo: bArchive.claimedShiftNo, resolvedShiftNo: bArchive.resolvedShiftNo },
      A: { claimedShiftNo: aArchive.claimedShiftNo, firstWait: aArchive.firstWait },
      G1: g1.map(row => ({ id: row.id, status: row.status, started: row.started,
        inherited: row.inherited, continued: row.continued, resolved: row.resolved })),
      s1EvidenceActions: s1Evidence.items.map(row => row.action),
    };

    // 5) 复盘页：班次交接详情与过去班次原据按需读取
    const audit = await browserView(browser, { mobile: false });
    await audit.step('复盘首页只显示摘要', async page => {
      await page.goto(desk.origin + '/report');
      await page.getByRole('heading', { name: '班次复盘' }).waitFor();
    }, { navigation: true });
    await audit.step('打开班次交接与归因看板', async page => {
      await btn(page, '查看班次交接与归因').click();
      const table = page.getByRole('table', { name: '班次交接与归因' });
      await table.waitFor();
      const text = await table.innerText();
      assert.ok(text.includes('综合一席') && text.includes('第 1 班') && text.includes('R00001'));
      assert.ok(text.includes('R00002'));
    });
    await audit.step('查看第 1 班原据', async page => {
      await btn(page, '查看综合一席第1班原据').click();
      const table = page.getByRole('table', { name: '班次原据' });
      await table.waitFor();
      await table.getByText('确认交接').waitFor();
      const text = await table.innerText();
      assert.ok(text.includes('发起交班') && text.includes('人工接待'));
      assert.ok(!text.includes('新班接续'));
    });
    await audit.step('查看交接单 H0001 原据详情', async page => {
      await btn(page, '交接单 H0001').first().click();
      await page.getByRole('heading', { name: '交接单 H0001' }).waitFor();
      await page.getByText('旧班已答复两轮').waitFor();
      const table = page.getByRole('table', { name: '交接责任边界' });
      const text = await table.innerText();
      assert.ok(text.includes('R00001') && text.includes('R00002'));
      assert.ok(text.includes('3 分钟（按原入队）'));
    });
    const auditReport = await audit.finish();
    await audit.close();
    assert.deepEqual(auditReport.faults, []);
    const byTitle = Object.fromEntries(auditReport.steps.map(row => [row.title, row]));
    assert.ok(!byTitle['复盘首页只显示摘要'].scripts.paths.some(p => /shift-review/.test(p)));
    assert.ok(!byTitle['复盘首页只显示摘要'].data.paths.includes('/api/shifts'));
    assert.ok(byTitle['打开班次交接与归因看板'].scripts.paths.some(p => /shift-review-/.test(p)));
    assert.ok(byTitle['打开班次交接与归因看板'].data.paths.includes('/api/shifts'));
    assert.ok(byTitle['查看第 1 班原据'].data.paths.includes('/api/events'));
    assert.ok(byTitle['查看交接单 H0001 原据详情'].data.paths.includes('/api/handover'));
    summary.reportLazy = auditReport.steps.map(row => ({ title: row.title,
      scripts: row.scripts.paths.filter(p => /shift-review|handoff-panel/.test(p)),
      data: row.data.paths }));

    // 6) 整包对照组（single，动态导入被内联）同样可完成交接
    const single = await openServer('single', 'before'); servers.push(single);
    const singleView = await browserView(browser, { mobile: false });
    await singleView.step('整包构建完成页面交接', async page => {
      await page.goto(single.origin + '/seat/G1');
      await page.locator('[data-seat-revision="5"]').waitFor();
      await btn(page, '交班交接').click();
      await btn(page, '发起交班').waitFor();
      await btn(page, '发起交班').click();
      await page.locator('[data-seat-revision="6"]').waitFor();
      await page.locator('.handoff-slot input[name="minute"]').fill('18');
      await btn(page, '确认交接').click();
      await page.locator('[data-seat-revision="7"]').waitFor();
      assert.match(await page.locator('.shift-badge').textContent(), /第 2 班/);
    }, { navigation: true });
    const singleReport = await singleView.finish();
    await singleView.close();
    assert.deepEqual(singleReport.faults, []);
    summary.singleSmoke = { ok: true, faults: singleReport.faults };

    mkdirSync(resolve('var'), { recursive: true });
    writeFileSync(resolve('var/handoff-acceptance.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log('\n== 交接归因 ==');
    console.log(JSON.stringify(summary.attribution, null, 2));
    console.log('\n交接浏览器验收全部通过；指标已写入 var/handoff-acceptance.json');
    console.log(JSON.stringify({ coldComparison: summary.coldComparison, reportLazy: summary.reportLazy,
      staleRoster: summary.staleRoster, singleSmoke: summary.singleSmoke }, null, 2));
  } finally {
    for (const server of servers) await server.close().catch(() => {});
    await browser.close();
  }
}

main().catch(error => {
  console.error('交接验收失败：', error);
  process.exitCode = 1;
});
