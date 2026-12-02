// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.6 (SPEC §3.6c п. 11): Settings → System and Settings → Modules are folders of icons, like the desk: an icon opens
// its page on the whole centre (← goes back to the folder), its menu (right click, long press, ⋮, Shift+F10) is the one
// of the desk plus, for a module, Turn on / Turn off and Remove (owner). Until 0.160.0 both were one long list in the
// right panel.
import { useState } from 'react';
import { deskAddr } from './desk';
import { menuItems, Tile, useIconMenu, type MenuItem, type NavCtx } from './deskUi';
import { moduleImg, type ModuleInfo } from './extBridge';
import { moduleIcon, ModuleView, removeModule, setModuleOn } from './Modules';
import { SystemSectionView, type SystemProps } from './Properties';
import { SYSTEM_SECTIONS, systemSection } from './systemSections';

export function SystemFolder({ ctx, hasHost }: { ctx: NavCtx; hasHost: boolean }) {
  const menu = useIconMenu();
  const list = SYSTEM_SECTIONS.filter((s) => hasHost || !s.host);
  return (
    <div className="settings-page settings-folder">
      <h2>🖥 System</h2>
      <div className="tile-grid">
        {list.map((s) => {
          const addr = deskAddr.setting(ctx.env, `system.${s.id}`);
          return <Tile key={s.id} icon={s.icon} label={s.label} title={s.hint} menu={menu} items={() => menuItems(ctx, addr)} onOpen={() => ctx.open(addr)} />;
        })}
      </div>
      {!hasHost && <p className="small muted">The home agent has not announced itself yet: host, models, limits and jobs appear when it has.</p>}
      {menu.node}
    </div>
  );
}

export function SystemPage({ id, ...props }: SystemProps & { id: string }) {
  const s = systemSection(id);
  return (
    <div className="settings-page settings-section">
      <h2>{s ? `${s.icon} ${s.label}` : 'System'}</h2>
      {s && <p className="small muted">{s.hint}</p>}
      <SystemSectionView id={id} {...props} />
    </div>
  );
}

export function ModulesFolder({ ctx, modules, owner }: { ctx: NavCtx; modules: ModuleInfo[]; owner: boolean }) {
  const menu = useIconMenu();
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const needle = q.trim().toLowerCase();
  const shown = modules
    .filter((m) => !needle || `${m.title} ${m.id} ${m.description}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.title.localeCompare(b.title));
  const items = (m: ModuleInfo): MenuItem[] => {
    const addr = deskAddr.setting(ctx.env, `module.${m.id}`);
    const out = menuItems(ctx, addr);
    if (owner) {
      const run = (f: () => Promise<unknown>) => { setErr(''); void f().catch((e) => setErr(e instanceof Error ? e.message : String(e))); };
      out.splice(1, 0, { label: m.enabled ? 'Turn off' : 'Turn on', onPick: () => run(() => setModuleOn(m, !m.enabled)) });
      out.push({ label: 'Remove module…', danger: true, onPick: () => run(() => removeModule(m)) });
    }
    return out;
  };
  return (
    <div className="settings-page settings-folder">
      <h2>🧩 Modules</h2>
      <input className="settings-search" type="search" placeholder="Find a module" aria-label="Find a module" value={q} onChange={(e) => setQ(e.target.value)} />
      {!modules.length && <p className="small muted">No modules installed. The owner installs them on the home PC: <code>python install/freedom_modules.py install &lt;folder&gt;</code>.</p>}
      <div className="tile-grid">
        {shown.map((m) => (
          <Tile key={m.id} icon={moduleIcon(m)} img={moduleImg(m)} label={m.title} look={m.enabled ? 'live' : 'neutral'} tag={m.enabled ? undefined : 'off'}
            title={`${m.title} ${m.version}${m.enabled ? '' : ' (off)'}: ${m.description}`} menu={menu} items={() => items(m)}
            onOpen={() => ctx.open(deskAddr.setting(ctx.env, `module.${m.id}`))} />
        ))}
      </div>
      {owner && <p className="small muted">Install and update: <code>install/freedom_modules.py</code> on the home PC. Remove keeps the data of a module.</p>}
      {err && <div className="small" style={{ color: 'var(--bad)' }}>{err}</div>}
      {menu.node}
    </div>
  );
}

export function ModulePage({ m, me, owner, onOpenApp, onRemoved }: {
  m: ModuleInfo | undefined; me?: string; owner: boolean; onOpenApp: (m: ModuleInfo) => void; onRemoved: () => void;
}) {
  return (
    <div className="settings-page settings-section">
      <ModuleView m={m} me={me} owner={owner} onOpenApp={onOpenApp} onRemoved={onRemoved} />
    </div>
  );
}
