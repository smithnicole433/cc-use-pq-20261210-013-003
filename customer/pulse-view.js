import { box,button,field,form,link,make,panel,select,stateText,table } from './ui.js';
import { get,qs } from './http-client.js';

const lengths=[['','全站'],['general','综合受理'],['payment','账务与资料']];
const measures=[['requests','请求入队'],['claims','坐席领取'],['left','主动离队'],['resolved','人工办结']];

function rows(data) {
  return table('时段接待流水',['段首分钟','入队','领取','离队','办结','段首等待','段尾等待'],
    data.bins.map(r => [r.start,r.requests,r.claims,r.left,r.resolved,r.waitingBefore,r.waitingAfter]));
}
export async function pulseView(target,version,through,signal) {
  const area=make('div');
  const reply=make('div',{ 'aria-live':'polite' });
  const from=box('from',Math.max(0,through-90),{ type:'number',min:0,max:through,required:true });
  const until=box('until',through,{ type:'number',min:0,max:through,required:true });
  const lanes=select('lane',lengths);
  const apply=form(button('查看时间范围','submit'),[
    make('div',{ class:'fields' },field('起始分钟',from),field('结束分钟',until),field('业务队列',lanes)),
  ],query);
  target.replaceChildren(make('h2',{},'班次时段对照'),apply,reply,area);
  async function query(values) {
    try {
      const params={ ...values,version };
      const data=await get('pulse?'+qs(params),signal);
      if (signal.aborted) return;
      const chart=make('div');
      const show=button('绘制接待走势');
      const canvas=make('canvas',{ width:920,height:280,role:'img' });
      const level=select('type',measures);
      show.addEventListener('click',async () => {
        show.disabled=true;
        try {
          const { paint }=await import('./series.js');
          if (signal.aborted) return;
          const draw=() => paint(canvas,data.bins,level.value);
          level.addEventListener('change',draw);
          draw();
          chart.replaceChildren(field('曲线内容',level),canvas);
          show.hidden=true;
        } catch (error) {
          if (!signal.aborted) chart.replaceChildren(stateText(error.message,true));
        } finally { show.disabled=false; }
      });
      reply.replaceChildren();
      area.replaceChildren(rows(data),make('div',{ class:'actions' },
        show,link('下载此范围 CSV','/api/shift.csv?'+qs(params))),chart);
    } catch (error) {
      if (!signal.aborted) reply.replaceChildren(stateText(error.message,true));
    }
  }
  await query({ from:from.value,until:until.value,lane:lanes.value });
}
