import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execute,initial } from '../handoff/actions.js';

export function scenario() {
  let state=initial();
  const credentials=new Map();
  function body(action,fields={}) {
    const proof=credentials.get(fields.id);
    return { action,minute:state.minute,revision:state.revision,...(proof ? { proof } : {}),...fields };
  }
  function step(action,data) {
    const result=execute(state,body(action,data));
    state=result.state;
    return result.receipt;
  }
  function start(category,need='ordinary',minute=state.minute) {
    const proof=randomUUID();
    const receipt=step('start',{ proof,category,need,minute,summary:'合成服务问题' });
    credentials.set(receipt.id,proof);
    return receipt.id;
  }
  function reject(action,data,code,status) {
    const before=state;
    assert.throws(() => step(action,data),error => error.code === code && (!status || error.status === status));
    assert.equal(state,before);
  }
  return { read:() => state,proof:id => credentials.get(id),body,step,start,reject };
}
