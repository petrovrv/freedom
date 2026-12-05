const assert=require('node:assert/strict');require('../ui/dogmap.js');
const {build,step,zones,levels,contour}=dogMap.model;
// Synthetic plot: house in the middle, fenced plot, street in front (south), receiver at the back fence.
const M={name:'Pet',grid:{x0:-20,x1:30,y0:-20,y1:30,step:0.5},house:[[0,0],[10,0],[10,10],[0,10]],shed:[],shed_walls_db:[],
 plot:[[-3,-15],[13,-15],[13,14],[-3,14]],street:[[-20,14],[30,14],[30,22],[-20,22]],
 prior_areas:[{poly:[[-20,22],[30,22],[30,30],[-20,30]],w:0.3}],
 zones:[{id:'house',name:'В доме',poly:[[0,0],[10,0],[10,10],[0,10]]},{id:'back',name:'Задний двор',poly:[[-3,-15],[13,-15],[13,0],[-3,0]]},
  {id:'street',name:'Улица',poly:[[-20,14],[30,14],[30,22],[-20,22]]}],
 prior:{house:3,plot:1,street:0.5,outside:0.0005},
 model:{n:2,wall_db:5,floor_db:8,tag_z:0.45,sigma_db:7,threshold_db:-95,miss_sigma_db:7,p_random_miss:0.5,window_s:30,kappa:0.35,step_s:2,move_sigma_m:1,mix_prior:0.05,online_s:60},
 receivers:[{id:'in',name:'In',x:5,y:5,z:1,A:-60,wall_db:2},{id:'back',name:'Back',x:5,y:-13,z:0.5,A:-50}]};
function run(rx,n=30){const G=build(M);for(let i=1;i<=n;i++)step(G,{now:1000+2*i,rx});return G;}
const share=(G,name)=>zones(G).find(z=>z[0]===name)[1];
// Strong at the back receiver, silent inside: the back yard, never behind the fence.
let G=run({in:{online:true,pk:[]},back:{online:true,pk:[[1,-55],[3,-57]]}});
assert.equal(zones(G)[0][0],'Задний двор');
assert.ok(share(G,'За участком')<0.01,'behind the fence: '+share(G,'За участком'));
// Strong inside: the house.
G=run({in:{online:true,pk:[[1,-58]]},back:{online:true,pk:[]}});
assert.equal(zones(G)[0][0],'В доме');
// Nothing works: stays the prior, sums to 1, no NaN.
G=run({});let s=0;for(const v of G.P){assert.ok(Number.isFinite(v));s+=v;}assert.ok(Math.abs(s-1)<1e-9);
// Old packets (outside the window) are not evidence; a repeated server time does not step twice.
G=build(M);step(G,{now:10,rx:{back:{online:true,pk:[[100,-50]]}}});assert.equal(G.obs.back.n,0);
const P=G.P.slice();step(G,{now:10,rx:{back:{online:true,pk:[[1,-50]]}}});assert.deepEqual(G.P,P);
// Contours exist at 50/80/95 %, thresholds descending.
G=run({in:{online:true,pk:[]},back:{online:true,pk:[[1,-55]]}});
const th=levels(G,[0.5,0.8,0.95]);assert.ok(th[0]>=th[1]&&th[1]>=th[2]&&th[2]>0);assert.ok(contour(G,th[0]).length>0);
// No motion blur configured: evidence still counts (no NaN reset to the prior).
{const M0=JSON.parse(JSON.stringify(M));M0.model.move_sigma_m=0;const G0=build(M0);for(let i=1;i<=10;i++)step(G0,{now:2*i,rx:{in:{online:true,pk:[[1,-58]]},back:{online:true,pk:[]}}});
 assert.equal(zones(G0)[0][0],'В доме');for(const v of G0.P)assert.ok(Number.isFinite(v));}
// View warm-up: the first update already reflects the packets of the last 30 s (DOM-free stub of canvas).
{const ctx=new Proxy({},{get:()=>()=>({data:[]})});globalThis.document={createElement:()=>({getContext:()=>ctx,append(){},replaceChildren(){},style:{}})};
 const box={replaceChildren(){}},v=dogMap.view(box),now=5000;
 const sum=v.update({map:M,rx:{in:{online:true,pk:[[now-25,-58],[now-12,-58],[now-2,-58]]},back:{online:true,pk:[]}},fresh:true,serverNow:now},null,false);
 assert.equal(sum.zone,'В доме');assert.ok(sum.p>0.6,'warm-up share '+sum.p);delete globalThis.document;}
// Plan walls and two floors: an inner wall between the receiver and the tag weakens the model by inner_wall_db;
// a receiver upstairs hears the upstairs layer without floor loss; a strong reading near it puts the tag upstairs.
{const M2=JSON.parse(JSON.stringify(M));Object.assign(M2.model,{inner_wall_db:5,sigma_low_db:12});M2.receivers[0].z=4;
 const floors=[{rooms:[{name:'A',x:0,y:0,w:5,h:10},{name:'B',x:5,y:0,w:5,h:10},{name:'Box',x:-3,y:-10,w:2,h:2}]},{rooms:[{name:'C',x:0,y:0,w:10,h:10}]}];
 assert.equal(dogMap.model.planWalls(M2,floors[0]).length,2,'one shared inner edge twice, outline and the outside box skipped');
 assert.equal(dogMap.model.crossingsSeg(dogMap.model.planWalls(M2,floors[0]),2,5,8,5),1,'a shared wall counts once');
 const G2=build(M2,floors),k=(x,y)=>Math.floor((y-M2.grid.y0)/0.5)*G2.nx+Math.floor((x-M2.grid.x0)/0.5),G1=build(M2,[floors[0]]);
 assert.ok(G2.up&&!G1.up);
 assert.ok(Math.abs((G2.mu.in[k(7.25,5.25)]-G1.mu.in[k(7.25,5.25)]))<1e-9);
 assert.ok(G2.mu2.in[k(7.25,5.25)]-G2.mu.in[k(7.25,5.25)]>8,'upstairs: no floor loss, no ground wall');
 for(let i=1;i<=30;i++)step(G2,{now:2*i,rx:{in:{online:true,pk:[[1,-64]]},back:{online:true,pk:[]}}});
 assert.equal(zones(G2)[0][0],'В доме');assert.ok(dogMap.model.upstairs(G2)>0.5,'upstairs '+dogMap.model.upstairs(G2));
 // L-shaped house: an inner wall on the line of an outline edge but beyond its ends stays a wall (review).
 {const ML=JSON.parse(JSON.stringify(M2));ML.house=[[0,18],[14.5,18],[14.5,0],[7.5,0],[7.5,9],[0,9]];
  const wl=dogMap.model.planWalls(ML,{rooms:[{name:'K',x:7.5,y:9,w:7,h:9},{name:'G',x:7.5,y:0,w:7,h:9}]});
  assert.equal(dogMap.model.crossingsSeg(wl,10,8,10,10),1);assert.equal(dogMap.model.crossingsSeg(wl,5,12,9,12),1);}
 let s2=0;for(const v of G2.P)s2+=v;assert.ok(Math.abs(s2-1)<1e-9);}
// Dog lying on the collar in the house (0.12.1): a weak sparse reading of the inside receiver must not move the
// cloud out of the house through the wall; a strong reading at the back fence still takes it out within 80 s. wall_pass 0: nothing crosses the wall.
{const M3=JSON.parse(JSON.stringify(M));Object.assign(M3.model,{sigma_low_db:12,block_w:1,block_db:28,wall_pass:0.2,mix_prior:0.01});
 M3.receivers[0].wall_db=10;M3.receivers[1].p_miss=0.85;const G3=build(M3);let t=0,pk=[];
 const go=(n,rx)=>{for(let i=0;i<n;i++){t+=2;step(G3,{now:t,rx:rx(t)});}};
 go(150,t=>{if(t%20===0)pk.push(t);return {in:{online:true,pk:pk.filter(p=>t-p<=45).map(p=>[t-p,-86])},back:{online:true,pk:[]}};});
 assert.equal(zones(G3)[0][0],'В доме');assert.ok(share(G3,'В доме')>0.6,'house '+share(G3,'В доме'));
 go(40,t=>({in:{online:true,pk:[]},back:{online:true,pk:[[1,-60]]}}));assert.equal(zones(G3)[0][0],'Задний двор');}
{const M4=JSON.parse(JSON.stringify(M));Object.assign(M4.model,{wall_pass:0,mix_prior:0});const G4=build(M4);G4.P1.fill(0);
 const k=(x,y)=>Math.floor((y-M4.grid.y0)/0.5)*G4.nx+Math.floor((x-M4.grid.x0)/0.5);G4.P1[k(9.75,5.25)]=0.5;G4.P1[k(5.25,-7.75)]=0.5;
 step(G4,{now:2,rx:{}});let a=0;for(let i=0;i<G4.P.length;i++)if(G4.inHouse[i])a+=G4.P[i];assert.ok(Math.abs(a-0.5)<1e-9,'inside '+a);}
console.log('PASS dog map model: walls and floors; body shadow and walls holding; back yard inside the fence, house, prior, window, contours, warm-up');

// Current-window inference is invariant to browser polling and to earlier history.
{
 const {locate}=dogMap.model, on=pk=>({online:true,pk});
 const g=build(M), now=1000, snap={now,rx:{in:on([]),back:on([[1,-75],[8,-73]])}};
 locate(g,snap);const expected=g.P.slice();
 for(let i=0;i<30;i++)locate(g,snap);
 assert.deepEqual(g.P,expected,'repeated polling cannot multiply old evidence');
 locate(g,{now:now-50,rx:{in:on([[1,-58]]),back:on([])}});
 locate(g,snap);assert.deepEqual(g.P,expected,'same current observations regardless of previous location');
 const duplicate=structuredClone(snap);duplicate.rx.back.pk.push(...duplicate.rx.back.pk);
 locate(g,duplicate);assert.deepEqual(g.P,expected,'transport duplicate packets cannot change inference');
 assert.equal(zones(g)[0][0],'Задний двор');
 locate(g,{now:now+5,rx:{in:on([]),back:on([[6,-75],[13,-73]])}});
 assert.deepEqual(g.P,expected,'aging the same packets within the window cannot increase confidence');
 locate(g,{now:now+100,rx:{in:on([]),back:on([[101,-75],[108,-73]])}});
 assert.equal(g.signalAge,null,'expired signals must not be presented as a location');
 locate(g,{now,rx:{in:{online:false,pk:[]},back:on([[1,-75]])}});const unavailable=g.P.slice();
 locate(g,{now,rx:{back:on([[1,-75]])}});assert.deepEqual(g.P,unavailable,'offline receivers give no absence evidence');
 let sum=0;for(const p of g.P){assert.ok(Number.isFinite(p)&&p>=0);sum+=p;}assert.ok(Math.abs(sum-1)<1e-9);
}
console.log('PASS windowed Bayes: polling/history/duplicate invariance, packet expiry, offline receivers, normalization');
