// SPDX-License-Identifier: AGPL-3.0-or-later
import { SkinGlyph } from './SkinGlyph';
import { useEffect, useState } from 'react';
import type { Project } from './types';

/** Personal presentation metadata only; never changes project permissions or technical kind. */
export default function ProjectOverview({ env, projects, open }: {
  env: string; projects: Project[] | null; open: (id: string) => void;
}) {
  const key = 'co.projectTypes.v1.' + encodeURIComponent(env);
  const read = (): Record<string, string> => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string' && v.length <= 40));
    } catch { return {}; }
  };
  const [types, setTypes] = useState(read);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setTypes(read()); setQuery(''); setFilter(''); setError('');
    const refresh = (e: StorageEvent) => { if (e.key === key || e.key === null) setTypes(read()); };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);
  const visible = (projects || []).filter(p => !p.archived && !p.family && !p.inbox);
  const savedType = (id: string) => Object.hasOwn(types, id) ? types[id] : '';
  const typeOf = (p: Project) => savedType(p.projectId).trim() || 'Unsorted';
  const categories = [...new Set(visible.map(typeOf))].sort((a, b) => a.localeCompare(b));
  const matches = visible.filter(p => p.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) && (!filter || typeOf(p) === filter));
  const change = (id: string, value: string) => {
    const next = { ...types, [id]: value.trim().slice(0, 40) };
    try { localStorage.setItem(key, JSON.stringify(next)); setTypes(next); setFilter(''); setError(''); }
    catch { setError('Could not save project types on this device.'); }
  };
  return <section className="amber-only project-overview" aria-label="Projects by type">
    <div className="overview-heading"><h1>Home</h1><button className="btn" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Organise types'}</button></div>
    <div className="overview-filters">
      <label>Type <select aria-label="Project type filter" value={filter} onChange={e => setFilter(e.target.value)}><option value="">All</option>{categories.map(t => <option key={t}>{t}</option>)}</select></label>
      <input type="search" aria-label="Search projects" placeholder="Search projects" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {editing && <p className="muted small">Types are saved for your account in this browser.</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {projects === null ? <p role="status">Loading projects…</p> : !matches.length ? <p className="muted">{visible.length ? 'No matching projects.' : 'No projects yet.'}</p> : null}
    {categories.map(type => {
      const rows = matches.filter(p => typeOf(p) === type).sort((a, b) => a.title.localeCompare(b.title));
      return rows.length ? <section className="overview-group" key={type} aria-label={`${type} projects`}>
        <h2>{type}<span className="muted">{rows.length}</span></h2>
        <div className="overview-list">{rows.map(p => <div className="overview-row" key={p.projectId}>
          <button className="overview-open" onClick={() => open(p.projectId)}><span aria-hidden="true"><SkinGlyph icon={"\u25b1"} /></span><span>{p.title}</span><span aria-hidden="true">↗</span></button>
          {editing && <input key={type} aria-label={`Type for ${p.title}`} placeholder="Type" maxLength={40} defaultValue={savedType(p.projectId)} onBlur={e => change(p.projectId, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
        </div>)}</div>
      </section> : null;
    })}
  </section>;
}
