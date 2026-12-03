import {createServer} from 'vite';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const server=await createServer({server:{host:'127.0.0.1',port:0},plugins:[{name:'tray-fixture',configureServer(s){
s.middlewares.use('/__tray_test.html',async(req,res)=>{res.setHeader('content-type','text/html');res.end(await s.transformIndexHtml('/__tray_test.html','<html><body><div id="root"></div><script type="module" src="/tests/tray-fixture.tsx"></script></body></html>'));});
}}]});
await server.listen();const port=server.httpServer.address().port;
const browser=await chromium.launch({channel:'msedge',headless:true});
try{for(const width of [320,390,600,1400]){const page=await browser.newPage({viewport:{width,height:700}});
 page.on('pageerror',e=>console.error(e));
 await page.goto(`http://127.0.0.1:${port}/__tray_test.html`);await page.getByRole('button',{name:'Place 0',exact:true}).waitFor();
 const arrow=page.getByRole('button',{name:'Все значки панели'});let box=await arrow.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);
 await arrow.click();await page.getByRole('dialog',{name:'Значки панели'}).waitFor();box=await page.getByRole('dialog').boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<=700);
 const mounts=await page.evaluate(()=>window.mounts);await page.getByRole('dialog').getByRole('button',{name:'Скрыть',exact:true}).first().click();await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>window.mounts),mounts);
 assert.equal(await page.getByRole('button',{name:'Place 0',exact:true}).count(),0);
 await arrow.click();await page.getByRole('dialog').getByRole('button',{name:'Place 1',exact:true}).click();assert.equal(await page.locator('#result').textContent(),'i1');
 await page.locator('#switch').click();await page.getByRole('button',{name:'Place 0',exact:true}).waitFor();
 console.log('PASS tray viewport, hidden preference, provider lifetime, activation, environment reset',width);await page.close();}

 for(const width of [320,390,600,1400]){
  const p=await browser.newPage({viewport:{width,height:700}});
  await p.goto(`http://127.0.0.1:${port}/__tray_test.html?shell`);
  const arrow=p.getByRole('button',{name:'Все значки панели'});await arrow.waitFor();
  const a=await arrow.boundingBox(),w=await p.locator('.watcher-tray').boundingBox();
  assert.ok(a.width>=30&&a.x+a.width<=w.x+1,'watchers must not cover the overflow control');
  assert.ok(w.x+w.width<=width,'watchers stay inside header');
  if(width<=600)assert.equal(await p.getByTitle('All watchers',{exact:true}).textContent(),'+8');
  await arrow.click();await p.getByRole('dialog',{name:'Значки панели'}).waitFor();
  console.log('PASS real watcher/header and accessible tray',width);await p.close();
 }
 const geo=await browser.newPage({viewport:{width:320,height:700}});
 await geo.setContent('<div id="geo"></div>');
 await geo.evaluate(()=>{window.registered=[];window.coExt={ready:Promise.resolve({tray:true,me:'test',vw:320}),on:()=>{},size:()=>{},tray:{set:items=>window.registered=items},call:async()=>({now:100,updated:100,privacy:{mode:'full'},suggestions:[],members:[{user:'test',name:'N'.repeat(40),state:'walk',activity:'A'.repeat(60),place:'P'.repeat(60),since:100}]})};});
 await geo.addScriptTag({path:'../modules/geo-presence/ui/header.js'});
 await geo.locator('.geo-chip').waitFor();
 assert.equal(await geo.evaluate(()=>window.registered.length),0);assert.equal(await geo.locator('.geo-bar').isVisible(),true);
 console.log('PASS actual geo provider remains visible outside overflow');await geo.close();
 const ble=await browser.newPage({viewport:{width:320,height:150}});
 await ble.setContent('<div id="status"><span id="ble"></span><button id="chip" hidden><span id="label"></span></button></div>');
 await ble.addStyleTag({path:'../modules/smart-home/ui/header.css'});
 await ble.evaluate(()=>{window.coExt={ready:Promise.resolve({owner:false}),size:()=>{},navigate:()=>{},call:async()=>({serverNow:Date.now()/1000,receivers:[{id:'pc',label:'Tag PC',updated:Date.now()/1000,lastSeen:Date.now()/1000,state:'seen',rssi:-100},{id:'homehub',label:'Tag Hub',updated:Date.now()/1000,lastSeen:Date.now()/1000,state:'seen',rssi:-45}]})};});
 await ble.addScriptTag({path:'../modules/smart-home/ui/ble.js'});await ble.addScriptTag({path:'../modules/smart-home/ui/header.js'});
 await ble.locator('.ble-lamp').nth(1).waitFor();assert.equal(await ble.locator('.ble-lamp').count(),2);
 assert.deepEqual(await ble.locator('.ble-lamp').evaluateAll(nodes=>nodes.map(n=>n.style.background)),['rgb(239, 75, 60)','rgb(80, 150, 255)']);
 console.log('PASS real BLE header renders two independent thermal lamps');await ble.close();
}finally{await browser.close();await server.close();}
