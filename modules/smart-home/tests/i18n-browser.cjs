// SPDX-License-Identifier: AGPL-3.0-or-later
// Real browser: presentation language must not change canonical room links or commands.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('../../../co-web/node_modules/playwright');
const dir=path.resolve(__dirname,'../ui');
(async()=>{const browser=await chromium.launch({channel:'msedge'});try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.setContent(fs.readFileSync(path.join(dir,'home.html'),'utf8').replace(/<script[\s\S]*?<\/script>/g,'').replace(/<link[^>]+>/g,''));
 await page.addStyleTag({path:path.join(dir,'home.css')});
 await page.evaluate(()=>{
  window.commands=[];window.offline=false;
  const room='Комната',entities=[
   {id:'switch.lamp',name:'Лампа',room,kind:'switch',state:'off',attrs:{},actions:['turn_on','turn_off']},
   {id:'climate.room',name:'Радиатор',room,kind:'climate',state:'heat',attrs:{current_temperature:18,temperature:20,min_temp:7,max_temp:30,until:true},actions:['set_temperature','reset_auto'],at:[5,0.2],heat:{w:0}},
   {id:'binary_sensor.person',name:'a',room,role:'person',kind:'sensor',state:'on',attrs:{device_class:'presence'},actions:[]},
   {id:'binary_sensor.request',name:'Запрос',room,short:'Запрос котла',kind:'sensor',state:'on',attrs:{device_class:'heat'},actions:[]},
   {id:'sensor.rule',name:'Правило',room,short:'Правило',kind:'sensor',state:'auto',values:{auto:'Тестовое правило'},attrs:{},actions:[]},
   {id:'switch.garage',name:'Ворота',room,kind:'garage',state:'off',attrs:{position_state:'closed'},actions:['pulse']}
  ];
  window.coExt={ready:Promise.resolve({owner:true}),title(){},on(_,fn){window.refreshHome=fn},async call(op,input){
   const now=Date.now()/1000;
   if(op==='home_state')return {entities,plan:{floors:[{id:'floor',name:'Этаж',w:10,h:8,outline:[],lines:[],labels:[],rooms:[{name:room,room,x:0,y:0,w:10,h:8}]}]},translations:{nl:{'Комната':'Kamer','Лампа':'Lamp','Радиатор':'Radiator','Этаж':'Verdieping','Тестовое правило':'Testregel','a':'b','b':'c'}},online:!window.offline,updated:now,serverNow:now,results:{}};
   if(op==='home_control'){window.commands.push(input);return {id:'command'+window.commands.length};}
   return {};
  }};
 });
 for(const file of ['i18n.js','pair.js','dogmap.js','home.js'])await page.addScriptTag({path:path.join(dir,file)});
 await page.waitForSelector('.pname');assert.equal(await page.locator('.pname').textContent(),'Комната');
 // A search can match only one language. Switching to zero results must remove
 // existing cards, including their actionable buttons, instead of keeping stale DOM.
 await page.locator('[data-view="list"]').click();await page.locator('#search').fill('Лампа');
 assert.equal(await page.locator('.card').count(),1);
 await page.selectOption('#language','nl');assert.equal(await page.locator('.card').count(),0);
 assert.equal(await page.locator('#empty').isVisible(),true);
 assert.equal(await page.evaluate(()=>window.commands.length),0);
 await page.selectOption('#language','ru');assert.equal(await page.locator('.card').count(),1);
 await page.locator('#search').fill('');await page.locator('[data-view="plan"]').click();
 await page.selectOption('#language','nl');
 assert.equal(await page.locator('html').getAttribute('lang'),'nl');assert.equal(await page.locator('.pname').textContent(),'Kamer');
 assert.equal(await page.locator('.floor h2').textContent(),'Verdieping');assert.equal(await page.locator('.prule').textContent(),'Testregel');
 assert.match(await page.locator('button.radiator').getAttribute('class'),/requesting/);
 assert.equal(await page.locator('#pair-label').textContent(),'Zigbee koppelen');
 assert.equal(await page.locator('#ppeople .person').textContent(),'🏠 b thuis'); // no second translation b→c in el()
 assert.equal(await page.locator('.radiator-heat').textContent(),'0 W');
 await page.locator('.proom').click();
 assert.equal(await page.locator('#room').inputValue(),'Комната');
 assert.equal(await page.locator('#room option:checked').textContent(),'Kamer');
 const climate=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Radiator',exact:true})});
 await climate.locator('input[type=number]').fill('21');
 await climate.locator('select').selectOption('time');await climate.locator('input[type=time]').fill('23:45');
 await page.getByRole('article').filter({has:page.getByRole('heading',{name:'Lamp',exact:true})}).getByRole('button',{name:'Inschakelen',exact:true}).click();
 let commands=await page.evaluate(()=>window.commands);assert.equal(commands.length,1);assert.equal(commands[0].entity,'switch.lamp');assert.equal(commands[0].action,'turn_on');
 await page.selectOption('#language','ru');assert.equal(await page.locator('#room').inputValue(),'Комната');
 const russianClimate=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Радиатор',exact:true})});
 assert.equal(await russianClimate.locator('input[type=number]').inputValue(),'21');
 assert.equal(await russianClimate.locator('select').inputValue(),'time');
 assert.equal(await russianClimate.locator('input[type=time]').inputValue(),'23:45');
 assert.equal(await page.locator('#pair-label').textContent(),'Сопряжение Zigbee');
 assert.equal(await page.evaluate(()=>window.commands.length),1);
 await page.selectOption('#language','nl');
 const garage=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Garagepoort',exact:true})});
 await garage.getByRole('button',{name:'Afstandsbediening indrukken',exact:true}).click();
 assert.match(await page.locator('.garage-confirm').textContent(),/doorgang vrij/);
 await page.getByRole('button',{name:'Annuleren',exact:true}).click();assert.equal(await page.evaluate(()=>window.commands.length),1);
 await page.evaluate(()=>{window.offline=true;window.refreshHome()});await page.waitForTimeout(2200);await page.evaluate(()=>window.refreshHome());
 await page.waitForFunction(()=>document.querySelector('#connection').classList.contains('offline'));
 assert.equal(await garage.getByRole('button').isDisabled(),true);
 await page.selectOption('#language','ru');assert.equal(await garage.count(),0);assert.equal(await page.evaluate(()=>window.commands.length),1);
 assert.deepEqual(errors,[]);console.log('PASS RU/NL round trip, private names, canonical room links, heating request, command identity, garage confirmation/cancel and stale safety');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
