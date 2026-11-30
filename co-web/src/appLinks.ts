// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.3 (SPEC §3.6c п. 5): project <-> app - pure logic over the links the server returns (obj_links). A link of type
// "<module>.app-for" (a module's) or "co.app-for" (the person's) goes from the app to the project, a chat or a folder. Only a
// confirmed one with the other end at level 4 gives anything: the shortcut of the app in the folder of the project and the
// "💬 Project" button in the app. A proposed one is shown only in the Properties ("Links"). A link gives no access: the other
// end is the card the server gave this reader. No React: node src/appLinks.selftest.ts.
import type { ObjLinkRow } from './dbapi.ts';

export const isAppFor = (type: string): boolean => /^[a-z0-9][a-z0-9.-]*\.app-for$/.test(type) && type.length <= 120;

type Row = Pick<ObjLinkRow, 'type' | 'state' | 'dir' | 'other' | 'by' | 'id' | 'rev' | 'from' | 'to' | 'mayDecide' | 'mayDelete'>;

const seen = (r: Row): boolean => r.other.status === 'live' && r.other.level >= 4;

/** Apps linked to this project (or chat or folder) and confirmed, the app itself readable by this reader: their addresses, once each. */
export function appsOfProject(rows: Row[]): string[] {
  const out: string[] = [];
  for (const r of rows) if (isAppFor(r.type) && r.state === 'confirmed' && r.dir === 'in' && r.other.kind === 'app' && seen(r) && !out.includes(r.other.addr)) out.push(r.other.addr);
  return out;
}

/** What an app is for: its confirmed project / chat / folder links the reader may open, the project first, then a chat, then the rest. */
export function targetsOfApp(rows: Row[]): { addr: string; kind: string; fn: string }[] {
  const rank = (k: string) => (k === 'project' ? 0 : k === 'chat' ? 1 : 2);
  return rows
    .filter((r) => isAppFor(r.type) && r.state === 'confirmed' && r.dir === 'out' && seen(r))
    .map((r) => ({ addr: r.other.addr, kind: r.other.kind, fn: r.other.fn }))
    .sort((a, b) => rank(a.kind) - rank(b.kind));
}

/** The links of any type waiting for the person's yes or no. */
export const proposedLinks = <T extends Pick<Row, 'state'>>(rows: T[]): T[] => rows.filter((r) => r.state === 'proposed');

/** The links shown as the current ones: everything that is not refused and not waiting. */
export const currentLinks = <T extends Pick<Row, 'state'>>(rows: T[]): T[] => rows.filter((r) => r.state === 'confirmed');

/** What "remove" does with a link: one the reader set is deleted, another's (a module's, the secretary's) is refused - the no is kept, so it is not offered again. */
export const removeOp = (r: Pick<Row, 'mayDelete'>): 'delete' | 'reject' => (r.mayDelete ? 'delete' : 'reject');

/** Yes / No are for the one the server says may answer (write on the app end); Remove for one who may delete or refuse it. */
export const canAnswer = (r: Pick<Row, 'mayDecide'>): boolean => r.mayDecide === true;
export const canRemove = (r: Pick<Row, 'mayDecide' | 'mayDelete'>): boolean => r.mayDelete === true || r.mayDecide === true;

/** Which kinds of the other end the "Link …?" question names and the words for the pair (an app and the thing it is for). */
export function proposalText(r: Row, side: 'app' | 'target'): string {
  const name = r.other.fn || 'object';
  return side === 'app' ? `Link “${name}” to this app?` : `Link “${name}” to this project?`;
}

/** Apps and projects a person may still add: what is not linked yet (any state but "rejected" counts as linked). */
export function notLinked(candidates: { addr: string; label: string }[], rows: Row[]): { addr: string; label: string }[] {
  const have = new Set(rows.filter((r) => isAppFor(r.type) && r.state !== 'rejected').map((r) => r.other.addr));
  return candidates.filter((c) => !have.has(c.addr));
}
