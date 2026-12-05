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
 const grunge=await page.evaluate(async()=>{const m=await import('/src/skins.ts');return JSON.stringify({...m.SKINS.find(s=>s.id==='grunge'),name:'Imported Grunge'});});
 const chooser=page.waitForEvent('filechooser');
 await page.locator('input[type=file]').click();
 await (await chooser).setFiles({name:'grunge.json',mimeType:'application/json',buffer:Buffer.from(grunge)});
 await page.getByRole('status').filter({hasText:'Imported Grunge'}).waitFor();
 assert.equal(await page.getByLabel('Название',{exact:true}).inputValue(),'Imported Grunge');
 await page.getByText('Не открывается выбор файла? Вставить JSON',{exact:true}).click();
 await page.getByLabel('JSON скина',{exact:true}).fill('{bad');
 await page.getByRole('button',{name:'Загрузить из текста',exact:true}).click();
 await page.getByRole('alert').waitFor();
 await page.getByLabel('JSON скина',{exact:true}).fill(grunge);
 await page.getByRole('button',{name:'Загрузить из текста',exact:true}).click();
 await page.getByRole('status').filter({hasText:'Imported Grunge'}).waitFor();
 assert.equal(await page.getByRole('alert').count(),0);
 await page.getByRole('button',{name:'Сохранить как новый скин',exact:true}).click();
 await page.reload();
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.skinStyle),'grunge');
 assert.equal(await page.getByRole('button',{name:'Imported Grunge',exact:true}).getAttribute('aria-pressed'),'true');
 await page.getByText('Создать или загрузить скин',{exact:true}).click();
 await page.getByText('Не открывается выбор файла? Вставить JSON',{exact:true}).click();
 await page.getByLabel('JSON скина',{exact:true}).fill(JSON.stringify({...JSON.parse(grunge),extra:'я'.repeat(8000)+'x'.repeat(500)}));
 await page.getByRole('button',{name:'Загрузить из текста',exact:true}).click();
 await page.getByRole('alert').waitFor();
 const checks=await page.evaluate(async()=>{
  const m=await import('/src/skins.ts');const state={selected:'forest',custom:[]};m.storeSkins('alice',state);m.storeSkins('bob',{selected:'midnight',custom:[]});
  const isolated=m.readSkins('alice').selected==='forest'&&m.readSkins('bob').selected==='midnight';
  let rejected=false;try{m.parseSkin({...m.SKINS[0],colors:{...m.SKINS[0].colors,bg:'url(https://example.com)'}});}catch{rejected=true;}
  m.applySkin();return {isolated,rejected,reset:document.documentElement.style.getPropertyValue('--bg')===''};
 });assert.deepEqual(checks,{isolated:true,rejected:true,reset:true});
 // a JSON file or pasted text with a byte order mark (Windows Notepad) is accepted
 await page.getByLabel('JSON скина',{exact:true}).fill('\uFEFF'+JSON.stringify({...JSON.parse(grunge),name:'BOM paste'}));
 await page.getByRole('button',{name:'Загрузить из текста',exact:true}).click();
 await page.getByRole('status').filter({hasText:'BOM paste'}).waitFor();
 const chooser2=page.waitForEvent('filechooser');
 await page.locator('input[type=file]').click();
 await (await chooser2).setFiles({name:'bom.json',mimeType:'application/json',buffer:Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(JSON.stringify({...JSON.parse(grunge),name:'BOM file'}))])});
 await page.getByRole('status').filter({hasText:'BOM file'}).waitFor();
 // format v2: font, icons, accents, wallpaper, density become attributes and variables; unknown fields/values are refused
 const v2=await page.evaluate(async()=>{
  const m=await import('/src/skins.ts');const base={...m.SKINS.find(s=>s.id==='forest')};
  const s=m.parseSkin({...base,id:'custom-v2',font:'serif',icons:'drawn',accents:['#ff0000','#00ff00'],wallpaper:'grid',density:'compact'});m.applySkin(s);
  const d=document.documentElement.dataset,st=document.documentElement.style;
  const out={font:d.skinFont,icons:d.skinIcons,wall:d.skinWallpaper,density:d.skinDensity,a2:st.getPropertyValue('--accent-2'),bodyFont:getComputedStyle(document.body).fontFamily.includes('Georgia'),bg:getComputedStyle(document.body).backgroundImage.includes('gradient')};
  const bad=[{css:'x'},{font:'Papyrus'},{wallpaper:'url(x)'},{accents:Array(7).fill('#000000')},{density:'tiny'}].filter(x=>{try{m.parseSkin({...base,...x});return true;}catch{return false;}}).length;
  m.applySkin();return {...out,bad,clean:!document.documentElement.dataset.skinFont&&!document.documentElement.dataset.skinWallpaper};
 });
 assert.deepEqual(v2,{font:'serif',icons:'drawn',wall:'grid',density:'compact',a2:'#00ff00',bodyFont:true,bg:true,bad:0,clean:true});
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(errors,[]);console.log('PASS: selection, reload, preview/cancel, save, import rejection, account isolation, reset, mobile layout');
} finally {await browser.close();}
