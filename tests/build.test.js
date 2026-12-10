import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build,initialScripts } from '../lab/build.js';
import { loadTotals,shiftScore } from '../lab/capture.js';

test('构建图分离首屏和人工、复盘，单包控制组使用同一代码',async t => {
  const root=await mkdtemp(join(tmpdir(),'contact-build-'));
  t.after(() => rm(root,{ force:true,recursive:true }));
  const { split,single }=await build(root);
  const initial=initialScripts(split);
  assert.equal(initial.length,split.initial.requests);
  assert.ok(initial.some(row => row.modules.includes('customer/visitor.js')));
  const deferred=['customer/seat.js','customer/report.js','customer/series.js','customer/transcript.js'];
  for (const filename of deferred) {
    assert.ok(split.chunks.some(row => row.modules.includes(filename)));
    assert.ok(single.chunks[0].modules.includes(filename));
    assert.equal(initial.some(row => row.modules.includes(filename)),false);
  }
  // 交班面板与班次复盘详情只在打开对应操作时才成块加载
  for (const filename of ['customer/handoff-panel.js','customer/shift-review.js']) {
    assert.ok(split.chunks.some(row => row.modules.includes(filename)));
    assert.ok(single.chunks[0].modules.includes(filename));
    assert.equal(initial.some(row => row.modules.includes(filename)),false);
  }
  assert.equal(single.chunks.length,1);
  assert.ok(split.initial.raw < single.initial.raw*.72);
  assert.ok(split.initial.brotli < single.initial.brotli*.72);
  // 初始入口脚本正文不得超过 18 KiB；综合席冷开图（入口+坐席主块）同样不超过
  const LIMIT=18*1024;
  assert.ok(split.initial.raw <= LIMIT,'入口初始脚本 '+split.initial.raw+' 字节超过 18 KiB');
  const files=new Map(split.chunks.map(row => [row.file,row]));
  const seatChunk=split.chunks.find(row => row.modules.includes('customer/seat.js'));
  const graph=new Set();
  (function visit(file) {
    if (graph.has(file)) return;
    graph.add(file);
    for (const dep of files.get(file).dependencies) visit(dep);
  })(seatChunk.file);
  const seatColdRaw=[...graph].reduce((sum,file) => sum+files.get(file).raw,0);
  assert.ok(seatColdRaw <= LIMIT,'综合席冷开脚本正文 '+seatColdRaw+' 字节超过 18 KiB');
  for (const manifest of [split,single]) {
    const folder=join(root,manifest.mode);
    const index=await readFile(join(folder,'index.html'),'utf8');
    assert.ok(index.includes(manifest.entry));
    assert.equal(index.includes('__ENTRY__'),false);
    assert.deepEqual(JSON.parse(await readFile(join(folder,'manifest.json'),'utf8')),manifest);
    for (const chunk of manifest.chunks) {
      const emitted=await readFile(join(folder,chunk.file));
      assert.equal(emitted.length,chunk.raw);
      assert.ok(chunk.brotli <= chunk.raw);
    }
  }
});

test('剖析分组保留缓存、数据和脚本的区别，布局按时间窗合并',() => {
  const records=loadTotals([
    { path:'/js/main.js',body:200,wire:600 },
    { path:'/js/chart.js',body:300,wire:0 },
    { path:'/api/pulse',body:320,wire:700 },
    { path:'/contact.css',body:140,wire:540 },
  ]);
  assert.equal(records.scripts.requests,2);
  assert.equal(records.scripts.wire,600);
  assert.equal(records.scripts.body,500);
  assert.deepEqual(records.data.paths,['/api/pulse']);
  assert.equal(records.data.wire,700);
  assert.equal(records.other.body,140);
  assert.equal(shiftScore([]),0);
  assert.ok(Math.abs(shiftScore([
    { at:2080,value:.05 },{ at:90,value:.03 },{ at:750,value:.04 },{ at:2560,value:.06 },
  ])-.11)<1e-9);
  assert.equal(shiftScore(Array.from({ length:7 },(_,i) => ({ at:i*900,value:1 }))),6);
});
