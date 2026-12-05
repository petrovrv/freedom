// SPDX-License-Identifier: AGPL-3.0-or-later
export const SKIN_EVENT = 'co-skin-change';
export const COLOR_KEYS = ['bg','panel','panel-2','fg','muted','line','accent','accent-fg','ok','warn','bad','user','code'] as const;
export type Skin = { id: string; name: string; scheme: 'light' | 'dark'; colors: Record<string,string>; radius: number; style?: 'grunge' };
const palette = (values: string[]) => Object.fromEntries(COLOR_KEYS.map((k,i)=>[k,values[i]]));
export const SKINS: Skin[] = [
 {id:'amber',name:'Amber / Dark',scheme:'dark',radius:2,colors:palette(['#0e0d0b','#15130f','#1e1b16','#ede4d3','#ada293','#514023','#e99a00','#0e0d0b','#99be96','#f2bd61','#ff9186','#211b12','#1e1b16'])},
 {id:'amber-light',name:'Amber / Light',scheme:'light',radius:2,colors:palette(['#f7f3eb','#fffdf8','#eee7db','#29241c','#6d6252','#c9b99d','#975d00','#ffffff','#416d39','#825400','#b3261e','#eee7db','#eee7db'])},
 {id:'chrome',name:'Chrome',scheme:'light',radius:12,colors:palette(['#f1f3f4','#ffffff','#e8eaed','#202124','#5f6368','#dadce0','#185abc','#ffffff','#137333','#885900','#b3261e','#e8f0fe','#f1f3f4'])},
 // Amber Calm (a household member's personal choice): Amber layout, muted greys, a softer yellow and outline icons; Amber itself is unchanged.
 {id:'amber-calm',name:'Amber Calm / Dark',scheme:'dark',radius:2,colors:palette(['#151718','#1b1e20','#24282a','#deded8','#a6aaa8','#3d4445','#c4b35e','#181a1b','#9db39e','#bfa67d','#d49b93','#282923','#202426'])},
 {id:'amber-calm-light',name:'Amber Calm / Light',scheme:'light',radius:2,colors:palette(['#f1f2ee','#fafbf7','#e7e9e3','#292e2e','#626b68','#c5ccc6','#786719','#ffffff','#47694d','#79613c','#a0443c','#e9e7dc','#e7ebe7'])},
 {id:'midnight',name:'Midnight',scheme:'dark',radius:12,colors:palette(['#17191d','#202329','#292d35','#e8eaed','#abb3bf','#454b56','#a8c7fa','#062e6f','#81c995','#fdd663','#f28b82','#26364f','#292d35'])},
 {id:'lavender',name:'Lavender',scheme:'light',radius:16,colors:palette(['#f5f1fb','#ffffff','#eee7f6','#30263d','#6d617b','#d9cee6','#7041a6','#ffffff','#246b41','#855800','#ad2831','#ede3fa','#f3eef8'])},
 {id:'forest',name:'Forest',scheme:'light',radius:10,colors:palette(['#f0f5f1','#ffffff','#e3ede6','#24382c','#5a7062','#cbdace','#286343','#ffffff','#246b41','#855800','#ad2831','#e1efe6','#eaf1ec'])},
 {id:'grunge',name:'Grunge',scheme:'dark',radius:2,style:'grunge',colors:palette(['#29282a','#302e32','#44353d','#e3dcda','#b5a9ae','#51484e','#c18f9c','#242326','#a8be9f','#d8b881','#e6a1a1','#3a3036','#242326'])},
];
/** Data only: never accept CSS, URLs, markup or script from a skin file. */
export function parseSkin(value: unknown): Skin {
 if (!value || typeof value !== 'object') throw new Error('Invalid skin');
 const v=value as Partial<Skin>;
 if (typeof v.name!=='string' || !v.name.trim() || v.name.length>60 || !['light','dark'].includes(v.scheme || '') || !v.colors || !Number.isInteger(v.radius) || (v.radius ?? -1)<0 || (v.radius ?? 25)>24) throw new Error('Invalid skin');
 if(v.style !== undefined && v.style !== 'grunge') throw new Error('Invalid skin style');
 const colors: Record<string,string>={};
 for(const key of COLOR_KEYS) { const color=v.colors[key]; if(typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid color: '+key); colors[key]=color; }
 return {id: typeof v.id==='string' && /^[a-z0-9-]{1,60}$/.test(v.id)?v.id:'custom', name:v.name.trim(),scheme:v.scheme!,radius:v.radius!,colors,...(v.style ? {style:v.style} : {})};
}
const key=(env:string)=>'co.skins.v1.'+encodeURIComponent(env);
export type SkinState = { selected: string; custom: Skin[] };
export function readSkins(env:string): SkinState {
 try { const v=JSON.parse(localStorage.getItem(key(env))||'null');
  if(v && typeof v.selected==='string' && Array.isArray(v.custom)) {
   const custom=v.custom.slice(0,30).map(parseSkin).filter((s:Skin)=>s.id.startsWith('custom-'));
   return {selected:v.selected,custom};
  }
 } catch { /* Corrupt or unavailable storage falls back to the standard skin. */ }
 return {selected:'system',custom:[]};
}
export function selectedSkin(state:SkinState): Skin | undefined { return [...SKINS,...state.custom].find(s=>s.id===state.selected); }
export function applySkin(skin?:Skin) {
 const style=document.documentElement.style;
 for(const k of COLOR_KEYS) { if(skin) style.setProperty('--'+k,skin.colors[k]); else style.removeProperty('--'+k); }
 if(skin) { style.setProperty('--radius',skin.radius+'px');style.colorScheme=skin.scheme; }
 else { style.removeProperty('--radius');style.removeProperty('color-scheme'); }
 document.documentElement.dataset.skin=skin?.id||'system';
 if(skin?.style) document.documentElement.dataset.skinStyle=skin.style;
 else delete document.documentElement.dataset.skinStyle;
 window.dispatchEvent(new Event(SKIN_EVENT));
}
export function saveSkins(env:string,state:SkinState) {
 localStorage.setItem(key(env),JSON.stringify(state)); // Surface quota/denied errors to the person.
 applySkin(selectedSkin(state));
}
export function watchSkin(env:string) {
 const refresh=()=>applySkin(selectedSkin(readSkins(env)));
 const storage=(e:StorageEvent)=>{if(e.key===key(env)||e.key===null)refresh();};
 refresh();window.addEventListener('storage',storage);
 return ()=>{window.removeEventListener('storage',storage);applySkin();};
}
