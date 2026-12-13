const assert=require('node:assert/strict');require('../ui/dogmap.js');
const {traffic}=dogMap.model;
const M={house:[[0,0],[10,0],[10,10],[0,10]],plot:[[-5,-5],[15,-5],[15,15],[-5,15]],street:[[-5,15],[15,15],[15,20],[-5,20]],zones:[]};
function point(x,y,inside){return {M,signalAge:1,nx:1,ny:1,x:()=>x,y:()=>y,P:[1],inHouse:[inside?1:0]};}
assert.equal(traffic(point(5,5,true)),'home');
assert.equal(traffic(point(5,12,false)),'front');
assert.equal(traffic(point(5,-3,false)),'outside');
assert.equal(traffic({...point(5,5,true),signalAge:null}),'unknown');
assert.equal(traffic({...point(5,5,true),P:[0.5]}),'unknown');
assert.equal(traffic({...point(5,12,false),M:{...M,street:[]}}),'outside');
assert.equal(traffic({...point(5,-3,false),M:{...M,zones:[{role:'front',name:'Any language',poly:[[-5,-5],[15,-5],[15,0],[-5,0]]}]}}),'front');
console.log('PASS traffic: home/front/outside/unknown, uncertainty, missing geometry, explicit semantic region');
