// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4 tail (SPEC §3.6c п. 10h): Folders, Permissions and Connectors of this computer edited in Settings → This computer.
// CO Desktop does the work: a box taken away goes straight through, a box ticked is asked in a window of CO Desktop on that
// computer ("Declined" comes back when the person says no); a new folder is chosen in its folder dialog, so no path is typed
// or sent here. The values are those of the whole computer; overrides per project and per chat are not built yet.
import { useCallback, useEffect, useState } from 'react';
import {
  RIGHTS, editErrorText, parseConnectors, parseFolders, parseGrants, toggleRight,
  type DeviceEditBridge, type EditConnector, type EditFolder, type EditGrant, type Right,
} from './deviceEdit';

type Bridge = Required<DeviceEditBridge>;

function Boxes({ rights, applies, disabled, onChange }: { rights: Right[]; applies?: Right[]; disabled?: boolean; onChange: (next: Right[]) => void }) {
  return (
    <span className="rights-boxes">
      {RIGHTS.map((r) => {
        const ok = !applies || applies.includes(r);
        return (
          <label key={r} className={ok ? '' : 'muted'} title={ok ? undefined : `${r} does not apply here`} style={{ marginRight: 8 }}>
            <input type="checkbox" checked={ok && rights.includes(r)} disabled={disabled || !ok}
              onChange={(e) => onChange(toggleRight(rights, r, e.target.checked))} /> {r}
          </label>
        );
      })}
    </span>
  );
}

export default function DeviceEditor({ d }: { d: Bridge }) {
  const [folders, setFolders] = useState<EditFolder[]>([]);
  const [grants, setGrants] = useState<EditGrant[]>([]);
  const [connectors, setConnectors] = useState<EditConnector[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [f, g, c] = await Promise.all([d.deviceList('folders'), d.deviceList('grants'), d.deviceList('connectors')]);
      setFolders(parseFolders(f)); setGrants(parseGrants(g)); setConnectors(parseConnectors(c));
    } catch (e) { setErr(editErrorText(e)); }
  }, [d]);
  useEffect(() => { void load(); }, [load]);

  // one edit at a time; the list is read again afterwards, also after a refusal, so the boxes show what is really set
  const edit = async (op: string, args: Record<string, unknown> = {}, confirmText?: string) => {
    if (busy || (confirmText && !window.confirm(confirmText))) return;
    setBusy(true); setErr('');
    try { await d.deviceEdit(op, args); } catch (e) { setErr(editErrorText(e)); }
    await load();
    setBusy(false);
  };

  const rename = (f: EditFolder) => {
    const name = window.prompt(`New name of '${f.id}' for agents (a-z, 0-9, '-', up to 12). Chats that used '${f.id}/…' must use the new name:`);
    if (name && name.trim()) void edit('folder_rename', { id: f.id, name: name.trim() });
  };

  const local = folders.filter((f) => !f.remote);
  const linked = folders.filter((f) => f.remote);
  return (
    <>
      <h6>Folders of this computer</h6>
      <p className="muted tiny">Agents see only these folders. A ticked box is a permission: the agent acts without asking. Ticking asks you on that computer; clearing does not.</p>
      {local.length === 0 && <p className="muted small">No folders connected.</p>}
      {local.map((f) => (
        <div key={f.id} className="small" style={{ margin: '6px 0' }}>
          <b title="Agent name">{f.id}</b> <span className="muted">{f.place}{f.synced ? ' · synced' : ''}</span>
          {f.system ? <span className="muted"> · CO’s own folder for large results</span> : (
            <>
              <div>
                <Boxes rights={f.rights} disabled={busy} onChange={(next) => edit('folder_rights', { id: f.id, rights: next })} />
                <label style={{ marginRight: 8 }} title="Project folder: its content is trusted">
                  <input type="checkbox" checked={f.project} disabled={busy} onChange={(e) => edit('folder_project', { id: f.id, on: e.target.checked })} /> project
                </label>
                <button type="button" className="btn tiny ghost" disabled={busy} onClick={() => rename(f)}>Rename</button>{' '}
                <button type="button" className="btn tiny ghost" disabled={busy}
                  onClick={() => edit('folder_remove', { id: f.id }, `Remove the folder '${f.id}' from this computer's list? Its files stay where they are.`)}>Remove</button>
              </div>
              {f.rules.map((r) => (
                <div key={r.path} style={{ marginLeft: 16 }} className={r.same ? 'muted' : ''}>
                  └ {r.path}{r.same ? ' (same as above)' : ''}{' '}
                  <Boxes rights={r.rights} disabled={busy} onChange={(next) => edit('folder_rights', { id: f.id, rule: r.path, rights: next })} />
                  <button type="button" className="btn tiny ghost" disabled={busy} onClick={() => edit('folder_remove', { id: f.id, rule: r.path })}>Remove</button>
                </div>
              ))}
            </>
          )}
        </div>
      ))}
      <p className="row-actions">
        <button type="button" className="btn tiny" disabled={busy} title="A folder dialog opens on that computer; the new folder starts with Read only. A subfolder of a connected folder becomes its own row."
          onClick={() => edit('folder_add')}>Add folder or subfolder…</button>
      </p>

      <h6>Connectors</h6>
      <p className="muted tiny">Everything outside this computer: mail, calendars, portals. Mail stays a draft; nothing is sent on your behalf. Grey boxes do not apply.</p>
      {connectors.filter((c) => !c.planned).map((c) => (
        <div key={c.id} className="small" style={{ margin: '6px 0' }}>
          <b>{c.name}</b> <span className="muted">{c.note}{c.note ? ' · ' : ''}{c.status}</span>
          <div>
            <Boxes rights={c.rights} applies={c.supported} disabled={busy} onChange={(next) => edit('connector_rights', { id: c.id, rights: next })} />
          </div>
          {c.folders.map((id) => {
            const f = linked.find((x) => x.id === id);
            return f ? (
              <div key={id} style={{ marginLeft: 16 }}>└ {f.place} <span className="muted">({f.id})</span>{' '}
                <Boxes rights={f.rights} disabled={busy} onChange={(next) => edit('folder_rights', { id: f.id, rights: next })} />
                <button type="button" className="btn tiny ghost" disabled={busy} onClick={() => edit('folder_remove', { id: f.id }, `Remove the linked folder '${f.id}'?`)}>Remove</button>
              </div>
            ) : null;
          })}
        </div>
      ))}
      {connectors.some((c) => c.planned) && <p className="muted tiny">Planned: {connectors.filter((c) => c.planned).map((c) => c.name).join(', ')}.</p>}
      <p className="row-actions">
        <button type="button" className="btn tiny" disabled={busy} onClick={() => edit('connectors_check')}>Check all</button>
      </p>

      <h6>Permissions</h6>
      <p className="muted tiny">Permissions given to agents on this computer (“always allow”). Revoking asks nothing.</p>
      {grants.length === 0 && <p className="muted small">None.</p>}
      {grants.map((g) => (
        <div key={g.id} className="small" style={{ margin: '4px 0' }}>
          <b>{g.cls}</b> {g.kind} · {g.duration}{g.value ? <> · <span className="muted">{g.value}</span></> : null}{' '}
          <button type="button" className="btn tiny ghost" disabled={busy} onClick={() => edit('grant_revoke', { id: g.id })}>Revoke</button>
        </div>
      ))}
      {err && <p className="bad small">{err}</p>}
      <p className="muted tiny">These are the values of the whole computer; overrides per project and per chat are not built yet.</p>
    </>
  );
}
