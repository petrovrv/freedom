// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { SkinGlyph } from './SkinGlyph';
import type { CfgValue } from './deskPages';

type Todo = { id: string; date: string; text: string; done: boolean };
function tomorrow() {
  const d = new Date(); d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
/** crypto.randomUUID needs a secure context and Safari 15.4+; a random id of getRandomValues is enough for a row. */
function newId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}
function read(value: unknown): Todo[] {
  try {
    const rows = JSON.parse(typeof value === 'string' ? value : '[]');
    return Array.isArray(rows) ? rows.filter((x): x is Todo => x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.date === 'string' && typeof x.done === 'boolean') : [];
  } catch { return []; }
}
export function TodosWidget({cfg,onCfg}: {cfg?: Record<string,CfgValue>; onCfg:(c:Record<string,CfgValue>)=>void}) {
  const [next,setNext] = useState(tomorrow);
  const [earlier,setEarlier] = useState(false);
  const [text,setText] = useState('');
  const [error,setError] = useState('');
  useEffect(()=>{const t=setInterval(()=>setNext(tomorrow()),10000);return ()=>clearInterval(t);},[]);
  const rows=read(cfg?.items);
  const shown=rows.filter(x=>earlier ? x.date!==next : x.date===next);
  const save=(items:Todo[])=>{
    const json=JSON.stringify(items);
    if(Array.from(json).length>2000){setError('This checklist is full. Remove finished tasks to make space.');return false;}
    onCfg({...cfg,items:json});setError('');return true;
  };
  return <section className="dw dw-todos home-postit" aria-label="Tomorrow’s todos">
    <h2><SkinGlyph icon="✓"/> Tomorrow’s todos</h2>
    <div className="dw-head"><time dateTime={next}>{next}</time><button type="button" className="link small" aria-pressed={earlier} onClick={()=>setEarlier(!earlier)}>{earlier?'Back to tomorrow':'Other days'}</button></div>
    <div className="dw-scroll">
      {!shown.length&&<p className="dw-state">{earlier?'No tasks from other days.':'Nothing planned for tomorrow yet.'}</p>}
      {shown.map(x=><div className="todo-row" key={x.id}>
        <label><input type="checkbox" checked={x.done} onChange={()=>save(rows.map(r=>r.id===x.id?{...r,done:!r.done}:r))}/><span style={{textDecoration:x.done?'line-through':undefined}}>{x.text}{earlier&&<small> · {x.date}</small>}</span></label>
        <button type="button" className="link" aria-label={`Remove ${x.text}`} onClick={()=>save(rows.filter(r=>r.id!==x.id))}>×</button>
      </div>)}
    </div>
    {!earlier&&<form className="todo-add" onSubmit={e=>{e.preventDefault();if(text.trim()&&save([...rows,{id:newId(),date:next,text:text.trim(),done:false}]))setText('');}}>
      <input aria-label="New task for tomorrow" placeholder="Add a task…" maxLength={200} value={text} onChange={e=>setText(e.target.value)}/><button type="submit" className="link" disabled={!text.trim()}>Add</button>
    </form>}
    {error&&<p role="alert" className="error-text small">{error}</p>}
  </section>;
}
