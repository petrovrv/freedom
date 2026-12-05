// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { getAuth, onAuth } from './auth';
import { dbSkinGallery, type GallerySkin } from './dbapi';
import { COLOR_KEYS, SKINS, SKINS_MAX, SKIN_BYTES_MAX, SKIN_DENSITY, SKIN_FONTS, SKIN_ICONS, SKIN_WALLPAPERS, applySkin, parseSkin, parseSkinText, readSkins, selectedSkin, skinsKey, type Skin, type SkinState } from './skins';
import { LOOK_EVENT, saveSkins } from './skinSync';

const FONT_LABELS: Record<string,string> = {system:'Системный',grenze:'Grenze',serif:'С засечками',rounded:'Округлый',mono:'Моноширинный',handwritten:'Рукописный'};
const ICON_LABELS: Record<string,string> = {standard:'Обычные',drawn:'Рисованные'};
const WALL_LABELS: Record<string,string> = {none:'Без узора',stars:'Звёзды',grain:'Зерно',paper:'Бумага',grid:'Сетка'};
const DENSITY_LABELS: Record<string,string> = {normal:'Обычная',compact:'Плотная'};
const newId=()=>'custom-'+crypto.randomUUID();

function Swatch({s}:{s:Skin}) {
 return <span className="skin-swatch" style={{background:s.colors.bg,color:s.colors.fg,borderColor:s.colors.line}}><span style={{background:s.colors.panel,borderRadius:s.radius}}>Aa <i style={{background:s.colors.accent}} /></span></span>;
}

export default function SkinSettings() {
 const [auth,setAuth]=useState(getAuth);useEffect(()=>onAuth(setAuth),[]);const env=auth.status==='signed_out'?'':auth.homeEnv;
 const [state,setState]=useState(()=>readSkins(env));
 const [draft,setDraft]=useState<Skin>(()=>selectedSkin(state)||SKINS[0]);
 const [importText,setImportText]=useState('');const [importStatus,setImportStatus]=useState('');
 const [error,setError]=useState('');const [preview,setPreview]=useState(false);
 const [gallery,setGallery]=useState<GallerySkin[]|null|undefined>(undefined);
 useEffect(()=>{
  const refresh=()=>setState(readSkins(env));
  const storage=(e:StorageEvent)=>{if(e.key===null||e.key===skinsKey(env))refresh();};
  const look=(e:Event)=>{if((e as CustomEvent).detail===env){refresh();void dbSkinGallery().then(setGallery);}};
  refresh();window.addEventListener('storage',storage);window.addEventListener(LOOK_EVENT,look);
  void dbSkinGallery().then(setGallery);
  return ()=>{window.removeEventListener('storage',storage);window.removeEventListener(LOOK_EVENT,look);const now=getAuth();if((now.status==='signed_out'?'':now.homeEnv)===env)applySkin(selectedSkin(readSkins(env)));};
 },[env]);
 function commit(next:SkinState) {
  try{setState(next);setPreview(false);setError('');
   void saveSkins(env,next).then(e=>{if(e)setError('Сервер не принял оформление: '+e);});
  }catch{setError('Не удалось сохранить скин на устройстве.');}
 }
 const importError='Нужен файл скина JSON до 16 КБ с названием, палитрой и скруглением.';
 function loadJson(text:string) {
  const skin=parseSkinText(text);
  setDraft({...skin,id:newId()});setError('');
  setImportStatus(`Загружен «${skin.name}». Нажмите «Предпросмотр» или «Сохранить как новый скин».`);
 }
 async function importFile(file?:File) {if(!file)return;setImportStatus('');try{
  if(file.size>SKIN_BYTES_MAX+3)throw new Error();loadJson(await file.text());
 }catch{setError(importError);}}
 function importPasted(){setImportStatus('');try{loadJson(importText);}catch{setError(importError);}}
 function addSkin(skin:Skin){if(state.custom.length>=SKINS_MAX)throw new Error('Сохранено 30 скинов. Удалите ненужный.');commit({selected:skin.id,custom:[...state.custom,skin]});}
 function saveDraft(){try{const {shared:_s,...rest}=draft;addSkin(parseSkin({...rest,id:newId()}));}catch(e){setError((e as Error).message);}}
 function wear(g:GallerySkin){try{const {shared:_s,...rest}=parseSkin(g.skin);addSkin({...rest,id:newId(),shared:false});}catch(e){setError((e as Error).message);}}
 function setShared(id:string,on:boolean){commit({...state,custom:state.custom.map(s=>{if(s.id!==id)return s;const {shared:_s,...rest}=s;return on?rest:{...rest,shared:false};})});}
 const others=(gallery||[]).filter(g=>!g.mine);
 const choose=<T extends string>(label:string,list:readonly T[],labels:Record<string,string>,value:T|undefined,set:(v:T)=>void)=>
  <label>{label} <select value={value||list[0]} onChange={e=>set(e.target.value as T)}>{list.map(v=><option key={v} value={v}>{labels[v]||v}</option>)}</select></label>;
 return <section className="skin-settings">
  <h3>Оформление</h3><p className="muted">Ваш скин для интерфейса и приложений. Хранится на сервере для вашей учётной записи и одинаков на всех ваших устройствах; ваш агент может менять его по вашей просьбе. «Стандартный» всегда возвращает обычный вид.</p>
  <div className="skin-grid">
   <button className="skin-card" aria-pressed={state.selected==='system'} onClick={()=>commit({...state,selected:'system'})}><strong>Стандартный</strong><span>Как в системе</span></button>
   {[...SKINS,...state.custom].map(s=><button key={s.id} aria-label={s.name} className="skin-card" aria-pressed={state.selected===s.id} onClick={()=>{setDraft(s);commit({...state,selected:s.id});}}>
    <Swatch s={s}/><strong>{s.name}</strong>
   </button>)}
  </div>
  <details className="skin-family" open={others.length>0||undefined}><summary>Скины семьи</summary>
   {gallery===null&&<p className="muted">Витрина недоступна: нет связи с сервером.</p>}
   {gallery!==null&&others.length===0&&<p className="muted">Пока никто из семьи не показывает свои скины.</p>}
   {others.length>0&&<div className="skin-grid">{others.map(g=>{let s:Skin|null=null;try{s=parseSkin(g.skin);}catch{/* a bad item is not shown */}
    return s&&<div key={g.id} className="skin-card skin-family-card"><Swatch s={s}/><strong>{s.name}</strong><span>{g.author}</span><button className="btn" aria-label={'Надеть '+s.name} onClick={()=>wear(g)}>Надеть</button></div>;})}</div>}
   {state.custom.length>0&&<div className="skin-share"><p className="muted">Ваши скины: с галочкой их видят и могут надеть (получить копию) люди вашей установки.</p>
    {state.custom.map(s=><label key={s.id}><input type="checkbox" checked={s.shared!==false} onChange={e=>setShared(s.id,e.target.checked)}/> {s.name} — показывать семье</label>)}</div>}
  </details>
  <details><summary>Создать или загрузить скин</summary>
   <div className="skin-editor">
    <label>Название <input maxLength={60} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
    <label>Режим <select value={draft.scheme} onChange={e=>setDraft({...draft,scheme:e.target.value as 'light'|'dark'})}><option value="light">Светлый</option><option value="dark">Тёмный</option></select></label>
    <label>Скругление <input type="range" min="0" max="24" value={draft.radius} onChange={e=>setDraft({...draft,radius:Number(e.target.value)})}/>{draft.radius} px</label>
    {choose('Шрифт',SKIN_FONTS,FONT_LABELS,draft.font,v=>setDraft({...draft,font:v}))}
    {choose('Значки',SKIN_ICONS,ICON_LABELS,draft.icons??(draft.style==='grunge'?'drawn':undefined),v=>setDraft({...draft,icons:v}))}
    {choose('Узор фона',SKIN_WALLPAPERS,WALL_LABELS,draft.wallpaper,v=>setDraft({...draft,wallpaper:v}))}
    {choose('Плотность',['normal','compact'] as typeof SKIN_DENSITY[number][],DENSITY_LABELS,draft.density,v=>setDraft({...draft,density:v}))}
    <div className="skin-colors">{COLOR_KEYS.map((k,i)=><label key={k}>{['Фон','Панели','Дополнительный фон','Текст','Вторичный текст','Границы','Акцент','Текст на акценте','Успех','Предупреждение','Ошибка','Сообщения','Код'][i]}<input type="color" value={draft.colors[k]} onChange={e=>setDraft({...draft,colors:{...draft.colors,[k]:e.target.value}})}/></label>)}</div>
    <details className="skin-paste"><summary>Не открывается выбор файла? Вставить JSON</summary>
     <label>JSON скина<textarea aria-label="JSON скина" rows={6} maxLength={SKIN_BYTES_MAX} value={importText} onChange={e=>setImportText(e.target.value)} spellCheck={false}/></label>
     <button className="btn" disabled={!importText.trim()} onClick={importPasted}>Загрузить из текста</button>
    </details>
    {importStatus&&<p role="status">{importStatus}</p>}
    <div className="skin-actions">
     <button className="btn" onClick={()=>{applySkin(draft);setPreview(true);}}>Предпросмотр</button>
     <button className="btn primary" onClick={saveDraft}>Сохранить как новый скин</button>
     <button className="btn" onClick={()=>{const {shared:_s,...rest}=draft;const blob=new Blob([JSON.stringify(rest,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='cordyceps-skin.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Скачать JSON</button>
     <label className="btn">Загрузить JSON<input type="file" accept=".json,application/json" onChange={e=>{void importFile(e.target.files?.[0]);e.target.value='';}}/></label>
     {state.selected.startsWith('custom-')&&<button className="btn" onClick={()=>commit({selected:'system',custom:state.custom.filter(s=>s.id!==state.selected)})}>Удалить выбранный скин</button>}
    </div>
   </div>
  </details>
  {preview&&<div className="skin-preview-bar" role="status">Предпросмотр <button className="btn" onClick={()=>{applySkin(selectedSkin(state));setPreview(false);}}>Отменить</button><button className="btn" onClick={saveDraft}>Сохранить</button></div>}
  {error&&<p role="alert" className="error-text">{error}</p>}
 </section>;
}
