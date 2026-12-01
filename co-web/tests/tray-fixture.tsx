import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Tray,useTray} from '../src/Tray';
import '../src/styles.css';
function Provider(){const register=useTray(),token=useRef({});useEffect(()=>{window.mounts=(window.mounts||0)+1;register?.(token.current,{key:'synthetic/provider',items:Array.from({length:8},(_,i)=>({id:'i'+i,icon:'📍',label:'Place '+i})),activate:id=>{document.querySelector('#result')!.textContent=id;}});return()=>register?.(token.current,null);},[register]);return null;}
declare global {interface Window{mounts:number}}
function App(){const [scope,setScope]=useState('alpha');return <><button id="switch" onClick={()=>setScope('beta')}>Switch</button><div className="module-tray in-taskbar"><Tray scope={scope} key={scope}><Provider/></Tray></div><output id="result"/></>}
createRoot(document.getElementById('root')!).render(<App/>);
