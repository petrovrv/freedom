// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.2 (SPEC §3.6c п. 6): the taskbar of a wide window - pure logic. Width decides the form (from 1200 px - labels and up to
// 5 recent, 900-1200 - icons only and 3 recent, below 900 no taskbar and the tray is back in the header); the entries are the
// pinned addresses of the desk record (up to 12), then the recent ones that are not pinned; Alt+1...9 open the first nine.
// Nothing here is state of the shell: a window that gets narrow and wide again shows the same entries. No React:
// node src/taskbarPlan.selftest.ts.
import { normalizeAddr } from './objAddr.ts';
import type { RecentItem } from './recent.ts';

export type TaskbarMode = 'full' | 'icons' | 'none';

export const TASKBAR_MIN_DEFAULT = 1200;
export const TASKBAR_ICONS_MIN = 900;
export const TASKBAR_MIN_MAX = 4000;
export const TASKBAR_RECENT = { full: 5, icons: 3 } as const;
export const TASKBAR_KEY = 'co.taskbarMin';
/** Alt+1...9: the first nine entries. */
export const ALT_SLOTS = 9;

/** The width from which the full taskbar is shown (a setting of this browser): a whole number from 900 up; anything else is the default. */
export function parseTaskbarMin(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || !/^\d{3,4}$/.test(raw.trim())) return TASKBAR_MIN_DEFAULT;
  const n = Number(raw.trim());
  return n >= TASKBAR_ICONS_MIN && n <= TASKBAR_MIN_MAX ? n : TASKBAR_MIN_DEFAULT;
}

/** This browser's setting, and the event the shell listens to when Settings changes it. */
export const TASKBAR_CHANGED = 'co-taskbar-min';
export function readTaskbarMin(): number {
  try { return parseTaskbarMin(localStorage.getItem(TASKBAR_KEY)); } catch { return TASKBAR_MIN_DEFAULT; }
}
export function writeTaskbarMin(px: number): void {
  try { localStorage.setItem(TASKBAR_KEY, String(px)); } catch { /* private mode */ }
  window.dispatchEvent(new Event(TASKBAR_CHANGED));
}

export function taskbarMode(width: number, min = TASKBAR_MIN_DEFAULT): TaskbarMode {
  if (width >= min) return 'full';
  return width >= TASKBAR_ICONS_MIN ? 'icons' : 'none';
}

export interface TaskbarEntry { addr: string; pinned: boolean }

const key = (a: string): string => { try { return normalizeAddr(a); } catch { return a; } };

/**
 * What the bar shows: the pinned addresses in their order, then the recent ones (newest first) that are not pinned, up to the
 * limit of the form. Empty for the form "none" - the lists themselves are not touched by it.
 */
export function taskbarEntries(pinned: string[], recents: RecentItem[], mode: TaskbarMode): { pinned: TaskbarEntry[]; recent: TaskbarEntry[] } {
  if (mode === 'none') return { pinned: [], recent: [] };
  const own = pinned.map(key);
  const seen = new Set(own);
  const recent: TaskbarEntry[] = [];
  for (const r of recents) {
    const k = key(r.addr);
    if (seen.has(k)) continue;
    seen.add(k);
    recent.push({ addr: r.addr, pinned: false });
    if (recent.length >= TASKBAR_RECENT[mode]) break;
  }
  return { pinned: own.map((addr) => ({ addr, pinned: true })), recent };
}

/** The entries Alt+1...9 reach, in the order of the bar. */
export const altTargets = (e: { pinned: TaskbarEntry[]; recent: TaskbarEntry[] }): TaskbarEntry[] => [...e.pinned, ...e.recent].slice(0, ALT_SLOTS);

export interface AltEnv {
  /** the focus is in a field (SPEC §3.6c п. 4.5: there the core takes only Esc) */
  typing?: boolean;
  /** Option+digit types characters on a Mac; only CO Desktop may take it */
  mac?: boolean;
  desktop?: boolean;
}

/** Is this a Mac (where Option+digit is a way to type a character)? */
export const isMacPlatform = (nav: { platform?: string; userAgentData?: { platform?: string } }): boolean =>
  /mac/i.test(nav.userAgentData?.platform || nav.platform || '');

/**
 * The slot (0-8) of an Alt+digit key press, -1 for anything else: Ctrl, Shift or Meta with it, other keys, the keypad (Alt+digits
 * of the keypad type a character by its code on Windows), a field with the focus, Option on a Mac outside CO Desktop. The physical
 * key of the digit row is read (`code`), so a layout with other characters there still works.
 */
export function altSlot(e: { code?: string; key?: string; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }, env: AltEnv = {}): number {
  if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || env.typing || (env.mac && !env.desktop)) return -1;
  const m = /^Digit([1-9])$/.exec(e.code ?? '') ?? (e.code ? null : /^([1-9])$/.exec(e.key ?? ''));
  return m ? Number(m[1]) - 1 : -1;
}

/** Moves a pinned address within the bar (the list of the desk record). */
export function moveInList(list: string[], addr: string, to: number): string[] {
  const k = key(addr);
  if (!list.includes(k)) return list;
  const rest = list.filter((a) => a !== k);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, k);
  return rest;
}
