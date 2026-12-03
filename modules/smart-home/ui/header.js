// SPDX-License-Identifier: AGPL-3.0-or-later
// Tray of the Home app (ext/1 shell): nothing while Zigbee pairing is idle; a small chip with the countdown while it
// runs and for a minute after its result. The button itself lives on the Home page (/x/smart-home/home).
(() => {
'use strict';
const chip=document.getElementById('chip'),label=document.getElementById('label');
let pair,last='',receivers=[],offset=0;
const status=document.getElementById('status'),ble=document.getElementById('ble');
function size(){const w=Math.ceil(status.getBoundingClientRect().width)+2;const key=String(w);if(key!==last){last=key;coExt.size(w,32,false);}}
function renderBle(){
 ble.textContent='';
 for(const row of receivers){const look=window.bleLamp(row,Date.now()/1000+offset),b=document.createElement('button'),dot=document.createElement('span');
 b.className='ble-chip';dot.className='ble-lamp';dot.style.background=look.color;dot.setAttribute('aria-hidden','true');
 b.append(dot,document.createTextNode(row.id==='pc'?'PC':'Hub'));
 b.title=(row.label||row.id)+': '+look.text+(row.lastSeen?' · последний сигнал '+new Date((row.lastSeen-offset)*1000).toLocaleTimeString():'')+' · красный: слабый, синий: сильный';b.setAttribute('aria-label',b.title);b.onclick=()=>coExt.navigate('/x/smart-home/home','self');ble.appendChild(b);}
 size();
}
function pollBle(){return coExt.call('home_ble_state',{}).then(s=>{receivers=Array.isArray(s.receivers)?s.receivers:[];offset=(s.serverNow||Date.now()/1000)-Date.now()/1000;renderBle();},()=>renderBle());}
function render(){
 const s=pair.state,show=pair.active()||pair.recent();
 chip.hidden=!show;chip.className=s.state;
 const t=s.state==='success'?'✓':s.state==='timeout'||s.state==='error'?'!':(pair.text().match(/\d+:\d\d/)||['…'])[0];
 label.textContent=t;
 chip.title='Zigbee: '+pair.text()+(s.device?' · '+s.device:'')+' · открыть Дом';
 chip.setAttribute('aria-label',chip.title);
 size();
}
coExt.ready.then(ctx=>{
 coExt.size(0,0,false);
 pollBle();setInterval(pollBle,10000);setInterval(renderBle,1000);
 if(!ctx.owner)return;
 chip.onclick=()=>coExt.navigate('/x/smart-home/home','self');
 pair=window.zigbeePair(render,true);pair.refresh();
});
})();
