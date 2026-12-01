const assert={equal:(a:unknown,b:unknown)=>{if(a!==b)throw Error('not equal');},deepEqual:(a:unknown,b:unknown)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error('not equal');},ok:(x:boolean)=>{if(!x)throw Error('out of bounds');}};
import {trayItems,trayPosition} from './trayModel.ts';
const item={id:'one',icon:'📍',label:'Home'};
assert.equal(trayItems({ext:1,t:'tray.set',items:[item,item]}),null);
assert.equal(trayItems({ext:1,t:'tray.set',items:[{...item,id:'../x'}]}),null);
assert.equal(trayItems({ext:1,t:'tray.set',items:[{...item,label:'x'.repeat(161)}]}),null);
assert.deepEqual(trayItems({ext:1,t:'tray.set',items:[]}),[]);
for(const vw of [320,390,600,1400])for(const top of [0,500]){
 const p=trayPosition({right:vw,top,bottom:top+32},340,900,vw,600);
 assert.ok(p.left>=4&&p.top>=4&&p.left+p.width<=vw-4&&p.top+p.height<=596);
}
console.log('PASS tray validation and popup viewport bounds');
