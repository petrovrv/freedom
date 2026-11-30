// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-5 (SPEC §3.4a п. 3, 9a, 11): the kinds and link types the enabled modules describe once in their manifests
// (provides.objects) and the core's own link types, as obj_types returns them. Pure parts: the title in the interface
// language, the human label of a link seen from one end, the icon and name of a module's kind; and the session cache
// that asks the server once.

import { parseAddr } from './objAddr.ts';

export type Titles = Record<string, string>;
export interface LinkTypeDecl { module: string; base: string | null; title: Titles; inverseTitle: Titles; directed: boolean }
export interface KindDecl { module: string; kind: string; title: Titles; icon: string | null; plate: 'default' | 'generic' }
export interface ObjTypes { kinds: Record<string, KindDecl>; linkTypes: Record<string, LinkTypeDecl> }

/** The title in the interface language (first two letters), else English, else any; '' when there is none. */
export function pickTitle(t: Titles | undefined, lang = 'en'): string {
  if (!t) return '';
  return t[lang.slice(0, 2).toLowerCase()] ?? t.en ?? Object.values(t)[0] ?? '';
}

/**
 * How a link reads from one end: an outgoing link by `title`, an incoming one by `inverseTitle` (a link that is not
 * directed reads the same from both). A type nobody described is shown as it is.
 */
export function linkLabel(type: string, dir: 'out' | 'in', types: ObjTypes | null | undefined, lang = 'en'): string {
  const d = types?.linkTypes?.[type];
  if (!d) return type;
  return pickTitle(dir === 'in' && d.directed ? d.inverseTitle : d.title, lang) || type;
}

/** The declaration of the kind of an address of a module (public name "<module id>.<kind>"); null for the core's own and for the unknown. */
export function kindOf(addr: string, types: ObjTypes | null | undefined): KindDecl | null {
  if (!types) return null;
  try {
    const a = parseAddr(addr);
    if (a.module === 'co' || !a.path.length) return null;
    return types.kinds?.[`${a.module}.${a.path[a.path.length - 1].type}`] ?? null;
  } catch {
    return null;
  }
}

/** Does the card of this address come from a module (so its kind may have a description to ask for)? */
export function isModuleAddr(addr: string): boolean {
  try { return parseAddr(addr).module !== 'co'; } catch { return false; }
}

/** Icon and name of the kind as its module described them; empty fields when it did not. */
export function kindView(addr: string, types: ObjTypes | null | undefined, lang = 'en'): { icon?: string; title?: string } {
  const k = kindOf(addr, types);
  if (!k) return {};
  const title = pickTitle(k.title, lang);
  return { ...(k.icon ? { icon: k.icon } : {}), ...(title ? { title } : {}) };
}

/** The interface language: the browser's, English when it has none. */
export function uiLang(): string {
  const n = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  return (n || 'en').slice(0, 2).toLowerCase();
}

/**
 * One request per session however many chips ask (the modules of an installation change rarely; a page reload reads
 * them again). A failed request is not kept, the next asker tries again.
 */
export class TypesCache {
  private value: ObjTypes | null | undefined;
  private pending: Promise<ObjTypes | null> | null = null;
  private subs = new Set<() => void>();
  private fetcher: () => Promise<ObjTypes | null>;
  constructor(fetcher: () => Promise<ObjTypes | null>) { this.fetcher = fetcher; }

  /** undefined = not asked yet or the last answer failed. */
  peek(): ObjTypes | null | undefined { return this.value; }

  get(): Promise<ObjTypes | null> {
    if (this.value) return Promise.resolve(this.value);
    if (!this.pending) {
      this.pending = this.fetcher().catch(() => null).then((t) => {
        if (t) this.value = t;
        this.pending = null;
        this.subs.forEach((f) => f());
        return t;
      });
    }
    return this.pending;
  }

  subscribe(f: () => void): () => void {
    this.subs.add(f);
    return () => { this.subs.delete(f); };
  }
}
