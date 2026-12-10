import { button,make,minute,select,field,stateText,table } from './ui.js';
import { get,qs } from './http-client.js';

const labels={ general:'综合受理',payment:'账务与资料' };
const phases={ self:'自助中',queued:'等待中',active:'人工中',resolved:'已办结',left:'已离队',handover:'交接边界' };
function rows(list) {
  return table('冻结后的查证范围',['版次','服务号','发生时点','队列','动作','状态','坐席'],
    list.map(row => [row.seq,row.id,minute(row.minute),labels[row.lane],row.label,phases[row.phase],row.seat]));
}

export async function expand(area,version,signal) {
  const records=make('div');
  const feedback=make('div',{ 'aria-live':'polite' });
  const info=make('p',{},'原据截止第 '+version+' 版');
  const selector=select('page',[['8','每页 8 条'],['16','每页 16 条'],['32','每页 32 条']]);
  const more=button('继续核对原据');
  let cursor=0;
  let values=[];
  let callNumber=0;

  async function read(after, reset) {
    const number=++callNumber;
    more.disabled=true;
    try {
      const result=await get('events?'+qs({ version,after,size:selector.value }),signal);
      if (signal.aborted || number !== callNumber) return;
      values=reset ? result.items : [...values,...result.items];
      cursor=result.next;
      feedback.replaceChildren();
      records.replaceChildren(values.length ? rows(values) : stateText('当前版本没有登记。'));
      more.hidden=cursor === null;
      info.textContent='原据截止第 '+version+' 版，已显示 '+values.length+' 条。';
    } catch (error) {
      if (!signal.aborted && number === callNumber) feedback.replaceChildren(stateText(error.message,true));
    } finally {
      if (number === callNumber) more.disabled=false;
    }
  }
  selector.addEventListener('change',() => read(0,true));
  more.addEventListener('click',() => cursor !== null && read(cursor,false));
  area.replaceChildren(info,field('原据页长',selector),feedback,records,more);
  await read(0,true);
}
