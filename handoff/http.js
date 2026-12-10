import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { menu } from '../intake/service.js';
import { openLedger } from './ledger.js';
import { archive,customer,desk,pageFrom,supervision } from './projections.js';
import { exportPulse,pulse } from './review.js';
import { handoverDetail,shiftBoard,shiftPage } from './shifts.js';
import { transcript } from './transcript.js';
import { waitMarks } from './wait-marks.js';
import { Refusal,requireWhen } from './rules.js';

const script=/^\/js\/[a-zA-Z0-9_-]+\.js$/;
const page=/^\/(?:seat\/[GP][12]|report|evidence)?$/;

function send(res,body,status=200,type='application/json',headers={}) {
  res.writeHead(status,{ 'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...headers });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}
function readNumber(query,name) {
  if (!query.has(name)) return undefined;
  return /^\d+$/.test(query.get(name)) ? Number(query.get(name)) : NaN;
}
async function json(req) {
  requireWhen(/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''),
    'media','办理需要 JSON 请求',415);
  let size=0;
  const buffers=[];
  for await (const chunk of req.iterator({ destroyOnReturn:false })) {
    size+=chunk.length;
    if (size > 12000) {
      req.resume();
      throw new Refusal('oversize','说明超过办理上限',413);
    }
    buffers.push(chunk);
  }
  let data;
  try { data=JSON.parse(Buffer.concat(buffers).toString()); }
  catch { throw new Refusal('malformed','请求内容无法读取',400); }
  requireWhen(data && typeof data === 'object' && !Array.isArray(data),'malformed','需要办理内容对象',400);
  return data;
}
function projection(store,req,res,path,params) {
  const state=store.current();
  const id=params.get('id');
  if (path === '/api/home') return send(res,{ revision:state.revision,minute:state.minute,categories:menu() });
  if (path === '/api/customer') {
    const view=customer(state,id,req.headers['x-service-proof']);
    const tag='"customer-'+view.id+'-'+view.revision+'"';
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304,{ ETag:tag,'Cache-Control':'private, no-cache' });
      return res.end();
    }
    return send(res,view,200,'application/json',{ ETag:tag,'Cache-Control':'private, no-cache' });
  }
  if (path === '/api/seat') return send(res,desk(state,id));
  if (path === '/api/supervision') return send(res,supervision(state));
  if (path === '/api/shifts' || path === '/api/shift-board' || path === '/api/shift-review') {
    return send(res,shiftBoard(state));
  }
  if (path === '/api/handover' || path === '/api/handoff') return send(res,handoverDetail(state,id));
  if (path === '/api/archive') return send(res,archive(state,id));
  const version=readNumber(params,'version');
  if (path === '/api/customer-notes' || path === '/api/archive-notes') {
    const proof=path === '/api/customer-notes' ? req.headers['x-service-proof'] ?? '' : undefined;
    return send(res,transcript(state,id,{ proof,version,after:readNumber(params,'after'),size:readNumber(params,'size') }));
  }
  if (path === '/api/wait-marks') return send(res,waitMarks(state,{ version }));
  if (path === '/api/events') {
    const shift=params.get('shift');
    if (shift) return send(res,shiftPage(state,{ shift,version,after:readNumber(params,'after'),size:readNumber(params,'size') }));
    return send(res,pageFrom(state,{ id,version,after:readNumber(params,'after'),
      size:readNumber(params,'size') }));
  }
  if (path === '/api/pulse' || path === '/api/shift.csv') {
    const data=pulse(state,{ version,lane:params.get('lane'),from:readNumber(params,'from'),
      until:readNumber(params,'until') });
    return path.endsWith('.csv') ? send(res,exportPulse(data),200,'text/csv',
      { 'Content-Disposition':'attachment; filename="shift-review.csv"' }) : send(res,data);
  }
  throw new Refusal('path','未找到该受理入口',404);
}
async function route(store,folder,req,res) {
  const { pathname,searchParams }=new URL(req.url,'http://127.0.0.1');
  if (req.method === 'POST' && pathname === '/api/work') {
    const result=store.accept(req.headers['x-operation-id'],await json(req));
    return send(res,result.receipt,result.same ? 200 : 201);
  }
  requireWhen(req.method === 'GET','method','此入口不接受该操作',405);
  if (pathname.startsWith('/api/')) return projection(store,req,res,pathname,searchParams);
  if (script.test(pathname)) return send(res,await readFile(join(folder,pathname)),200,'text/javascript',
    { 'Cache-Control':'public, max-age=31536000, immutable' });
  if (pathname === '/contact.css') return send(res,await readFile(join(folder,'contact.css')),200,'text/css');
  requireWhen(page.test(pathname),'path','未找到此工作台页面',404);
  return send(res,await readFile(join(folder,'index.html')),200,'text/html');
}
export function listen(folder,path=':memory:') {
  const book=openLedger(path);
  const app=createServer(async (req,res) => {
    try { await route(book,folder,req,res); }
    catch (error) {
      if (res.destroyed) return;
      const known=error instanceof Refusal;
      const missing=error.code === 'ENOENT';
      if (!known && !missing) console.error(error);
      send(res,{ code:known ? error.code : missing ? 'build' : 'internal',
        message:known ? error.message : missing ? '请先构建页面':'暂时无法受理',
        details:known ? error.details : undefined },known ? error.status : missing ? 404 : 500);
    }
  });
  app.on('close',() => book.close());
  return app;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file=resolve(process.env.CONTACT_DB || 'var/contact.db');
  mkdirSync(dirname(file),{ recursive:true });
  const app=listen(resolve(process.env.CONTACT_WEB || 'dist/split'),file);
  app.listen(Number(process.env.PORT || 4185),'127.0.0.1',() =>
    console.log('便民转接台 http://127.0.0.1:'+app.address().port));
}
