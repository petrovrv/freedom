// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 3.3, 7.3): Settings as an app of the core (⚙, co/app/settings): the tiles of the control panel
// that were the second screen of the launcher - the Properties of this chat and project, System, Modules and one tile per
// module with own settings - and the desk's own "Reset desk" (the migration again; nothing is deleted anywhere).
import { openPanel } from './chatPanel';
import { SETTINGS_GROUPS } from './settingsTiles';
import { openModulesSettings } from './Modules';
import { shellSettings, type ModuleInfo } from './extBridge';
import { readTaskbarMin, TASKBAR_MIN_DEFAULT, writeTaskbarMin } from './taskbarPlan';
import { useState } from 'react';

export default function SettingsPage({ modules, here, onResetDesk }: {
  modules: ModuleInfo[]; here: { chat: boolean; project: boolean }; onResetDesk: () => void;
}) {
  const tile = (key: string, icon: string, label: string, title: string, on: () => void, off = false) => (
    <button key={key} type="button" className="launcher-app" title={title} disabled={off} onClick={on}>
      <span className="launcher-icon" aria-hidden="true">{icon}</span>
      <span className="launcher-label">{label}</span>
    </button>
  );
  const settings = shellSettings(modules);
  const [tbMin, setTbMin] = useState(readTaskbarMin);
  return (
    <div className="settings-page">
      <h2>Settings</h2>
      {SETTINGS_GROUPS.map(([group, items]) => (
        <section key={group}>
          <div className="launcher-sub first">{group}</div>
          <div className="launcher-grid">
            {items.map(([t, icon, label, hint]) => tile(`core/${t}`, icon, label, hint,
              () => (t === 'modules' ? openModulesSettings() : openPanel(t)), (t === 'chat' && !here.chat) || (t === 'project' && !here.project)))}
          </div>
        </section>
      ))}
      {settings.length > 0 && (
        <section>
          <div className="launcher-sub">Modules</div>
          <div className="launcher-grid">{settings.map((x) => tile(`set/${x.m.id}`, x.icon, x.label, `Settings of ${x.label}`, () => openModulesSettings(x.m.id)))}</div>
        </section>
      )}
      <section>
        <div className="launcher-sub">Desk</div>
        <div className="launcher-grid">
          {tile('desk/reset', '↺', 'Reset desk', 'Build the desk again from the apps and projects you have now; nothing is deleted anywhere',
            () => { if (window.confirm('Rebuild the desk from your apps and projects? Your own names, icons and order on the desk are replaced.')) onResetDesk(); })}
        </div>
        <label className="small" title="From this window width the taskbar is shown at the bottom (below 900 px there is none); the setting is of this browser">
          Taskbar from a window width of{' '}
          <select value={tbMin} onChange={(e) => { const v = Number(e.target.value); setTbMin(v); writeTaskbarMin(v); }}>
            {[...new Set([900, 1000, 1200, 1400, 1600, 1920, 2560, tbMin, TASKBAR_MIN_DEFAULT])].sort((a, b) => a - b).map((w) => <option key={w} value={w}>{w} px{w === TASKBAR_MIN_DEFAULT ? ' (default)' : ''}</option>)}
          </select>
        </label>
      </section>
    </div>
  );
}
