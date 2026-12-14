// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.3 (SPEC §3.6c п. 5.3): the "Links" section of the Properties of a project, a chat and an app - the screen of links.
// Every link the reader sees, by the name its type has in the manifest of the module (objTypes.linkLabel), the other end as
// its card chip (level of the reader); a link proposed by a module or by the secretary is a question "Link …? Yes / No";
// the apps of a project can be added or removed here (and the projects of an app from the app's side). A link gives no
// access (§3.4a п. 9a): the chip shows what the server says for this reader.
import { useCallback, useEffect, useState } from 'react';
import { coAddr } from './objAddr';
import { dbLinkChange, dbLinkPut, dbLinksOf, dbProjects, type ObjLinkRow } from './dbapi';
import { shellApps } from './extBridge';
import { canAnswer, canRemove, isAppFor, notLinked, proposalText, proposedLinks, removeOp } from './appLinks';
import { ObjChip } from './ObjChips';
import { typesCache } from './objOpen';
import { linkLabel, uiLang, type ObjTypes } from './objTypes';
import { useModuleList } from './ModuleSlot';
import { deskAddr } from './desk';

export const LINKS_CHANGED = 'co-links-changed';
export const notifyLinksChanged = (): void => { window.dispatchEvent(new Event(LINKS_CHANGED)); };

/** The links of an address as this reader sees them (null while loading or when the server was not reached); reloads when any of them changes. */
export function useObjLinks(addr: string | null, showHidden = false): ObjLinkRow[] | null {
  const [rows, setRows] = useState<ObjLinkRow[] | null>(null);
  useEffect(() => {
    if (!addr) { setRows(null); return; }
    let gone = false;
    setRows(null);
    const load = () => void dbLinksOf(addr, showHidden).then((r) => { if (!gone && r) setRows(r); });
    load();
    window.addEventListener(LINKS_CHANGED, load);
    return () => { gone = true; window.removeEventListener(LINKS_CHANGED, load); };
  }, [addr, showHidden]);
  return rows;
}

function useTypes(): ObjTypes | null {
  const [t, setT] = useState<ObjTypes | null>(() => typesCache.peek() ?? null);
  useEffect(() => {
    let gone = false;
    void typesCache.get().then((x) => { if (!gone) setT(x); });
    return () => { gone = true; };
  }, []);
  return t;
}

export default function LinksSection({ addr, kind, env }: { addr: string; kind: 'project' | 'chat' | 'app'; env: string }) {
  const [showHidden, setShowHidden] = useState(false);
  const rows = useObjLinks(addr, showHidden);
  const types = useTypes();
  const modules = useModuleList();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');
  const [projects, setProjects] = useState<{ addr: string; label: string }[]>([]);
  useEffect(() => {
    if (kind !== 'app') return;
    let gone = false;
    void dbProjects(env).then((r) => {
      if (!gone) setProjects((r || []).flatMap((p) => { const a = typeof p?.projectId === 'string' && !p.archived ? coAddr.project(env, p.projectId) : undefined; return a ? [{ addr: a, label: String(p.title || p.projectId) }] : []; }));
    });
    return () => { gone = true; };
  }, [kind, env]);
  const run = useCallback(async (f: () => Promise<boolean>, fail: string) => {
    setBusy(true);
    setErr('');
    const ok = await f().catch(() => false);
    setBusy(false);
    if (!ok) setErr(fail);
    notifyLinksChanged();
  }, []);
  if (rows === null) return <div className="small muted">Links: loading…</div>;
  const lang = uiLang();
  const proposed = proposedLinks(rows);
  const current = rows.filter((r) => r.state === 'confirmed');
  const candidates = kind === 'app'
    ? projects
    : shellApps(modules).map((a) => ({ addr: deskAddr.app(env, a.m.id, a.ui.id), label: a.label }));
  const free = notLinked(candidates, rows);
  const add = () => {
    if (!pick) return;
    const [from, to] = kind === 'app' ? [addr, pick] : [pick, addr];
    void run(() => dbLinkPut(from, to, 'co.app-for'), 'Could not link them.').then(() => setPick(''));
  };
  return (
    <section className="links-section" aria-label="Links">
      <h4>{kind === 'project' ? 'Links · apps of the project' : kind === 'app' ? 'Links · projects of the app' : 'Links'}</h4>
      <label className="small"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show hidden links</label>
      {proposed.map((r) => (
        <div key={r.id} className="link-ask" role="group" aria-label="Proposed link">
          <ObjChip addr={r.other.addr} from={addr} />{' '}
          <span className="small">{proposalText(r, kind === 'app' ? 'app' : 'target')}</span>{' '}
          <span className="small muted">({linkLabel(r.type, r.dir, types, lang)}, proposed by {r.by.startsWith('module:') ? `the module ${r.by.slice(7)}` : r.by === 'secretary' ? 'the secretary' : r.by})</span>{' '}
          {canAnswer(r) ? (
            <>
              <button type="button" className="btn tiny primary" disabled={busy} onClick={() => void run(() => dbLinkChange('confirm', r.id, r.rev), 'Could not confirm it.')}>Yes</button>{' '}
              <button type="button" className="btn tiny" disabled={busy} onClick={() => void run(() => dbLinkChange('reject', r.id, r.rev), 'Could not refuse it.')}>No</button>
            </>
          ) : <span className="small muted">(only the one who keeps it answers)</span>}
        </div>
      ))}
      {current.length === 0 && proposed.length === 0 && <div className="small muted">No links.</div>}
      {current.length > 0 && (
        <ul className="links-list">
          {current.map((r) => (
            <li key={r.id}>
              <span className="muted small">{linkLabel(r.type, r.dir, types, lang)}</span>{' '}
              <ObjChip addr={r.other.addr} from={addr} />
              {isAppFor(r.type) && canRemove(r) && (
                <>{' '}<button type="button" className="link small" disabled={busy} title="Remove the link (nothing else changes)"
                  onClick={() => void run(() => dbLinkChange(removeOp(r), r.id, r.rev), 'Could not remove it.')}>Remove</button></>
              )}
            </li>
          ))}
        </ul>
      )}
      {kind !== 'chat' || free.length > 0 ? (
        <div className="links-add small">
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label={kind === 'app' ? 'Project to link' : 'App to link'} disabled={busy || free.length === 0}>
            <option value="">{free.length === 0 ? 'Nothing more to link' : kind === 'app' ? 'Link a project…' : 'Link an app…'}</option>
            {free.map((c) => <option key={c.addr} value={c.addr}>{c.label}</option>)}
          </select>{' '}
          <button type="button" className="btn tiny" disabled={busy || !pick} onClick={add}>Link</button>
        </div>
      ) : null}
      {err && <div className="error-text small" role="alert">{err}</div>}
    </section>
  );
}
