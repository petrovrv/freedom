// SPDX-License-Identifier: AGPL-3.0-or-later
// Skins of the interface. 0.169.0: the person's look lives on the server (kv env/<env> look, look-lib.php; skinSync.ts),
// this browser keeps a cache of it for the first paint and offline. Format v2 adds optional font, icons, accents,
// wallpaper and density - names from fixed lists, never CSS, URLs, markup or script (docs/interface-skins.md).
export const SKIN_EVENT = 'co-skin-change';
export const COLOR_KEYS = ['bg','panel','panel-2','fg','muted','line','accent','accent-fg','ok','warn','bad','user','code'] as const;
export const SKIN_FONTS = ['system','grenze','serif','rounded','mono','handwritten'] as const;
export const SKIN_ICONS = ['standard','drawn'] as const;
export const SKIN_WALLPAPERS = ['none','stars','grain','paper','grid'] as const;
export const SKIN_DENSITY = ['compact','normal'] as const;
export const SKIN_BYTES_MAX = 16384;
export const SKINS_MAX = 30;
export type Skin = {
 id: string; name: string; scheme: 'light' | 'dark'; colors: Record<string,string>; radius: number; style?: 'grunge';
 font?: typeof SKIN_FONTS[number]; icons?: typeof SKIN_ICONS[number]; accents?: string[];
 wallpaper?: typeof SKIN_WALLPAPERS[number]; density?: typeof SKIN_DENSITY[number];
 /** own skins only: false = not shown to the family (absent = shown) */
 shared?: boolean;
};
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
const SKIN_KEYS = ['id','name','scheme','radius','colors','style','font','icons','accents','wallpaper','density','shared'];
const HEX = /^#[0-9a-f]{6}$/i;
const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string): T => {
 if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new Error('Invalid skin '+what);
 return v as T;
};
/** Data only: never accept CSS, URLs, markup or script from a skin file. The same rules as co_look_skin (look-lib.php). */
export function parseSkin(value: unknown): Skin {
 if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid skin');
 const v=value as Partial<Skin> & Record<string,unknown>;
 const extra=Object.keys(v).filter(k=>!SKIN_KEYS.includes(k));
 if(extra.length) throw new Error('Unknown skin field: '+extra.slice(0,3).join(', '));
 if (typeof v.name!=='string' || !v.name.trim() || [...v.name].length>60 || !['light','dark'].includes(v.scheme || '') || !v.colors || typeof v.colors!=='object' || !Number.isInteger(v.radius) || (v.radius ?? -1)<0 || (v.radius ?? 25)>24) throw new Error('Invalid skin');
 if(v.style !== undefined && v.style !== 'grunge') throw new Error('Invalid skin style');
 const colors: Record<string,string>={};
 for(const key of COLOR_KEYS) { const color=v.colors[key]; if(typeof color!=='string' || !HEX.test(color)) throw new Error('Invalid color: '+key); colors[key]=color; }
 const out: Skin = {id: typeof v.id==='string' && /^[a-z0-9-]{1,60}$/.test(v.id)?v.id:'custom', name:v.name.trim(),scheme:v.scheme!,radius:v.radius!,colors,...(v.style ? {style:v.style} : {})};
 if(v.font!==undefined) out.font=oneOf(v.font,SKIN_FONTS,'font');
 if(v.icons!==undefined) out.icons=oneOf(v.icons,SKIN_ICONS,'icons');
 if(v.wallpaper!==undefined) out.wallpaper=oneOf(v.wallpaper,SKIN_WALLPAPERS,'wallpaper');
 if(v.density!==undefined) out.density=oneOf(v.density,SKIN_DENSITY,'density');
 if(v.accents!==undefined) {
  if(!Array.isArray(v.accents) || v.accents.length>6 || !v.accents.every(c=>typeof c==='string' && HEX.test(c))) throw new Error('Invalid skin accents');
  out.accents=[...v.accents];
 }
 if(v.shared!==undefined) { if(typeof v.shared!=='boolean') throw new Error('Invalid skin shared'); out.shared=v.shared; }
 return out;
}
/** A skin file as text (a file or pasted JSON): at most 16 KB, a byte order mark in front is dropped. */
export function parseSkinText(text: string): Skin {
 const clean=text.replace(/^﻿/,'');
 if(new TextEncoder().encode(clean).length>SKIN_BYTES_MAX) throw new Error('Skin is larger than 16 KB');
 return parseSkin(JSON.parse(clean));
}
const key=(env:string)=>'co.skins.v1.'+encodeURIComponent(env);
export const skinsKey=key;
/** rev: the server revision this copy came from (0 = not on the server yet); dirty: changed here, not on the server yet. */
/** base: the server copy a dirty cache was made from (kept with it, so a reload still merges three-way). */
export type SkinState = { selected: string; custom: Skin[]; rev?: number; dirty?: boolean; base?: SkinState };
/** A look from the server or the cache, checked; null when it is not one. */
export function cleanLook(v: unknown): SkinState | null {
 const o=v as {selected?:unknown;custom?:unknown;rev?:unknown;dirty?:unknown;base?:unknown} | null;
 if(!o || typeof o.selected!=='string' || !Array.isArray(o.custom)) return null;
 const custom: Skin[]=[];
 // the cache may hold more than the server's 30 while the person is told to delete some (never cut silently)
 for(const s of o.custom.slice(0,SKINS_MAX*2)) { try { const p=parseSkin(s); if(p.id.startsWith('custom-')) custom.push(p); } catch { /* a bad skin is left out */ } }
 const base=o.dirty===true&&o.base?cleanLook({...(o.base as object),dirty:false,base:undefined}):null;
 return {selected:o.selected,custom,rev:typeof o.rev==='number'&&Number.isInteger(o.rev)&&o.rev>=0?o.rev:0,...(o.dirty===true?{dirty:true}:{}),...(base?{base}:{})};
}
export function readSkins(env:string): SkinState {
 try { const v=cleanLook(JSON.parse(localStorage.getItem(key(env))||'null')); if(v) return v; }
 catch { /* Corrupt or unavailable storage falls back to the standard skin. */ }
 return {selected:'system',custom:[],rev:0};
}
export function selectedSkin(state:SkinState): Skin | undefined { return [...SKINS,...state.custom].find(s=>s.id===state.selected); }
const FONTS: Record<string,string> = {
 system:'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', grenze:'Grenze, Georgia, serif', serif:'Georgia, Cambria, serif',
 rounded:'ui-rounded, "SF Pro Rounded", "Nunito", "Segoe UI", system-ui, sans-serif', mono:'ui-monospace, "Cascadia Mono", Consolas, monospace',
 handwritten:'"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
};
export function applySkin(skin?:Skin) {
 const root=document.documentElement;const style=root.style;
 for(const k of COLOR_KEYS) { if(skin) style.setProperty('--'+k,skin.colors[k]); else style.removeProperty('--'+k); }
 if(skin) { style.setProperty('--radius',skin.radius+'px');style.colorScheme=skin.scheme; }
 else { style.removeProperty('--radius');style.removeProperty('color-scheme'); }
 root.dataset.skin=skin?.id||'system';
 if(skin?.style) root.dataset.skinStyle=skin.style;
 else delete root.dataset.skinStyle;
 // v2: the grunge style draws its icons unless the skin says otherwise
 const icons=skin?.icons ?? (skin?.style==='grunge'?'drawn':undefined);
 // an explicit system font / no wallpaper is set too: it overrides what a style (grunge) brings
 const attrs: Record<string,string|undefined> = {skinIcons:icons==='drawn'?'drawn':undefined, skinFont:skin?.font,
  skinWallpaper:skin?.wallpaper, skinDensity:skin?.density==='compact'?'compact':undefined};
 for(const [k,v] of Object.entries(attrs)) { if(v) root.dataset[k]=v; else delete root.dataset[k]; }
 if(skin?.font && FONTS[skin.font]) style.setProperty('--skin-font',FONTS[skin.font]); else style.removeProperty('--skin-font');
 for(let i=0;i<6;i++) { const c=skin?.accents?.[i]; if(c) style.setProperty('--accent-'+(i+1),c); else style.removeProperty('--accent-'+(i+1)); }
 window.dispatchEvent(new Event(SKIN_EVENT));
}
/** Writes the cache of this browser and applies the look (no server: skinSync.ts sends it). */
export function storeSkins(env:string,state:SkinState) {
 localStorage.setItem(key(env),JSON.stringify(state)); // Surface quota/denied errors to the person.
 applySkin(selectedSkin(state));
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
/**
 * Three-way merge of a local change (base → mine) into the copy the server has now (theirs): skins added or changed here
 * are kept, skins deleted here go, everything else is the server's; the selection made here wins when it still exists.
 */
export function mergeLook(base:SkinState,mine:SkinState,theirs:SkinState): SkinState {
 const baseBy=new Map(base.custom.map(s=>[s.id,s]));const mineBy=new Map(mine.custom.map(s=>[s.id,s]));
 const removed=new Set(base.custom.filter(s=>!mineBy.has(s.id)).map(s=>s.id));
 const out: Skin[]=[];const seen=new Set<string>();
 for(const s of theirs.custom) {
  if(removed.has(s.id)) continue;
  const m=mineBy.get(s.id);out.push(m && !same(m,baseBy.get(s.id)) ? m : s);seen.add(s.id);
 }
 // added here, or changed here while deleted there: the edit made here is kept
 for(const s of mine.custom) if(!seen.has(s.id) && (!baseBy.has(s.id) || !same(s,baseBy.get(s.id)))) out.push(s);
 const custom=out; // over 30 is refused by skinSync.ts before sending, nothing is cut here
 const exists=(id:string)=>id==='system'||SKINS.some(s=>s.id===id)||custom.some(s=>s.id===id);
 const selected=mine.selected!==base.selected && exists(mine.selected) ? mine.selected : exists(theirs.selected) ? theirs.selected : 'system';
 return {selected,custom,rev:theirs.rev};
}
