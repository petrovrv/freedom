// SPDX-License-Identifier: AGPL-3.0-or-later
// ВКЛ/ВЫКЛ badge of a manual radiator on the plan (0.18.1, dashboard "active"). Run: node tests/onoff-browser.cjs [preview.json out.png]
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui'),[preview,shot]=process.argv.slice(2);
const plan={floors:[{id:'0',name:'Ground',w:10,h:8,outline:[],lines:[],labels:[],rooms:[{name:'Living',room:'Living',x:0,y:0,w:10,h:8}]}]};
const rad=active=>({id:'binary_sensor.rad',name:'Radiator',room:'Living',kind:'sensor',state:'on',attrs:{device_class:'heat'},actions:[],at:[5,0.3],length:2,...(active===undefined?{}:{active})});
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 const page=await browser.newPage({viewport:{width:1300,height:1500}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'home.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'home.css')});
 const state=preview?JSON.parse(fs.readFileSync(preview,'utf8')):{entities:[rad(true)],plan};
 await page.evaluate(st=>{window.st=st;window.coExt={ready:Promise.resolve({owner:true}),title(){},on(_,fn){window.refreshHome=fn},async call(op){const now=Date.now()/1000;
  if(op==='home_state')return {...window.st,online:!window.st.offline,updated:now,serverNow:now,results:{}};return {}}};},state);
 await page.addScriptTag({path:path.join(dir,'i18n.js')});await page.addScriptTag({path:path.join(dir,'pair.js')});await page.addScriptTag({path:path.join(dir,'dogmap.js')});await page.addScriptTag({path:path.join(dir,'home.js')});
 if(preview){await page.waitForSelector('.radiator-onoff:not(:empty)');await page.locator('.radiator-onoff').first().scrollIntoViewIfNeeded();
  await page.screenshot({path:shot,fullPage:true});console.log('preview',shot);return;}
 const badge=page.locator('.radiator-onoff'),btn=page.locator('button.radiator');
 const set=async v=>{await page.evaluate(r=>{window.st.entities=[r];window.refreshHome()},rad(v));await page.waitForTimeout(2300);await page.evaluate(()=>window.refreshHome());};
 await page.waitForFunction(()=>document.querySelector('.radiator-onoff')?.textContent==='ВКЛ');
 assert.match(await badge.getAttribute('class'),/\bon\b/);assert.doesNotMatch(await btn.getAttribute('class'),/\boff\b/);
 assert.match(await btn.getAttribute('title'),/ВКЛ \(дом греет комнату/);
 await set(false);await page.waitForFunction(()=>document.querySelector('.radiator-onoff')?.textContent==='ВЫКЛ');
 assert.match(await btn.getAttribute('class'),/\bheating\b/);assert.match(await btn.getAttribute('title'),/ВЫКЛ \(подача минимальная/);  // still warms at a low flow
 await set(null);await page.waitForFunction(()=>document.querySelector('.radiator-onoff')?.textContent==='?');
 await set(undefined);await page.waitForFunction(()=>!document.querySelector('.radiator-onoff'));  // no "active" in the config: no badge
 await set(true);await page.waitForFunction(()=>document.querySelector('.radiator-onoff')?.textContent==='ВКЛ');  // key appears later: plan rebuilt
 await page.evaluate(()=>{window.st.offline=true;window.refreshHome()});await page.waitForTimeout(2300);await page.evaluate(()=>window.refreshHome());
 await page.waitForFunction(()=>document.querySelector('.radiator-onoff')?.textContent==='?');  // stale data: unknown, not a remembered ВКЛ
 await page.evaluate(()=>{delete window.st.offline;window.refreshHome()});
 await page.evaluate(r=>{window.st.entities=[r];window.refreshHome()},{...rad(false),at:[0.3,4]});await page.waitForTimeout(2300);await page.evaluate(()=>window.refreshHome());
 await page.waitForFunction(()=>document.querySelector('.radiator-position.vertical')&&document.querySelector('.radiator-onoff.side')?.textContent==='ВЫКЛ');  // radiator on a side wall
 assert.deepEqual(errors,[]);console.log('PASS on/off badge: ВКЛ, ВЫКЛ (radiator keeps its heat colour), unknown, absent, appears later, stale, side wall');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
