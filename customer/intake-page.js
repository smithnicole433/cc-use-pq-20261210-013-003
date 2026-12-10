import { box,button,field,form,make,panel,select,stateText } from './ui.js';

export function entryPanel(home,submit) {
  const category=select('category',home.categories.map(item => [item.id,item.label]));
  const need=select('need',[['ordinary','普通问题'],['urgent','需紧急办理'],['dispute','发生争议']]);
  const minute=box('minute',home.minute,{ type:'number',min:home.minute,max:1440,step:1,required:true });
  const summary=box('summary','',{ maxlength:160,required:true,placeholder:'简述需要办理的服务' });
  const content=form(button('开始咨询','submit'),[
    make('div',{ class:'fields' },field('咨询类别',category),field('办理情形',need),field('现场分钟',minute)),
    field('咨询说明',summary),
  ],data => submit({ ...data, minute:Number(data.minute), action:'start', revision:home.revision, proof:crypto.randomUUID() }));
  return panel(make('h2',{},'描述服务问题'),stateText('请使用演练内容，避免填写真实身份或支付资料。'),content);
}
