import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openLedger } from '../handoff/ledger.js';

function base() {
  return { action:'start',category:'other',need:'ordinary',proof:'proof-0001',summary:'本地合成办理说明',
    revision:0,minute:1 };
}
function temporary(t) {
  const directory=mkdtempSync(join(tmpdir(),'contact-data-'));
  t.after(() => rmSync(directory,{ force:true,recursive:true }));
  return join(directory,'state.sqlite');
}

test('关闭并重开数据库后可找回原编号结果，顺序变化不算另一请求',t => {
  const file=temporary(t);
  let receipt;
  {
    const ledger=openLedger(file);
    try {
      receipt=ledger.accept('operation-0001',base()).receipt;
      ledger.accept('operation-0002',{ action:'claim',id:receipt.id,seat:'G1',minute:5,revision:1 });
      assert.equal(ledger.current().calls[receipt.id].claimed,5);
    } finally { ledger.close(); }
  }
  const reopened=openLedger(file);
  try {
    const sorted=Object.fromEntries(Object.entries(base()).reverse());
    assert.deepEqual(reopened.accept('operation-0001',sorted),{ same:true,receipt });
    assert.throws(() => reopened.accept('operation-0001',{ ...base(),summary:'内容已经变更' }),{ code:'reuse' });
    const state=reopened.current();
    assert.equal(state.calls[receipt.id].phase,'active');
    assert.equal(state.minute,5);
    assert.equal(state.revision,2);
    assert.equal(state.trail.length,2);
    assert.equal(state.next,2);
    assert.notEqual(state.calls[receipt.id].proof,base().proof);
  } finally { reopened.close(); }
});

test('两个数据库连接共同遵守修订号，失败后事务与编号都可以继续使用',t => {
  const file=temporary(t);
  const one=openLedger(file);
  const two=openLedger(file);
  try {
    const { receipt }=one.accept('operation-0001',base());
    const body={ action:'claim',id:receipt.id,seat:'G2',minute:3,revision:0 };
    assert.throws(() => two.accept('operation-0002',body),{ code:'stale' });
    assert.equal(two.current().revision,1);
    assert.equal(one.current().calls[receipt.id].seat,null);
    assert.equal(two.accept('operation-0002',{ ...body,revision:1 }).same,false);
    assert.equal(one.current().calls[receipt.id].seat,'G2');
    const early={ action:'resolve',id:receipt.id,seat:'G2',revision:2,minute:4,summary:'确认' };
    assert.throws(() => one.accept('operation-0003',early),{ code:'reply' });
    assert.equal(two.current().minute,3);
    two.accept('operation-0003',{ ...early,action:'reply' });
    assert.equal(one.current().calls[receipt.id].messages.length,2);
    one.accept('operation-0004',{ ...early,revision:3,minute:6 });
    assert.equal(two.current().calls[receipt.id].phase,'resolved');
    assert.equal(two.current().revision,4);
    assert.equal(two.current().trail.length,4);
  } finally {
    one.close();
    two.close();
  }
});
