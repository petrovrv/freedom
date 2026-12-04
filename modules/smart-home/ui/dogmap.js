// SPDX-License-Identifier: AGPL-3.0-or-later
// Probability map of a BLE tag (a pet's collar) from several receivers: Bayes grid over the plot,
// path-loss model per receiver, "not heard" as weak evidence, motion blur between updates.
// Geometry and model come from the home worker (dashboard.json "bleMap"), metres, y down = south.
(function(root){
'use strict';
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

function build(M){
 const g=M.grid,st=g.step,nx=Math.round((g.x1-g.x0)/st),ny=Math.round((g.y1-g.y0)/st),N=nx*ny,md=M.model;
 const G={M,nx,ny,st,x:i=>g.x0+(i+0.5)*st,y:j=>g.y0+(j+0.5)*st,prior:new Float64Array(N),access:new Float64Array(N),mu:{},lastT:null};
 for(const r of M.receivers)G.mu[r.id]=new Float64Array(N);
 const shed=M.shed&&M.shed.length>2?M.shed:null;
 for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
  const k=j*nx+i,x=G.x(i),y=G.y(j),area=(M.prior_areas||[]).find(a=>inPoly(x,y,a.poly));
  G.prior[k]=inPoly(x,y,M.house)?M.prior.house:inPoly(x,y,M.plot)?M.prior.plot:inPoly(x,y,M.street)?M.prior.street:area?area.w:M.prior.outside;
  // Fences: outside the plot, the street and the named areas the tag hardly ever is, and the motion blur
  // must not carry probability there (multiplied in at every step, not only through the prior mix).
  G.access[k]=inPoly(x,y,M.plot)||inPoly(x,y,M.house)||inPoly(x,y,M.street)||area?1:Math.min(1,M.prior.outside);
  for(const r of M.receivers){
   const d=Math.max(0.5,Math.hypot(r.x-x,r.y-y,r.z-md.tag_z));
   const w=Math.min(2,crossings(M.house,r.x,r.y,x,y)),s=shed?crossings(shed,r.x,r.y,x,y,M.shed_walls_db||0):0;
   G.mu[r.id][k]=r.A-10*md.n*Math.log10(d)-(r.wall_db??md.wall_db)*w-s-(r.z>2.5?md.floor_db:0);
  }
 }
 norm(G.prior);G.P=G.prior.slice();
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
// snap: {now, rx:{id:{online, pk:[[ageSeconds, rssi], ...]}}}
function step(G,snap){
 const M=G.M,md=M.model,dt=G.lastT==null?md.step_s:Math.max(0.2,snap.now-G.lastT);
 if(G.lastT!=null&&snap.now<=G.lastT)return G.obs;
 G.lastT=snap.now;
 const f=Math.min(30,dt/md.step_s);
 let P=blur(G,G.P,md.move_sigma_m*Math.sqrt(f));
 for(let k=0;k<P.length;k++)P[k]=((1-md.mix_prior)*P[k]+md.mix_prior*G.prior[k])*G.access[k];
 const obs={};
 for(const r of M.receivers){
  const o=snap.rx[r.id]||{online:false,pk:[]};
  const win=o.pk.filter(p=>p[0]>=0&&p[0]<=(r.window_s??md.window_s)).map(p=>p[1]);
  obs[r.id]={online:!!o.online,n:win.length,rssi:win.length?median(win):null,last:o.pk.length?Math.min(...o.pk.map(p=>p[0])):null};
  if(!o.online)continue;
  const mu=G.mu[r.id],kap=md.kappa*Math.min(1,f);
  if(win.length){const rr=obs[r.id].rssi,sg=md.sigma_db;
   for(let k=0;k<P.length;k++){const z=(rr-mu[k])/sg;P[k]*=Math.pow(Math.exp(-0.5*z*z)+1e-4,kap);}}
  else for(let k=0;k<P.length;k++){const pm=r.p_miss??md.p_random_miss;P[k]*=Math.pow(pm+(1-pm)*Phi((md.threshold_db-mu[k])/md.miss_sigma_db),kap);}
 }
 if(!norm(P))P=G.prior.slice();
 G.P=P;G.obs=obs;return obs;
}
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
function view(box){
 let G=null,sig='',floor=null,last=null;
 const cv=el('canvas','dog-canvas'),side=el('div','dog-side'),best=el('div','dog-best','…'),mode=el('div','small'),zl=el('div','dog-zones'),tb=el('table','dog-rx');
 const note=el('p','small','Внутри сплошной линии метка с вероятностью 50 %, пунктирной — 80 %, точечной — 95 %. Облако считается по силе сигнала метки на приёмниках; «не слышит» тоже подсказка, но слабая. Модель грубая, разброс сигнала 5–10 dBm.');
 side.append(best,mode,zl,tb,note);box.replaceChildren(cv,side);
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
  let mx=0;for(const v of G.P)mx=Math.max(mx,v);
  const off=document.createElement('canvas');off.width=nx;off.height=ny;const oc=off.getContext('2d'),img=oc.createImageData(nx,ny);
  for(let k=0;k<G.P.length;k++){const t=Math.pow(G.P[k]/mx,0.6);img.data[4*k]=220;img.data[4*k+1]=Math.round(200-170*t);img.data[4*k+2]=30;img.data[4*k+3]=Math.round(200*t);}
  oc.putImageData(img,0,0);ctx.imageSmoothingEnabled=true;ctx.drawImage(off,0,0,cv.width,cv.height);
  poly(M.house,'#374151',null,2.5);if(M.shed.length)poly(M.shed,'#78716c',null,2);poly(M.plot,'#6b7280',null,1.5,[6,4]);
  const [hx,hy]=centre(M.house);label('Дом',hx,hy,'#374151',15);
  if(M.shed.length){const [sx,sy]=centre(M.shed);label('Сарай',sx,sy,'#57534e');}
  const [ux,uy]=centre(M.street);label('Улица',ux,uy,'#78716c',15);
  label('Север ↑',M.grid.x1-0.3,M.grid.y0+1.2,'#6b7280',12,'right');
  const th=levels(G,[0.5,0.8,0.95]),sty=[['#7a0000',[],2.5],['#c2410c',[7,5],2],['#ca8a04',[2,4],2]];
  th.forEach((t,n)=>{if(t<=0)return;ctx.beginPath();for(const [a,b] of contour(G,t)){ctx.moveTo(px(a[0]),py(a[1]));ctx.lineTo(px(b[0]),py(b[1]));}
   ctx.strokeStyle=sty[n][0];ctx.setLineDash(sty[n][1]);ctx.lineWidth=sty[n][2];ctx.stroke();ctx.setLineDash([]);});
  for(const r of M.receivers){const o=obs[r.id]||{online:false,n:0};
   ctx.beginPath();ctx.arc(px(r.x),py(r.y),7,0,7);ctx.fillStyle=!o.online?'#d1d5db':o.n?'#2563eb':'#93c5fd';ctx.fill();
   ctx.strokeStyle='#1e3a8a';ctx.lineWidth=1.5;ctx.stroke();
   label(o.online?(o.n?Math.round(o.rssi)+' dBm':'не слышит'):'нет связи',r.x,r.y-0.9,'#1e3a8a',12);}
 }
 function side_(fresh,now){
  const zp=zones(G),obs=G.obs||{};
  best.textContent=zp[0][0]+' — '+Math.round(zp[0][1]*100)+' %';
  mode.textContent=(fresh?'живые данные · ':'нет свежих данных от дома · ')+new Date(now*1000).toLocaleTimeString('ru-RU');
  zl.replaceChildren(...zp.map(([n,p])=>{const row=el('div','dog-bar'),bar=el('i');bar.style.width=Math.round(p*100)+'%';
   const w=el('span','dog-track');w.append(bar);row.append(el('span','',n),w,el('span','',Math.round(p*100)+' %'));return row;}));
  const head=el('tr');for(const t of ['Приёмник','dBm','пак.','посл.'])head.append(el('th','',t));
  tb.replaceChildren(head,...G.M.receivers.map(r=>{const o=obs[r.id]||{online:false,n:0,rssi:null,last:null},tr=el('tr',o.online?'':'off');
   for(const t of [r.name,o.rssi==null?'—':Math.round(o.rssi),o.n,o.last==null?'—':Math.round(o.last)+' с'])tr.append(el('td','',String(t)));return tr;}));
 }
 return {
  // resp: answer of home_ble_map {map, rx:{id:{online,pk:[[t,rssi]]}}, fresh, serverNow}; plan floor in the same frame (optional)
  update(resp,planFloor,visible){
   if(!resp?.map)return null;
   const s=JSON.stringify(resp.map);
   if(s!==sig){sig=s;G=build(resp.map);const W=720;G.sc=W/(G.M.grid.x1-G.M.grid.x0);cv.width=W;cv.height=Math.round((G.M.grid.y1-G.M.grid.y0)*G.sc);}
   const snap=back=>{const rx={};for(const [id,o] of Object.entries(resp.rx||{}))rx[id]={online:!!o.online,pk:(o.pk||[]).map(p=>[resp.serverNow-back-p[0],p[1]]).filter(p=>p[0]>=0)};return {now:resp.serverNow-back,rx};};
   // Warm-up on a fresh grid: replay the last ~30 s the worker keeps, so the first picture is not the bare prior.
   if(G.lastT==null)for(let b=15;b>0;b--)step(G,snap(b*G.M.model.step_s));
   step(G,snap(0));floor=planFloor||null;
   if(visible){draw();side_(resp.fresh,resp.serverNow);}
   last={fresh:resp.fresh,now:resp.serverNow};
   const zp=zones(G);return {name:resp.map.name,zone:zp[0][0],p:zp[0][1],fresh:!!resp.fresh};
  },
  redraw(planFloor){if(!G||!last)return;floor=planFloor||null;draw();side_(last.fresh,last.now);},
 };
}
root.dogMap={view,model:{build,step,zones,levels,contour,inPoly,crossings}};
})(typeof window==='undefined'?globalThis:window);
