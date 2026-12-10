export const qs=value => new URLSearchParams(value).toString();

export async function read(path,options={}) {
  const response=await fetch('/api/'+path,options);
  if (response.status === 304) return { view:null,etag:options.headers['If-None-Match'] };
  const view=await response.json();
  if (!response.ok) throw Object.assign(new Error(view.message),{ code:view.code,details:view.details });
  return { view,etag:response.headers.get('ETag') };
}
export async function get(path,signal) {
  return (await read(path,{ signal })).view;
}
export async function write(body,id=crypto.randomUUID()) {
  return (await read('work',{ method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':id },
    body:JSON.stringify(body) })).view;
}
