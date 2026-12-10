function installObservers() {
  performance.setResourceTimingBufferSize(500);
  window.contactTiming={ shift:[],long:[],paint:[] };
  for (const [type,group] of [['layout-shift','shift'],['longtask','long'],['paint','paint']]) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (type === 'layout-shift' && entry.hadRecentInput) continue;
        window.contactTiming[group].push({
          at:entry.startTime,value:entry.value ?? entry.duration,name:entry.name,
        });
      }
    }).observe({ type,buffered:true });
  }
}

export function shiftScore(shifts) {
  let windowStart=-Infinity;
  let previous=-Infinity;
  let total=0;
  let maximum=0;
  for (const { at,value } of shifts.toSorted((a,b) => a.at-b.at)) {
    if (at-windowStart > 5000 || at-previous > 1000) {
      windowStart=at;
      total=0;
    }
    previous=at;
    total+=value;
    maximum=Math.max(total,maximum);
  }
  return maximum;
}
export function loadTotals(resources) {
  const groups={ scripts:[],data:[],other:[] };
  for (const row of resources) {
    const key=row.path.startsWith('/js/') ? 'scripts' : row.path.startsWith('/api/') ? 'data' : 'other';
    groups[key].push(row);
  }
  return Object.fromEntries(Object.entries(groups).map(([key,rows]) => [key,{
    requests:rows.length,
    body:rows.reduce((sum,row) => sum+row.body,0),
    wire:rows.reduce((sum,row) => sum+row.wire,0),
    paths:rows.map(row => row.path),
  }]));
}

async function inPage(page,mark) {
  return page.evaluate(async from => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const select=key => window.contactTiming[key].filter(row => row.at >= from);
    const resources=performance.getEntriesByType('resource').filter(row => row.startTime >= from)
      .map(row => ({
        path:new URL(row.name).pathname,body:row.encodedBodySize,wire:row.transferSize,
      }));
    return {
      elapsed:Math.round(performance.now()-from),resources,
      shift:select('shift'),long:select('long'),paint:select('paint'),
      overflow:document.documentElement.scrollWidth > innerWidth,
    };
  },mark);
}
function coverageRows(profile) {
  return profile.filter(row => new URL(row.url).pathname.startsWith('/js/')).map(row => {
    const blocks=row.functions.flatMap(fn => fn.ranges);
    return { path:new URL(row.url).pathname,functions:row.functions.length,
      used:row.functions.filter(fn => fn.ranges[0]?.count > 0).length,
      unusedBlocks:blocks.filter(block => !block.count).length };
  });
}

export async function browserView(browser,{ mobile=false }={}) {
  const context=await browser.newContext({
    viewport:mobile ? { width:390,height:844 } : { width:1240,height:900 },
    isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1,acceptDownloads:true,
  });
  await context.addInitScript(installObservers);
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const session=await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Performance.enable');
  await session.send('Network.clearBrowserCache');
  if (mobile) {
    await session.send('Network.emulateNetworkConditions',{
      offline:false,latency:85,downloadThroughput:250000,uploadThroughput:90000,
    });
    await session.send('Emulation.setCPUThrottlingRate',{ rate:3 });
  }
  await page.coverage.startJSCoverage({ resetOnNavigation:false });
  const faults=[];
  const steps=[];
  page.on('pageerror',error => faults.push(error.message));
  async function step(title,action,{ navigation=false }={}) {
    const mark=navigation ? 0 : await page.evaluate(() => performance.now());
    let outcome;
    try { outcome=await action(page); }
    catch (error) {
      const display=await page.locator('main').innerText().catch(() => '');
      throw new Error(title+' · '+display.slice(0,900),{ cause:error });
    }
    const result=await inPage(page,mark);
    steps.push({ title,elapsed:result.elapsed,overflow:result.overflow,cls:shiftScore(result.shift),
      long:result.long.map(row => Math.round(row.value)),paints:result.paint.map(row => [row.name,Math.round(row.at)]),
      ...loadTotals(result.resources) });
    return outcome;
  }
  async function finish() {
    const execution=coverageRows(await page.coverage.stopJSCoverage());
    const stats=await session.send('Performance.getMetrics');
    return { steps,faults,execution,engine:stats.metrics.filter(row =>
      /^(ScriptDuration|TaskDuration|LayoutDuration|JSHeapUsedSize)$/.test(row.name)) };
  }
  return { page,step,finish,close:() => context.close() };
}
