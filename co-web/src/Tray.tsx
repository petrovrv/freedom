import { SkinGlyph } from './SkinGlyph';
// SPDX-License-Identifier: AGPL-3.0-or-later
import {createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {trayPosition,type TrayItem} from './trayModel';
type Entry={key:string;items:TrayItem[];activate:(id:string,r:DOMRect)=>void};
type Registry=(token:object,entry:Entry|null)=>void;
const Context=createContext<Registry|null>(null);
export const useTray=()=>useContext(Context);
export function Tray({scope,children}:{scope:string;children:ReactNode}) {
 const [entries,setEntries]=useState<Map<object,Entry>>(new Map());
 const [hidden,setHidden]=useState<string[]>(()=>{try{const x=JSON.parse(localStorage.getItem('co-tray:'+scope)||'[]');return Array.isArray(x)?x.filter(v=>typeof v==='string').slice(0,200):[];}catch{return [];}});
 const [open,setOpen]=useState(false);const root=useRef<HTMLSpanElement>(null);const toggle=useRef<HTMLButtonElement>(null);
 const [budget,setBudget]=useState(0);const providers=useRef<HTMLSpanElement>(null);
 const register=useCallback<Registry>((token,entry)=>setEntries(old=>{const n=new Map(old);if(entry)n.set(token,entry);else n.delete(token);return n;}),[]);
 useEffect(()=>{const el=root.current,host=el?.parentElement;if(!el||!host)return;
 const measure=()=>{const siblings=Array.from(host.children).filter(x=>x!==el).reduce((n,x)=>n+x.getBoundingClientRect().width,0);const legacy=providers.current?.scrollWidth||0;setBudget(Math.max(0,Math.min(6,Math.floor((Math.min(window.innerWidth*0.4,400)-siblings-legacy-40)/34))));};
 const ro=new ResizeObserver(measure);ro.observe(host);if(providers.current)ro.observe(providers.current);measure();window.addEventListener('resize',measure);return()=>{ro.disconnect();window.removeEventListener('resize',measure);};},[entries]);
 useEffect(()=>{if(!open)return;const click=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);toggle.current?.focus();}};document.addEventListener('pointerdown',click);document.addEventListener('keydown',key);return()=>{document.removeEventListener('pointerdown',click);document.removeEventListener('keydown',key);};},[open]);
 const all=Array.from(entries.values()).flatMap(e=>e.items.map(item=>({e,item,key:e.key+'/'+item.id})));
 const visible=all.filter(x=>!hidden.includes(x.key)).slice(0,budget);
 const hide=(key:string)=>setHidden(old=>{const n=old.includes(key)?old.filter(x=>x!==key):[...old,key].slice(-200);try{localStorage.setItem('co-tray:'+scope,JSON.stringify(n));}catch{/* preference only */}return n;});
 const button=(x:typeof all[number])=><button type="button" className="tray-icon" title={x.item.label} aria-label={x.item.label} onClick={e=>{window.dispatchEvent(new Event('co-tray-close'));x.e.activate(x.item.id,e.currentTarget.getBoundingClientRect());setOpen(false);toggle.current?.focus();}}><span aria-hidden="true"><SkinGlyph icon={x.item.icon} fallback="sparkle" /></span>{x.item.badge&&<small>{x.item.badge}</small>}</button>;
 return <Context.Provider value={register}><span className="standard-tray" ref={root}><span ref={providers} className="tray-providers">{children}</span>{visible.map(x=><span key={x.key}>{button(x)}</span>)}{all.length>0&&<button ref={toggle} type="button" className="tray-icon" aria-label="Все значки панели" aria-expanded={open} onClick={()=>setOpen(!open)}>⌃</button>}{open&&<div className="tray-overflow" style={trayPosition(toggle.current?.getBoundingClientRect()||null,340,Math.min(420,all.length*48+16),window.innerWidth,window.innerHeight)} role="dialog" aria-label="Значки панели">{all.map(x=><div className="tray-row" key={x.key}>{button(x)}<span>{x.item.label}</span><button type="button" onClick={()=>hide(x.key)}>{hidden.includes(x.key)?'Закрепить':'Скрыть'}</button></div>)}</div>}</span></Context.Provider>;
}
