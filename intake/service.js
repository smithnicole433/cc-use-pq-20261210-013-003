export const services = {
  account: { name:'账单和退款', team:'payment', article:'查月账单',
    answer:'进入账单中心，选择月份，可查看本月摘要。异常扣费由人工核对。' },
  move: { name:'搬家迁移', team:'general', article:'变更服务地址',
    answer:'提前准备新服务地址。生效日以人工确认或本地办理页的结果为准。' },
  privacy: { name:'资料与隐私', team:'payment', article:'访问资料说明',
    answer:'需要人工确认可受理范围。请勿在本页填写真实证件、密码或支付资料。', direct:true },
  schedule: { name:'查服务时间', team:'general', article:'本地办理时间',
    answer:'工作日九点到十七点。等待接待的单据在同一链接可继续查看。' },
  complaint: { name:'投诉与反馈', team:'general', article:'人工登记投诉',
    answer:'投诉由人工登记，我们会保留提交时的类别和说明。', direct:true },
  other: { name:'其他服务', team:'general', article:'咨询人工',
    answer:'请直接进入人工接待。', direct:true },
};
export const lanes = { general:'综合受理', payment:'账务与资料' };
export const seats = {
  G1:{ name:'综合一席', lanes:['general'] },
  G2:{ name:'综合二席', lanes:['general'] },
  P1:{ name:'账务席', lanes:['payment'] },
};
export const phases = {
  self:'自助中', queued:'等待人工', active:'人工服务中', resolved:'已办结', left:'已离队',
};
export const events = {
  start:'开始咨询', retry:'补充自助', request:'转人工', closeSelf:'自助办结',
  abandon:'离开队列', claim:'人工接待', reply:'坐席记录', resolve:'人工办结',
  handoffBegin:'发起交班', handoffConfirm:'确认交接', handoffCancel:'取消交班',
  handoverBegin:'发起交班', handoverStart:'发起交班', shiftBegin:'发起交班',
  handoverConfirm:'确认交接', confirmHandover:'确认交接', shiftConfirm:'确认交接', shiftClose:'确认交接',
  handoverCancel:'取消交班', cancelHandover:'取消交班',
};

export function menu() {
  return Object.entries(services).map(([id, item]) => ({ id, label:item.name }));
}
