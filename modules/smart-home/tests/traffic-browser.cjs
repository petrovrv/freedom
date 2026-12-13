const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui'),out=path.resolve(process.argv[2]||'test-artifacts');fs.mkdirSync(out,{recursive:true});
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 for(const initial of [{offline:false,vw:390},{offline:true,vw:390},{offline:true,vw:1440}]){
 const page=await browser.newPage({viewport:{width:390,height:160}}),errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'header.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'header.css')});
 await page.evaluate(initial=>{
  window.state='unknown';window.refresh=null;window.sizes=[];const callbacks={};
  window.coExt={ready:Promise.resolve({owner:false,vw:initial.vw}),size(w,h){window.sizes.push([w,h])},navigate(){},on(t,fn){callbacks[t]=fn},
   async call(op){if(initial.offline)throw Error('offline');if(op==='home_state')return {entities:[]};return {map:{},fresh:true}},testContext:ctx=>callbacks.context(ctx)};
  window.dogMap={view(box){box.innerHTML='<canvas width="64" height="28"></canvas>';return {update(){return {name:'Pet',traffic:window.state,located:state!=='unknown'}}}}};
  // Capture scheduled refresh, without a real service or a long wait per state.
  window.setTimeout=fn=>{window.refresh=fn;return 1};window.clearTimeout=()=>{};
 },initial);
 await page.addScriptTag({path:path.join(dir,'header.js')});
 await page.waitForFunction(()=>window.refresh);
 assert.equal(await page.evaluate(()=>sizes.at(-1)[0]>0&&sizes.at(-1)[1]>0),true,'host receives nonzero startup size');
 if(initial.offline){assert.equal(await page.locator('#pet-light').getAttribute('data-state'),'unknown');assert.deepEqual(errors,[]);await page.close();continue;}
 const colors={unknown:'rgb(220, 38, 38)',outside:'rgb(250, 204, 21)',front:'rgb(249, 115, 22)',home:'rgb(22, 163, 74)'};
 for(const [state,color] of Object.entries(colors)){
  await page.evaluate(async s=>{window.state=s;await window.refresh()},state);
  assert.equal(await page.locator('#pet-light').getAttribute('data-state'),state);
  assert.equal(await page.locator('#pet-light').evaluate(e=>getComputedStyle(e,'::before').backgroundColor),color);
  assert.equal(await page.locator('#mini').isVisible(),false);
  assert.ok((await page.locator('#home').getAttribute('aria-label')).includes(await page.locator('#pet-light').textContent()));
  await page.screenshot({path:path.join(out,`traffic-${state}.png`)});
 }
 await page.evaluate(()=>coExt.testContext({vw:1440}));assert.equal(await page.locator('#mini').isVisible(),true);assert.equal(await page.locator('#pet-light').isVisible(),false);
 await page.evaluate(()=>coExt.testContext({vw:390}));assert.equal(await page.locator('#pet-light').isVisible(),true);
 await page.evaluate(async()=>{coExt.call=async()=>{throw Error('offline')};await window.refresh()});
 assert.equal(await page.locator('#pet-light').getAttribute('data-state'),'unknown');
 assert.equal(await page.evaluate(()=>sizes.at(-1)[0]>0&&sizes.at(-1)[1]>0),true,'offline unknown light retains nonzero host size');
 assert.deepEqual(errors,[]);console.log('PASS traffic browser: four colors/labels, resize both ways, failed reads become unknown; synthetic screenshots');
 await page.close();
 }
 console.log('PASS host iframe sizing: normal, mobile offline startup, desktop offline startup');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
