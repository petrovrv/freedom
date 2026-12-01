// SPDX-License-Identifier: AGPL-3.0-or-later
const button=document.getElementById('open'),status=document.getElementById('status');
let allowed=false;
function context(ctx){allowed=ctx.owner===true;button.disabled=!allowed;}
coExt.ready.then(context);coExt.on('context',context);
button.onclick=async()=>{if(!allowed)return;button.disabled=true;try{const result=await coExt.call('wb_open',{});status.textContent=result?.opened?'Браузер открыт на этом компьютере.':'Не удалось открыть браузер.';}catch{status.textContent='Нужен CO Desktop с включённым модулем Cordyceps Browser.';}finally{button.disabled=!allowed;}};
