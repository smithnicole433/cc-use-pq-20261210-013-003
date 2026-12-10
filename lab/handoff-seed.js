// 经正式 /api/work 入口播种“综合一席班界”叙事，供交班浏览器验收复用。
// 班界前：R00001（B）已被 G1 旧班领取并答复两轮、等待结果；
//         R00002（A）是刚到队首的紧急来件，尚未领取。
// 班界后：在同一叙事上完成 H0001 确认，G1-S1 关闭、G1-S2 开班，
//         B 作为接续件仍在办，A 仍在队列（两张冷开快照形态对称）。

export async function seedHandoff(origin, phase = 'before') {
  let revision = 0;
  let sequence = 0;
  const call = async body => {
    sequence += 1;
    const operation = 'handoff-seed-' + phase + '-op-' + String(sequence).padStart(3, '0');
    const response = await fetch(origin + '/api/work', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Operation-Id': operation },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error('播种失败 ' + response.status + ' ' + JSON.stringify(payload) + ' body=' + JSON.stringify(body));
    }
    revision = payload.revision;
    return payload;
  };

  const bProof = 'handoff-seed-proof-b-0001';
  const aProof = 'handoff-seed-proof-a-0002';
  const b = await call({ action:'start', category:'other', need:'ordinary', revision:0, minute:5,
    proof:bProof, summary:'合成来件 B：已由综合一席问过情况，正在等处理结果' });
  await call({ action:'claim', id:b.id, seat:'G1', revision:1, minute:10 });
  await call({ action:'reply', id:b.id, seat:'G1', revision:2, minute:12,
    summary:'旧班答复一：已询问并记录住户情况' });
  await call({ action:'reply', id:b.id, seat:'G1', revision:3, minute:14,
    summary:'旧班答复二：已核对服务方向并告知等待结果' });
  const a = await call({ action:'start', category:'schedule', need:'urgent', revision:4, minute:15,
    proof:aProof, summary:'合成来件 A：刚排到综合队首的紧急时间咨询' });

  const timeline = {
    b: b.id, a: a.id, seededRevision: revision,
    before: { revision:5, minute:15 },
  };

  if (phase === 'after') {
    await call({ action:'handoffBegin', seat:'G1', revision:5, minute:16,
      note:'旧班已答复两轮，B 在等转接结果；队首 A 为紧急咨询，请新班先接续 B 再领 A。' });
    const confirmed = await call({ action:'handoffConfirm', seat:'G1', handover:'H0001',
      shift:'G1-S1', revision:6, minute:18,
      note:'旧班已答复两轮，B 在等转接结果；队首 A 为紧急咨询，请新班先接续 B 再领 A。' });
    timeline.after = { revision: confirmed.revision, minute:18, handover:'H0001', shift:confirmed.shift };
  }
  return timeline;
}
