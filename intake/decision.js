import { services } from './service.js';

export function classify(category, need) {
  const record = services[category];
  if (need === 'urgent') return { queue:true, rank:0, reason:'紧急需要人工', lane:record.team };
  if (need === 'dispute') return { queue:true, rank:0, reason:'业务争议需要人工', lane:record.team };
  if (record.direct) return { queue:true, rank:1, reason:'此类需要人工', lane:record.team };
  return { queue:false, rank:1, reason:null, lane:record.team };
}

export function guide(category) {
  const { article, answer } = services[category];
  return { article, answer };
}

export function neededAfter(answerCount) {
  return answerCount >= 2;
}
