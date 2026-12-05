import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const b=await chromium.launch({channel:'msedge',headless:true});
try {
 for(const mod of ['dictation','voice']) {
  const p=await b.newPage();const errors=[];p.on('pageerror',e=>errors.push(String(e)));
  await p.setContent(`<div id="${mod==='dictation'?'dict':'voice'}"></div>`);
  await p.evaluate(()=>{window.handlers={};window.coExt={on:(n,f)=>window.handlers[n]=f,ready:Promise.resolve({theme:{skinStyle:'grunge'},media:{platform:true,audio:true}}),size:()=>{},storage:{get:async()=>null},call:async()=>({configured:true})};});
  await p.addStyleTag({content:await readFile('../modules/'+mod+'/ui/composer.css','utf8')});
  await p.addScriptTag({content:await readFile('../modules/'+mod+'/ui/composer.js','utf8')});
  const button=p.locator('button').first();await button.waitFor();
  assert.equal(await button.textContent(),mod==='dictation'?'Dictate':'Talk');
  assert.match(await button.evaluate(e=>getComputedStyle(e,'::before').maskImage),/svg/);
  await p.evaluate(()=>window.handlers.context({theme:{},media:{platform:true,audio:true}}));
  assert.match(await button.textContent(),mod==='dictation'?/🎤/:/🗣/);
  assert.deepEqual(errors,[]);await p.close();
 }
 console.log('PASS dictation and voice theme selection, drawn icon and standard fallback');
} finally {await b.close();}
