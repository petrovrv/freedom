// SPDX-License-Identifier: AGPL-3.0-or-later
// Tray of the Home app (ext/1 shell): the live mini map of the tagged pet, quick switches marked "tray" in dashboard.json
// (homehub 0.9.3+, e.g. a room's heating "in use" switch: one click toggles it, for every household member), and a small
// chip with the countdown while Zigbee pairing runs and for a minute after its result. The pairing button itself lives
// on the Home page (/x/smart-home/home).
(() => {
'use strict';
const chip=document.getElementById('chip'),label=document.getElementById('label');
let pair,last='',mapView,response,plan=[],lastGood=0,timer=0,running=false;
const status=document.getElementById('status'),home=document.getElementById('home'),trayBox=document.getElementById('tray');
const light=document.createElement('span');light.id='pet-light';light.setAttribute('aria-hidden','true');home.append(light);
const LIGHT_LABELS={unknown:'Неизвестно',outside:'На улице',front:'Перед домом',home:'Дома'};
function showLight(state){const key=Object.hasOwn(LIGHT_LABELS,state)?state:'unknown';light.dataset.state=key;light.textContent=LIGHT_LABELS[key];}
function context(ctx){document.body.classList.toggle('compact',ctx.vw<900);size();}
showLight('unknown');
// Icons of quick switches by the name in dashboard.json "tray". lounge: floor lamp, armchair, radiator.
const ICONS={lounge:'<svg viewBox="0 0 40 24" width="40" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
 +'<path class="shade" d="M3 3h6l1.5 4.5h-9z"/><path d="M6 7.5V21M3.5 21h5"/>'
 +'<path d="M13 12.5V9.5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v3"/><path d="M12 12.5h12v4.5H12z"/><path d="M13.5 17v3M22.5 17v3"/>'
 +'<path d="M27 9h11v10H27z"/><path d="M29.7 9v10M32.5 9v10M35.3 9v10M28 19v2M37 19v2"/>'
 +'<path class="heat" d="M29.5 6.5q1-1.2 0-2.4M32.5 6.5q1-1.2 0-2.4M35.5 6.5q1-1.2 0-2.4"/></svg>'};
const tray=new Map(),trayRows=new Map(),trayPending=new Map(),trayErrors=new Map();
let trayState=null;
function size(){const w=Math.ceil(status.getBoundingClientRect().width)+2;const key=String(w);if(key!==last){last=key;coExt.size(w,32,false);}}
function render(){
 const s=pair.state,show=pair.active()||pair.recent();
 chip.hidden=!show;chip.className=s.state;
 const t=s.state==='success'?'✓':s.state==='timeout'||s.state==='error'?'!':(pair.text().match(/\d+:\d\d/)||['…'])[0];
 label.textContent=t;
 chip.title='Zigbee: '+pair.text()+(s.device?' · '+s.device:'')+' · открыть Дом';
 chip.setAttribute('aria-label',chip.title);
 size();
}
// h: a fresh home_state, null = the read failed, undefined = redraw with the last rows (after a click).
function renderTray(h){
 if(h!==undefined)trayState=h;
 const live=trayState;
 const rows=h===undefined?[...trayRows.values()]:h?(h.entities||[]).filter(r=>typeof r.tray==='string'&&ICONS[r.tray]
  &&r.actions?.includes('turn_on')&&r.actions?.includes('turn_off')).slice(0,3):[...trayRows.values()];
 for(const [id,b] of tray)if(!rows.some(r=>r.id===id)){b.remove();tray.delete(id);trayRows.delete(id);trayPending.delete(id);trayErrors.delete(id);}
 for(const r of rows){
  let b=tray.get(r.id);
  if(!b){b=document.createElement('button');b.type='button';b.innerHTML=ICONS[r.tray];b.onclick=()=>toggle(r.id);trayBox.append(b);tray.set(r.id,b);}
  trayRows.set(r.id,r);
  const p=trayPending.get(r.id),res=p&&p.id&&h?h.results?.[p.id]:null;
  if(res){trayPending.delete(r.id);if(res.status!=='accepted')trayErrors.set(r.id,{text:res.note||'Команда не выполнена',at:Date.now()});}
  else if(p&&Date.now()-p.since>30000){trayPending.delete(r.id);trayErrors.set(r.id,{text:'Ответ не получен, проверьте состояние',at:Date.now()});}
  const err=trayErrors.get(r.id);if(err&&Date.now()-err.at>60000)trayErrors.delete(r.id);
  const bad=!live||live.online===false||['unknown','unavailable'].includes(r.state),on=r.state==='on',busy=trayPending.has(r.id);
  b.className='tray-btn '+(bad?'bad':on?'on':'off')+(busy?' busy':'')+(trayErrors.has(r.id)?' err':'');
  b.disabled=bad||busy;b.setAttribute('aria-pressed',String(on));
  b.title=r.name+': '+(bad?'нет связи с домом':on?'включено':'выключено')
   +(busy?' · отправляем…':bad?'':' · нажмите, чтобы '+(on?'выключить':'включить'))
   +(trayErrors.has(r.id)?' · '+trayErrors.get(r.id).text:'')+(r.note?'\n'+r.note:'');
  b.setAttribute('aria-label',b.title);
 }
 size();
}
async function toggle(id){
 const r=trayRows.get(id);if(!r||trayPending.has(id))return;
 const action=r.state==='on'?'turn_off':'turn_on';
 const requestKey=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('-');
 trayErrors.delete(id);trayPending.set(id,{id:'',since:Date.now()});renderTray();
 try{const res=await coExt.call('home_control',{entity:id,action,requestKey},{timeoutMs:12000});
  if(!res||res.error)throw Error(res?.error||'no answer');if(tray.has(id))trayPending.set(id,{id:res.id,since:Date.now()});else trayPending.delete(id);}
 catch(e){trayPending.delete(id);trayErrors.set(id,{text:'Не удалось отправить ('+String(e.message||e).slice(0,60)+')',at:Date.now()});}
 renderTray();kick();
}
function kick(){clearTimeout(timer);timer=setTimeout(refreshMap,running?1500:0);}
async function refreshMap(){
 if(running){kick();return;}running=true;
 try{
  const [r,h]=await Promise.all([coExt.call('home_ble_map',{},{timeoutMs:8000}).catch(()=>null),coExt.call('home_state',{},{timeoutMs:8000}).catch(()=>null)]);
  renderTray(h&&!h.error?h:null);
  if(!r?.map||r.error||!h||h.error)throw new Error('No map');
  response=r;plan=h.plan?.floors||[];
  mapView=mapView||window.dogMap.view(document.getElementById('mini'),true);
  const summary=mapView.update(r,plan,true);lastGood=Date.now();
  showLight(summary.traffic);
  home.title=summary.name+': '+LIGHT_LABELS[summary.traffic]+' — оценка · открыть Дом';
  home.setAttribute('aria-label',home.title);size();
 }catch(e){invalidateMap();}
 finally{running=false;clearTimeout(timer);timer=setTimeout(refreshMap,trayPending.size?1500:document.hidden?15000:5000);}
}
function invalidateMap(){
 showLight('unknown');
 if(!mapView)document.getElementById('mini').textContent='Дом · ?';
 if(mapView&&response)mapView.update({...response,fresh:false},plan,true);
 home.title='Местоположение неизвестно · открыть Дом';home.setAttribute('aria-label',home.title);
}
setInterval(()=>{if(lastGood&&Date.now()-lastGood>20000)invalidateMap();},1000);
coExt.ready.then(ctx=>{
 coExt.size(0,0,false);
 context(ctx);coExt.on('context',context);
 home.onclick=()=>coExt.navigate('/x/smart-home/home','self');
 size();refreshMap();
 if(!ctx.owner)return;
 chip.onclick=()=>coExt.navigate('/x/smart-home/home','self');
 pair=window.zigbeePair(render,true);pair.refresh();
});
})();
