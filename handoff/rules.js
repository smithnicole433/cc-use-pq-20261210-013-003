export class Refusal extends Error {
  constructor(code,message,status,details) {
    super(message);
    this.code=code;
    this.status=status;
    this.details=details;
  }
}

export function requireWhen(value,code,message,status=422,details) {
  if (!value) throw new Refusal(code,message,status,details);
}
export function text(value,name,size=160) {
  requireWhen(typeof value === 'string' && value.trim() && value.trim().length <= size
    && !/[\u0000-\u001f\u007f]/.test(value),'words',name + '需要 1 至 ' + size + ' 个可见字符');
  return value.trim();
}
export function integer(value,name,min,max) {
  requireWhen(Number.isSafeInteger(value) && value >= min && value <= max,
    'number',name+'需要 '+min+' 至 '+max+' 的整数');
  return value;
}
export function entry(list,key,title) {
  requireWhen(typeof key === 'string' && Object.hasOwn(list,key),'missing','找不到'+title,404);
  return list[key];
}
export function requestId(value) {
  requireWhen(typeof value === 'string' && /^[0-9a-zA-Z-]{8,80}$/.test(value),
    'id','需要有效的操作编号');
  return value;
}
