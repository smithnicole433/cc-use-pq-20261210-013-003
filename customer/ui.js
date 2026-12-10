export function make(tag,attributes={},...contents) {
  const element=document.createElement(tag);
  for (const [name,value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null && value !== false) element.setAttribute(name,value === true ? '' : value);
  }
  for (const content of contents.flat(Infinity)) if (content != null && content !== false) element.append(content);
  return element;
}
export const panel=(...items) => make('section',{ class:'panel' },items);
export const button=(label,type='button') => make('button',{ type },label);
export const link=(label,href) => make('a',{ href },label);
export const stateText=(value,problem) => make('p',{ role:problem ? 'alert':'status',class:problem ? 'error':'feedback' },value);
export const box=(name,value,options={}) => make('input',{ name,value,...options });
let counter=0;
export function field(label,control) {
  const id='control-'+(++counter);
  control.setAttribute('aria-labelledby',id);
  return make('label',{},make('span',{ id },label),control);
}
export function select(name,options,current) {
  const node=make('select',{ name },options.map(([value,label]) => make('option',{ value },label)));
  if (current != null) node.value=current;
  return node;
}
export function form(button,fields,handler) {
  const element=make('form',{},fields,button);
  element.addEventListener('submit',async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled=true;
    try { await handler(Object.fromEntries(new FormData(element))); }
    finally { button.disabled=false; }
  });
  return element;
}
export function table(title,headers,rows) {
  return make('div',{ class:'overflow',tabindex:0,role:'region','aria-label':title },make('table',{},
    make('caption',{},title),
    make('thead',{},make('tr',{},headers.map(value => make('th',{ scope:'col' },value)))),
    make('tbody',{},rows.map(row => make('tr',{},row.map(value => make('td',{},value ?? '—')))))));
}
export function minute(value) {
  if (value === null || value === undefined) return '—';
  return '第 '+value+' 分钟';
}
export function stats(rows) {
  return make('dl',{ class:'stats' },rows.map(([title,value]) =>
    make('div',{},make('dt',{},title),make('dd',{},value ?? '—'))));
}
