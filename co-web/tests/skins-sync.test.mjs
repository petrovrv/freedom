// 0.169.0: the look on the server (skinSync.ts) against a mocked /agent/db.php: the first visit moves local skins up, a
// clean browser profile gets the look from the server, a stale put merges (the agent's skin is not lost), an app event
// of `appearance` (another device, the agent) is picked up, the family gallery shows others' skins and "wear" copies one.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'msedge',headless:true});
const server={look:null,rev:0,seq:0,puts:0,gallery:[],offline:false,slow:0,session:'tester',foreign:0};
const reply=(route,status,body)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
async function mock(ctx) {
 await ctx.route('**/auth/token.php',route=>reply(route,200,{access_token:'t-'+server.session,expires_in:3600,email:server.session+'@example.org'}));
 await ctx.route('**/agent/db.php',async route=>{
  const b=JSON.parse(route.request().postData()||'{}');
  if(server.offline)return route.abort();
  if(server.slow&&b.op==='look_put')await new Promise(r=>setTimeout(r,server.slow));
  if(b.op==='members')return reply(route,200,{members:[{env:'tester',email:'tester@example.org',name:'T',role:'owner'},{env:'other',email:'other@example.org',name:'O',role:'member'}]});
  if((b.op==='look_get'||b.op==='look_put')&&b.env!==server.session){server.foreign++;return reply(route,409,{error:'wrong_env'});}
  if(b.op==='look_get')return reply(route,200,{ok:true,look:server.look,rev:server.rev});
  if(b.op==='look_put'){server.puts++;if(b.expectRev!==server.rev)return reply(route,409,{error:'conflict',look:server.look,rev:server.rev});
   server.rev++;server.look={...b.look,rev:server.rev};server.seq++;return reply(route,200,{ok:true,look:server.look,rev:server.rev});}
  if(b.op==='skin_gallery')return reply(route,200,{ok:true,skins:server.gallery});
  if(b.op==='app_events')return reply(route,200,{seq:server.seq,events:b.since>=0&&server.seq>b.since?[{seq:server.seq,app:'appearance',action:'skin_save'}]:[]});
  return reply(route,400,{error:'unknown_op'});
 });
}
const signIn=page=>page.evaluate(async()=>{const m=await import('/src/auth.ts');await m.refresh();return m.getAuth().status;});
try {
 const ctx1=await browser.newContext();await mock(ctx1);
 const a=await ctx1.newPage();const errors=[];a.on('pageerror',e=>errors.push(String(e)));
 await a.goto('http://127.0.0.1:5187/tests/skins.html');await signIn(a);
 // local skins of before 0.169.0 move to the empty server on the first pull
 const moved=await a.evaluate(async()=>{
  const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const mine=k.parseSkin({...k.SKINS[0],id:'custom-old',name:'Old local'});
  localStorage.setItem(k.skinsKey('tester'),JSON.stringify({selected:'custom-old',custom:[mine]}));
  await s.pullLook('tester');return k.readSkins('tester');
 });
 assert.equal(server.look.selected,'custom-old');assert.equal(server.look.custom[0].name,'Old local');assert.equal(moved.rev,1);assert.equal(moved.dirty,undefined);
 // a clean profile (another browser) sees the look from the server
 const ctx2=await browser.newContext();await mock(ctx2);const b=await ctx2.newPage();b.on('pageerror',e=>errors.push(String(e)));
 await b.goto('http://127.0.0.1:5187/tests/skins.html');await signIn(b);
 const fresh=await b.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');await s.pullLook('tester');
  s.watchSkin('tester');return {sel:k.readSkins('tester').selected,skin:document.documentElement.dataset.skin};});
 assert.equal(fresh.sel,'custom-old');assert.equal(fresh.skin,'custom-old');
 // the agent saves a skin meanwhile (server rev 2); the first browser, still at rev 1, selects Midnight: merged, nothing lost
 server.rev++;server.look={selected:'custom-agent',custom:[...server.look.custom,{...server.look.custom[0],id:'custom-agent',name:'Agent made'}],rev:server.rev};server.seq++;
 const merged=await a.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const st=k.readSkins('tester');const err=await s.saveSkins('tester',{...st,selected:'midnight'});return {err,st:k.readSkins('tester')};});
 assert.equal(merged.err,'');assert.equal(server.look.selected,'midnight');assert.deepEqual(server.look.custom.map(s=>s.name),['Old local','Agent made']);assert.equal(merged.st.rev,3);
 // the second browser picks the change up from the app event poll
 await b.waitForFunction(()=>document.documentElement.dataset.skin==='midnight',null,{timeout:20000});
 // gallery: another person's skin is shown with its author; "Надеть" makes a copy into the own skins, synced with shared: false
 server.gallery=[{id:'g-1',author:'Сэм',mine:false,skin:{...server.look.custom[0],id:'custom-sam',name:'Sam pink'}}];
 await a.reload();await signIn(a);
 await a.getByText('Сэм',{exact:true}).waitFor();
 await a.getByRole('button',{name:'Надеть Sam pink',exact:true}).click();
 await a.waitForFunction(()=>document.documentElement.dataset.skin?.startsWith('custom-'));
 const worn=await a.evaluate(async()=>{const k=await import('/src/skins.ts');const st=k.readSkins('tester');const s=st.custom.find(x=>x.name==='Sam pink');return s&&{id:s.id,shared:s.shared,selected:st.selected===s.id};});
 assert.ok(worn&&worn.id!=='custom-sam'&&worn.shared===false&&worn.selected);
 assert.equal(await a.getByText('Sam pink — показывать семье').count(),1);
 await a.waitForFunction(()=>!JSON.parse(localStorage.getItem('co.skins.v1.tester')).dirty);
 assert.ok(server.look.custom.some(x=>x.name==='Sam pink'&&x.shared===false));
 // review 1: a second device with skins of before 0.169.0 (rev 0) merges them into the server copy, nothing is replaced
 const ctx3=await browser.newContext();await mock(ctx3);const c=await ctx3.newPage();c.on('pageerror',e=>errors.push(String(e)));
 await c.goto('http://127.0.0.1:5187/tests/skins.html');await signIn(c);
 const before=server.look.custom.length;
 const legacy=await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  localStorage.setItem(k.skinsKey('tester'),JSON.stringify({selected:'custom-legacy',custom:[k.parseSkin({...k.SKINS[1],id:'custom-legacy',name:'Second device'})]}));
  await s.pullLook('tester');return k.readSkins('tester');});
 assert.equal(server.look.custom.length,before+1);assert.ok(server.look.custom.some(x=>x.name==='Second device'));assert.ok(legacy.custom.some(x=>x.name==='Old local'));assert.equal(legacy.dirty,undefined);
 // review 2: an edit made while an earlier save is out stays pending when the network goes away, and is sent later
 server.slow=800;
 const pending=await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const st=k.readSkins('tester');const first=s.saveSkins('tester',{...st,selected:'forest'});
  await new Promise(r=>setTimeout(r,200));const later=k.readSkins('tester');s.saveSkins('tester',{...later,selected:'chrome'});
  return first.then(()=>k.readSkins('tester'));});
 server.slow=0;
 assert.equal(pending.selected,'chrome');
 server.offline=true;
 const kept=await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const st=k.readSkins('tester');await s.saveSkins('tester',{...st,selected:'lavender'});return k.readSkins('tester');});
 assert.equal(kept.selected,'lavender');assert.equal(kept.dirty,true);
 server.offline=false;
 await c.evaluate(async()=>{const s=await import('/src/skinSync.ts');await s.pullLook('tester');});
 assert.equal(server.look.selected,'lavender');
 // review 3: a merge over 30 own skins is not cut and not sent; the person is told
 const full=Array.from({length:30},(_,i)=>({...server.look.custom[0],id:'custom-f'+i,name:'F'+i}));
 server.rev++;server.look={selected:'system',custom:full,rev:server.rev};
 const over=await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const st=k.readSkins('tester');const err=await s.saveSkins('tester',{...st,custom:[...st.custom,k.parseSkin({...k.SKINS[2],id:'custom-new',name:'Mine new'})]});
  const now=k.readSkins('tester');return {err,n:now.custom.length,has:now.custom.some(x=>x.name==='Mine new'),dirty:now.dirty};});
 assert.ok(over.err.includes('30'));assert.ok(over.has&&over.n>30&&over.dirty);assert.equal(server.look.custom.length,30);
 // review 4: an offline deletion survives a reload (the base is kept in the cache) and merges with an edit made elsewhere
 const two=[{...server.look.custom[0],id:'custom-k1',name:'Keep'},{...server.look.custom[0],id:'custom-k2',name:'Delete me'}];
 server.rev++;server.look={selected:'system',custom:two,rev:server.rev};
 await c.evaluate(async()=>{const s=await import('/src/skinSync.ts');const k=await import('/src/skins.ts');localStorage.removeItem(k.skinsKey('tester'));await s.pullLook('tester');});
 server.offline=true;
 await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');const st=k.readSkins('tester');
  await s.saveSkins('tester',{...st,custom:st.custom.filter(x=>x.name!=='Delete me')});});
 server.rev++;server.look={...server.look,custom:[{...two[0],name:'Keep (edited elsewhere)'},two[1]],rev:server.rev};
 server.offline=false;await c.reload();await signIn(c);server.offline=true;await c.evaluate(()=>new Promise(r=>setTimeout(r,300)));server.offline=false;
 await c.evaluate(async()=>{const s=await import('/src/skinSync.ts');await s.pullLook('tester');});
 assert.deepEqual(server.look.custom.map(x=>x.name),['Keep (edited elsewhere)']);
 server.slow=600;
 const switched=await c.evaluate(async()=>{const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');const st=k.readSkins('tester');
  const p1=s.saveSkins('tester',{...st,selected:'amber'});return p1;});
 server.slow=0;
 server.session='other';const lookBefore=JSON.stringify(server.look);
 await c.evaluate(async()=>{const m=await import('/src/auth.ts');await m.refresh();const k=await import('/src/skins.ts');const s=await import('/src/skinSync.ts');
  const st=k.readSkins('tester');await s.saveSkins('tester',{...st,selected:'chrome'});await s.pullLook('tester');});
 assert.equal(JSON.stringify(server.look),lookBefore);assert.equal(switched,'');
 assert.deepEqual(errors,[]);console.log(`PASS: migration to the server, clean profile, 3-way merge, app event pickup, gallery wear, legacy merge, pending edit kept, no overflow cut, reload keeps the base, account switch (${server.puts} puts)`);
} finally {await browser.close();}
