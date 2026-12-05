// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.5, 2): the copy of the desk in this browser and its way to the server. Offline the last copy
// is shown and edits wait; a put carries the revision it was made from (the server refuses another one with the stored
// copy), and a conflict is merged by address (desk.ts mergeDesk: adding and removing beat reordering) and sent again.
// The first desk - the default of a new environment or the migration of an existing one - is built by the caller when
// nothing is stored anywhere, and is dropped for the stored one if another device made its desk first.
// No React and no network of its own (the api is given): node src/desk.selftest.ts.
import { mergeDesk, parseDesk, withoutAddrs, type Desk, type PageSeed } from './desk.ts';
import type { DeskItem } from './deskPages.ts';
import { SessionChanged, SessionTracker } from './driveSession.ts';

/** error + fatal: refused for good; rejected: the addresses the server refused to pin (the rest of the put is good) */
export type PutResult = { ok: true; desk: Desk } | { conflict: true; desk: Desk } | { error: string; fatal?: boolean; rejected?: string[]; unsupported?: true };
export interface DeskApi {
  /** null: the server could not be reached; desk null: the environment has no desk yet; unsupported: a server before the desk API;
   * upgrade: the stored copy had no pages (CO Web 0.170.0), the ones made here are sent once */
  get(): Promise<{ desk: Desk | null; upgrade?: boolean } | { unsupported: true } | null>;
  put(desk: Desk, expectRev: number): Promise<PutResult>;
}
/** What the browser keeps: the last copy of the server, my copy, whether mine has edits the server has not seen. */
export interface Stored { server: Desk | null; local: Desk | null; dirty: boolean; auto: boolean;
  /** what a merge could not place, kept until the person closes it (it survives a reload) */ notice?: string }
export interface DeskStorage { load(): Stored; save(s: Stored): void }
/** error: last problem, '' = none; 'unsupported' = the server has no desk yet, the desk lives on this device only */
export interface DeskState { desk: Desk | null; /** nothing waits to be sent */ synced: boolean; error: string;
  /** what a merge could not place (lostMessage), shown until the person closes it ('' = none) */ notice: string }

const MAX_TRIES = 4;

/** The limit of desk_put (desk-lib.php CO_DESK_BYTES_MAX), counted as the server does: the JSON without rev. */
export const DESK_BYTES_MAX = 65536;
export const deskBytes = (d: Desk): number => { const { rev: _r, ...rest } = d; void _r; return new TextEncoder().encode(JSON.stringify(rest)).length; };

/** Texts of the notes of `d` that `than` has not (new notes, changed texts). */
export function noteTexts(d: Desk, than: Desk | null): string[] {
  const had = new Map<string, string>();
  for (const c of ['phone', 'pc'] as const) for (const p of than?.pages[c] ?? []) for (const i of p.items) if (typeof i.cfg?.text === 'string') had.set(c + i.id, i.cfg.text);
  const out: string[] = [];
  for (const c of ['phone', 'pc'] as const) for (const p of d.pages[c]) for (const i of p.items) {
    const t = i.cfg?.text;
    if (i.type === 'note' && typeof t === 'string' && t && had.get(c + i.id) !== t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Widgets added here that found no place after another device filled the desk: named, a note with its text to copy. */
export function lostMessage(lost: DeskItem[]): string {
  const what = lost.map((i) => (i.type === 'note' && typeof i.cfg?.text === 'string' && i.cfg.text ? `a note: “${i.cfg.text}”` : `a widget (${i.type})`));
  return `The desk is full after a change on another device; not placed: ${what.join('; ')}. Make room and add it again.`;
}

export function parseStored(raw: string | null, seed?: PageSeed): Stored {
  const none: Stored = { server: null, local: null, dirty: false, auto: false };
  if (!raw) return none;
  try {
    const r = JSON.parse(raw) as Record<string, unknown>;
    const local = parseDesk(r.local, seed);
    const server = parseDesk(r.server, seed);
    // the notice may be the only copy of what was typed: kept whole
    const notice = typeof r.notice === 'string' ? r.notice : '';
    return { server, local, dirty: !!local && r.dirty === true, auto: !!local && r.auto === true, ...(notice ? { notice } : {}) };
  } catch { return none; }
}

export class DeskStore {
  private s: Stored;
  private st: DeskState;
  private subs = new Set<() => void>();
  private flushing = false;
  private again = false;
  private edits = 0;
  /** read tickets: a read that was started before another one that is already applied is dropped */
  private readSeq = 0;
  private readApplied = 0;
  /** the server has no desk API: nothing is written to it (the next read asks again) */
  private unsupported = false;
  private disposed = false;
  private session: SessionTracker;
  private born = 0;

  private api: DeskApi;
  private storage: DeskStorage;
  private build: () => Desk | null;

  /** account: who is signed in now ('' = nobody). Whatever waits for the network ends quietly when it is another one (or after
   * dispose()): the copy of one account must not go to the desk of the next (the same rule as driveSession.ts). */
  constructor(api: DeskApi, storage: DeskStorage, build: () => Desk | null, account: () => string = () => '') {
    this.session = new SessionTracker(account);
    this.session.sync();
    this.born = this.session.gen;
    this.api = api;
    this.storage = storage;
    this.build = build;
    this.s = storage.load();
    this.notice = this.s.notice ?? '';
    this.st = { desk: this.s.local, synced: !this.s.dirty, error: '', notice: this.notice };
  }

  /** The store is dropped (another account, the page is left): late answers are ignored, nothing is sent. */
  dispose(): void { this.disposed = true; this.subs.clear(); }

  /** Bound to the account the store was made for: a check at the start and after every await. */
  private guard(): () => void {
    const check = () => { if (this.disposed || this.session.sync() || this.session.gen !== this.born) throw new SessionChanged(); };
    check();
    return check;
  }

  subscribe = (f: () => void): (() => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  getSnapshot = (): DeskState => this.st;

  /** what a merge could not place stays on screen (a later good put must not hide it) until closed */
  private notice = '';
  private lose(lost: DeskItem[]): void { if (lost.length) this.notice = [this.notice, lostMessage(lost)].filter(Boolean).join('\n'); }
  dismissNotice = (): void => { this.notice = ''; this.set(this.st.desk); };

  private set(desk: Desk | null, error = this.st.error): void {
    this.st = { desk, synced: !this.s.dirty, error, notice: this.notice };
    const { notice: _n, ...kept } = this.s;
    void _n;
    this.storage.save(this.notice ? { ...kept, notice: this.notice } : kept);
    this.subs.forEach((f) => f());
  }

  /** Reads the server copy and settles it with mine; builds the first desk when nobody has one and `build` is ready. */
  async load(): Promise<void> {
    try { await this.loadGuarded(this.guard()); } catch (e) { if (!(e instanceof SessionChanged)) throw e; }
  }

  private async loadGuarded(check: () => void): Promise<void> {
    const ticket = ++this.readSeq;
    const r = await this.api.get().catch(() => null);
    check();
    // a read overtaken by a later one that is already applied says nothing new
    if (ticket < this.readApplied) return;
    if (r && 'unsupported' in r) {
      // an older server: the desk of this device (the default or the migration) is shown, nothing is written to the server
      this.readApplied = ticket;
      this.unsupported = true;
      const first = this.s.local ?? this.build();
      if (first) this.s = { server: this.s.server, local: this.s.local ?? { ...first, rev: 0 }, dirty: this.s.dirty || !this.s.local, auto: this.s.local ? this.s.auto : true };
      this.set(this.s.local, 'unsupported');
      return;
    }
    this.unsupported = false;
    if (!r) { this.set(this.s.local, this.s.local ? '' : 'offline'); return; }
    if (r.desk) {
      const theirs = r.desk;
      // older than the copy already accepted (my own put came back while this read was on its way): it must not take back
      // what is confirmed
      if (this.s.server && theirs.rev < this.s.server.rev) return;
      this.readApplied = ticket;
      if (this.s.dirty && this.s.local && !this.s.auto) {
        const lost: DeskItem[] = [];
        this.s = { server: theirs, local: mergeDesk(this.s.server, this.s.local, theirs, lost), dirty: true, auto: false };
        this.lose(lost);
      } else {
        // a copy without pages gets them here (deskPages.ts seedScreens) and goes back to the server once
        this.s = { server: theirs, local: theirs, dirty: !!r.upgrade, auto: false };
      }
      this.set(this.s.local, '');
      if (this.s.dirty) await this.flushGuarded(check);
      return;
    }
    // "no desk yet" from a read that was started before my own put: the confirmed copy stays
    if (this.s.server) return;
    this.readApplied = ticket;
    // nobody has a desk: mine (made offline or by the default earlier) or the first one
    this.s = { ...this.s, server: null };
    const first = this.s.local ?? this.build();
    if (!first) { this.set(null, ''); return; }
    this.s = { server: null, local: { ...first, rev: 0 }, dirty: true, auto: this.s.local ? this.s.auto : true };
    this.set(this.s.local, '');
    await this.flushGuarded(check);
  }

  /** An edit of mine (the result of a function of desk.ts); it is shown at once and sent in the background. */
  edit(fn: (d: Desk) => Desk): void {
    try { this.guard(); } catch { return; }
    const cur = this.s.local;
    if (!cur) return;
    const next = fn(cur);
    // the server keeps at most 64 KB (desk-lib.php): a bigger desk is not taken, a note's text goes to the notice
    if (deskBytes(next) > DESK_BYTES_MAX) {
      const texts = noteTexts(next, cur);
      this.notice = [this.notice, `The desk would be bigger than 64 KB; the change was not kept.${texts.length ? ` Your text: ${texts.map((t) => `“${t}”`).join('; ')}` : ''}`].filter(Boolean).join('\n');
      this.set(cur);
      return;
    }
    this.edits++;
    this.s = { ...this.s, local: next, dirty: true, auto: false };
    this.set(this.s.local);
    void this.flush();
  }

  /** Sends what waits (also called again when the network is back). */
  async flush(): Promise<void> {
    try { await this.flushGuarded(this.guard()); } catch (e) { if (!(e instanceof SessionChanged)) throw e; }
  }

  private async flushGuarded(check: () => void): Promise<void> {
    check();
    if (this.unsupported) return;
    if (this.flushing) { this.again = true; return; }
    this.flushing = true;
    try {
      for (let tries = 0; this.s.dirty && this.s.local && tries < MAX_TRIES; tries++) {
        const sent = this.s.local;
        const mark = this.edits;
        check();
        const res = await this.api.put(sent, this.s.server?.rev ?? 0).catch((): PutResult => ({ error: 'offline' }));
        check();
        if ('error' in res && res.unsupported) { this.unsupported = true; this.set(this.s.local, 'unsupported'); break; }
        if ('ok' in res) {
          const later = this.edits !== mark;
          this.s = { server: res.desk, local: later ? { ...this.s.local!, rev: res.desk.rev } : res.desk, dirty: later, auto: false };
          this.set(this.s.local, '');
          if (later) { tries--; continue; }
          break;
        }
        if ('conflict' in res) {
          // another device was first: mine goes on top of theirs (an automatic first desk gives way to theirs)
          const theirs = res.desk;
          const lost: DeskItem[] = [];
          const mine = this.s.auto ? theirs : mergeDesk(this.s.server, this.s.local!, theirs, lost);
          this.s = { server: theirs, local: mine, dirty: !this.s.auto, auto: false };
          this.lose(lost);
          this.set(this.s.local, '');
          continue;
        }
        if (res.fatal && res.rejected?.length) {
          // only these addresses cannot be pinned (the share was withdrawn, the object is gone): they are taken out, every
          // other edit - the order, the names, the other pins - is sent again
          this.s = { ...this.s, local: withoutAddrs(this.s.local!, res.rejected) };
          this.set(this.s.local, res.error);
          continue;
        }
        if (res.fatal) {
          // refused for good (too big, not a desk): the edit is dropped, the server copy comes back; the text of notes the
          // server does not have goes to the notice, so nothing typed is lost
          const texts = noteTexts(this.s.local!, this.s.server);
          if (texts.length) this.notice = [this.notice, `The server refused the desk (${res.error}). Your text: ${texts.map((t) => `“${t}”`).join('; ')}`].filter(Boolean).join('\n');
          this.s = { ...this.s, local: this.s.server, dirty: false, auto: false };
          this.set(this.s.local, res.error);
          break;
        }
        this.set(this.s.local, res.error);
        break;
      }
    } finally {
      this.flushing = false;
      if (this.again && !this.disposed) { this.again = false; void this.flush(); }
    }
  }
}
