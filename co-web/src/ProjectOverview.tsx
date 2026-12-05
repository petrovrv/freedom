// SPDX-License-Identifier: AGPL-3.0-or-later
import HomePostIts from './HomePostIts';
import { SkinGlyph } from './SkinGlyph';
import { useEffect, useState } from 'react';
import type { Project } from './types';
import { dbSearchChats, type DbChatHit } from './dbapi';

/** Personal presentation metadata only; never changes project permissions or technical kind. */
export default function ProjectOverview({ env, projects, open, openChat }: {
  env: string; projects: Project[] | null; open: (id: string) => void; openChat?: (projectId: string, chatId: string) => void;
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
  const [hits, setHits] = useState<DbChatHit[]>([]);
  const [searchState, setSearchState] = useState('');
  useEffect(() => {
    let active = true;
    setHits([]);
    if (!query.trim() || !openChat) { setSearchState(''); return; }
    setSearchState('Searching chats…');
    const timer = setTimeout(() => {
      dbSearchChats(env, query.trim().split(/\s+/).slice(0,12), 100, query.trim()).then(rows => {
        if (!active) return;
        setHits(rows || []);
        setSearchState(rows === null ? 'Chat search unavailable. Try again.' : rows.length ? '' : 'No matching chats.');
      }).catch(() => { if (active) setSearchState('Chat search unavailable. Try again.'); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [query, env, !!openChat]);
  useEffect(() => {
    setTypes(read()); setQuery(''); setFilter(''); setError('');
    const refresh = (e: StorageEvent) => { if (e.key === key || e.key === null) setTypes(read()); };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);
  const visible = (projects || []).filter(p => !p.archived && !p.family && !p.inbox);
  const savedType = (id: string) => Object.hasOwn(types, id) ? types[id] : '';
  const typeOf = (p: Project) => {
    if (Object.hasOwn(types, p.projectId)) return savedType(p.projectId).trim() || 'Other';
    const text = p.title.toLowerCase();
    if (/\b(mac|macbook|software|computer)\b/.test(text)) return 'This Mac';
    if (/\b(university|universiteit|course|exam|lecture|study|studies|bachelor|master|thesis)\b/.test(text)) return 'University';
    return document.documentElement.dataset.skinStyle === 'grunge' ? 'Personal' : 'Other';
  };
  const categories = [...new Set(visible.map(typeOf))].sort((a, b) => a.localeCompare(b));
  const matches = visible.filter(p => p.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) && (!filter || typeOf(p) === filter));
  const change = (id: string, value: string) => {
    const next = { ...types, [id]: value.trim().slice(0, 40) };
    try { localStorage.setItem(key, JSON.stringify(next)); setTypes(next); setFilter(''); setError(''); }
    catch { setError('Could not save project types on this device.'); }
  };
  return <section className="amber-only project-overview" aria-label="Projects by type">
    <div className="overview-heading"><h1>Home</h1><button className="btn" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Organise categories'}</button></div>
    {document.documentElement.dataset.skinStyle === 'grunge' && <HomePostIts key={env} env={env} projects={projects} openChat={openChat} />}
    <div className="overview-filters">
      <label>Category <select aria-label="Project type filter" value={filter} onChange={e => setFilter(e.target.value)}><option value="">All</option>{categories.map(t => <option key={t}>{t}</option>)}</select></label>
      <input type="search" aria-label="Search projects and chats" placeholder="Search all projects and chats" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {query.trim() && openChat && <section className="home-search-results" aria-label="Chats across all projects">
      <h2>Chats <small>across all projects</small></h2>
      <p role="status">{searchState || `${hits.length}${hits.length === 100 ? '+' : ''} results`}</p>
      <ul>{hits.map(hit => <li key={hit.projectId + '/' + hit.chatId}><button onClick={() => openChat(hit.projectId, hit.chatId)}>
        <SkinGlyph icon="💬" /> {hit.title || 'Untitled chat'}
        <small>{projects?.find(p => p.projectId === hit.projectId)?.title || hit.projectId}{hit.matches[0] ? ' · ' + hit.matches[0].slice(0,180) : ''}</small>
      </button></li>)}</ul>
    </section>}
    <datalist id="home-categories"><option value="University"/><option value="This Mac"/><option value="Personal"/><option value="Other"/></datalist>
    {editing && <p className="muted small">Categories are suggested from project names. Change any below; your choices are saved in this browser.</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {projects === null ? <p role="status">Loading projects…</p> : !matches.length ? <p className="muted">{visible.length ? 'No matching projects.' : 'No projects yet.'}</p> : null}
    <div className="overview-categories">{categories.map(type => {
      const rows = matches.filter(p => typeOf(p) === type).sort((a, b) => a.title.localeCompare(b.title));
      return rows.length ? <section className="overview-group" key={type} aria-label={`${type} projects`}>
        <h2>{type}<span className="muted">{rows.length}</span></h2>
        <div className="overview-list">{rows.map(p => <div className="overview-row" key={p.projectId}>
          <button className="overview-open" onClick={() => open(p.projectId)}><span aria-hidden="true"><SkinGlyph icon={"\u25b1"} /></span><span>{p.title}</span><span aria-hidden="true"><SkinGlyph icon="↗" /></span></button>
          {editing && <input key={type} aria-label={`Type for ${p.title}`} placeholder="Category" list="home-categories" maxLength={40} defaultValue={typeOf(p)} onBlur={e => change(p.projectId, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
        </div>)}</div>
      </section> : null;
    })}</div>
  </section>;
}
