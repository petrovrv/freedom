import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
const out=resolve(process.argv[2]||'test-artifacts');mkdirSync(out,{recursive:true});
const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'error'});await server.listen();
const browser=await chromium.launch({channel:'msedge'});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.goto(server.resolvedUrls.local[0]+'tests/shell-ui.fixture.html');
 for(const width of [1440,1000,900]){
  await page.setViewportSize({width,height:700});
  const last=page.getByRole('button',{name:'Application 24',exact:true});
  await page.getByRole('button',{name:'Desk',exact:true}).first().focus();
  await last.focus();
  await page.waitForFunction(()=>{const e=document.querySelector('[aria-label="Application 24"]');if(!e)return false;const a=e.getBoundingClientRect(),b=e.closest('.tb-items').getBoundingClientRect();return a.left>=b.left-1&&a.right<=b.right+1;});
  await last.click();
  assert.equal(await page.locator('.app-bar-name').textContent(),'Application 24');
  assert.equal(await page.getByRole('button',{name:'Back',exact:true}).isEnabled(),true);
  await page.screenshot({path:resolve(out,`shell-${width}.png`)});
 }
 assert.deepEqual(errors,[]);console.log('PASS actual NavStrip/Taskbar: 24th app reachable/clickable with tray at 1440,1000,900px; screenshots saved');
}finally{await browser.close();await server.close();}
