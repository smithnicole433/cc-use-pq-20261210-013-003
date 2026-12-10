import { copyFile,mkdir,readFile,writeFile } from 'node:fs/promises';
import { join,relative,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { rollup } from 'rollup';

function describe(chunk) {
  return {
    file:'/'+chunk.fileName,
    first:chunk.isEntry,
    modules:Object.entries(chunk.modules).filter(([,record]) => record.renderedLength)
      .map(([filename]) => relative(process.cwd(),filename)).sort(),
    dependencies:chunk.imports.map(name => '/'+name),
    deferred:chunk.dynamicImports.map(name => '/'+name),
    raw:Buffer.byteLength(chunk.code),
    brotli:brotliCompressSync(chunk.code).length,
  };
}

export function initialScripts(manifest) {
  const files=new Map(manifest.chunks.map(row => [row.file,row]));
  const visited=new Set();
  function visit(name) {
    if (visited.has(name)) return;
    visited.add(name);
    const details=files.get(name);
    if (!details) throw new Error('缺少构建产物 '+name);
    details.dependencies.forEach(visit);
  }
  visit(manifest.entry);
  return [...visited].map(name => files.get(name));
}

async function compile(graph,root,template,mode) {
  const folder=join(root,mode);
  await mkdir(folder,{ recursive:true });
  const { output }=await graph.write({
    dir:folder,format:'es',inlineDynamicImports:mode === 'single',
    entryFileNames:'js/contact-[hash].js',chunkFileNames:'js/[name]-[hash].js',
  });
  const chunks=output.filter(item => item.type === 'chunk').map(describe);
  const entry=chunks.find(item => item.first).file;
  const manifest={ entry,mode,chunks };
  const first=initialScripts(manifest);
  manifest.initial={ raw:first.reduce((sum,item) => sum+item.raw,0),
    brotli:first.reduce((sum,item) => sum+item.brotli,0),requests:first.length };
  await Promise.all([
    writeFile(join(folder,'index.html'),template.replace('__ENTRY__',entry)),
    writeFile(join(folder,'manifest.json'),JSON.stringify(manifest,null,2)+'\n'),
    copyFile('customer/contact.css',join(folder,'contact.css')),
  ]);
  return manifest;
}

export async function build(root='dist') {
  const template=await readFile('customer/index.html','utf8');
  const graph=await rollup({ input:'customer/boot.js' });
  try {
    const split=await compile(graph,root,template,'split');
    const single=await compile(graph,root,template,'single');
    return { split,single };
  } finally { await graph.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const builds=await build();
  for (const item of Object.values(builds)) console.log(item.mode,JSON.stringify(item.initial));
}
