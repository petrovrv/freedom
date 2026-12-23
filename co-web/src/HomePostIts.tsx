// SPDX-License-Identifier: AGPL-3.0-or-later
import { backgroundPoll } from './backgroundPoll';
import {useEffect, useState} from 'react';
import {SkinGlyph} from './SkinGlyph';
import {dbChats} from './dbapi';
import type {Project} from './types';
type Recent = {chatId:string; projectId:string; title:string; updatedUtc:string};
/** Grunge Home cards: the three newest chats and a shortcut to the search over all projects and chats. */
export default function HomePostIts({env,projects,openChat}:{env:string;projects:Project[]|null;openChat?: (p:string,c:string)=>void}) {
 const [chats,setChats]=useState<Recent[]>([]), [chatStatus,setChatStatus]=useState('Loading chats…');
 const [retry,setRetry]=useState(0);
 const projectIds=projects?.filter(p=>!p.archived&&!p.family).map(p=>p.projectId).sort().join('\n');
 useEffect(()=>{
  let active=true;
  async function refresh(){
   if(projectIds===undefined)return;
   try {
    const rows:Recent[]=[];
    for(const id of projectIds.split('\n').filter(Boolean)) {
     const result=await dbChats(id,env); if(!active)return;
     if(result===null)throw new Error('unavailable');
     rows.push(...result.filter(c=>!c.archived&&!c.deletedUtc&&typeof c.chatId==='string').map(c=>({chatId:String(c.chatId),projectId:id,title:String(c.title||'Untitled chat'),updatedUtc:String(c.updatedUtc||'')})));
    }
    rows.sort((a,b)=>(Date.parse(b.updatedUtc)||0)-(Date.parse(a.updatedUtc)||0));
    if(active){setChats(rows.slice(0,3));setChatStatus(rows.length?'':'No chats yet.');}
   }catch{if(active){setChats([]);setChatStatus('Recent chats unavailable.');}}
  }
  refresh(); const timer=backgroundPoll(refresh,60000);
  return ()=>{active=false;timer();};
 },[env,projectIds,retry]);
 const focusSearch=()=>{const el=document.querySelector<HTMLInputElement>('.project-overview input[type="search"]');el?.focus();el?.scrollIntoView({block:'center'});};
 return <div className="home-pinboard">
  <div className="home-stars" aria-hidden="true">{Array.from({length:7},(_,i)=><SkinGlyph key={i} icon={i % 2 ? "sparkle" : "star"}/>)}</div>
  <section className="home-postit recent-patch" aria-label="Recent chats">
   <h2><SkinGlyph icon="eye"/> Recent chats</h2>
   {chatStatus&&<p role="status">{chatStatus}</p>}
   {chats.map(c=><button className="patch-chat" key={c.projectId+'/'+c.chatId} disabled={!openChat} onClick={()=>openChat?.(c.projectId,c.chatId)}><SkinGlyph icon="eye"/><span>{c.title}<small>{projects?.find(p=>p.projectId===c.projectId)?.title}</small></span><SkinGlyph icon="↗"/></button>)}
   {chatStatus.includes('unavailable')&&<button className="patch-retry" onClick={()=>setRetry(x=>x+1)}>Retry</button>}
  </section>
  <section className="home-postit search-patch" aria-label="Find a chat">
   <h2><SkinGlyph icon="🔎"/> Find a chat <span className="patch-period">all projects</span></h2>
   <p>Words from a title or a message: the search looks through every project and chat.</p>
   <button className="patch-search-link" onClick={focusSearch}>Search ↗</button>
  </section>
 </div>;
}
