import { link,make,minute,select,field,stateText,table } from './ui.js';
import { get,qs } from './http-client.js';

function waitingRows(items) {
  return table('所选时点未领取服务',['服务号','类别','等候','入队','级别'],
    items.map(row => [link(row.id,'/evidence?'+qs({ id:row.id })),row.category,row.waited+' 分钟',
      minute(row.arrived),row.priority ? '优先':'普通']));
}
function summary(view) {
  const byLane=table('等候队列汇总',['方向','当前等待','最长等候'],view.lanes.map(row =>
    [row.name,row.count,row.oldest == null ? '无' : row.oldest+' 分钟']));
  const bands=table('等候区间',['区间','等待服务数'],view.bands.map(row => [row.name,row.count]));
  return make('div',{ class:'fields' },byLane,bands);
}
export async function openQueue(place,version,signal) {
  const data=await get('wait-marks?'+qs({ version }),signal);
  if (signal.aborted) return;
  const options=[['','全部业务'],...data.lanes.map(row => [row.id,row.name])];
  const current=select('lane',options);
  const waiting=make('div');
  function refresh() {
    const list=data.queue.filter(row => !current.value || row.lane === current.value);
    waiting.replaceChildren(list.length ? waitingRows(list) : stateText('此范围没有未领取的服务。'));
  }
  current.addEventListener('change',refresh);
  refresh();
  place.replaceChildren(make('h2',{},'未领取时间核查'),make('p',{},'第 '+data.version+' 版 · '+minute(data.minute)),
    summary(data),field('查看队列',current),waiting);
}

