// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.170.0 (SPEC §3.6c п. 12): the widgets a desk may hold - the core's own (Recent chats, Search, Projects by
// category, Note, Clock) and those of the modules that are on for the person (manifest provides.ui slot ui.widget with
// size {min, max, default} in cells; "default": true puts it on a new desk). The core names no module: everything about
// a module's widget comes from its manifest. The first pages of a desk that had none (deskPages.ts seedScreens).
// No React, no network: node src/desk.selftest.ts.
import type { DeviceClass, PageSeed } from './desk.ts';
import type { Limits, SeedWidget } from './deskPages.ts';
import type { ModuleInfo, ModuleUi } from './extBridge.ts';
import type { OwnWidget } from './ownWidgets.ts';

export interface WidgetSpec {
  type: string;
  title: string;
  icon: string;
  description: string;
  min: [number, number];
  max: [number, number];
  def: [number, number];
  /** a module's widget: the page that draws it */
  module?: { m: ModuleInfo; ui: ModuleUi };
  /** put on a new desk */
  isDefault?: boolean;
  /** CO Web 0.171.0: one of the person's own widgets ("own/<id>", ownWidgets.ts) */
  own?: OwnWidget;
}

/** The core's widgets (co-agent/web/agent/desk-lib.php CO_DESK_CORE_WIDGETS has the same limits). */
export const CORE_WIDGETS: WidgetSpec[] = [
  { type: 'todos', title: "Tomorrow’s todos", icon: '✓', description: 'Plan tomorrow with a dated checklist; earlier tasks stay available.', min: [2, 2], max: [8, 6], def: [3, 3] },
  { type: 'recent', title: 'Recent chats', icon: '🕘', description: 'The newest chats of your projects; one tap opens a chat.', min: [2, 2], max: [8, 6], def: [4, 3] },
  { type: 'search', title: 'Search', icon: '🔎', description: 'Find a project or a chat by words from its title or its messages.', min: [2, 1], max: [8, 6], def: [4, 1] },
  { type: 'projects', title: 'Projects by category', icon: '🗂', description: 'Your projects grouped by the categories you give them.', min: [2, 2], max: [8, 6], def: [4, 3] },
  { type: 'note', title: 'Note', icon: '📝', description: 'A few lines of your own, kept with the desk on every device.', min: [1, 1], max: [8, 6], def: [2, 2] },
  { type: 'clock', title: 'Clock', icon: '🕰', description: 'The time and the date.', min: [1, 1], max: [4, 3], def: [2, 1] },
];

type Pair = [number, number];
const pair = (v: unknown): Pair | null => (Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 1 && n <= 8) ? [v[0], v[1]] : null);

/** The widgets of the modules that are on for the person, as their manifests describe them (a malformed size: left out). */
export function moduleWidgets(modules: ModuleInfo[]): WidgetSpec[] {
  const out: WidgetSpec[] = [];
  for (const m of modules) {
    // the module id `own` is reserved for the person's own widgets (ownWidgets.ts)
    if (!m.enabled || m.personal?.mode === 'off' || m.id === 'own') continue;
    for (const ui of m.ui) {
      if (ui.slot !== 'ui.widget' || !ui.size) continue;
      const min = pair(ui.size.min), max = pair(ui.size.max), def = pair(ui.size.default);
      if (!min || !max || !def) continue;
      out.push({ type: `${m.id}/${ui.id}`, title: ui.title || m.title, icon: ui.icon || m.icon || '🧩', description: m.description || '',
        min, max, def, module: { m, ui }, ...(ui.default ? { isDefault: true } : {}) });
    }
  }
  return out;
}

export const allWidgets = (modules: ModuleInfo[], own: WidgetSpec[] = []): WidgetSpec[] => [...CORE_WIDGETS, ...moduleWidgets(modules), ...own];

export const limitsOf = (specs: WidgetSpec[]) => (type: string): Limits | undefined => {
  const s = specs.find((x) => x.type === type);
  return s ? { min: s.min, max: s.max } : undefined;
};

/** The look of the person's skin the first pages follow: Grunge Home, the amber Home with projects, or the standard one. */
export type DeskLook = 'standard' | 'amber' | 'grunge';
export function deskLookNow(): DeskLook {
  if (typeof document === 'undefined') return 'standard';
  const h = document.documentElement.dataset;
  return h.skinStyle === 'grunge' ? 'grunge' : (h.skin || '').startsWith('amber') ? 'amber' : 'standard';
}

/**
 * The widgets of the first pages (SPEC §3.6c п. 12.4): Recent chats and Search, then the default widgets of the modules
 * (an agenda, say); the old pins come after them on the first page. The amber Home adds Projects by category after the
 * pins; Grunge Home repeats its approved board: Recent, Search, the module defaults and the categories on the first page.
 */
export function deskSeed(specs: WidgetSpec[], look: DeskLook = deskLookNow()): PageSeed {
  const mods = specs.filter((s) => s.module && s.isDefault);
  const w = (type: string, size: Pair): SeedWidget => ({ type, w: size[0], h: size[1] });
  const layout = (cls: DeviceClass) => {
    const narrow = (s: WidgetSpec): SeedWidget => ({ type: s.type, w: cls === 'phone' ? Math.min(4, s.def[0]) : s.def[0], h: s.def[1] });
    if (cls === 'pc') {
      const top = [w('recent', [4, 3]), w('search', [4, 1]), ...mods.map(narrow)];
      if (look === 'grunge') return { before: [...top, w('projects', [8, 3])], after: [] };
      return { before: top, after: look === 'amber' ? [w('projects', [4, 3])] : [] };
    }
    if (look === 'grunge') return { before: [w('recent', [4, 2]), w('search', [4, 1]), w('projects', [4, 3])], after: mods.map(narrow) };
    return { before: [w('search', [4, 1]), w('recent', [4, 2])], after: [...mods.map(narrow), ...(look === 'amber' ? [w('projects', [4, 3])] : [])] };
  };
  return { layout, limits: limitsOf(specs) };
}
