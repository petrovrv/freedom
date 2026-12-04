// SPDX-License-Identifier: AGPL-3.0-or-later
(()=>{'use strict';
const $=id=>document.getElementById(id);let allowed=false,generation=0,busy=false,timer,contextEnv='',delay=5000,stopped=false,skinTheme={};
function context(ctx){skinTheme=ctx.theme||{};if(ctx.owner===true)coExt.call('wb_theme',{theme:skinTheme}).catch(()=>{});const env=ctx.env||ctx.me||'';if(env!==contextEnv){generation++;contextEnv=env;$('cards').replaceChildren();}allowed=ctx.owner===true;$('open').disabled=!allowed;}
async function connection(){const st=await coExt.call('web_status',{});if(!st?.online||!st.pub)throw new Error('offline');return {st,relay:HomeRelay((op,args,opts)=>coExt.call(op,args,opts),{env:st.env,module:'cordyceps-browser',op:'web_call'})};}
async function sync(){
 if(stopped||!allowed||busy)return;busy=true;const epoch=generation;
 try{
  const {st,relay}=await connection();
  const first=await coExt.call('wb_sync_batch',{since:0,limit:1});
  if(epoch!==generation||!allowed)return;
  let state=await relay.call('sync_status',{source:first.source},st.pub);
  for(let n=0;n<10;n++){
   if(epoch!==generation||!allowed)return;
   const batch=await coExt.call('wb_sync_batch',{since:state.since,limit:50});
   if(epoch!==generation||!allowed)return;
   if(batch.source!==first.source)throw new Error('device_changed');
   if(!batch.events.length)break;
   state=await relay.call('ingest',batch,st.pub);
  }
  if(epoch===generation){$('sync').textContent='Визитки синхронизированы с домашним хранителем.';delay=5000;}
 }catch{if(epoch===generation){$('sync').textContent='Синхронизация пока недоступна. События остаются на компьютере; повторим автоматически.';delay=Math.min(delay*2,60000);}}
 finally{busy=false;clearTimeout(timer);if(!stopped)timer=setTimeout(sync,delay);}
}
async function list(){const epoch=generation;try{const {st,relay}=await connection();const result=await relay.call('search',{query:'',limit:30},st.pub);if(epoch!==generation)return;$('cards').replaceChildren();for(const card of result.cards||[]){const li=document.createElement('li');const title=document.createElement('strong');title.textContent=card.fn;const ref=document.createElement('div');ref.textContent=card.addr;li.append(title,ref);$('cards').append(li);}}catch{if(epoch===generation)$('status').textContent='Домашний хранитель пока недоступен.';}}
$('open').onclick=async()=>{if(!allowed)return;const epoch=generation;$('open').disabled=true;try{const r=await coExt.call('wb_open',{theme:skinTheme});if(epoch===generation)$('status').textContent=r?.opened?'Браузер открыт.':'Не удалось открыть браузер.';}catch{if(epoch===generation)$('status').textContent='Откройте приложение в CO Desktop на Windows с установленным модулем браузера.';}finally{if(epoch===generation)$('open').disabled=!allowed;}};
$('refresh').onclick=list;
coExt.ready.then(ctx=>{context(ctx);sync();list();});coExt.on('context',context);coExt.on('refresh',list);
addEventListener('pagehide',()=>{stopped=true;generation++;clearTimeout(timer);});
addEventListener('pageshow',()=>{if(stopped){stopped=false;sync();list();}});
})();