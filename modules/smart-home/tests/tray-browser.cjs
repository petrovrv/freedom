// SPDX-License-Identifier: AGPL-3.0-or-later
// Quick switch in the tray (0.18.0, dashboard "tray"). Run: node tests/tray-browser.cjs [out.png]
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui'),[shot]=process.argv.slice(2);
const sw=(state,extra)=>({id:'switch.lounge',name:'Lounge in use',room:'Living',kind:'switch',state,attrs:{},actions:['turn_on','turn_off'],tray:'lounge',...extra});
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 const page=await browser.newPage({viewport:{width:400,height:80}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'header.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'header.css')});
 await page.evaluate(()=>{window.st={online:true,results:{},entities:[]};window.calls=[];
  window.coExt={ready:Promise.resolve({owner:false}),size(){},navigate(){},on(){},async call(op,a){window.calls.push([op,a]);
   if(op==='home_state')return JSON.parse(JSON.stringify(window.st));
   if(op==='home_control'){if(window.failNext){window.failNext=false;return {error:'home_offline'};}return {id:'cmd-'+window.calls.length};}
   return {error:'no_map'};}};
  window.dogMap={view(){return {update(){return {located:false}}}}};});
 await page.evaluate(s=>{window.st.entities=[s,{...s,id:'switch.other',tray:undefined},{...s,id:'switch.bad_icon',tray:'rocket'},{...s,id:'light.no_off',actions:['turn_on']}]},sw('off'));
 await page.addScriptTag({path:path.join(dir,'header.js')});
 const btn=page.locator('.tray-btn');
 await page.waitForFunction(()=>document.querySelectorAll('.tray-btn').length===1);
 assert.match(await btn.getAttribute('class'),/\boff\b/);assert.match(await btn.getAttribute('title'),/выключено · нажмите, чтобы включить/);
 if(shot){await page.evaluate(()=>{window.st.entities[0].state='on'});await page.waitForTimeout(5500);await page.screenshot({path:shot});console.log('shot',shot);return;}
 await btn.click();
 await page.waitForFunction(()=>window.calls.some(c=>c[0]==='home_control'));
 const cmd=await page.evaluate(()=>window.calls.find(c=>c[0]==='home_control'));
 assert.equal(cmd[1].entity,'switch.lounge');assert.equal(cmd[1].action,'turn_on');assert.match(cmd[1].requestKey,/^[a-f0-9-]{16,80}$/);
 assert.match(await btn.getAttribute('class'),/\bbusy\b/);assert.equal(await btn.isDisabled(),true);
 await page.evaluate(()=>{const i=window.calls.findIndex(c=>c[0]==='home_control');window.st.results={['cmd-'+(i+1)]:{status:'accepted',note:'ok'}};window.st.entities[0].state='on';});
 await page.waitForFunction(()=>/\bon\b/.test(document.querySelector('.tray-btn').className)&&!/busy/.test(document.querySelector('.tray-btn').className),null,{timeout:5000});
 assert.match(await btn.getAttribute('title'),/включено · нажмите, чтобы выключить/);
 // a failed send: not busy, marked with the error, state unchanged
 await page.evaluate(()=>{window.failNext=true});await btn.click();
 await page.waitForFunction(()=>/\berr\b/.test(document.querySelector('.tray-btn').className));
 assert.match(await btn.getAttribute('title'),/Не удалось отправить \(home_offline\)/);
 const offs=await page.evaluate(()=>window.calls.filter(c=>c[0]==='home_control').map(c=>c[1].action));assert.deepEqual(offs,['turn_on','turn_off']);
 // home offline: disabled
 await page.evaluate(()=>{window.st.online=false});await page.waitForFunction(()=>document.querySelector('.tray-btn').disabled,null,{timeout:7000});
 assert.match(await btn.getAttribute('class'),/\bbad\b/);
 // switch no longer marked: button removed
 await page.evaluate(()=>{window.st.online=true;window.st.entities=[]});await page.waitForFunction(()=>!document.querySelector('.tray-btn'),null,{timeout:7000});
 assert.deepEqual(errors,[]);console.log('PASS tray switch: only valid marked switches, toggle on, busy, accepted, send error, offline, removed');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
