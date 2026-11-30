// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.4 (SPEC §3.6c п. 10h): Settings → System → "This computer" shows what the side panel of CO Desktop showed, read only,
// from window.coDesktop.deviceInfo(). Values are changed in the window "Doctor and device" of CO Desktop on that computer
// (openDevice) - in a browser or on a phone there is only "open it on the PC". Pure helpers; ThisComputer.tsx draws them.
import type { DeviceEditBridge } from './deviceEdit';

export interface DeviceInfo {
  name: string; version: string; paired: boolean; signedIn: boolean; account: string;
  owner: boolean; managed: boolean; trusted: boolean; updates: string;
  folders: { id: string; rights: string; rules: number; synced: boolean; remote: boolean }[];
  grants: Record<string, number>;
  subscriptions: { id: string; installed: boolean; loggedIn: boolean | null; plan: string; version: string }[];
  doctor: { level: string; summary: string } | null;
  browser: { edge: boolean };
}

export interface DesktopBridge extends DeviceEditBridge {
  /** F17a.5: the full-screen mode of the CO Desktop window (a page only asks; F11 and the tray of CO Desktop leave it too) */
  fullscreen?: () => Promise<unknown>;
  setFullscreen?: (on: boolean) => Promise<unknown>;
  deviceInfo?: () => Promise<unknown>;
  openDevice?: (tab?: string) => Promise<unknown>;
  openBrowser?: () => Promise<unknown>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown): boolean => v === true;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// The answer of an older CO Desktop (no deviceInfo) or a broken one is null: the section then says to update.
export function parseDeviceInfo(raw: unknown): DeviceInfo | null {
  const o = obj(raw);
  if (!o || typeof o.name !== 'string') return null;
  const grants: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj(o.grants) ?? {})) if (typeof v === 'number' && Number.isFinite(v)) grants[k] = v;
  const d = obj(o.doctor);
  return {
    name: o.name, version: str(o.version), paired: bool(o.paired), signedIn: bool(o.signedIn), account: str(o.account),
    owner: bool(o.owner), managed: bool(o.managed), trusted: bool(o.trusted), updates: str(o.updates),
    folders: arr(o.folders).flatMap((f) => {
      const x = obj(f);
      return x && typeof x.id === 'string' ? [{ id: x.id, rights: str(x.rights), rules: typeof x.rules === 'number' ? x.rules : 0, synced: bool(x.synced), remote: bool(x.remote) }] : [];
    }),
    grants,
    subscriptions: arr(o.subscriptions).flatMap((s) => {
      const x = obj(s);
      return x && typeof x.id === 'string'
        ? [{ id: x.id, installed: bool(x.installed), loggedIn: typeof x.loggedIn === 'boolean' ? x.loggedIn : null, plan: str(x.plan), version: str(x.version) }]
        : [];
    }),
    doctor: d ? { level: str(d.level), summary: str(d.summary) } : null,
    browser: { edge: bool(obj(o.browser)?.edge) },
  };
}

export function doctorTone(level: string | undefined): 'ok' | 'warn' | 'fail' | 'none' {
  if (level === 'Fail') return 'fail';
  if (level === 'Warn') return 'warn';
  if (level === 'Ok' || level === 'Info') return 'ok';
  return 'none';
}

export function grantsLine(grants: Record<string, number>): string {
  const parts = Object.entries(grants).filter(([, n]) => n > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${k} ${n}`);
  return parts.length ? parts.join(', ') : 'none';
}

export function subscriptionLine(s: DeviceInfo['subscriptions'][number]): string {
  if (!s.installed) return `${s.id}: not installed`;
  const login = s.loggedIn === true ? 'signed in' : s.loggedIn === false ? 'not signed in' : 'sign-in unknown';
  return `${s.id}${s.version ? ' ' + s.version : ''}: ${login}${s.plan ? ', ' + s.plan : ''}`;
}
