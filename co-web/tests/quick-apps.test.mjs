import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || 'msedge'});
try {
 for(const native of [false,true]) {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:5189/tests/quick-apps.html'+(native?'?native':''));
  await page.getByRole('button',{name:'Browser',exact:true}).click();
  await page.getByRole('button',{name:'Concierge',exact:true}).click();
  await page.evaluate(()=>window.dispatchEvent(new Event('co-open-assistant')));
  const calls=await page.evaluate(()=>window.quickCalls);
  assert.equal(calls.length,3);
  if(native){assert.equal(calls[0][0],'navigator');assert.equal(calls[0][1],'open');assert.ok(calls[0][2].theme);}
  else assert.deepEqual(calls[0],{module:'navigator'});
  assert.deepEqual(calls.slice(1),[{module:'helper'},{module:'helper'}]);
  assert.equal(await page.getByRole('button',{name:'Hidden'}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
  await page.screenshot({path:join(tmpdir(),'quick-apps-'+process.pid+'-'+(native?'native':'web')+'.png')});
  await page.close();console.log('PASS quick apps '+(native?'native':'web')+': direct launch, assistant click/event, disabled app, mobile width');
 }
}finally{await browser.close();}

