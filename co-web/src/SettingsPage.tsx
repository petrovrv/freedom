// SPDX-License-Identifier: AGPL-3.0-or-later
import { InterfaceIcon } from './InterfaceIcon';
// F17a.1 (SPEC §3.6c п. 3.3, 7.3): Settings as an app of the core (⚙, co/app/settings): the tiles of the control panel
// that were the second screen of the launcher - the Properties of this chat and project, System, Modules and one tile per
// module with own settings - and the desk's own "Reset desk" (the migration again; nothing is deleted anywhere).
// F17a.6 (§3.6c п. 11): System and Modules are folders of icons (SettingsFolders.tsx); the tiles of single modules are
// their icons in Modules now.
import { openPanel } from './chatPanel';
import { SETTINGS_GROUPS } from './settingsTiles';
import { deskAddr } from './desk';
import { readTaskbarMin, TASKBAR_MIN_DEFAULT, writeTaskbarMin } from './taskbarPlan';
import { useState } from 'react';
import { useTravel } from './hooks';
import { setTravel } from './travelMode';
import SkinSettings from './SkinSettings';

export default function SettingsPage({ env, open, here, onResetDesk }: {
  env: string; open: (addr: string) => void; here: { chat: boolean; project: boolean }; onResetDesk: () => void;
}) {
  const tile = (key: string, icon: string, label: string, title: string, on: () => void, off = false) => (
    <button key={key} type="button" className="launcher-app" title={title} disabled={off} onClick={on}>
      <span className="launcher-icon" aria-hidden="true"><InterfaceIcon icon={icon} /></span>
      <span className="launcher-label">{label}</span>
    </button>
  );
  const [tbMin, setTbMin] = useState(readTaskbarMin);
  const travel = useTravel();
  return (
    <div className="settings-page">
      <h2>Settings</h2>
      <SkinSettings />
      <section>
        <div className="launcher-sub first">On the road</div>
        <label className="small check" title="Stored on this device only">
          <input type="checkbox" checked={travel} onChange={(e) => setTravel(e.target.checked)} />{' '}
          🚗 On the road: Sonnet and low effort for new messages, light context, no desk, background requests 3 times less often
        </label>
      </section>
      {SETTINGS_GROUPS.map(([group, items]) => (
        <section key={group}>
          <div className="launcher-sub first">{group}</div>
          <div className="launcher-grid">
            {items.map(([t, icon, label, hint]) => tile(`core/${t}`, icon, label, hint,
              () => (t === 'chat' || t === 'project' ? openPanel(t) : open(deskAddr.setting(env, t))), (t === 'chat' && !here.chat) || (t === 'project' && !here.project)))}
          </div>
        </section>
      ))}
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
