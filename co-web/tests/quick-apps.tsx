import { createRoot } from 'react-dom/client';
import QuickApps from '../src/QuickApps';
import type { ModuleInfo } from '../src/extBridge';
import '../src/styles.css';
const calls: unknown[]=[];
Object.assign(window, { quickCalls: calls });
const app=(id:string, title:string, extra:object={}):ModuleInfo => ({id, title, version:'1', description:'', enabled:true, standard:true, permissions:['ui.page'],uiOps:[],personal:null, device:{tools:[],ops:['open'],default:'on',warning:''},ui:[{slot:'ui.page',id:'main',entry:'ui/main.html',title,label:title,app:true,quickAccess:true,...extra}]});
const modules=[app('navigator','Browser',{icon:'🌐',launchOp:'open'}),app('helper','Concierge',{icon:'🛎',role:'assistant'}),{...app('disabled','Hidden'),enabled:false}];
const native=new URLSearchParams(location.search).has('native');
if(native)Object.assign(window,{coDesktop:{moduleOp:async(...args:unknown[])=>{calls.push(args);return {opened:true};}}});
createRoot(document.getElementById('root')!).render(<header className="topbar"><QuickApps modules={modules} onOpen={a=>calls.push({module:a.m.id})}/></header>);

