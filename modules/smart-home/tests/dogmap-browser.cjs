// SPDX-License-Identifier: AGPL-3.0-or-later
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui');
const M={name:'Pet',grid:{x0:-5,x1:15,y0:-15,y1:15,step:1},house:[[0,0],[10,0],[10,10],[0,10]],shed:[],plot:[[-5,-15],[15,-15],[15,15],[-5,15]],street:[],prior_areas:[],zones:[{name:'House',poly:[[0,0],[10,0],[10,10],[0,10]]},{name:'Yard',poly:[[-5,-15],[15,-15],[15,0],[-5,0]]}],prior:{house:3,plot:1,street:0.5,outside:0.001},model:{n:2,wall_db:5,floor_db:8,tag_z:0.45,sigma_db:7,threshold_db:-95,miss_sigma_db:7,p_random_miss:0.5,window_s:30,upstairs:true},receivers:[{id:'yard',name:'Yard',x:5,y:-10,z:0.5,A:-50}]};
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'home.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'home.css')});
 await page.evaluate(map=>{window.mode='good';window.coExt={ready:Promise.resolve({owner:false}),title(){},on(_,fn){window.refreshHome=fn},async call(op){const now=Date.now()/1000;if(window.mode===op)throw Error('offline');if(op==='home_state')return {entities:[],online:true,updated:now,serverNow:now,results:{}};if(op==='home_ble_map')return {map,rx:{yard:{online:true,pk:window.mode==='silent'?[]:[[now-1,-65]]}},fresh:true,serverNow:now};return {}}};},M);
 await page.addScriptTag({path:path.join(dir,'dogmap.js')});await page.addScriptTag({path:path.join(dir,'home.js')});
 await page.locator('[data-view=dog]').click();await page.waitForFunction(()=>document.querySelector('.dog-best').textContent.includes('оценка'));
 if(process.argv[2]){fs.mkdirSync(process.argv[2],{recursive:true});await page.locator('#dogmap').screenshot({path:path.join(process.argv[2],'probability-clouds.png')});}
 for(const mode of ['home_state','home_ble_map','silent']){
  await page.evaluate(m=>{window.mode=m;window.refreshHome()},mode);
  await page.waitForFunction(()=>document.querySelector('.dog-best').textContent.includes('неизвестно'));
  assert.equal(await page.locator('.dog-zones').isVisible(),false);
  assert.ok(!(await page.locator('#dogmap .small').first().textContent()).includes('на втором этаже'));
  await page.evaluate(()=>{window.mode='good';window.refreshHome()});
  await page.waitForFunction(()=>document.querySelector('.dog-best').textContent.includes('оценка'));
 }
 assert.deepEqual(errors,[]);console.log('PASS browser: receiver silence, home_state failure, map failure, recovery, no stale upstairs estimate');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
