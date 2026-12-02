// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.2, 3.3): what the shell itself knows about an address while the card of the server is not there
// yet (or is not asked for: the lists of "All"): the label and icon of an app, a Settings tile, a service folder, a
// project, a chat. The card of the server decides what is shown on the desk; this is only the first paint and the lists.
import { deskAddr, type Target } from './desk.ts';
import { moduleImg, shellApps, shellSettings, type ModuleInfo } from './extBridge.ts';
import { systemSection } from './systemSections.ts';

export const CORE_APPS: Record<string, { icon: string; label: string }> = {
  explorer: { icon: '🗂', label: 'Explorer' },
  family: { icon: '👪', label: 'Family' },
  settings: { icon: '⚙️', label: 'Settings' },
};
export const CORE_SETTINGS: Record<string, { icon: string; label: string }> = {
  system: { icon: '🖥', label: 'System' },
  modules: { icon: '🧩', label: 'Modules' },
};
export const CORE_FOLDERS: Record<string, { icon: string; label: string }> = {
  waiting: { icon: '⏳', label: 'Waiting for you' },
  recent: { icon: '🕘', label: 'Recent' },
  incoming: { icon: '📥', label: 'Inbox' },
  schedule: { icon: '⏰', label: 'Schedule' },
  watchers: { icon: '🛡', label: 'Watchers' },
  system: { icon: '⚙️', label: 'System' },
};

export type EntryKind = 'app' | 'setting' | 'folder' | 'project' | 'chat';
export interface Info { icon: string; label: string; kind: EntryKind; /** F17a.7: the picture of a module, drawn instead of icon */ img?: string }

export interface InfoCtx {
  modules: ModuleInfo[];
  /** titles of projects and chats the shell has loaded */
  projectTitle: (id: string) => string | undefined;
  chatTitle: (id: string) => string | undefined;
}

/** Icon and label of what an address of this environment points at, from what the shell has loaded; null when it knows nothing. */
export function infoOf(t: Target | null, c: InfoCtx): Info | null {
  if (!t) return null;
  switch (t.kind) {
    case 'coreApp': return CORE_APPS[t.id] ? { ...CORE_APPS[t.id], kind: 'app' } : null;
    case 'setting': {
      if (CORE_SETTINGS[t.id]) return { ...CORE_SETTINGS[t.id], kind: 'setting' };
      // F17a.6: a section of System, or the window of any installed module (also one that is off)
      const sec = t.id.startsWith('system.') ? systemSection(t.id.slice(7)) : undefined;
      if (sec) return { icon: sec.icon, label: sec.label, kind: 'setting' };
      const s = t.id.startsWith('module.') ? shellSettings(c.modules).find((x) => x.m.id === t.id.slice(7)) : undefined;
      if (s) return { icon: s.icon, label: s.label, kind: 'setting', ...(s.img ? { img: s.img } : {}) };
      const m = t.id.startsWith('module.') ? c.modules.find((x) => x.id === t.id.slice(7)) : undefined;
      const img = moduleImg(m);
      return m ? { icon: m.icon || Array.from(m.title || m.id)[0]?.toUpperCase() || '▫', label: m.title, kind: 'setting', ...(img ? { img } : {}) } : null;
    }
    case 'folder': return CORE_FOLDERS[t.id] ? { ...CORE_FOLDERS[t.id], kind: 'folder' } : null;
    case 'app': {
      const a = shellApps(c.modules).find((x) => x.m.id === t.moduleId && x.ui.id === t.pageId);
      return a ? { icon: a.icon, label: a.label, kind: 'app', ...(a.img ? { img: a.img } : {}) } : null;
    }
    case 'project': { const l = c.projectTitle(t.projectId); return l !== undefined ? { icon: '📁', label: l, kind: 'project' } : null; }
    case 'chat': { const l = c.chatTitle(t.chatId); return l !== undefined ? { icon: '💬', label: l, kind: 'chat' } : null; }
  }
}

/** The icon of a kind when only the card is known (a kind the shell has no table for). */
export const kindIcon = (kind: string): string =>
  kind === 'chat' || kind === 'message' ? '💬' : kind === 'project' ? '📁' : kind === 'app' ? '▫' : kind === 'folder' ? '🗂' : kind === 'setting' ? '⚙️' : '📇';

/** The tiles of the Settings section: System, Modules and one per module with own settings (aiwb://<env>/co/setting/<id>). */
export function settingTiles(env: string, modules: ModuleInfo[]): { addr: string; icon: string; label: string; title: string; img?: string }[] {
  return [
    { addr: deskAddr.setting(env, 'system'), ...CORE_SETTINGS.system, title: 'Host and executors, CO Desktop, browser devices, notifications, agents, models, data, limits, health, jobs, connectors' },
    { addr: deskAddr.setting(env, 'modules'), ...CORE_SETTINGS.modules, title: 'Install, switch on and off, the switch about you (programs and features)' },
    ...shellSettings(modules).map((x) => ({ addr: deskAddr.setting(env, `module.${x.m.id}`), icon: x.icon, label: x.label, title: `Settings of ${x.label}`, ...(x.img ? { img: x.img } : {}) })),
  ];
}
