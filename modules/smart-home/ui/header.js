// SPDX-License-Identifier: AGPL-3.0-or-later
// Tray of the Home app (ext/1 shell): nothing while Zigbee pairing is idle; a small chip with the countdown while it
// runs and for a minute after its result. The button itself lives on the Home page (/x/smart-home/home).
(() => {
'use strict';
const chip=document.getElementById('chip'),label=document.getElementById('label');
let pair,last='',mapView,response,plan=[],lastGood=0;
const status=document.getElementById('status'),home=document.getElementById('home');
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
async function refreshMap(){
 try{
  const [r,h]=await Promise.all([coExt.call('home_ble_map',{},{timeoutMs:8000}),coExt.call('home_state',{},{timeoutMs:8000})]);
  if(!r?.map||r.error||!h||h.error)throw new Error('No map');
  response=r;plan=h.plan?.floors||[];
  mapView=mapView||window.dogMap.view(document.getElementById('mini'),true);
  const summary=mapView.update(r,plan,true);lastGood=Date.now();
  home.title=summary.located?summary.name+': '+summary.zone+' — вероятное положение · открыть Дом':'Местоположение неизвестно · открыть Дом';
  home.setAttribute('aria-label',home.title);size();
 }catch(e){invalidateMap();}
 finally{setTimeout(refreshMap,document.hidden?15000:5000);}
}
function invalidateMap(){
 if(!mapView)document.getElementById('mini').textContent='Дом · ?';
 if(mapView&&response)mapView.update({...response,fresh:false},plan,true);
 home.title='Местоположение неизвестно · открыть Дом';home.setAttribute('aria-label',home.title);
}
setInterval(()=>{if(lastGood&&Date.now()-lastGood>20000)invalidateMap();},1000);
coExt.ready.then(ctx=>{
 coExt.size(0,0,false);
 home.onclick=()=>coExt.navigate('/x/smart-home/home','self');
 size();refreshMap();
 if(!ctx.owner)return;
 chip.onclick=()=>coExt.navigate('/x/smart-home/home','self');
 pair=window.zigbeePair(render,true);pair.refresh();
});
})();
