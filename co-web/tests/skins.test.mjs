import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:1160,height:850}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto('http://127.0.0.1:5187/tests/skins.html');
 await page.getByRole('button',{name:'Midnight',exact:true}).click();
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'dark');
 await page.reload();assert.equal(await page.getByRole('button',{name:'Midnight',exact:true}).getAttribute('aria-pressed'),'true');
 await page.getByRole('button',{name:'Lavender',exact:true}).click();
 await page.screenshot({path:process.env.SKIN_SCREENSHOT||join(tmpdir(),`cordyceps-skins-${process.pid}.png`)});
 await page.getByText('Создать или загрузить скин',{exact:true}).click();
 await page.getByLabel('Название',{exact:true}).fill('My skin');
 await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
 await page.getByRole('button',{name:'Отменить',exact:true}).click();
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.skin),'lavender');
 await page.getByRole('button',{name:'Сохранить как новый скин',exact:true}).click();
 await page.reload();assert.equal(await page.getByRole('button',{name:'My skin',exact:true}).getAttribute('aria-pressed'),'true');
 await page.getByText('Создать или загрузить скин',{exact:true}).click();
 await page.locator('input[type=file]').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{"name":"Bad","colors":{"bg":"url(https://example.com)"}}')});
 await page.getByRole('alert').waitFor();
 const checks=await page.evaluate(async()=>{
  const m=await import('/src/skins.ts');const state={selected:'forest',custom:[]};m.saveSkins('alice',state);m.saveSkins('bob',{selected:'midnight',custom:[]});
  const isolated=m.readSkins('alice').selected==='forest'&&m.readSkins('bob').selected==='midnight';
  let rejected=false;try{m.parseSkin({...m.SKINS[0],colors:{...m.SKINS[0].colors,bg:'url(https://example.com)'}});}catch{rejected=true;}
  m.applySkin();return {isolated,rejected,reset:document.documentElement.style.getPropertyValue('--bg')===''};
 });assert.deepEqual(checks,{isolated:true,rejected:true,reset:true});
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(errors,[]);console.log('PASS: selection, reload, preview/cancel, save, import rejection, account isolation, reset, mobile layout');
} finally {await browser.close();}
