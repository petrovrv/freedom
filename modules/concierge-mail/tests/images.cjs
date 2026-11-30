const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../ui/mail.js'), 'utf8');
const fn = source.slice(source.indexOf('function imagesBar('), source.indexOf('\nfunction size('));
async function scenario(responses, cancel=false) {
  let clicks, calls=0, rendered=[];
  const ctx = {readTicket:1, setTimeout(fn) {if(cancel)ctx.readTicket++; fn();},
    el(tag, cls, text) {return {textContent:text, append(...children){this.children=children;}, replaceWith(){}};},
    button(text, cb) {clicks=cb;return {textContent:text};},
    bodyHTML(html, node, images){rendered.push({...images});},
    async call(){calls++;const r=responses.shift();if(r instanceof Error)throw r;return r;}};
  vm.createContext(ctx);vm.runInContext(fn,ctx);
  const bar=ctx.imagesBar({id:'synthetic',html:''},{replaceWith(){}});
  await clicks();
  return {bar,calls,rendered,click:clicks};
}
(async()=>{
  let r=await scenario([{images:{a:'A'},skipped:{b:'time'}},{images:{b:'B'},skipped:{a:'network'}}]);
  assert.equal(r.calls,2);assert.deepEqual(r.rendered.at(-1),{a:'A',b:'B'});
  assert.equal(r.bar.children[0].textContent,'Картинки показаны');assert.equal(r.bar.children[1].disabled,true);
  r=await scenario(Array.from({length:3},()=>({images:{},skipped:{a:'time'}})));
  assert.equal(r.calls,3);assert.equal(r.bar.children[1].disabled,false);
  r=await scenario([{images:{a:'A'},skipped:{b:'type'}},{images:{b:'B'},skipped:{a:'status'}}]);
  assert.equal(r.calls,1);assert.match(r.bar.children[0].textContent,/неподдерживаемый формат/);
  await r.click();assert.deepEqual(r.rendered.at(-1),{a:'A',b:'B'});
  r=await scenario([{images:{},skipped:{a:'time'}}],true);assert.equal(r.calls,1);
  r=await scenario([new Error('offline')]);assert.equal(r.bar.children[1].disabled,false);
  console.log('PASS: partial replies, manual retries, bounded late retries, cancellation, failure recovery');
})().catch(e=>{console.error(e);process.exitCode=1;});
