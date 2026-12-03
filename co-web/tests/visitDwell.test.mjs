import assert from 'node:assert/strict';
import { afterVisit } from '../src/visitDwell.ts';
let now=0, timer, fires=0;
const doc=new EventTarget(), win=new EventTarget();
doc.visibilityState='visible';let focus=true;doc.hasFocus=()=>focus;
Object.defineProperty(globalThis,'document',{value:doc});Object.defineProperty(globalThis,'window',{value:win});
Object.defineProperty(globalThis,'performance',{value:{now:()=>now}});
globalThis.setTimeout=(fn,ms)=>{timer={fn,at:now+ms};return timer;};globalThis.clearTimeout=()=>{timer=undefined;};
function advance(ms){now+=ms;if(timer && timer.at<=now){const f=timer.fn;timer=undefined;f();}}
let cancel=afterVisit(()=>fires++);advance(14999);cancel();advance(1);assert.equal(fires,0);
cancel=afterVisit(()=>fires++);advance(5000);focus=false;win.dispatchEvent(new Event('blur'));advance(60000);assert.equal(fires,0);
focus=true;win.dispatchEvent(new Event('focus'));advance(9999);assert.equal(fires,0);advance(1);assert.equal(fires,1);
win.dispatchEvent(new Event('focus'));advance(20000);assert.equal(fires,1);cancel();
cancel=afterVisit(()=>fires++);advance(5000);doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));advance(50000);assert.equal(fires,1);
doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));advance(10000);assert.equal(fires,2);cancel();
console.log('PASS dwell: short visit, threshold, blur, hidden tab, cancellation and once-only');
