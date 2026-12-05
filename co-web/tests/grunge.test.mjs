import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:1160,height:850}});const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto('http://127.0.0.1:5187/tests/skins.html');
 await page.getByRole('button',{name:'Grunge',exact:true}).click();
 await page.evaluate(()=>document.fonts.ready);
 assert.equal(await page.evaluate(()=>document.fonts.check('15px Grenze')),true);
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.skinStyle),'grunge');
 assert.equal(await page.locator('.grunge-test .grunge-glyph:visible').count(),2);
 assert.match(await page.locator('.tb-label').evaluate(e=>getComputedStyle(e).fontFamily),/Grenze/);
 await page.reload();assert.equal(await page.evaluate(()=>document.documentElement.dataset.skinStyle),'grunge');
 const result=await page.evaluate(async()=>{
  const m=await import('/src/skins.ts');const skin=m.parseSkin({...m.SKINS.find(s=>s.id==='grunge'),id:'custom-grunge'});
  m.storeSkins('grunge-test',{selected:skin.id,custom:[skin]});const roundtrip=m.readSkins('grunge-test').custom[0].style;
  let rejected=false;try{m.parseSkin({...skin,style:'url(evil)'});}catch{rejected=true;}
  m.applySkin();return {roundtrip,rejected,reset:!document.documentElement.dataset.skinStyle};
 });assert.deepEqual(result,{roundtrip:'grunge',rejected:true,reset:true});
 assert.equal(await page.locator('.grunge-test .grunge-glyph:visible').count(),0);
 const plain=await page.evaluate(async()=>{const m=await import('/src/skins.ts');m.applySkin({...m.SKINS.find(s=>s.id==='grunge'),icons:'standard'});return document.documentElement.dataset.skinIcons||'';});
 assert.equal(plain,'');
 const overrides=await page.evaluate(async()=>{const m=await import('/src/skins.ts');m.applySkin({...m.SKINS.find(s=>s.id==='grunge'),font:'system',wallpaper:'none'});
  const r={font:getComputedStyle(document.body).fontFamily,bg:getComputedStyle(document.querySelector('.center')||document.body).backgroundImage};m.applySkin();return r;});
 assert.doesNotMatch(overrides.font,/Grenze/);assert.equal(overrides.bg,'none');assert.equal(await page.locator('.grunge-test .grunge-glyph:visible').count(),0);
 await page.getByRole('button',{name:'Grunge',exact:true}).click();
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(errors,[]);console.log('PASS: Grunge font/icons, persistence, portable style, invalid style, reset, mobile width');
} finally {await browser.close();}
