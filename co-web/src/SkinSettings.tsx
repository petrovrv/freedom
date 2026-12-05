// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { getAuth } from './auth';
import { COLOR_KEYS, SKINS, applySkin, parseSkin, readSkins, saveSkins, selectedSkin, type SkinState } from './skins';

export default function SkinSettings() {
 const auth=getAuth();const env=auth.status==='signed_out'?'':auth.homeEnv;
 const [state,setState]=useState(()=>readSkins(env));
 const [draft,setDraft]=useState(()=>selectedSkin(state)||SKINS[0]);
 const [importText,setImportText]=useState('');const [importStatus,setImportStatus]=useState('');
 const [error,setError]=useState('');const [preview,setPreview]=useState(false);
 useEffect(()=>{
  const refresh=()=>setState(readSkins(env));
  const storage=(e:StorageEvent)=>{if(e.key===null||e.key==='co.skins.v1.'+encodeURIComponent(env))refresh();};
  refresh();window.addEventListener('storage',storage);
  return ()=>{window.removeEventListener('storage',storage);const now=getAuth();if((now.status==='signed_out'?'':now.homeEnv)===env)applySkin(selectedSkin(readSkins(env)));};
 },[env]);
 function commit(next:SkinState) {try{saveSkins(env,next);setState(next);setPreview(false);setError('');}catch{setError('Не удалось сохранить скин на устройстве.');}}
 const importError='Нужен файл скина JSON до 16 КБ с названием, палитрой и скруглением.';
 function loadJson(text:string) {
  if(new TextEncoder().encode(text).length>16384)throw new Error();
  const skin=parseSkin(JSON.parse(text));
  setDraft({...skin,id:'custom-'+crypto.randomUUID()});setError('');
  setImportStatus(`Загружен «${skin.name}». Нажмите «Предпросмотр» или «Сохранить как новый скин».`);
 }
 async function importFile(file?:File) {if(!file)return;setImportStatus('');try{
  if(file.size>16384)throw new Error();loadJson(await file.text());
 }catch{setError(importError);}}
 function importPasted(){setImportStatus('');try{loadJson(importText);}catch{setError(importError);}}
 function saveDraft(){try{if(state.custom.length>=30)throw new Error('Сохранено 30 скинов. Удалите ненужный.');
  const skin=parseSkin({...draft,id:'custom-'+crypto.randomUUID()});commit({selected:skin.id,custom:[...state.custom,skin]});
 }catch(e){setError((e as Error).message);}}
 return <section className="skin-settings">
  <h3>Оформление</h3><p className="muted">Ваш скин для интерфейса и приложений. Сохраняется для вашей учётной записи в этом браузере; файл можно перенести на другое устройство.</p>
  <div className="skin-grid">
   <button className="skin-card" aria-pressed={state.selected==='system'} onClick={()=>commit({...state,selected:'system'})}><strong>Стандартный</strong><span>Как в системе</span></button>
   {[...SKINS,...state.custom].map(s=><button key={s.id} aria-label={s.name} className="skin-card" aria-pressed={state.selected===s.id} onClick={()=>{setDraft(s);commit({...state,selected:s.id});}}>
    <span className="skin-swatch" style={{background:s.colors.bg,color:s.colors.fg,borderColor:s.colors.line}}><span style={{background:s.colors.panel,borderRadius:s.radius}}>Aa <i style={{background:s.colors.accent}} /></span></span><strong>{s.name}</strong>
   </button>)}
  </div>
  <details><summary>Создать или загрузить скин</summary>
   <div className="skin-editor">
    <label>Название <input maxLength={60} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
    <label>Режим <select value={draft.scheme} onChange={e=>setDraft({...draft,scheme:e.target.value as 'light'|'dark'})}><option value="light">Светлый</option><option value="dark">Тёмный</option></select></label>
    <label>Скругление <input type="range" min="0" max="24" value={draft.radius} onChange={e=>setDraft({...draft,radius:Number(e.target.value)})}/>{draft.radius} px</label>
    <div className="skin-colors">{COLOR_KEYS.map((k,i)=><label key={k}>{['Фон','Панели','Дополнительный фон','Текст','Вторичный текст','Границы','Акцент','Текст на акценте','Успех','Предупреждение','Ошибка','Сообщения','Код'][i]}<input type="color" value={draft.colors[k]} onChange={e=>setDraft({...draft,colors:{...draft.colors,[k]:e.target.value}})}/></label>)}</div>
    <details className="skin-paste"><summary>Не открывается выбор файла? Вставить JSON</summary>
     <label>JSON скина<textarea aria-label="JSON скина" rows={6} maxLength={16384} value={importText} onChange={e=>setImportText(e.target.value)} spellCheck={false}/></label>
     <button className="btn" disabled={!importText.trim()} onClick={importPasted}>Загрузить из текста</button>
    </details>
    {importStatus&&<p role="status">{importStatus}</p>}
    <div className="skin-actions">
     <button className="btn" onClick={()=>{applySkin(draft);setPreview(true);}}>Предпросмотр</button>
     <button className="btn primary" onClick={saveDraft}>Сохранить как новый скин</button>
     <button className="btn" onClick={()=>{const blob=new Blob([JSON.stringify(draft,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='cordyceps-skin.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Скачать JSON</button>
     <label className="btn">Загрузить JSON<input type="file" accept=".json,application/json" onChange={e=>{void importFile(e.target.files?.[0]);e.target.value='';}}/></label>
     {state.selected.startsWith('custom-')&&<button className="btn" onClick={()=>commit({selected:'system',custom:state.custom.filter(s=>s.id!==state.selected)})}>Удалить выбранный скин</button>}
    </div>
   </div>
  </details>
  {preview&&<div className="skin-preview-bar" role="status">Предпросмотр <button className="btn" onClick={()=>{applySkin(selectedSkin(state));setPreview(false);}}>Отменить</button><button className="btn" onClick={saveDraft}>Сохранить</button></div>}
  {error&&<p role="alert" className="error-text">{error}</p>}
 </section>;
}
