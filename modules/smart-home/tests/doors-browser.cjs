// SPDX-License-Identifier: AGPL-3.0-or-later
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui'),[preview,shot]=process.argv.slice(2);
const entity=(id,state,extra={})=>({id,name:id,room:'Room',kind:'sensor',state,attrs:{device_class:'door'},actions:[],...extra});
const line=(entity,x1,y1,x2,y2,hinge,swing,extra={})=>({kind:'door',entity,x1,y1,x2,y2,hinge,swing,...extra});
const lines=[line('binary_sensor.a',1,1,2,1,1,90),line('binary_sensor.b',4,1,4,2,2,-90),line('binary_sensor.absent',7,1,8,1,1,90),line('sensor.garage',2,6,5,6,1,90,{kind:'garage',control:'switch.relay'})];
const state={entities:[entity('binary_sensor.a','off',{at:[1,1]}),entity('binary_sensor.b','on'),entity('sensor.garage','closed'),entity('switch.relay','off',{kind:'garage',actions:['pulse'],attrs:{position_state:'closed'}})],plan:{floors:[{id:'0',name:'Floor',w:10,h:8,outline:[],labels:[],lines,rooms:[{name:'Room',room:'Room',x:0,y:0,w:10,h:8}]}]}};
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 const page=await browser.newPage({viewport:{width:1000,height:1000}}),errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'home.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'home.css')});
 await page.evaluate(st=>{window.st=st;window.commands=[];window.coExt={ready:Promise.resolve({owner:true}),title(){},on(_,fn){window.refreshHome=fn},async call(op,args){const now=Date.now()/1000;
  if(op==='home_state')return {...window.st,online:!window.st.offline,updated:now,serverNow:now,results:{}};
  if(op==='home_control'){window.commands.push(args);return {id:'mock-command'};}return {};}};},preview?JSON.parse(fs.readFileSync(preview,'utf8')):state);
 for(const name of ['i18n.js','pair.js','dogmap.js','home.js'])await page.addScriptTag({path:path.join(dir,name)});
 await page.waitForSelector('.door-leaf',{state:'attached'});
 if(preview){await page.screenshot({path:shot,fullPage:true});assert.deepEqual(errors,[]);console.log('preview',shot);return;}
 const leaf=page.locator('.door-leaf');assert.equal(await leaf.count(),4);
 assert.equal(await leaf.nth(0).getAttribute('data-state'),'closed');
 assert.equal(await leaf.nth(1).getAttribute('x1'),'4');assert.equal(await leaf.nth(1).getAttribute('y1'),'2');
 assert.equal(await leaf.nth(1).getAttribute('x2'),'3');assert.equal(await leaf.nth(1).getAttribute('y2'),'2');
 assert.equal(await leaf.nth(2).getAttribute('data-state'),'unknown');assert.equal(await page.locator('.contact').count(),0);
 assert.equal(await page.locator('.plights button').count(),0); // relay is not a lamp
 const update=async js=>{await page.evaluate(js);await page.waitForTimeout(2200);await page.evaluate(()=>window.refreshHome());await page.waitForTimeout(150);};
 await update(()=>{st.entities[0].state='on';st.entities[2].state='not_closed';st.entities[3].attrs.position_state='not_closed';refreshHome();});
 assert.equal(await leaf.nth(0).getAttribute('x2'),'1');assert.equal(await leaf.nth(0).getAttribute('y2'),'2');
 assert.equal(await leaf.nth(3).evaluate(e=>e.style.display),'none');
 assert.equal(await page.evaluate(()=>commands.length),0);
 await page.locator('.garage-control').click();
 const pulse=page.locator('dialog [data-action="pulse"]');
 await pulse.click();await page.locator('.garage-confirm button').filter({hasText:'Отмена'}).click();assert.equal(await page.evaluate(()=>commands.length),0);
 await pulse.click();
 await update(()=>{st.entities[3].attrs.position_state='closed';refreshHome();});
 await page.locator('.garage-confirm button').filter({hasText:'Подтвердить нажатие'}).click();
 await page.waitForTimeout(100); // dialog close event resolves the asynchronous confirmation
 assert.equal(await page.evaluate(()=>commands.length),0); // state changed while the confirmation was open
 await update(()=>{st.entities[3].attrs.position_state='not_closed';refreshHome();});
 await pulse.click();await page.locator('.garage-confirm button').filter({hasText:'Подтвердить нажатие'}).click();
 await page.waitForFunction(()=>commands.length===1);
 const cmd=await page.evaluate(()=>commands[0]);assert.equal(cmd.action,'pulse');assert.equal(cmd.confirmed,true);assert.equal(cmd.expectedState,'not_closed');assert.equal(cmd.entity,'switch.relay');
 await page.locator('dialog .dialog-close').click();
 await update(()=>{st.offline=true;refreshHome();});
 for(let i=0;i<4;i++)assert.equal(await leaf.nth(i).getAttribute('data-state'),'unknown');
 assert.notEqual(await leaf.nth(3).evaluate(e=>e.style.display),'none');
 await page.locator('.garage-control').click();assert.equal(await pulse.isDisabled(),true);
 assert.deepEqual(errors,[]);console.log('PASS door geometry, missing contacts, garage gap, no automatic pulse, cancel/confirm payload, stale display/control');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
