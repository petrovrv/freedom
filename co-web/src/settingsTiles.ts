// SPDX-License-Identifier: AGPL-3.0-or-later
// The control panel tiles of Settings (0.128.0): the Properties of the open chat and project folders and System, grouped.
// F17a.1: they moved here from the launcher; Settings is an app of the core (SettingsPage.tsx) and a section of "All".
export type Core = ['chat' | 'project' | 'system' | 'modules', string, string, string];
// the control panel (0.128.0): the Properties of the open chat and project folders and System, grouped
export const SETTINGS_GROUPS: [string, Core[]][] = [
  ['This chat', [
    ['chat', 'ⓘ', 'Chat properties', 'Permissions, device, modes, context of the folders, sharing, what the agent gets and spends, rename, move, delete (Alt+Enter)'],
  ]],
  ['Project', [
    ['project', '📁', 'Project properties', 'Instructions, memory, context for its chats, schedules, sharing, files'],
  ]],
  ['System', [
    ['system', '🖥', 'System', 'Host and executors, CO Desktop, browser devices, notifications, agents, models, data, limits, health, jobs, connectors'],
    ['modules', '🧩', 'Modules', 'Install, switch on and off, the switch about you (programs and features)'],
  ]],
];
