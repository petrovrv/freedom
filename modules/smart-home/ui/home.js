// SPDX-License-Identifier: AGPL-3.0-or-later
(() => {
'use strict';
const i18n=window.homeI18n, tr=s=>i18n?.t(s)??s;
const $=id=>document.getElementById(id), cards=new Map(), pending=new Map(), notes=new Map();
let data={entities:[],online:false,updated:0},kind='',busy=false,timer,signature='',planSig='',localReceipt=0,lastRefresh=0;
// The app frame is sandboxed without same-origin: the view stays in memory for the page only.
let view='plan';const proom=new Map(),plights=new Map(),ruleRows=new Map();
// Tag probability map (op home_ble_map): computed here from the receivers' packets, drawn only while shown.
let dogResp=null,dogSum=null,dogView=null,dogShown=false;
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=tr(text);return e;}
function usable(){return data.online && Date.now()/1000-localReceipt<25;}
const temperatureControl=r=>r.kind==='climate'||r.kind==='temperature';
function icon(r){return r.kind==='temperature'?'🚿': r.kind==='climate'?'♨':r.kind==='switch'?'⏻':({temperature:'🌡',humidity:'💧',battery:'▰',door:'◫',window:'◫',occupancy:'◉',motion:'◉',presence:'🏠',heat:'🔥',running:'⚙',power:'ϟ',illuminance:'☀'})[r.attrs.device_class]||'◈';}
function value(r){
 if(r.state==='unavailable'||r.state==='unknown')return tr('Нет данных');
 if(r.values?.[r.state])return tr(r.values[r.state]);
 if(r.kind==='climate')return r.attrs.current_temperature===undefined?'—':r.attrs.current_temperature+' °C';
 if(r.kind==='garage')return ({closed:tr('Закрыты'),not_closed:tr('Не закрыты')})[r.attrs.position_state]||tr('Нет данных');
 if(r.kind==='switch')return r.state==='on'?tr('Включено'):tr('Выключено');
 if(r.id.startsWith('binary_sensor.')){
  const labels={door:[tr('Закрыто'),tr('Открыто')],window:[tr('Закрыто'),tr('Открыто')],occupancy:[tr('Никого нет'),tr('Есть присутствие')],motion:[tr('Нет движения'),tr('Движение')],battery:[tr('Заряд в норме'),tr('Низкий заряд')],
  presence:[tr('Нет дома'),tr('Дома')],heat:[tr('Не горит'),tr('Горит')],running:[tr('Стоит'),tr('Работает')]};
  return (labels[r.attrs.device_class]||[tr('Нет'),tr('Да')])[r.state==='on'?1:0];
 }
 const n=Number(r.state),v=Number.isFinite(n)?Number(n.toFixed(1)):tr(r.state);
 return v+(r.attrs.unit_of_measurement?' '+r.attrs.unit_of_measurement:'');
}
function filtered(){const q=$('search').value.toLocaleLowerCase(),room=$('room').value;return data.entities.filter(r=>
 (!kind||r.kind===kind)&&(!room||r.room===room)&&(!q||(tr(r.name)+' '+tr(r.room)).toLocaleLowerCase().includes(q)));}
function makeCard(r){
 const card=el('article','card '+r.kind),top=el('div','card-top');
 top.append(el('span','icon',icon(r)),el('h3','',r.name));card.append(top);
 const val=el('div','value');card.append(val);
 let input,control,quick=[],mode,term,termRow,at,atNote;
 if(temperatureControl(r)){
  card.append(el('p','small',r.kind==='temperature'?tr('Температура горячей воды на выходе котла'):tr('Температура в комнате')));
  const row=el('div','controls');input=el('input');input.type='number';input.setAttribute('aria-label',tr('Температура: ')+tr(r.name));
  input.oninput=()=>input.dataset.dirty='1';
  control=el('button','',tr('Задать'));control.onclick=()=>{if(input.value&&input.checkValidity())setTarget(r.id,Number(input.value));else input.reportValidity();};
  const minus=el('button','secondary','−'),plus=el('button','secondary','+');
  minus.type=plus.type='button';minus.setAttribute('aria-label',tr('Уменьшить температуру'));plus.setAttribute('aria-label',tr('Увеличить температуру'));
  for(const [b,d] of [[minus,-1],[plus,1]])b.onclick=()=>{d>0?input.stepUp():input.stepDown();input.dataset.dirty='1';};
  row.append(minus,input,el('span','small','°C'),plus,control);card.append(row);quick.push(minus,plus);
  const presets=el('div','controls presets'),eco=el('button','secondary','16 °C'),auto=el('button','secondary',tr('Авто'));
  eco.onclick=()=>setTarget(r.id,16);
  auto.onclick=()=>send(data.entities.find(x=>x.id===r.id),'reset_auto');
  auto.dataset.action='reset_auto';eco.dataset.action='set_temperature';
  eco.dataset.preset='16';
  if(r.kind==='temperature'){eco.hidden=true;auto.textContent=tr('Стандарт');}presets.append(eco,auto);card.append(presets);quick.push(eco,auto);
  if(r.kind==='climate'&&r.id.startsWith('climate.')){
   // How long a manual target holds (0.15.0): till the next schedule change, or till a chosen time (default now + 1 h).
   termRow=el('div','controls term');termRow.hidden=true;term=el('select');term.setAttribute('aria-label',tr('Срок ручной уставки'));
   term.append(new Option(tr('до смены расписания'),'schedule'),new Option(tr('до времени'),'time'));
   at=el('input');at.type='time';at.required=true;at.setAttribute('aria-label',tr('Ручная уставка до'));at.hidden=true;
   atNote=el('span','small');
   term.onchange=()=>{at.hidden=term.value!=='time';delete at.dataset.dirty;render();};
   at.oninput=()=>{at.dataset.dirty='1';render();};
   termRow.append(el('span','small',tr('Держать')),term,at,atNote);card.append(termRow);
  }
  mode=el('p','small thermostat-mode');card.append(mode);
 }else if(r.kind==='garage'){
  control=el('button','',tr('Нажать пульт'));control.dataset.action='pulse';control.onclick=()=>pulseGarage(r.id);card.append(control);
 }else if(r.actions.length){
  control=el('button');control.onclick=()=>{const current=data.entities.find(x=>x.id===r.id);send(current,current.state==='on'?'turn_off':'turn_on');};card.append(control);
 }
 if(r.note)card.append(el('p','small note',r.note));
 const result=el('div','result');result.setAttribute('role','status');card.append(result);
 cards.set(r.id,{card,val,input,control,result,quick,mode,term,termRow,at,atNote});return card;
}
function render(){
 const rows=filtered(),sig=rows.map(r=>r.id).join('|');
 if(sig!==signature){signature=sig;cards.clear();$('rooms').replaceChildren();
  const rooms=[...new Set(rows.map(r=>r.room))];
  for(const room of rooms){const section=el('section','room'),grid=el('div','grid');section.append(el('h2','',room),grid);
   for(const r of rows.filter(x=>x.room===room))grid.append(makeCard(r));$('rooms').append(section);}
 }
 $('empty').hidden=rows.length>0;
 for(const r of data.entities.filter(x=>cards.has(x.id))){
  const c=cards.get(r.id),unavailable=['unknown','unavailable'].includes(r.state);
  c.card.classList.toggle('unavailable',unavailable);c.val.textContent=value(r);c.val.classList.toggle('on',r.state==='on');
  if(c.control){c.control.disabled=!usable()||unavailable||pending.has(r.id)||!r.actions.length;
   if(r.kind==='garage'){c.control.disabled=!garageReady(r);c.control.textContent=pending.has(r.id)?tr('Выполняется…'):tr('Нажать пульт');}
   else if(!temperatureControl(r))c.control.textContent=pending.has(r.id)?tr('Выполняется…'):r.state==='on'?tr('Выключить'):tr('Включить');}
  if(c.input){const a=r.attrs;c.input.min=a.min_temp;c.input.max=a.max_temp;c.input.step=a.target_temp_step||0.5;
   c.input.disabled=!usable()||unavailable||pending.has(r.id);
   if(!c.input.dataset.dirty && document.activeElement!==c.input)c.input.value=a.temperature??'';
   c.control.textContent=pending.has(r.id)?tr('Выполняется…'):tr('Задать');
   for(const b of c.quick){b.hidden=(r.kind==='temperature'&&b.dataset.preset==='16')||(b.dataset.action==='reset_auto'&&!r.actions.includes('reset_auto'));b.disabled=c.input.disabled||!r.actions.includes(b.dataset.action||'set_temperature')||(b.dataset.preset==='16'&&(16<a.min_temp||16>a.max_temp));}
   if(c.term){c.term.disabled=c.at.disabled=c.input.disabled;
    // Only a worker and script that know a deadline offer «до времени» (attrs.until, homehub 0.9.0+).
    c.termRow.hidden=a.until!==true;if(c.termRow.hidden&&c.term.value!=='schedule'){c.term.value='schedule';c.at.hidden=true;}
    if(!c.at.dataset.dirty&&document.activeElement!==c.at)c.at.value=hhmm(new Date(Date.now()+3600e3));
    c.atNote.textContent=c.term.value==='time'&&c.at.value?dayWord(new Date(untilAt(c.at.value)*1000)):'';}
   c.mode.textContent=r.kind==='temperature'?(a.control_mode==='manual'?tr('До окончания душевой сессии'):tr('Стандарт: настройка на дисплее котла')):a.control_mode==='manual'?tr('Ручной режим')+(a.manual_until?tr(' до ')+untilText(a.manual_until):''):a.control_mode==='auto'?tr('Автоматически по текущим правилам'):'';
  }
  const note=notes.get(r.id);c.result.textContent=tr(note?.text)||'';c.result.classList.toggle('error',!!note?.error);
 }
 const n=data.entities.length,rooms=new Set(data.entities.map(r=>r.room)).size;
 $('summary').textContent=rooms+tr(' комнат и зон · ')+n+tr(' показаний и устройств');
 const connected=usable();$('connection').className=connected?'':'offline';
 renderPlan();
 $('connection').textContent=connected?tr('● На связи · обновлено ')+new Date(data.updated*1000).toLocaleTimeString(i18n?.locale||'ru-RU'):
 tr('Нет свежей связи с домом. Показаны последние данные; управление временно отключено.');
}
function updateRooms(){
 const options=[...new Set(data.entities.map(r=>r.room))],sel=$('room'),old=sel.value;
 if([...sel.options].slice(1).map(x=>x.value).join('|')!==options.join('|')){
  sel.replaceChildren(new Option(tr('Все комнаты'),''),...options.map(x=>new Option(tr(x),x)));sel.value=options.includes(old)?old:'';
 }
 for(const o of sel.options)o.textContent=tr(o.value||'Все комнаты');
}
async function refresh(){
 if(busy||Date.now()-lastRefresh<2000)return;lastRefresh=Date.now();busy=true;clearTimeout(timer);
 try{
  const r=await coExt.call('home_state',{},{timeoutMs:12000});if(r.error)throw Error(r.error);
  if(JSON.stringify(data.translations)!==JSON.stringify(r.translations)){signature='';planSig='';}
  data=r;i18n?.configure(r.translations);localReceipt=Date.now()/1000-Math.max(0,r.serverNow-r.updated);updateRooms();
  await refreshDog();
  for(const [eid,p] of pending){
   const result=r.results?.[p.id];
   if(result){pending.delete(eid);notes.set(eid,{text:result.note,error:result.status!=='accepted'});
    if(result.status==='accepted'){const c=cards.get(eid);if(c?.input)delete c.input.dataset.dirty;}}
   else if(Date.now()-p.since>30000){pending.delete(eid);notes.set(eid,{text:'Ответ не получен. Проверьте состояние устройства.',error:true});}
  }
 }catch(e){data.online=false;invalidateDog();
  if(String(e).includes('home_forbidden')){$('summary').textContent=tr('Доступ к дому ещё не предоставлен');}}
 finally{busy=false;render();timer=setTimeout(refresh,document.hidden?15000:3000);}
}
function invalidateDog(){
 if(dogResp&&dogView){dogResp={...dogResp,fresh:false};dogSum=dogView.update(dogResp,data.plan?.floors||[],view==='dog');}
 else if(dogSum)dogSum={...dogSum,fresh:false,located:false};
}
async function refreshDog(){
 try{const m=await coExt.call('home_ble_map',{},{timeoutMs:8000});if(!m||m.error||!m.map){invalidateDog();return;}dogResp=m;}
 catch(e){invalidateDog();return;}
 if(!dogResp){dogSum=null;return;}
 dogView=dogView||window.dogMap.view($('dogmap'));
 dogSum=dogView.update(dogResp,data.plan?.floors||[],view==='dog');
}
const pad=n=>String(n).padStart(2,'0'),hhmm=d=>pad(d.getHours())+':'+pad(d.getMinutes()),ymd=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
// The next moment the clock shows HH:MM: today if it is still ahead, otherwise tomorrow.
function untilAt(t){const [h,m]=t.split(':').map(Number),now=new Date(),d=new Date(now);d.setHours(h,m,0,0);
 // Tomorrow: move the date first, then set the clock again, so a DST jump today does not shift the chosen time.
 if(d<=now){d.setTime(now.getTime());d.setDate(now.getDate()+1);d.setHours(h,m,0,0);}return Math.floor(d/1000);}
function dayWord(d){const t=new Date(),n=new Date(t);n.setDate(t.getDate()+1);
 return ymd(d)===ymd(t)?tr('сегодня'):ymd(d)===ymd(n)?tr('завтра'):pad(d.getDate())+'.'+pad(d.getMonth()+1);}
// manual_until of Home Assistant is local "YYYY-MM-DD HH:MM:SS"; another day is named.
function untilText(s){const day=s.slice(0,10),t=new Date(),n=new Date(t);n.setDate(t.getDate()+1);
 return (day===ymd(t)?'':day===ymd(n)?tr('завтра '):s.slice(8,10)+'.'+s.slice(5,7)+' ')+s.slice(11,16);}
function setTarget(id,v){
 const c=cards.get(id),timed=c?.term?.value==='time'&&!c.termRow.hidden;
 if(timed&&!c.at.checkValidity()){c.at.reportValidity();return;}
 send(data.entities.find(x=>x.id===id),'set_temperature',v,timed?untilAt(c.at.value):undefined);
}
async function send(r,action,v,until,extra={}){
 if(!r||pending.has(r.id)||!usable())return;
 const c=cards.get(r.id);
 if(!r.actions.includes(action)||['unknown','unavailable'].includes(r.state))return;
 if(action==='set_temperature'&&(!Number.isFinite(v)||v<r.attrs.min_temp||v>r.attrs.max_temp)){c?.input?.reportValidity();return;}
 const requestKey=Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('-');pending.set(r.id,{id:'',since:Date.now()});notes.set(r.id,{text:'Отправляем…'});render();
 try{
  const result=await coExt.call('home_control',{entity:r.id,action,value:v,requestKey,...(until?{until}:{}),...extra},{timeoutMs:12000});
  if(result.error)throw Error(result.error);
  pending.set(r.id,{id:result.id,since:Date.now()});notes.set(r.id,{text:'Ожидаем Home Assistant…'});
 }catch(e){pending.delete(r.id);notes.set(r.id,{text:'Не удалось подтвердить команду. Проверьте состояние.',error:true});}
 render();if(!busy)refresh();
}

// Native confirm is unavailable in ext/1's sandbox (no allow-modals).
function confirmGarage(name){
 return new Promise(resolve=>{
  const d=el('dialog','radiator-dialog garage-confirm'),title=el('h2','',tr(name)+tr(': нажать пульт?'));
  const text=el('p','',tr('Ворота могут начать движение или остановиться. Убедитесь, что проём свободен.'));
  const cancel=el('button','secondary',tr('Отмена')),yes=el('button','',tr('Подтвердить нажатие'));
  cancel.onclick=()=>d.close('cancel');yes.onclick=()=>d.close('yes');
  d.addEventListener('close',()=>{const ok=d.returnValue==='yes';d.remove();resolve(ok);},{once:true});
  d.append(title,text,cancel,yes);document.body.append(d);d.showModal();cancel.focus();
 });
}
function garageReady(r){return !!r&&r.kind==='garage'&&r.actions.includes('pulse')&&usable()&&!pending.has(r.id)&&r.state==='off'&&['closed','not_closed'].includes(r.attrs.position_state);}
async function pulseGarage(id){
 const r=data.entities.find(x=>x.id===id);if(!garageReady(r))return;
 const expectedState=r.attrs.position_state;
 if(!await confirmGarage(r.name))return;
 const current=data.entities.find(x=>x.id===id);if(!garageReady(current)||current.attrs.position_state!==expectedState)return;
 await send(current,'pulse',undefined,undefined,{confirmed:true,expectedState});
}
const radiatorDialog=el('dialog','radiator-dialog');document.body.append(radiatorDialog);
function openRadiator(id){
 const r=data.entities.find(x=>x.id===id);if(!r)return;
 radiatorDialog.dataset.entity=id;
 const close=el('button','secondary dialog-close',tr('Закрыть'));close.onclick=()=>radiatorDialog.close();
 const title=el('h2','',r.room);title.id='radiator-dialog-title';radiatorDialog.setAttribute('aria-labelledby',title.id);
 // A manual radiator brings the switches that steer it (dashboard.json "controls", homehub 0.9.1+), e.g. «Гостиной пользуются».
 const extra=(r.controls||[]).map(id=>data.entities.find(x=>x.id===id&&x.room===r.room)).filter(Boolean).map(makeCard);
 radiatorDialog.replaceChildren(close,title,makeCard(r),...extra);radiatorDialog.showModal();render();
}
radiatorDialog.addEventListener('close',()=>{signature='';render();});

// Floor plan (dashboard.json plan, sent by the home worker): rooms linked to entity rooms by name.
const SVG='http://www.w3.org/2000/svg';
function svg(tag,attrs){const e=document.createElementNS(SVG,tag);for(const k in attrs)e.setAttribute(k,attrs[k]);return e;}
function roomTemp(rows){
 rows=rows.filter(r=>!r.short);
 const s=rows.find(r=>r.kind==='sensor'&&r.attrs.device_class==='temperature'&&!r.id.startsWith('binary_sensor.'))
  ||rows.find(r=>r.kind==='climate');
 if(!s)return null;
 const v=s.kind==='climate'?s.attrs.current_temperature:Number(s.state);
 return ['unknown','unavailable'].includes(s.state)||v===null||v===undefined||v===''||!Number.isFinite(Number(v))?NaN:Number(v);
}
function tempClass(t){return t===null?'':Number.isNaN(t)?'nodata':t<17?'cold':t<19?'cool':t<=22.5?'ok':t<=24?'warm':'hot';}
function openRoom(room){view='list';$('room').value=room;render();}
function lightButton(x){
 const b=el('button','',({floor:tr('Т'),table:'●',ceiling:'⊗'})[x.symbol]||'💡');b.type='button';
 b.onclick=()=>{const cur=data.entities.find(y=>y.id===x.id);if(cur)send(cur,cur.state==='on'?'turn_off':'turn_on');};
 plights.set(x.id,[...(plights.get(x.id)||[]),b]);return b;
}
const doorLines=new Map();
const contacts=new Map(),radiators=new Map(),heatLabels=new Map(),activeLabels=new Map();
const radiator=x=>x.kind==='climate'||(x.id.startsWith('binary_sensor.')&&x.attrs.device_class==='heat');
function radiatorState(r,fresh){
 const number=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
 if(!fresh||['unknown','unavailable'].includes(r.state))return null;
 if(r.kind!=='climate')return ['on','off'].includes(r.state)?r.state==='on':null;
 if(r.state==='off')return false;
 return number(r.attrs.temperature)&&number(r.attrs.current_temperature)?Number(r.attrs.temperature)>Number(r.attrs.current_temperature):null;
}
// A room's latched boiler request is distinct from an open radiator valve.
// Installations opt in with a read-only binary sensor labelled 'Запрос котла'.
function radiatorRequest(r,entities,fresh){
 if(!fresh)return null;
 const requests=entities.filter(x=>x.room===r.room&&x.id.startsWith('binary_sensor.')&&x.short==='Запрос котла');
 if(requests.some(x=>x.state==='on'))return true;
 return requests.some(x=>!['on','off'].includes(x.state))?null:false;
}
const points=x=>x.positions?.length?x.positions:(x.at?[x.at]:[]);
const contact=x=>x.id.startsWith('binary_sensor.')&&['window','door'].includes(x.attrs.device_class);
// A switch that steers a radiator is not a lamp: no 💡 button for it on the plan.
const lamp=x=>x.kind==='switch'&&x.actions.length&&!data.entities.some(r=>r.controls?.includes(x.id));
function buildPlan(){
 proom.clear();plights.clear();ruleRows.clear();contacts.clear();radiators.clear();heatLabels.clear();activeLabels.clear();doorLines.clear();const box=el('div','floors'),people=el('div','ppeople');people.id='ppeople';
 for(const f of data.plan.floors){
  const sec=el('section','floor'),fb=el('div','floor-box');fb.style.aspectRatio=f.w+' / '+f.h;
  if(f.name)sec.append(el('h2','',f.name));
  for(const r of f.rooms){
   const linked=!!r.room&&data.entities.some(x=>x.room===r.room),d=el('div','proom '+(linked?'linked':'blank'));
   Object.assign(d.style,{left:r.x/f.w*100+'%',top:r.y/f.h*100+'%',width:r.w/f.w*100+'%',height:r.h/f.h*100+'%'});
   if(r.polygon?.length>=3)d.style.clipPath='polygon('+r.polygon.map(p=>(p[0]-r.x)/r.w*100+'% '+(p[1]-r.y)/r.h*100+'%').join(',')+')';
   if(r.name)d.append(el('div','pname',r.name));
   if(linked){
    const t=el('div','ptemp'),m=el('div','pmeta'),l=el('div','plights'),rule=el('div','prule');d.append(t,m,rule,l);
    d.title=tr(r.room);d.tabIndex=0;d.setAttribute('role','button');d.setAttribute('aria-label',tr('Открыть: ')+tr(r.room));
    d.onclick=e=>{if(!e.target.closest('button'))openRoom(r.room);};
    d.onkeydown=e=>{if(e.key==='Enter'&&e.target===d)openRoom(r.room);};
    for(const x of data.entities.filter(x=>x.room===r.room&&lamp(x)&&!points(x).length))l.append(lightButton(x));
    proom.set(d,{room:r.room,t,m,rule});
   }
   fb.append(d);
  }
  // Lights with a plan position (dashboard.json "at"): a button at that point of the floor of their room.
  const here=new Set(f.rooms.map(r=>r.room).filter(Boolean));
  for(const x of data.entities.filter(x=>(lamp(x)||(contact(x)&&!f.lines.some(l=>['door','garage'].includes(l.kind)&&l.entity===x.id))||radiator(x)||x.kind==='temperature')&&points(x).length&&here.has(x.room))){
   for(const at of points(x)){
    const w=el('div','plights pat');Object.assign(w.style,{left:at[0]/f.w*100+'%',top:at[1]/f.h*100+'%'});
    if(radiator(x)){
     w.className='radiator-position';
     const room=f.rooms.find(r=>r.room===x.room&&at[0]>=r.x&&at[0]<=r.x+r.w&&at[1]>=r.y&&at[1]<=r.y+r.h);
     const vertical=!!room&&Math.min(at[0]-room.x,room.x+room.w-at[0])<Math.min(at[1]-room.y,room.y+room.h-at[1]);
     if(vertical)w.classList.add('vertical');
     // Real length along the wall (dashboard.json "length", m): the floor box keeps the plan's aspect, so % of its width fits both axes.
     if(x.length>0)w.style.width=x.length/f.w*100+'%';
     if(x.heat){const h=el('span','radiator-heat'+(vertical?' side':''));Object.assign(h.style,{left:at[0]/f.w*100+'%',top:at[1]/f.h*100+'%'});
      heatLabels.set(x.id,[...(heatLabels.get(x.id)||[]),h]);fb.append(h);}
     // ВКЛ/ВЫКЛ badge (0.18.1, dashboard.json "active", homehub 0.9.4+): does the house actively heat this room (raise the flow for it)?
     if('active' in x){const v=el('span','radiator-onoff'+(vertical?' side':''));Object.assign(v.style,{left:at[0]/f.w*100+'%',top:at[1]/f.h*100+'%'});
      activeLabels.set(x.id,[...(activeLabels.get(x.id)||[]),v]);fb.append(v);}
     const b=el('button','radiator '+(x.kind==='climate'?'automatic':'manual'));b.type='button';b.onclick=()=>x.kind==='climate'||x.controls?.length?openRadiator(x.id):openRoom(x.room);
     b.append(el('span','radiator-ribs'),el('span','radiator-type',x.kind==='climate'?tr('А'):tr('Р')));
     radiators.set(x.id,[...(radiators.get(x.id)||[]),b]);w.append(b);
    }else if(x.kind==='temperature'){const b=el('button','water-control','🚿 °C');b.type='button';b.title=tr(x.name);b.setAttribute('aria-label',tr(x.name));b.onclick=()=>openRadiator(x.id);w.append(b);}
    else if(lamp(x))w.append(lightButton(x));
    else {
     const b=el('button','contact','◫');b.type='button';b.onclick=()=>x.kind==='climate'?openRadiator(x.id):openRoom(x.room);
     contacts.set(x.id,[...(contacts.get(x.id)||[]),b]);w.append(b);
    }
    fb.append(w);
   }
  }
  for(const label of f.labels||[]){
   const d=el('span','plan-label',label.text);d.title=tr(label.text);
   Object.assign(d.style,{left:label.x/f.w*100+'%',top:label.y/f.h*100+'%'});fb.append(d);
  }
  const s=svg('svg',{viewBox:'0 0 '+f.w+' '+f.h,preserveAspectRatio:'none','aria-hidden':'true'});
  if(f.outline.length>2)s.append(svg('polygon',{points:f.outline.map(p=>p.join(',')).join(' '),fill:'none',stroke:'#26332b','stroke-width':4,'vector-effect':'non-scaling-stroke'}));
  for(const r of f.rooms)if(r.polygon?.length>=3)s.append(svg('polygon',{points:r.polygon.map(p=>p.join(',')).join(' '),fill:'none',stroke:'#8d9a8f','stroke-width':1,'vector-effect':'non-scaling-stroke'}));
  const colors={door:'#2a9d3a',window:'#4f9fd6',wall:'#26332b'};
  for(const ln of f.lines.filter(l=>!['door','garage'].includes(l.kind)))s.append(svg('line',{x1:ln.x1,y1:ln.y1,x2:ln.x2,y2:ln.y2,stroke:colors[ln.kind],'stroke-width':ln.kind==='wall'?2:5,'vector-effect':'non-scaling-stroke'}));
  for(const ln of f.lines.filter(l=>['door','garage'].includes(l.kind))){
   // Cut the doorway through wall/outline strokes; the leaf itself follows the contact.
   const coords={x1:ln.x1,y1:ln.y1,x2:ln.x2,y2:ln.y2,'vector-effect':'non-scaling-stroke'};
   s.append(svg('line',{...coords,stroke:'#fafcf9','stroke-width':7}));
   const leaf=svg('line',{...coords,class:'door-leaf','stroke-width':4}),arc=svg('path',{class:'door-swing',fill:'none','stroke-width':1,'vector-effect':'non-scaling-stroke'});
   const mark=svg('text',{x:(ln.x1+ln.x2)/2,y:(ln.y1+ln.y2)/2,'font-size':Math.max(f.w,f.h)*.025,'text-anchor':'middle',class:'door-unknown'});
   s.append(arc,leaf,mark);
   let button;
   if(ln.kind==='garage'&&ln.control){button=el('button','garage-control',tr('Ворота'));button.type='button';button.onclick=()=>openRadiator(ln.control);
    Object.assign(button.style,{left:(ln.x1+ln.x2)/2/f.w*100+'%',top:(ln.y1+ln.y2)/2/f.h*100+'%'});fb.append(button);}
   doorLines.set(leaf,{ln,arc,mark,button});
  }
  fb.append(s);sec.append(fb);
  const rules=el('div','heating-rules');rules.append(el('h3','',tr('Отопление сейчас')));
  for(const room of here){const row=el('p');rules.append(row);ruleRows.set(row,room);}
  sec.append(rules);box.append(sec);
 }
 const legend=el('div','plegend');
 for(const [c,t] of [['#b9d6f2','< 17 °C'],['#d6e9f5','17–19'],['#cdebd3','19–22,5'],['#fbdcb4','22,5–24'],['#f5ae96','> 24'],['#e2e2e2',tr('нет данных')]]){
  const s=el('span','sw',t);s.style.setProperty('--c',c);legend.append(s);}
 legend.append(el('span','',tr('Радиатор: красный — инициатор работы котла; зелёный — уставка выше температуры (ручной — попутный нагрев); серый — нет потребности; А — умный, Р — ручной, ? — нет данных. Т — торшер, ● — настольная лампа, ⊗ — основной свет; Двери поворачиваются при открытии; открытые ворота — проём; пунктир и ? — нет данных. ◫ — окно; нажмите на комнату, чтобы открыть её устройства')));
 $('plan').replaceChildren(people,box,legend);
}
function renderPlan(){
 const has=!!data.plan?.floors?.length,dog=!!dogSum;$('views').hidden=!has&&!dog;
 const dogBtn=$('views').querySelector('[data-view="dog"]');dogBtn.hidden=!dog;if(dog)dogBtn.textContent=tr('Где ')+tr(dogSum.name);
 const showDog=dog&&view==='dog',showPlan=has&&view==='plan'&&!showDog;
 $('plan').hidden=!showPlan;$('dogmap').hidden=!showDog;$('list').hidden=showPlan||showDog;
 for(const b of $('views').children)b.classList.toggle('selected',b.dataset.view===(showDog?'dog':showPlan?'plan':'list'));
 if(showDog&&dogShown!==true)dogView.redraw(data.plan?.floors||[]);
 dogShown=showDog;
 if(!showPlan)return;
 const sig=JSON.stringify(data.plan)+'|'+data.entities.map(r=>[r.id,r.room,r.kind,r.actions.join(','),JSON.stringify([r.at,r.positions,r.symbol,r.length,!!r.heat,r.attrs.device_class,r.controls,'active' in r])].join(':')).join('|');
 if(sig!==planSig){planSig=sig;buildPlan();}
 for(const [d,p] of proom){
  const rows=data.entities.filter(r=>r.room===p.room),t=roomTemp(rows);
  d.className='proom linked '+tempClass(t);
  p.t.textContent=t===null?'':Number.isNaN(t)?'—':t.toFixed(1)+'°';
  const hum=rows.find(r=>r.attrs.device_class==='humidity'&&Number.isFinite(Number(r.state)));
  const cl=rows.find(r=>r.kind==='climate'&&r.attrs.temperature!==undefined&&r.attrs.temperature!==null);
  const bin=r=>r.id.startsWith('binary_sensor.')&&r.state==='on';
  const who=rows.some(r=>bin(r)&&['occupancy','motion','presence'].includes(r.attrs.device_class));
  const win=rows.some(r=>bin(r)&&!r.short&&r.attrs.device_class==='window');
  const door=rows.some(r=>bin(r)&&!r.short&&r.attrs.device_class==='door');
  const rule=rows.find(r=>r.short==='Правило');
  p.rule.textContent=rule?(usable()?value(rule):tr('Правило: нет свежих данных')):'';
  p.m.textContent=[hum?Math.round(Number(hum.state))+' %':'',cl?'→ '+cl.attrs.temperature+'°':'',who?tr('◉ кто-то есть'):'',
   win?tr('окно открыто'):'',door?tr('дверь открыта'):'',...rows.filter(r=>r.short&&r.short!=='Правило'&&r.short!=='Запрос котла').map(shortText)].filter(Boolean).join(' · ');
 }
 for(const [id,bs] of radiators){
  const r=data.entities.find(x=>x.id===id);if(!r)continue;
  const heat=radiatorState(r,usable()),request=radiatorRequest(r,data.entities,usable());
  const active='active' in r&&usable()&&typeof r.active==='boolean'?r.active:null;
  for(const v of activeLabels.get(id)||[]){v.textContent=active===null?'?':active?tr('ВКЛ'):tr('ВЫКЛ');
   v.classList.toggle('on',active===true);v.classList.toggle('off',active===false);v.classList.toggle('unknown',active===null);}
  for(const b of bs){b.classList.toggle('heating',heat===true&&request!==true);b.classList.toggle('requesting',request===true);b.classList.toggle('unknown',request===null||heat===null);
   b.title=tr(r.name)+': '+(request===true?tr('по запросу этой комнаты работает котёл'):request===null?tr('запрос котла неизвестен'):heat===null?tr('нет свежих данных'):heat?(r.kind==='climate'?tr('уставка выше температуры · без запроса котла'):tr('открытый ручной радиатор · попутный нагрев')):tr('закрыт / нет потребности в нагреве'))+(r.kind==='climate'?' · '+r.attrs.current_temperature+' → '+r.attrs.temperature+' °C':tr(' · ручной кран'));
   if('active' in r)b.title=tr(r.name)+': '+(active===null?tr('ВКЛ/ВЫКЛ неизвестно'):active?tr('ВКЛ (дом греет комнату, подача поднимается под неё)'):tr('ВЫКЛ (подача минимальная, по другим комнатам)'))+' · '+b.title.slice(tr(r.name).length+2);
   const out=heatText(r,usable());if(out.title)b.title+=' · '+out.title;
   b.setAttribute('aria-label',b.title);}
  for(const h of heatLabels.get(id)||[]){const out=heatText(r,usable());h.textContent=out.text;h.classList.toggle('idle',!out.warm);}
 }
 for(const [row,room] of ruleRows){
  const rule=data.entities.find(r=>r.room===room&&r.short==='Правило');
  row.textContent=tr(room)+' — '+(!usable()?tr('нет свежих данных'):rule?value(rule)+(rule.note?' · '+tr(rule.note):''):tr('Управление отоплением не настроено'));
 }
 renderPeople();
 renderDoors();
 for(const [id,bs] of contacts)for(const b of bs){
  const r=data.entities.find(x=>x.id===id);if(!r)continue;
  const bad=!usable()||!['on','off'].includes(r.state);
  b.classList.toggle('open',!bad&&r.state==='on');b.classList.toggle('closed',!bad&&r.state==='off');
  b.textContent=bad?'?':'◫';b.title=tr(r.name)+': '+(bad?tr('нет свежих данных'):r.state==='on'?tr('открыто'):tr('закрыто'));
  b.setAttribute('aria-label',b.title);
 }
 for(const [id,bs] of plights)for(const b of bs){
  const r=data.entities.find(x=>x.id===id);if(!r)continue;const bad=['unknown','unavailable'].includes(r.state);
  b.classList.toggle('on',r.state==='on');b.disabled=!usable()||bad||pending.has(id);
  b.title=tr(r.name)+': '+(pending.has(id)?tr('выполняется…'):bad?tr('нет данных'):r.state==='on'?tr('включено'):tr('выключено'));b.setAttribute('aria-label',b.title);
 }
}
function renderDoors(){
 for(const [leaf,{ln,arc,mark,button}] of doorLines){
  const r=data.entities.find(x=>x.id===ln.entity),state=usable()?r?.state:null;
  const open=['on','open','not_closed'].includes(state),closed=['off','closed'].includes(state),known=open||closed;
  const hx=ln.hinge===2?ln.x2:ln.x1,hy=ln.hinge===2?ln.y2:ln.y1;
  const ex=ln.hinge===2?ln.x1:ln.x2,ey=ln.hinge===2?ln.y1:ln.y2,dx=ex-hx,dy=ey-hy;
  const swing=ln.swing===-90?-1:1,ox=hx-dy*swing,oy=hy+dx*swing,rotated=open&&ln.kind==='door'&&ln.hinge&&ln.swing;
  leaf.setAttribute('x1',hx);leaf.setAttribute('y1',hy);leaf.setAttribute('x2',rotated?ox:ex);leaf.setAttribute('y2',rotated?oy:ey);
  leaf.setAttribute('stroke',known?'#26703c':'#777');leaf.setAttribute('stroke-dasharray',known?'none':'4 3');
  leaf.style.display=ln.kind==='garage'&&open?'none':'';
  const radius=Math.hypot(dx,dy);arc.setAttribute('d',rotated?`M ${ex} ${ey} A ${radius} ${radius} 0 0 ${swing>0?1:0} ${ox} ${oy}`:'');arc.setAttribute('stroke','#73957a');
  mark.textContent=known?'':'?';leaf.dataset.state=known?open?'open':'closed':'unknown';
  if(button){const control=data.entities.find(x=>x.id===ln.control);button.textContent=known?closed?tr('Закрыты ▾'):tr('Проём ▾'):'? ▾';
   button.disabled=!control;button.setAttribute('aria-label',(tr(control?.name)||tr('Ворота'))+': '+(known?closed?tr('закрыты'):tr('не закрыты'):tr('нет данных')));button.title=(tr(control?.name)||tr('Ворота'))+' · '+(garageReady(control)?tr('Управление пультом'):tr('Нет свежих данных или управление недоступно'));}
 }
}
// Live output of a radiator (dashboard.json "heat": HA sensors of power and inlet water): "935 Вт · 46°".
function heatText(r,fresh){
 const h=r.heat,w=Number(h?.w),t=Number(h?.t);
 if(!h||!fresh||h.w===null||h.w===undefined||!Number.isFinite(w))return {text:'',title:'',warm:false};
 if(w<1)return {text:'0 Вт',title:tr('тепло не отдаёт (кран закрыт или насос котла стоит)'),warm:false};
 const temp=h.t!==null&&h.t!==undefined&&Number.isFinite(t);
 return {text:Math.round(w)+tr(' Вт')+(temp?' · '+t.toFixed(0)+'°':''),title:tr('отдаёт ≈')+Math.round(w)+tr(' Вт')+(temp?tr(', вода на входе ≈')+t.toFixed(1)+' °C':''),warm:true};
}
// Row with a short label: binary sensors only when on ("🔥 горелка"), others "label value".
function shortText(r){
 if(['unknown','unavailable'].includes(r.state))return tr(r.short)+' —';
 if(r.id.startsWith('binary_sensor.'))return r.state==='on'?tr(r.short):'';
 if(r.values?.[r.state])return tr(r.short)+' '+tr(r.values[r.state]);
 const n=Number(r.state);if(!Number.isFinite(n))return tr(r.short)+' '+tr(r.state);
 const u=r.attrs.unit_of_measurement;return tr(r.short)+' '+(u==='°C'?n.toFixed(0)+'°':Number(n.toFixed(1))+(u?' '+u:''));
}
function renderPeople(){
 const box=$('ppeople');if(!box)return;
 const ps=data.entities.filter(r=>r.role==='person');box.hidden=!ps.length&&!dogSum;
 box.replaceChildren(...ps.map(r=>{
  const bad=['unknown','unavailable'].includes(r.state),home=r.state==='on';
  return el('span','person '+(bad?'nodata':home?'home':'away'),(home?'🏠 ':'· ')+tr(r.name)+(bad?tr(' — нет данных'):home?tr(' дома'):r.heading?tr(' — едет домой'):tr(' — не дома')));
 }));
 if(dogSum){const b=el('button','person dog'+(dogSum.fresh?'':' nodata'),'🐕 '+tr(dogSum.name)+': '+(dogSum.fresh?(dogSum.located?tr(dogSum.zone).toLocaleLowerCase(i18n?.locale||'ru-RU')+' ≈'+Math.round(dogSum.p*100)+' %':tr('место неизвестно')):tr('нет свежих данных')));
  b.type='button';b.title=tr('Открыть карту вероятности');b.onclick=()=>{view='dog';render();};box.append(b);}
}
$('views').onclick=e=>{const b=e.target.closest('button');if(!b)return;view=b.dataset.view;render();};
$('search').oninput=render;$('room').onchange=render;$('refresh').onclick=refresh;
$('kinds').onclick=e=>{const b=e.target.closest('button');if(!b)return;kind=b.dataset.kind;
 for(const x of $('kinds').children)x.classList.toggle('selected',x===b);render();};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
window.addEventListener('focus',()=>{if(!document.hidden)refresh();});
// ext/1 F14b: an agent ran an action of this app (core event refresh)
coExt.on('refresh',()=>{lastRefresh=0;refresh();});
function renderPair(){
 const b=$('pair'),s=pair.state;
 $('pair-label').textContent=pair.text();b.className='secondary pair '+s.state;
 b.disabled=pair.busy||s.state==='offline'||s.state==='stopping';
 b.title=pair.active()?tr('Нажмите, чтобы остановить'):tr('Открыть сопряжение новых Zigbee-устройств на 5 минут');
 const note=[s.device,s.note].filter(Boolean).map(tr).join(' · ');$('pair-note').textContent=note;$('pair-note').hidden=!note;
}
function translateStatic(){
 document.documentElement.lang=i18n?.language||'ru';
 for(const e of document.querySelectorAll('[data-i18n]'))e.textContent=tr(e.dataset.i18n);
 for(const e of document.querySelectorAll('[data-i18n-placeholder]'))e.placeholder=tr(e.dataset.i18nPlaceholder);
 for(const e of document.querySelectorAll('[data-i18n-label]'))e.setAttribute('aria-label',tr(e.dataset.i18nLabel));
 document.title=tr('Дом');coExt.title(tr('Дом'));
}
if($('language'))$('language').onchange=()=>{
 const edits=new Map();
 for(const [id,c] of cards)if(c.input)edits.set(id,{value:c.input.value,dirty:c.input.dataset.dirty,
  term:c.term?.value,at:c.at?.value,atDirty:c.at?.dataset.dirty});
 const opened=radiatorDialog.open?radiatorDialog.dataset.entity:null;
 i18n?.setLanguage($('language').value);translateStatic();
 // Rebuild presentation only. Pending commands and canonical data survive the switch.
 signature='';planSig='';updateRooms();render();if(pair)renderPair();
 if(opened)openRadiator(opened);
 for(const [id,saved] of edits){const c=cards.get(id);if(!c?.input)continue;
  c.input.value=saved.value;if(saved.dirty)c.input.dataset.dirty=saved.dirty;
  if(c.term){c.term.value=saved.term;c.at.value=saved.at;c.at.hidden=c.term.value!=='time';
   if(saved.atDirty)c.at.dataset.dirty=saved.atDirty;}
 }
 render();
};
translateStatic();
let pair;
coExt.ready.then(ctx=>{coExt.title(tr('Дом'));refresh();setInterval(render,1000);
 if(ctx.owner){$('pair').hidden=false;pair=window.zigbeePair(renderPair);$('pair').onclick=()=>pair.toggle();pair.refresh();}
});
})();
