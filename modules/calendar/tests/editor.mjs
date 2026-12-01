// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'});
const source=await fs.readFile(new URL('../ui/editor.js',import.meta.url),'utf8');
try {
 const page=await browser.newPage({timezoneId:'Europe/Brussels'});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setContent('<div id="editor"></div>'); await page.addScriptTag({content:source});
 await page.clock.install();
 await page.evaluate(async()=>{
  window.calls=[];window.saved=0;
  window.opts={host:document.getElementById('editor'),cals:[{id:'me@example.org',role:'owner',title:'Mine'}],
   call:async(op,args)=>{calls.push({op,args});return {saved:true};},done:()=>{window.saved++;}};
  await CalendarEditor.open(opts);
 });
 await page.getByLabel('Название',{exact:true}).fill('<script>unsafe</script>');
 await page.getByRole('button',{name:'Создать событие'}).click();
 await page.clock.fastForward(5000);
 assert.equal(await page.evaluate(()=>calls.length),0);
 await page.getByRole('button',{name:'Отменить',exact:true}).click();
 await page.clock.fastForward(15000);
 assert.equal(await page.evaluate(()=>calls.length),0,'cancel prevents provider write');
 await page.getByRole('button',{name:'Создать событие'}).click();
 await page.clock.runFor(10000);
 assert.equal(await page.evaluate(()=>saved),1);
 let result=await page.evaluate(()=>calls[0]);
 assert.equal(result.args.operation,'create');assert.equal(result.args.send_updates,'all');
 assert.equal(JSON.parse(result.args.changes).summary,'<script>unsafe</script>');
 await page.evaluate(async()=>{
  const raw={id:'one',etag:'"1"',summary:'Test',start:{dateTime:'2026-12-01T10:00:00Z'},end:{dateTime:'2026-12-01T11:00:00Z'},attendees:[]};
  calls=[];opts.item={key:'key',series:true};
  opts.call=async(op,args)=>{calls.push({op,args});if(op==='edit_event')return {calendar_id:'me@example.org',role:'owner',snapshot:JSON.stringify(raw)};return {saved:true};};
  await CalendarEditor.open(opts);
 });
 await page.getByLabel('Изменить',{exact:true}).selectOption('series');
 await page.getByLabel('Уведомления участникам').selectOption('none');
 await page.getByRole('button',{name:'Удалить всю серию'}).click();
 await page.clock.runFor(10000);
 result=await page.evaluate(()=>calls.at(-1));
 assert.equal(result.op,'event_change');assert.equal(result.args.operation,'delete');assert.equal(result.args.send_updates,'none');
 assert.equal(await page.evaluate(()=>calls.filter(c=>c.op==='edit_event').at(-1).args.scope),'series');
 await page.evaluate(async()=>{
  calls=[];opts.item={key:'day'};
  opts.call=async(op,args)=>{calls.push({op,args});if(op==='edit_event')return {calendar_id:'me@example.org',role:'owner',snapshot:JSON.stringify({id:'day',etag:'"3"',start:{date:'2027-05-10'},end:{date:'2027-05-11'}})};return {saved:true};};
  await CalendarEditor.open(opts);
 });
 await page.getByLabel('Весь день',{exact:true}).uncheck();
 assert.equal(await page.getByLabel('Начало',{exact:true}).inputValue(),'2027-05-10T09:00');
 assert.equal(await page.getByLabel('Окончание',{exact:true}).inputValue(),'2027-05-10T10:00');
 await page.getByLabel('Начало',{exact:true}).fill('2027-05-12T11:00');
 await page.getByLabel('Окончание',{exact:true}).fill('2027-05-12T12:00');
 await page.getByLabel('Весь день',{exact:true}).check();
 assert.equal(await page.getByLabel('Начало',{exact:true}).inputValue(),'2027-05-12');
 assert.equal(await page.getByLabel('Окончание',{exact:true}).inputValue(),'2027-05-13');
 await page.getByLabel('Напоминание',{exact:true}).selectOption('30');
 await page.getByLabel('Занятость',{exact:true}).selectOption('transparent');
 await page.getByRole('button',{name:'Сохранить изменения',exact:true}).click();
 await page.clock.runFor(10000);
 result=JSON.parse((await page.evaluate(()=>calls.at(-1))).args.changes);
 assert.equal(result.start.date,'2027-05-12');
 assert.equal(result.reminders.overrides[0].minutes,30);
 assert.equal(result.transparency,'transparent');
 await page.getByLabel('Весь день',{exact:true}).uncheck();
 await page.getByLabel('Начало',{exact:true}).fill('2027-05-10T09:00');
 await page.getByLabel('Окончание',{exact:true}).fill('2027-05-12T10:00');
 await page.getByLabel('Весь день',{exact:true}).check();
 assert.equal(await page.getByLabel('Окончание',{exact:true}).inputValue(),'2027-05-13');
 await page.getByLabel('Весь день',{exact:true}).uncheck();
 assert.equal(await page.getByLabel('Окончание',{exact:true}).inputValue(),'2027-05-12T10:00');
 await page.evaluate(async()=>{
  saved=0;opts.item=null;
  opts.call=()=>new Promise(resolve=>{window.resolveWrite=resolve;});
  await CalendarEditor.open(opts);
 });
 await page.getByRole('button',{name:'Создать событие'}).click();
 await page.clock.runFor(10000);
 await page.evaluate(async()=>{ await CalendarEditor.open(opts); resolveWrite({saved:true}); });
 assert.equal(await page.evaluate(()=>saved),0,'an old request cannot close the next editor');
 assert.deepEqual(errors,[]);
 console.log('Calendar editor: create, cancel, immutable arguments, series selection and silent deletion passed');
} finally {await browser.close();}
