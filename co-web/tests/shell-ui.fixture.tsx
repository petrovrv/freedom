import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NavStrip } from '../src/NavStrip';
import Taskbar from '../src/Taskbar';
import { cardCache } from '../src/objOpen';
import { usePageHistory } from '../src/navHistory';
import '../src/styles.css';
import '../src/amber.css';
import '../src/grunge.css';
import '../src/skin-v2.css';
const cards = Object.fromEntries(Array.from({length:24}, (_,i) => [`aiwb://test/co/chat/CHAT-${i}`, {status:'live',level:4,kind:'chat',fn:`Application ${i+1}`} ]));
cardCache.peek = (addr: string) => cards[addr] as never;
cardCache.get = async (addr: string) => cards[addr] as never;
function Fixture() {
 const history = usePageHistory(), [width,setWidth] = useState(innerWidth), [title,setTitle] = useState('Synthetic desktop');
 useEffect(()=> {const f=()=>setWidth(innerWidth);addEventListener('resize',f);return()=>removeEventListener('resize',f);},[]);
 const open=(addr:string)=>{window.history.pushState({},'',`?app=${encodeURIComponent(addr)}`);setTitle(cards[addr]?.fn||addr);};
 return <div style={{height:'100vh',display:'flex',flexDirection:'column','--tray-w':'200px'} as React.CSSProperties}>
  <NavStrip title={title} atDesk={false} onBack={()=>window.history.go(history.back)} onForward={()=>window.history.go(history.forward)} backEnabled={!!history.back} forwardEnabled={!!history.forward} onDesk={()=>{}} onRecents={()=>{}} recentsOpen={false}/>
  <main style={{flex:1,padding:24}}>Synthetic data only. Twenty-four applications; scroll or Tab to reach the last.</main>
  <Taskbar mode={width>=1200?'full':'icons'} pinned={[]} recent={Object.keys(cards).map(addr=>({addr,pinned:false}))} ctx={{open} as never} info={()=>null} remembered={addr=>({title:cards[addr].fn,icon:'◻'})} count={()=>''} live={new Set()} atDesk={false} allOpen={false} recentsOpen={false} dot={false} onDesk={()=>{}} onAll={()=>{}} onRecents={()=>{}} onMove={()=>{}}/>
  <div style={{position:'fixed',bottom:10,right:8,width:190}}>Synthetic tray · 12:00</div>
 </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
