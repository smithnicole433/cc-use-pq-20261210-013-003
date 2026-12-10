import { visitor } from './visitor.js';
import { link,make,stateText } from './ui.js';

const path=location.pathname;
const content=document.querySelector('#content');
const navigation=document.querySelector('#navigation');
const report=path === '/report' || path === '/evidence';
const seat=/^\/seat\/([GP][12])$/.exec(path);
const browser=new AbortController();
addEventListener('pagehide',() => browser.abort(),{ once:true });
addEventListener('pageshow',event => { if (event.persisted) location.reload(); });

navigation.replaceChildren(link('便民咨询','/'),
  make('nav',{ 'aria-label':'工作入口' },link('综合坐席','/seat/G1'),
    link('账务坐席','/seat/P1'),link('班次复盘','/report')));
async function open() {
  if (seat) return (await import('./seat.js')).show(content,seat[1],browser.signal);
  if (report) return (await import('./report.js')).show(content,path,browser.signal);
  return visitor(content,browser.signal);
}
open().catch(error => {
  if (!browser.signal.aborted) content.replaceChildren(stateText(error.message,true));
});
