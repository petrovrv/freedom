// SPDX-License-Identifier: AGPL-3.0-or-later
// Probability map of a BLE tag (a pet's collar) from several receivers: Bayes grid over the plot,
// path-loss model per receiver, "not heard" as weak evidence, motion blur between updates.
// Geometry and model come from the home worker (dashboard.json "bleMap"), metres, y down = south.
(function(root){
'use strict';
const tr=s=>root.homeI18n?.t(s)??s;
function inPoly(x,y,poly){
 let ins=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){const [xi,yi]=poly[i],[xj,yj]=poly[j];
  if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)ins=!ins;}
 return ins;
}
// Sum of losses of the polygon edges the segment a-b crosses (loss = number or array per edge).
function crossings(poly,ax,ay,bx,by,loss=1){
 const d=(ux,uy,vx,vy,wx,wy)=>(vx-ux)*(wy-uy)-(vy-uy)*(wx-ux);let n=0;
 for(let i=0;i<poly.length;i++){const [cx,cy]=poly[i],[ex,ey]=poly[(i+1)%poly.length];
  if(d(ax,ay,bx,by,cx,cy)*d(ax,ay,bx,by,ex,ey)<0&&d(cx,cy,ex,ey,ax,ay)*d(cx,cy,ex,ey,bx,by)<0)n+=Array.isArray(loss)?(loss[i]||0):loss;}
 return n;
}
function erf(x){const s=Math.sign(x);x=Math.abs(x);const t=1/(1+0.3275911*x);
 return s*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x));}
const Phi=z=>0.5*(1+erf(z/Math.SQRT2));
const median=a=>{const b=a.slice().sort((x,y)=>x-y),n=b.length;return n%2?b[(n-1)/2]:(b[n/2-1]+b[n/2])/2;};
function norm(a){let s=0;for(const v of a)s+=v;if(!(s>0))return false;for(let k=0;k<a.length;k++)a[k]/=s;return true;}

// Inner walls of one plan floor (brick): edges of its rooms whose centre lies inside the house; the house
// outline itself is counted separately (per receiver wall_db). Overlay boxes outside the house are skipped.
function planWalls(M,floor){
 const segs=[],onOutline=(a,b)=>{const h=M.house;for(let i=0;i<h.length;i++){const [cx,cy]=h[i],[ex,ey]=h[(i+1)%h.length];
  const L=Math.hypot(ex-cx,ey-cy),on=p=>{const t=((p[0]-cx)*(ex-cx)+(p[1]-cy)*(ey-cy))/(L*L);
   return Math.abs((ex-cx)*(p[1]-cy)-(ey-cy)*(p[0]-cx))/L<0.15&&t>-0.15/L&&t<1+0.15/L;};if(L>0&&on(a)&&on(b))return true;}return false;};
 for(const r of floor?.rooms||[]){
  const p=r.polygon?.length>=3?r.polygon:[[r.x,r.y],[r.x+r.w,r.y],[r.x+r.w,r.y+r.h],[r.x,r.y+r.h]];
  let cx=0,cy=0;for(const q of p){cx+=q[0];cy+=q[1];}if(!inPoly(cx/p.length,cy/p.length,M.house))continue;
  for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length];if(!onOutline(a,b))segs.push([a[0],a[1],b[0],b[1]]);}
 }
 return segs;
}
// Number of distinct walls the segment a-b crosses: hits closer than 0.3 m along it are one wall
// (rooms share edges, so every inner wall is in the list twice; a curved wall is many short edges).
function crossingsSeg(segs,ax,ay,bx,by){
 const L=Math.hypot(bx-ax,by-ay),ts=[];if(!(L>0)||!segs.length)return 0;
 const rx=bx-ax,ry=by-ay;
 for(const [cx,cy,ex,ey] of segs){
  const sx=ex-cx,sy=ey-cy,den=rx*sy-ry*sx;if(Math.abs(den)<1e-12)continue;
  const t=((cx-ax)*sy-(cy-ay)*sx)/den,u=((cx-ax)*ry-(cy-ay)*rx)/den;
  if(t>1e-9&&t<1-1e-9&&u>=0&&u<=1)ts.push(t*L);
 }
 ts.sort((p,q)=>p-q);let n=0,last=-1;for(const t of ts){if(n===0||t-last>0.3)n++;last=t;}
 return n;
}
function build(M,floors){
 const g=M.grid,st=g.step,nx=Math.round((g.x1-g.x0)/st),ny=Math.round((g.y1-g.y0)/st),N=nx*ny,md=M.model;
 const fl=(floors||[]).filter(f=>f&&Array.isArray(f.rooms));
 // Two floors when the plan has an upper floor (or the model says so): the tag may be upstairs inside the house.
 const up=fl.length>=2||md.upstairs===true,walls=[planWalls(M,fl[0]),planWalls(M,fl[1])];
 const G={M,nx,ny,st,x:i=>g.x0+(i+0.5)*st,y:j=>g.y0+(j+0.5)*st,prior:new Float64Array(N),access:new Float64Array(N),
  mu:{},up,lastT:null,inHouse:new Uint8Array(N)};
 if(up){G.prior2=new Float64Array(N);G.mu2={};}
 for(const r of M.receivers){G.mu[r.id]=new Float64Array(N);if(up)G.mu2[r.id]=new Float64Array(N);}
 const shed=M.shed&&M.shed.length>2?M.shed:null,fh=md.floor_h??2.8,inner=md.inner_wall_db??0,maxW=md.inner_walls_max??4;
 const share=up?(md.upstairs_share??0.4):0;
 const muAt=(r,x,y,tf)=>{   // tf: floor of the tag (0 ground, 1 upstairs)
  const rf=r.z>2.5?1:0,d=Math.max(0.5,Math.hypot(r.x-x,r.y-y,r.z-(md.tag_z+tf*fh)));
  const w=Math.min(2,crossings(M.house,r.x,r.y,x,y)),s=shed?crossings(shed,r.x,r.y,x,y,M.shed_walls_db||0):0;
  // Inner brick walls: those of the common floor; across floors the mean of both floors' counts.
  let iw=0;if(inner>0){const c0=crossingsSeg(walls[0],r.x,r.y,x,y),c1=crossingsSeg(walls[1],r.x,r.y,x,y);
   iw=Math.min(maxW,rf===tf?(tf?c1:c0):(c0+c1)/2);}
  return r.A-10*md.n*Math.log10(d)-(r.wall_db??md.wall_db)*w-s-inner*iw-(rf!==tf?md.floor_db:0);
 };
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
  const k=j*nx+i,x=G.x(i),y=G.y(j),area=(M.prior_areas||[]).find(a=>inPoly(x,y,a.poly)),h=inPoly(x,y,M.house);
  G.inHouse[k]=h?1:0;
  G.prior[k]=h?M.prior.house*(1-share):inPoly(x,y,M.plot)?M.prior.plot:inPoly(x,y,M.street)?M.prior.street:area?area.w:M.prior.outside;
  if(up)G.prior2[k]=h?M.prior.house*share:0;
  // Fences: outside the plot, the street and the named areas the tag hardly ever is, and the motion blur
  // must not carry probability there (multiplied in at every step, not only through the prior mix).
  G.access[k]=inPoly(x,y,M.plot)||h||inPoly(x,y,M.street)||area?1:Math.min(1,M.prior.outside);
  for(const r of M.receivers){G.mu[r.id][k]=muAt(r,x,y,0);if(up&&h)G.mu2[r.id][k]=muAt(r,x,y,1);}
 }
 if(up){let s=0;for(const v of G.prior)s+=v;for(const v of G.prior2)s+=v;for(let k=0;k<N;k++){G.prior[k]/=s;G.prior2[k]/=s;}
  G.P1=G.prior.slice();G.P2=G.prior2.slice();G.P=new Float64Array(N);for(let k=0;k<N;k++)G.P[k]=G.P1[k]+G.P2[k];}
 else{norm(G.prior);G.P=G.prior.slice();G.P1=G.P;}
 G.zoneIdx=M.zones.map(z=>{const a=[];for(let j=0;j<ny;j++)for(let i=0;i<nx;i++)if(inPoly(G.x(i),G.y(j),z.poly))a.push(j*nx+i);return a;});
 return G;
}
function blur(G,a,sigmaM){
 if(!(sigmaM>0))return Float64Array.from(a);
 const {nx,ny,st}=G,s=sigmaM/st,R=Math.max(1,Math.ceil(3*s)),ker=[];let ks=0;
 for(let t=-R;t<=R;t++){const v=Math.exp(-t*t/(2*s*s));ker.push(v);ks+=v;}
 for(let i=0;i<ker.length;i++)ker[i]/=ks;
 const tmp=new Float64Array(a.length),out=new Float64Array(a.length);
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){let v=0;for(let t=-R;t<=R;t++)v+=a[j*nx+Math.min(nx-1,Math.max(0,i+t))]*ker[t+R];tmp[j*nx+i]=v;}
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){let v=0;for(let t=-R;t<=R;t++)v+=tmp[Math.min(ny-1,Math.max(0,j+t))*nx+i]*ker[t+R];out[j*nx+i]=v;}
 return out;
}
// Likelihood of a heard RSSI: a weaker reading than the model is common (the dog lying on its collar, its
// body, the antenna turned away: 10-20 dB), a stronger one is rare - so a wider spread below the model.
// Body shadow (block_w, block_db): with the dog lying on the collar a reading up to block_db below the model
// is about as likely as one on the model (couch 2 m from the PC: -86 instead of -62), so a weak reading
// alone does not push the tag away from a receiver; the other receivers and the walls decide.
function heard(rr,mu,md){const z=(rr-mu)/(rr<mu?(md.sigma_low_db??md.sigma_db):md.sigma_db);let L=Math.exp(-0.5*z*z);
 const bw=md.block_w??0;if(bw>0&&rr<mu){const ex=Math.max(0,mu-rr-(md.block_db??25))/(md.sigma_low_db??md.sigma_db);L=Math.max(L,bw*Math.exp(-0.5*ex*ex));}
 return L+1e-4;}
// snap: {now, rx:{id:{online, pk:[[ageSeconds, rssi], ...]}}}
function step(G,snap){
 const M=G.M,md=M.model,dt=G.lastT==null?md.step_s:Math.max(0.2,snap.now-G.lastT);
 if(G.lastT!=null&&snap.now<=G.lastT)return G.obs;
 G.lastT=snap.now;
 const f=Math.min(30,dt/md.step_s),N=G.P.length;
 const layer=(P,prior,acc)=>{P=blur(G,P,md.move_sigma_m*Math.sqrt(f));
  for(let k=0;k<N;k++)P[k]=((1-md.mix_prior)*P[k]+md.mix_prior*prior[k])*acc(k);return P;};
 // Walls hold the dog: motion blurs the inside and the outside separately, and of what would cross the house
 // outline only the share wall_pass gets through (doors are a small part of the outline; 1 = free blur).
 const wp=md.wall_pass??1,sig=md.move_sigma_m*Math.sqrt(f);
 const ground=P=>{if(!(wp<1)||!(sig>0))return layer(P,G.prior,k=>G.access[k]);
  const H=G.inHouse,A=new Float64Array(N),B=new Float64Array(N);
  for(let k=0;k<N;k++)(H[k]?A:B)[k]=P[k];
  // Per side: the share held back by the wall stays on its own side (scaled into that side's blurred cells).
  const out=new Float64Array(N);
  for(const [src,inside] of [[A,1],[B,0]]){
   let m=0;for(let k=0;k<N;k++)m+=src[k];if(!(m>0))continue;
   const b=blur(G,src,sig);let own=0,cross=0;for(let k=0;k<N;k++)if(H[k]===inside)own+=b[k];else cross+=b[k];
   if(!(own>0)){for(let k=0;k<N;k++)out[k]+=src[k];continue;}
   const keep=(m-wp*cross)/own;for(let k=0;k<N;k++)out[k]+=H[k]===inside?b[k]*keep:wp*b[k];}
  for(let k=0;k<N;k++)out[k]=((1-md.mix_prior)*out[k]+md.mix_prior*G.prior[k])*G.access[k];return out;};
 let P1=ground(G.P1),P2=null;
 if(G.up){P2=layer(G.P2,G.prior2,k=>G.inHouse[k]);
  // Stairs: a little probability moves between the floors at every step (inside the house only).
  const ex=Math.min(0.5,(md.stairs_rate??0.03)*f);
  for(let k=0;k<N;k++)if(G.inHouse[k]){const a=P1[k],b=P2[k];P1[k]=a+ex*(b-a);P2[k]=b+ex*(a-b);}}
 const obs={};
 for(const r of M.receivers){
  const o=snap.rx[r.id]||{online:false,pk:[]};
  const win=o.pk.filter(p=>p[0]>=0&&p[0]<=(r.window_s??md.window_s)).map(p=>p[1]);
  obs[r.id]={online:!!o.online,n:win.length,rssi:win.length?median(win):null,last:o.pk.length?Math.min(...o.pk.map(p=>p[0])):null};
  if(!o.online)continue;
  const kap=md.kappa*Math.min(1,f),pm=r.p_miss??md.p_random_miss;
  const lik=win.length?(mu=>heard(obs[r.id].rssi,mu,md)):(mu=>pm+(1-pm)*Phi((md.threshold_db-mu)/md.miss_sigma_db));
  const mu1=G.mu[r.id];for(let k=0;k<N;k++)P1[k]*=Math.pow(lik(mu1[k]),kap);
  if(P2){const mu2=G.mu2[r.id];for(let k=0;k<N;k++)if(G.inHouse[k])P2[k]*=Math.pow(lik(mu2[k]),kap);}
 }
 let s=0;for(let k=0;k<N;k++)s+=P1[k]+(P2?P2[k]:0);
 if(!(s>0)){P1=G.prior.slice();P2=G.up?G.prior2.slice():null;s=1;}
 else{for(let k=0;k<N;k++){P1[k]/=s;if(P2)P2[k]/=s;}}
 G.P1=P1;G.P2=P2;
 if(P2){const P=new Float64Array(N);for(let k=0;k<N;k++)P[k]=P1[k]+P2[k];G.P=P;}else G.P=P1;
 G.obs=obs;return obs;
}
// Windowed Bayesian grid localization: p(x | current receiver window) is proportional
// to the spatial prior times one robust likelihood per receiver. Samples in overlapping
// windows are correlated; never multiply the previous posterior by the same window.
// This intentionally estimates current location, not a trajectory with an uncalibrated
// motion model. A refreshed page and a long-open page give the same answer.
function locate(G,snap){
 const md=G.M.model,N=G.P.length,obs={};
 let P1=G.prior.slice(),P2=G.up?G.prior2.slice():null,latest=null;
 // No empirical occupancy prior is available: the house must not get extra density
 // merely because an earlier tuning raised prior.house. Preserve reachable-area masks
 // and the configured division between floors.
 const houseScale=G.M.prior.house>0?G.M.prior.plot/G.M.prior.house:1;
 for(let k=0;k<N;k++)if(G.inHouse[k]){P1[k]*=houseScale;if(P2)P2[k]*=houseScale;}
 for(const r of G.M.receivers){
  const o=snap.rx[r.id]||{online:false,pk:[]},w=r.window_s??md.window_s;
  const packets=(o.pk||[]).filter(p=>Number.isFinite(p[0])&&p[0]>=0&&p[0]<=w&&Number.isFinite(p[1])&&p[1]>=-126&&p[1]<=0);
  const unique=[...new Map(packets.map(p=>[Math.round((snap.now-p[0])*10)+':'+p[1],p])).values()];
  const rr=unique.length?median(unique.map(p=>p[1])):null;
  const age=unique.length?Math.min(...unique.map(p=>p[0])):null;
  obs[r.id]={online:!!o.online,n:unique.length,rssi:rr,last:age};
  if(!o.online)continue;
  if(age!==null)latest=latest===null?age:Math.min(latest,age);
  const pm=r.p_miss??md.p_random_miss;
  const lik=rr!==null?(mu=>heard(rr,mu,md)):(mu=>pm+(1-pm)*Phi((md.threshold_db-mu)/md.miss_sigma_db));
  // One receiver window = one observation; a larger packet count is not independent
  // evidence. A disconnected receiver contributes no negative evidence.
  for(let k=0;k<N;k++){P1[k]*=lik(G.mu[r.id][k]);if(P2&&G.inHouse[k])P2[k]*=lik(G.mu2[r.id][k]);}
 }
 let sum=0;for(let k=0;k<N;k++)sum+=P1[k]+(P2?P2[k]:0);
 if(!(sum>0))return G.obs||{};
 for(let k=0;k<N;k++){P1[k]/=sum;if(P2)P2[k]/=sum;}
 G.P1=P1;G.P2=P2;G.P=Float64Array.from(P1,(v,k)=>v+(P2?P2[k]:0));
 G.obs=obs;G.lastT=snap.now;G.signalAge=latest;return obs;
}
// Share of the tag upstairs (0 without an upper floor).
function upstairs(G){if(!G.P2)return 0;let s=0;for(const v of G.P2)s+=v;return s;}
function zones(G){
 const zp=G.M.zones.map((z,i)=>[z.name,G.zoneIdx[i].reduce((s,k)=>s+G.P[k],0)]);
 zp.push(['За участком',Math.max(0,1-zp.reduce((s,z)=>s+z[1],0))]);
 return zp.sort((a,b)=>b[1]-a[1]);
}
// Highest-density thresholds: the most probable cells that together hold p of the mass.
function levels(G,ps){
 const s=Float64Array.from(G.P).sort().reverse();let c=0,li=0;const out=[];
 for(let k=0;k<s.length&&li<ps.length;k++){c+=s[k];while(li<ps.length&&c>=ps[li]){out.push(s[k]);li++;}}
 while(out.length<ps.length)out.push(0);return out;
}
// Four readable states from posterior mass, never from translated zone names.
// Front = the part of the plot beyond the house towards the street polygon.
function traffic(G){
 if(G.signalAge==null)return 'unknown';
 const M=G.M,street=M.street||[],front=(M.zones||[]).filter(z=>z.role==='front');
 const centre=p=>p.reduce((s,q)=>[s[0]+q[0]/p.length,s[1]+q[1]/p.length],[0,0]);
 const h=centre(M.house),s=centre(street),dx=s[0]-h[0],dy=s[1]-h[1];
 const edge=Math.max(...M.house.map(p=>(p[0]-h[0])*dx+(p[1]-h[1])*dy));
 const mass={home:0,front:0,outside:0};
 for(let j=0;j<G.ny;j++)for(let i=0;i<G.nx;i++){
  const k=j*G.nx+i,x=G.x(i),y=G.y(j);
  const before=front.length?front.some(z=>inPoly(x,y,z.poly)):street.length>=3&&inPoly(x,y,M.plot)&&(x-h[0])*dx+(y-h[1])*dy>edge;
  mass[G.inHouse[k]?'home':before?'front':'outside']+=G.P[k];
 }
 const best=Object.keys(mass).sort((a,b)=>mass[b]-mass[a])[0];
 return mass[best]>=0.6?best:'unknown';
}
function contour(G,th){
 const {nx,ny,P}=G,seg=[],v=(i,j)=>P[j*nx+i],lerp=(a,b)=>(th-a)/(b-a);
 const tab={1:[['L','T']],2:[['T','R']],3:[['L','R']],4:[['R','B']],5:[['L','T'],['R','B']],6:[['T','B']],7:[['L','B']],
  8:[['B','L']],9:[['T','B']],10:[['T','R'],['B','L']],11:[['R','B']],12:[['R','L']],13:[['T','R']],14:[['L','T']]};
 for(let j=0;j<ny-1;j++)for(let i=0;i<nx-1;i++){
  const a=v(i,j),b=v(i+1,j),c=v(i+1,j+1),d=v(i,j+1),code=(a>=th)|((b>=th)<<1)|((c>=th)<<2)|((d>=th)<<3);
  if(code===0||code===15)continue;
  const x=G.x(i),y=G.y(j),s=G.st,pt={T:[x+s*lerp(a,b),y],R:[x+s,y+s*lerp(b,c)],B:[x+s*lerp(d,c),y+s],L:[x,y+s*lerp(a,d)]};
  for(const [p,q] of tab[code])seg.push([pt[p],pt[q]]);
 }
 return seg;
}

// ---- view ---------------------------------------------------------------------------------------
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function view(box,compact=false){
 let G=null,sig='',floor=null,floors=[],last=null;
 const cv=el('canvas','dog-canvas'),side=el('div','dog-side'),best=el('div','dog-best','…'),mode=el('div','small'),zl=el('div','dog-zones'),tb=el('table','dog-rx');
 const cloudNote='Облака показывают области вероятного положения: 50, 80 и 95 %. Это оценка по свежим сигналам, а не точные координаты.';
 const note=el('p','small',tr(cloudNote));
 side.append(best,mode,zl,tb,note);box.replaceChildren(...(compact?[cv]:[cv,side]));
 const ctx=cv.getContext('2d');
 function px(x){return (x-G.M.grid.x0)*G.sc;}function py(y){return (y-G.M.grid.y0)*G.sc;}
 function poly(p,stroke,fill,w=1.5,dash=[]){
  ctx.beginPath();p.forEach(([x,y],i)=>i?ctx.lineTo(px(x),py(y)):ctx.moveTo(px(x),py(y)));ctx.closePath();
  if(fill){ctx.fillStyle=fill;ctx.fill();}
  if(stroke){ctx.setLineDash(dash);ctx.lineWidth=w;ctx.strokeStyle=stroke;ctx.stroke();ctx.setLineDash([]);}
 }
 function label(t,x,y,col='#444',size=13,align='center'){ctx.fillStyle=col;ctx.font=size+'px system-ui,sans-serif';ctx.textAlign=align;ctx.fillText(t,px(x),py(y));}
 function centre(p){let x=0,y=0;for(const q of p){x+=q[0];y+=q[1];}return [x/p.length,y/p.length];}
 function draw(){
  const M=G.M,{nx,ny}=G,obs=G.obs||{};
  ctx.clearRect(0,0,cv.width,cv.height);
  poly(M.street,null,'#e7e5e4');poly(M.plot,'#9ca3af','#f0fdf4');poly(M.house,null,'#eceef1');if(M.shed.length)poly(M.shed,null,'#f5f5f4');
  if(floor)for(const r of floor.rooms){const p=r.polygon?.length>=3?r.polygon:[[r.x,r.y],[r.x+r.w,r.y],[r.x+r.w,r.y+r.h],[r.x,r.y+r.h]];poly(p,'#c5cbd3',null,1);}
  poly(M.house,'#374151',null,2.5);if(M.shed.length)poly(M.shed,'#78716c',null,2);poly(M.plot,'#6b7280',null,1.5,[6,4]);
  if(!compact){
  const [hx,hy]=centre(M.house);label(tr('Дом'),hx,hy,'#374151',15);
  if(M.shed.length){const [sx,sy]=centre(M.shed);label(tr('Сарай'),sx,sy,'#57534e');}
  const [ux,uy]=centre(M.street);label(tr('Улица'),ux,uy,'#78716c',15);
  label(tr('Север ↑'),M.grid.x1-0.3,M.grid.y0+1.2,'#6b7280',12,'right');
  for(const r of M.receivers){const o=obs[r.id]||{online:false,n:0};
   ctx.beginPath();ctx.arc(px(r.x),py(r.y),7,0,7);ctx.fillStyle=!o.online?'#d1d5db':o.n?'#2563eb':'#93c5fd';ctx.fill();
   ctx.strokeStyle='#1e3a8a';ctx.lineWidth=1.5;ctx.stroke();
   label(o.online?(o.n?Math.round(o.rssi)+' dBm':tr('не слышит')):tr('нет связи'),r.x,r.y-0.9,'#1e3a8a',12);}
  }
  // Probability clouds show uncertainty instead of implying a precise location.
  if(G.signalAge!=null){
   const thresholds=levels(G,[0.5,0.8,0.95]);
   for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const p=G.P[j*nx+i],alpha=p>=thresholds[0]?0.48:p>=thresholds[1]?0.28:p>=thresholds[2]?0.13:0;
    if(alpha){ctx.fillStyle=`rgba(220,38,38,${alpha})`;ctx.fillRect(px(G.x(i)-G.st/2),py(G.y(j)-G.st/2),G.st*G.sc+0.5,G.st*G.sc+0.5);}
   }
   for(const th of thresholds){ctx.beginPath();for(const [a,b] of contour(G,th)){ctx.moveTo(px(a[0]),py(a[1]));ctx.lineTo(px(b[0]),py(b[1]));}ctx.strokeStyle='#b91c1c';ctx.lineWidth=compact?3:1.5;ctx.stroke();}
  }
 }
 function side_(fresh,now){
  note.textContent=tr(cloudNote);
  const zp=zones(G),obs=G.obs||{};
  best.textContent=G.signalAge==null?tr('Местоположение неизвестно — нет свежего сигнала'):tr(zp[0][0])+tr(' — оценка ')+Math.round(zp[0][1]*100)+' %';
  const u=upstairs(G);
  mode.textContent=(fresh?tr('живые данные · '):tr('нет свежих данных от дома · '))+new Date(now*1000).toLocaleTimeString(root.homeI18n?.locale||'ru-RU')+(G.up&&G.signalAge!=null?tr(' · на втором этаже ')+Math.round(u*100)+' %':'');
  zl.hidden=G.signalAge==null;
  zl.replaceChildren(...zp.map(([n,p])=>{const row=el('div','dog-bar'),bar=el('i');bar.style.width=Math.round(p*100)+'%';
   const w=el('span','dog-track');w.append(bar);row.append(el('span','',tr(n)),w,el('span','',Math.round(p*100)+' %'));return row;}));
  const head=el('tr');for(const t of [tr('Приёмник'),'dBm',tr('пак.'),tr('посл.')])head.append(el('th','',t));
  tb.replaceChildren(head,...G.M.receivers.map(r=>{const o=obs[r.id]||{online:false,n:0,rssi:null,last:null},row=el('tr',o.online?'':'off');
   for(const t of [tr(r.name),o.rssi==null?'—':Math.round(o.rssi),o.n,o.last==null?'—':Math.round(o.last)+tr(' с')])row.append(el('td','',String(t)));return row;}));
 }
 return {
  // resp: answer of home_ble_map {map, rx:{id:{online,pk:[[t,rssi]]}}, fresh, serverNow}; plan floor in the same frame (optional)
  update(resp,planFloors,visible){
   if(!resp?.map)return null;
   floors=Array.isArray(planFloors)?planFloors:planFloors?[planFloors]:[];
   const s=JSON.stringify([resp.map,floors.map(f=>f.rooms)]);
   if(s!==sig){sig=s;G=build(resp.map,floors);const W=720;G.sc=W/(G.M.grid.x1-G.M.grid.x0);cv.width=W;cv.height=Math.round((G.M.grid.y1-G.M.grid.y0)*G.sc);}
   const snap=back=>{const rx={};for(const [id,o] of Object.entries(resp.rx||{}))rx[id]={online:!!o.online,pk:(o.pk||[]).map(p=>[resp.serverNow-back-p[0],p[1]]).filter(p=>p[0]>=0)};return {now:resp.serverNow-back,rx};};
   locate(G,resp.fresh?snap(0):{now:resp.serverNow,rx:{}});floor=floors[0]||null;
   if(visible){draw();if(!compact)side_(resp.fresh,resp.serverNow);}
   last={fresh:resp.fresh,now:resp.serverNow};
   const zp=zones(G);return {name:resp.map.name,zone:zp[0][0],p:zp[0][1],up:upstairs(G),located:G.signalAge!==null,fresh:!!resp.fresh,traffic:traffic(G)};
  },
  redraw(planFloors){if(!G||!last)return;floor=(Array.isArray(planFloors)?planFloors[0]:planFloors)||null;draw();side_(last.fresh,last.now);},
 };
}
root.dogMap={view,model:{build,step,locate,zones,levels,contour,traffic,inPoly,crossings,crossingsSeg,planWalls,upstairs}};
})(typeof window==='undefined'?globalThis:window);
