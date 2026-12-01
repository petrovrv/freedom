import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Tray,useTray} from '../src/Tray';
import '../src/styles.css';
import {MemoryRouter} from 'react-router-dom';
import {WatcherTray} from '../src/Watchers';
import type {Watcher} from '../src/watcherModel';
function Provider(){const register=useTray(),token=useRef({});useEffect(()=>{window.mounts=(window.mounts||0)+1;register?.(token.current,{key:'synthetic/provider',items:Array.from({length:8},(_,i)=>({id:'i'+i,icon:'📍',label:'Place '+i})),activate:id=>{document.querySelector('#result')!.textContent=id;}});return()=>register?.(token.current,null);},[register]);return null;}
declare global {interface Window{mounts:number}}
function App(){const [scope,setScope]=useState('alpha');return <><button id="switch" onClick={()=>setScope('beta')}>Switch</button><div className="module-tray in-taskbar"><Tray scope={scope} key={scope}><Provider/></Tray></div><output id="result"/></>}
const watchers:Watcher[]=Array.from({length:9},(_,i)=>({kind:'module',module:'synthetic',id:'w'+i,title:'Watcher '+i,icon:'🛠',schedule:'',command:'',chat:false,status:'ok',paused:false,overdue:false,lastUtc:null,nextUtc:null,summary:'',reports:0}));
function ShellFixture(){return <MemoryRouter><div className="topbar"><span style={{flex:'0 0 170px'}}>Synthetic header</span><div className="module-tray"><Tray scope="shell"><Provider/></Tray><WatcherTray env="test" list={watchers} refresh={async()=>{}} hold={()=>{}} onOpenChat={()=>{}} onSchedulePause={async()=>{}}/></div><button style={{flex:'0 0 28px'}}>▦</button></div><output id="result"/></MemoryRouter>}
createRoot(document.getElementById('root')!).render(location.search.includes('shell')?<ShellFixture/>:<App/>);
