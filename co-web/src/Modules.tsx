// SPDX-License-Identifier: AGPL-3.0-or-later
// Freedom F10 (SPEC §3.6): the owner switches installed modules on and off (data stays) and sets the default of the
// person's switch for members who have not chosen yet; everybody sets the own switch of a module that keeps data about
// people (auto = show me without asking, ask, off). Installing and updating are done by install/freedom_modules.py on
// the home PC (signature check, upload, migration).
// F17a.6 (SPEC §3.6c п. 11): Settings → Modules is a folder of icons (SettingsFolders.tsx); this is the window of one
// module (route /e/<env>/settings/modules/<id>). The owner removes a module here or from its icon (user op
// module_remove: its data is kept; erasing stays with freedom_modules.py --data erase on the home PC).
import { useEffect, useState } from 'react';
import { dbAppNotifySet, dbModulePerson, dbModuleRemove, dbModuleSet } from './dbapi';
import { moduleImg, shellApps, type ModuleInfo } from './extBridge';
import { Glyph } from './deskUi';
import { deviceModules, ModulePages, MODULES_CHANGED } from './ModuleSlot';
import { ENVIRONMENTS } from './config';
import LinksSection from './LinksSection';
import { deskAddr } from './desk';
import { openSettings } from './systemSections';

/** Settings → Modules, or the window of one module; CO Desktop calls it from its Connectors tab (window.coOpenModules). */
export function openModulesSettings(id?: string) {
  openSettings(id ? `modules/${id}` : 'modules');
}
(window as unknown as { coOpenModules?: (id?: string) => void }).coOpenModules = (id?: string) => openModulesSettings(typeof id === 'string' ? id : undefined);

/** The icon of a module in Settings → Modules: the server's (also while it is off), else its app's, else its first letter. */
export function moduleIcon(m: ModuleInfo): string {
  return m.icon || m.ui.find((u) => u.slot === 'ui.page' && u.app === true && u.icon)?.icon || m.ui.find((u) => u.icon)?.icon
    || Array.from(m.title || m.id)[0]?.toUpperCase() || '▫';
}

export const modulesChanged = () => window.dispatchEvent(new Event(MODULES_CHANGED));

/** Switch a module on or off (owner). */
export async function setModuleOn(m: ModuleInfo, on: boolean): Promise<void> {
  await dbModuleSet(m.id, on);
  modulesChanged();
}

/** Remove a module after the person confirmed (owner); false when it was not removed. Data stays on the server. */
export async function removeModule(m: ModuleInfo): Promise<boolean> {
  const need = (l: string[]) => `${m.title} cannot be removed: ${l.join(', ')} ${l.length === 1 ? 'needs' : 'need'} it. Remove ${l.length === 1 ? 'that module' : 'those modules'} first.`;
  if (m.requiredBy?.length) {
    window.alert(need(m.requiredBy));
    return false;
  }
  if (!window.confirm(`Remove the module ${m.title}?\n\nIts pages, tray icon and tools go away on all devices. Its data is kept: installing it again brings it back. To erase the data use freedom_modules.py remove --data erase on the home PC.`)) return false;
  const r = await dbModuleRemove(m.id);
  if (!r.ok) {
    window.alert(r.error === 'required_by' ? need(r.requiredBy || []) : `Not removed: ${r.error || 'error'}`);
    return false;
  }
  modulesChanged();
  return true;
}

type DeviceState = { id: string; on: boolean; active: boolean; tools: string[]; problem: string; warning: string };

const MODES: { id: 'auto' | 'ask' | 'off'; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatic', hint: 'the module works with the defaults, without asking' },
  { id: 'ask', label: 'Ask me', hint: 'nothing about you is shown until you answer' },
  { id: 'off', label: 'Off', hint: 'the module shows nothing about you' },
];

function envName(env: string): string {
  return ENVIRONMENTS.find((e) => e.id === env)?.displayName ?? env;
}

export function ModuleView({ m, me, owner, onOpenApp, onRemoved }: {
  m: ModuleInfo | undefined; me?: string; owner: boolean;
  onOpenApp?: (m: ModuleInfo) => void; onRemoved?: () => void;
}) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // ext/1 device.tools: the per-device switch, only inside CO Desktop / CO Resident
  const dev = deviceModules();
  const [devState, setDevState] = useState<DeviceState[]>([]);
  const loadDev = async () => {
    if (!dev?.moduleDevice) return;
    try { setDevState(await dev.moduleDevice()); } catch { /* an older app: no switch shown */ }
  };
  useEffect(() => { void loadDev(); }, [m?.id, m?.enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      modulesChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!m) return <p className="small muted">This module is not installed (or not for you).</p>;
  const mine = m.personal ? m.personal.mode : null;
  const app = m.enabled ? shellApps([m])[0] : undefined;
  return (
    <div className="module-view">
      <div className="module-view-head">
        <span className={`module-view-icon${m.enabled ? '' : ' off'}`} aria-hidden="true"><Glyph icon={moduleIcon(m)} img={moduleImg(m)} /></span>
        <div>
          <h3>{m.title}</h3>
          <div className="small muted">{m.version}{m.standard ? ' · standard' : ''}{m.publisher ? ` · ${m.publisher}` : ''}{m.envs?.length ? ` · ${m.envs.join(', ')}` : ''}{m.enabled ? '' : ' · off'}</div>
        </div>
      </div>
      <div className="module-view-actions">
        {app && onOpenApp && <button className="btn small primary" type="button" onClick={() => onOpenApp(m)}>{app.icon} Open {app.label}</button>}
        {owner && (
          <button className={`btn small ${m.enabled ? '' : 'primary'}`} type="button" disabled={busy}
            onClick={() => void act(() => setModuleOn(m, !m.enabled))}>{m.enabled ? 'Turn off' : 'Turn on'}</button>
        )}
        {owner && (
          <button className="btn small danger" type="button" disabled={busy}
            title={m.requiredBy?.length ? `Needed by ${m.requiredBy.join(', ')}` : 'Remove the module; its data is kept'}
            onClick={() => {
              setBusy(true);
              void removeModule(m).then((ok) => { if (ok) onRemoved?.(); })
                .catch((e) => setErr(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
            }}>Remove…</button>
        )}
      </div>
      <p>{m.description}</p>
      {!m.enabled && <div className="small muted">Off — its data is kept.</div>}
      {owner && m.permissions.length > 0 && <div className="small muted">Permissions: {m.permissions.join(', ')}</div>}
      {owner && !!m.requiredBy?.length && <div className="small muted">Needed by: {m.requiredBy.join(', ')}</div>}
      {m.enabled && m.device && dev?.moduleDeviceSet && (() => {
        const ds = devState.find((x) => x.id === m.id);
        if (!ds) return null;
        return (
          <div className="small">
            <label title={m.device.tools.map((t) => `${t.name} [${t.class}]`).join(', ')}>
              <input type="checkbox" checked={ds.on} disabled={busy} onChange={(e) => {
                const on = e.target.checked;
                if (on && ds.warning && !window.confirm(`${m.title}: ${ds.warning}`)) return;
                void act(async () => { await dev.moduleDeviceSet!(m.id, on); await loadDev(); });
              }} /> On this computer
            </label>
            {ds.on && ds.tools.length > 0 && <span className="muted"> · tools: {ds.tools.join(', ')}</span>}
            {ds.problem && <div style={{ color: 'var(--warn)' }}>{ds.problem}</div>}
          </div>
        );
      })()}
      {m.enabled && m.notify && (
        <div className="small">
          <label title="Pushes of this app to your devices (at most 10 an hour). Off: the app keeps working, it just does not notify you.">
            <input type="checkbox" checked={m.notify.on} disabled={busy}
              onChange={(e) => { const on = e.target.checked; void act(() => dbAppNotifySet(m.id, on)); }} /> Notifications
          </label>
        </div>
      )}
      {m.personal && mine && (
        <div className="small">
          About you:{' '}
          {MODES.map((x) => (
            <label key={x.id} title={x.hint} style={{ marginRight: 10 }}>
              <input type="radio" name={`mod-${m.id}`} checked={mine === x.id} disabled={busy}
                onChange={() => void act(() => dbModulePerson(m.id, x.id))} /> {x.label}
            </label>
          ))}
        </div>
      )}
      {owner && m.personal && m.people && m.people.length > 0 && (
        <div className="module-people small">
          {m.people.filter((p) => p.env !== me).map((p) => (
            <span key={p.env} style={{ display: 'contents' }}>
              <span>{envName(p.env)}</span>
              {p.own
                ? <span className="muted">{MODES.find((x) => x.id === p.mode)?.label} (own choice)</span>
                : (
                  <select value={p.mode} disabled={busy} aria-label={`default for ${envName(p.env)}`}
                    onChange={(e) => void act(() => dbModulePerson(m.id, e.target.value as 'auto' | 'ask' | 'off', p.env))}>
                    {MODES.map((x) => <option key={x.id} value={x.id}>{x.label} (default)</option>)}
                  </select>
                )}
            </span>
          ))}
        </div>
      )}
      {/* F17a.3 (SPEC §3.6c п. 5.3): the projects this app is for - confirm what the module proposed, add or remove */}
      {m.enabled && me && m.ui.filter((u) => u.slot === 'ui.page' && u.app === true).map((u) => (
        <LinksSection key={u.id} addr={deskAddr.app(me, m.id, u.id)} kind="app" env={me} />
      ))}
      {m.enabled && m.ui.some((u) => u.slot === 'ui.settings') && (
        <>
          <h5>Settings of {m.title}</h5>
          <div className="module-settings"><ModulePages slot="ui.settings" m={m} me={me} owner={owner} /></div>
        </>
      )}
      {owner && m.personal && <p className="small muted">A default you set here applies until the person chooses; their own choice is final.</p>}
      {err && <div className="small" style={{ color: 'var(--bad)' }}>{err}</div>}
    </div>
  );
}
