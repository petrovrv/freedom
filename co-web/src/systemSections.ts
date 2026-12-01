// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.6 (SPEC §3.6c п. 11): Settings → System is a folder of icons, one per section (aiwb://<env>/co/setting/system.<id>,
// route /e/<env>/settings/system/<id>); until 0.160.0 the sections were one long list in the right panel.
// `host`: shown only when the home agent has announced itself (owner.json); `owner`: only to the owner of the install.
export interface SystemSection { id: string; icon: string; label: string; hint: string; host?: boolean }

export const SYSTEM_SECTIONS: SystemSection[] = [
  { id: 'executors', icon: '🚦', label: 'Executors', hint: 'Which computer runs new jobs, and the executors of this environment' },
  { id: 'this-pc', icon: '💻', label: 'This computer', hint: 'Name, pairing, start with Windows, updates, folders, connectors, permissions of this computer' },
  { id: 'desktop', icon: '🖥', label: 'CO Desktop', hint: 'Download and update CO Desktop (and the helper on a Mac)' },
  { id: 'web-device', icon: '🌐', label: 'This browser', hint: 'This browser as a device of the workbench' },
  { id: 'drive', icon: '☁️', label: 'Google Drive', hint: 'Google Drive for desktop on this computer' },
  { id: 'host', icon: '🏠', label: 'Host', hint: 'Status, machine, Bridge version and capabilities of the home host', host: true },
  { id: 'notifications', icon: '🔔', label: 'Notifications', hint: 'Pushes to this device', host: true },
  { id: 'agents', icon: '🤖', label: 'Agents', hint: 'Automatic switch of the agent when a subscription runs out', host: true },
  { id: 'models', icon: '🧠', label: 'Models', hint: 'Models and subscriptions the agents may use', host: true },
  { id: 'data', icon: '🗄', label: 'Data', hint: 'Where chats are read from and the job queue', host: true },
  { id: 'limits', icon: '📊', label: 'Usage limits', hint: 'Weekly and session limits of the subscriptions', host: true },
  { id: 'usage', icon: '📈', label: 'Usage by project', hint: 'Tokens and time per project', host: true },
  { id: 'health', icon: '❤️', label: 'Health', hint: 'Health of the site, the database and the executors', host: true },
  { id: 'jobs', icon: '⚙️', label: 'Jobs', hint: 'Jobs of the queue: running, waiting, failed', host: true },
  { id: 'connectors', icon: '🔌', label: 'Account connectors', hint: 'Google, Microsoft and other accounts the agents may use', host: true },
];

export const systemSection = (id: string): SystemSection | undefined => SYSTEM_SECTIONS.find((s) => s.id === id);

// Opening a page of Settings from code that has no router (CO Desktop's window.coOpenModules, the model picker): the shell
// listens and navigates to /e/<env>/settings/<path>.
export const OPEN_SETTINGS = 'co-open-settings';
/** path: '' (Settings), 'system', 'system/<id>', 'modules', 'modules/<id>' */
export function openSettings(path: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: path }));
}
