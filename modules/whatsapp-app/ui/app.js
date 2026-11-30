// SPDX-License-Identifier: AGPL-3.0-or-later
// The WhatsApp app (ext/1 shell, device app): tab "Jarvis" - the workbench's own WhatsApp account (status of its service and
// the last incoming messages with an 80-character preview, from the device op wa_app_state of CO Desktop on the home PC);
// tab "My WhatsApp" - the owner's personal WhatsApp: only a button that opens WhatsApp Web in the CO browser (drafts only,
// nothing is read). Nothing is stored; names and previews are other people's text: textContent only.
(() => {
'use strict';
const $=(id)=>document.getElementById(id);
const msg=$('msg'),list=$('msgs');
const PERIOD=15000;
let timer=0,busy=false,visible=true,tab='j',chat=null;
// access starts denied: only an owner context (ctx.owner === true) opens it, and a not_owner answer closes it again; while it is
// closed no device op is ever sent (tabs, Refresh, Open WhatsApp Web, the timer all go through call)
let allowed=false;
function deny(text){
 allowed=false;clearInterval(timer);timer=0;list.textContent='';$('svc').textContent='';
 $('jarvis').hidden=true;$('mine').hidden=true;$('refresh').disabled=true;$('webopen').disabled=true;$('tab-j').disabled=true;$('tab-m').disabled=true;
 say(text,false);
}
const call=(op,a,o)=>allowed?coExt.call(op,a,o).then((r)=>{if(r&&r.error==='not_owner')deny('This is the owner’s WhatsApp.');return r;}):Promise.reject(new Error('not_owner'));

function say(t,err){msg.textContent=t||'';msg.className=err?'err':'';}
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function when(iso){
 const s=Math.round((Date.now()-Date.parse(iso))/1000);
 if(!isFinite(s))return '';
 return s<90?'just now':s<5400?Math.round(s/60)+' min ago':s<172800?Math.round(s/3600)+' h ago':Math.round(s/86400)+' days ago';
}
// What the Jarvis tab says about the service: {ok, text}
function serviceLine(r){
 if(!r||!r.installed)return {ok:false,text:'Jarvis is not set up on this computer (module “WhatsApp agent”).'};
 const s=r.service||{};
 if(!s.alive)return {ok:false,text:'The service is not running'+(s.state&&s.state!=='unknown'?' (last state: '+s.state+')':'')+'.'};
 if(s.state==='ready')return {ok:true,text:'Connected'+(s.me?' as '+s.me:'')+' · '+(r.last24hAtLeast?'≥':'')+(r.last24h||0)+' message'+(r.last24h===1&&!r.last24hAtLeast?'':'s')+' in 24 h'};
 if(s.state==='qr'||s.state==='pairing')return {ok:false,text:'Waiting for the QR code or pairing on the PC desktop.'};
 return {ok:false,text:'Service state: '+s.state+(s.error?' ('+s.error+')':'')};
}
function msgRow(m){
 const li=el('li');
 const head=el('div');
 head.append(el('span','who',m.name||'?'));
 if(m.group)head.append(el('span','badge','group'));
 if(m.family)head.append(el('span','badge','family'));
 else if(!m.contact)head.append(el('span','badge','not a contact'));
 head.append(document.createTextNode(' '),el('span','when',when(m.t)));
 li.append(head,el('div','pv',m.preview||''));
 return li;
}
function renderJarvis(r){
 const sv=serviceLine(r),svc=$('svc');
 svc.className='svc'+(sv.ok?' ok':'');svc.textContent='';svc.append(el('span','dot'),document.createTextNode(sv.text));
 list.textContent='';
 for(const m of (r&&r.messages)||[])list.append(msgRow(m));
 if(r&&r.installed&&!(r.messages||[]).length)list.append(el('li','note','No incoming messages yet.'));
 chat=r&&r.chat||null;
 $('chat').hidden=!chat;
 say('');
}
function unavailable(why){
 clearInterval(timer);timer=0;list.textContent='';$('svc').textContent='';
 if(/device_op_unavailable/.test(why))say('This app reads the home PC: open it in CO Desktop there. Jarvis itself works from any chat and from WhatsApp.');
 else if(/module_off/.test(why))say('The module is off on this computer: CO Desktop → Connectors → Modules.',true);
 else say(why,true);
}
async function load(){
 if(busy||!allowed||tab!=='j')return;busy=true;
 try{
  const r=await call('wa_app_state',{},{timeoutMs:30000});
  if(r&&r.ok)renderJarvis(r);else say((r&&r.error==='not_owner')?'This is the owner’s WhatsApp.':(r&&r.error)||'No answer.',true);
 }catch(e){if(allowed)unavailable(String(e&&e.message||e));}
 busy=false;
}
function show(t){
 if(!allowed)return;
 tab=t;
 $('jarvis').hidden=t!=='j';$('mine').hidden=t!=='m';
 $('tab-j').setAttribute('aria-selected',t==='j');$('tab-m').setAttribute('aria-selected',t==='m');
 say('');
 if(t==='j')load();else webState();
}
async function webState(){
 try{
  const r=await call('wa_app_personal',{},{timeoutMs:45000});
  $('webnote').textContent=r&&r.ok?(r.open?'WhatsApp Web is open in the CO browser.':'WhatsApp Web is not open in the CO browser yet.'):'';
 }catch(e){if(allowed)unavailable(String(e&&e.message||e));}
}
$('tab-j').onclick=()=>show('j');
$('tab-m').onclick=()=>show('m');
$('refresh').onclick=()=>tab==='j'?load():webState();
$('chat').onclick=()=>{if(allowed&&chat)coExt.req('chat.open',chat).catch((e)=>say(String(e&&e.message||e),true));};
$('webopen').onclick=async()=>{
 if(!allowed)return;
 const b=$('webopen');b.disabled=true;say('Opening WhatsApp Web…');
 try{
  const r=await call('wa_app_personal_open',{},{timeoutMs:120000});
  if(!r||!r.ok)say((r&&r.error==='not_owner')?'This is the owner’s WhatsApp.':(r&&r.error)||'It did not open.',true);
  else say(r.how==='focused'?'WhatsApp Web brought to the front.':'Opened in the CO browser. If it asks for a QR code, scan it with your phone (Linked devices).');
  webState();
 }catch(e){say(String(e&&e.message||e),true);}
 b.disabled=false;
};
if(typeof window!=='undefined'&&window.__WA_TEST){window.__WA_TEST.serviceLine=serviceLine;window.__WA_TEST.msgRow=msgRow;window.__WA_TEST.when=when;}
if(typeof coExt!=='undefined')coExt.ready.then((ctx)=>{
 // the WhatsApp accounts of this PC are the owner's: a household member sees nothing of them
 if(ctx.owner!==true){
  deny('This app shows the owner’s WhatsApp. Your own CO chats and WhatsApp stay yours.');
  return;
 }
 allowed=true;
 coExt.title('WhatsApp');
 load();
 timer=setInterval(()=>{if(visible&&!document.hidden)load();},PERIOD);
 coExt.on('context',(c)=>{visible=c.visible!==false;if(visible)load();});
 coExt.on('refresh',load);
});
})();
