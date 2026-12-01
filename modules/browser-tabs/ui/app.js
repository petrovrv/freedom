// SPDX-License-Identifier: AGPL-3.0-or-later
// The Agent browser app (ext/1 shell, device app): the tabs of the CO browser of this computer with whose they are, the
// lock, a waiting captcha and the expiry; Show (bring to front = take over starts here), Close, Open CO browser. Data comes
// from the device op ab_tabs of CO Desktop on the home PC (tool browser-agent tab-admin); nothing is stored. Titles and
// addresses are the pages' own text: only ever put into the page with textContent.
(() => {
'use strict';
const $=(id)=>document.getElementById(id);
const list=$('tabs'),msg=$('msg'),openBtn=$('open');
const PERIOD=10000;
let timer=0,busy=false,ctxVisible=true;
// access starts denied: only an owner context (ctx.owner === true) opens it, and a not_owner answer closes it again; while it is
// closed no device op is ever sent (Refresh, Open, Show, Close and the timer all go through call)
let allowed=false;
const refreshBtn=$('refresh');refreshBtn.disabled=true;
function deny(text){
 allowed=false;clearInterval(timer);timer=0;list.textContent='';openBtn.hidden=true;refreshBtn.disabled=true;say(text,false);
}
const call=(op,a,o)=>allowed?coExt.call(op,a,o).then((r)=>{if(r&&r.error==='not_owner')deny('This is the owner’s browser.');return r;}):Promise.reject(new Error('not_owner'));

function ago(iso){
 const s=Math.round((Date.parse(iso)-Date.now())/1000);
 if(!isFinite(s))return '';
 const a=Math.abs(s),n=a<90?'1 min':a<5400?Math.round(a/60)+' min':a<172800?Math.round(a/3600)+' h':Math.round(a/86400)+' days';
 return s>=0?'in '+n:n+' ago';
}
// What a row says about a tab. {title,url,badges[{t,cls}],meta,chat?,canClose,note?}
function rowModel(t){
 const b=[];
 let who;
 if(t.holder==='agent')who=t.free?'agent (job finished)':'agent working';
 else if(t.holder==='kept')who='kept for you';
 else who='yours';
 b.push({t:who,cls:t.holder==='agent'&&!t.free?'me':''});
 if(t.locked)b.push({t:'🔒 locked',cls:''});
 if(t.captchaPending)b.push({t:'⚠ captcha waits for you',cls:'warn'});
 if(t.typed)b.push({t:'✎ typed text',cls:''});
 if(t.sleeping)b.push({t:'sleeping',cls:''});
 const meta=[];
 if(t.expiresUtc)meta.push('closes '+ago(t.expiresUtc));
 return {
  title:t.title||t.site||'(no title)',url:t.url||'',badges:b,meta:meta.join(' · '),
  chat:t.chat&&t.project?{chatId:t.chat,projectId:t.project}:null,chatId:t.chat||null,
  // closable only when the lock is known to be absent (locked===false; null = unknown) and no agent job is working in it
 busy:t.holder==='agent'&&!t.free,
 canClose:t.locked===false&&!(t.holder==='agent'&&!t.free),
 note:t.holder==='kept'?'This tab was kept for you (drafts): unsent drafts in it will be lost. Close it?':t.typed?'Text typed in this tab and not sent will be lost. Close it?':'Close this tab?',
 };
}
function say(t,err){msg.textContent=t||'';msg.className=err?'err':'';}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function row(t){
 const m=rowModel(t),li=el('li');
 const info=el('div');
 info.append(el('div','t',m.title),el('div','u',m.url));
 const bl=el('div','meta');
 for(const x of m.badges)bl.append(el('span','badge '+x.cls,x.t));
 if(m.chat){
  const a=el('button','chat','chat '+m.chat.chatId.slice(-4));a.type='button';a.title='Open the chat of this agent';
  a.onclick=()=>coExt.req('chat.open',m.chat).catch((e)=>say(String(e&&e.message||e),true));
  bl.append(a);
 }else if(m.chatId)bl.append(el('span','badge',m.chatId.slice(-4)));
 if(m.meta)bl.append(document.createTextNode(' '+m.meta));
 info.append(bl);
 const act=el('div','act');
 const show=el('button','ghost','Show');show.type='button';show.title='Bring the tab and its window to the front';
 show.onclick=()=>act1('ab_focus',t,'Tab brought to the front.'+(t.holder==='agent'&&!t.free?' Press Take over in its panel to control it.':''));
 act.append(show);
 if(m.canClose){
  const c=el('button','danger','Close');c.type='button';
  // no modal dialogs in the sandboxed frame: the second press within 6 s confirms
  let armed=0;
  c.onclick=()=>{
   if(armed){clearTimeout(armed);armed=0;act1('ab_close',t,'Tab closed.');return;}
   c.textContent='Sure? Close';say(m.note);
   armed=setTimeout(()=>{armed=0;c.textContent='Close';},6000);
  };
  act.append(c);
 }
 li.append(info,act);
 return li;
}
async function act1(op,t,ok){
 try{
  const r=await call(op,{id:t.id},{timeoutMs:45000});
  if(r&&r.ok){say(ok);}else say(errText(r),true);
 }catch(e){say(String(e&&e.message||e),true);}
 load();
}
function errText(r){
 const e=r&&r.error;
 if(e==='locks_unknown')return 'Pinned tabs are unknown until the CO browser restarts with the tabs extension: it is not safe to close tabs now.';
 if(e==='browser_agent_old')return 'Closing needs browser-agent 0.18.3 or newer on this PC: update the tool library first.';
 if(e==='agent_busy')return 'An agent is working in this tab: wait for the job or take over first.';
 if(e==='not_owner')return 'This is the owner’s browser.';
 if(e==='tab_locked')return 'The tab is pinned (your lock): unpin it in the browser first.';
 if(e==='no_such_tab')return 'The tab is already gone.';
 return e||'It did not work.';
}
function render(r){
 list.textContent='';
 openBtn.hidden=!!r.running;
 if(!r.running){say('The CO browser is not running on this computer.');return;}
 const tabs=r.tabs||[];
 say(tabs.length?tabs.length+' tab'+(tabs.length>1?'s':'')+(r.locksKnown?'':' · locks unknown until the CO browser restarts'):'No tabs.');
 // agents' tabs first, then kept drafts, then yours
 const order={agent:0,kept:1,user:2};
 for(const t of tabs.slice().sort((a,b)=>(order[a.holder]??3)-(order[b.holder]??3)))list.append(row(t));
}
function unavailable(why){
 list.textContent='';openBtn.hidden=true;
 if(/device_op_unavailable/.test(why))say('The browser runs on the home PC: open this page in CO Desktop there. From a chat, an agent uses browser-agent as before.');
 else if(/module_off/.test(why))say('The module is off on this computer: CO Desktop → Connectors → Modules.',true);
 else say(why,true);
}
async function load(){
 if(busy||!allowed)return;busy=true;
 try{
  const r=await call('ab_tabs',{},{timeoutMs:45000});
  if(r&&r.ok)render(r);else{list.textContent='';say(errText(r),true);}
 }catch(e){if(!allowed)return void(busy=false);clearInterval(timer);timer=0;unavailable(String(e&&e.message||e));}
 busy=false;
}
openBtn.onclick=async()=>{
 if(!allowed)return;
 openBtn.disabled=true;say('Starting the CO browser…');
 try{const r=await call('ab_open',{},{timeoutMs:60000});if(r&&r.ok)render(r);else say(errText(r)+(r&&r.hint?' '+r.hint:''),true);}
 catch(e){say(String(e&&e.message||e),true);}
 openBtn.disabled=false;
};
refreshBtn.onclick=load;
if(typeof window!=='undefined'&&window.__AB_TEST){window.__AB_TEST.rowModel=rowModel;window.__AB_TEST.render=render;window.__AB_TEST.errText=errText;}
if(typeof coExt!=='undefined')coExt.ready.then((ctx)=>{
 // the browser of this PC is the owner's: a household member sees nothing of it (a member's CO Desktop has none)
 if(ctx.owner!==true){deny('The agent browser is the owner’s. Your own browser tabs live in your browser.');return;}
 allowed=true;refreshBtn.disabled=false;
 coExt.title('Browser');
 load();
 timer=setInterval(()=>{if(ctxVisible&&!document.hidden)load();},PERIOD);
 coExt.on('context',(c)=>{ctxVisible=c.visible!==false;if(ctxVisible)load();});
 coExt.on('refresh',load);
});
})();
