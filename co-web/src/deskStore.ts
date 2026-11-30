// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.5, 2): the copy of the desk in this browser and its way to the server. Offline the last copy
// is shown and edits wait; a put carries the revision it was made from (the server refuses another one with the stored
// copy), and a conflict is merged by address (desk.ts mergeDesk: adding and removing beat reordering) and sent again.
// The first desk - the default of a new environment or the migration of an existing one - is built by the caller when
// nothing is stored anywhere, and is dropped for the stored one if another device made its desk first.
// No React and no network of its own (the api is given): node src/desk.selftest.ts.
import { mergeDesk, parseDesk, type Desk } from './desk.ts';
import { normalizeAddr } from './objAddr.ts';

/** error + fatal: refused for good; rejected: the addresses the server refused to pin (the rest of the put is good) */
export type PutResult = { ok: true; desk: Desk } | { conflict: true; desk: Desk } | { error: string; fatal?: boolean; rejected?: string[] };
export interface DeskApi {
  /** null: the server could not be reached; desk null: the environment has no desk yet */
  get(): Promise<{ desk: Desk | null } | null>;
  put(desk: Desk, expectRev: number): Promise<PutResult>;
}
/** What the browser keeps: the last copy of the server, my copy, whether mine has edits the server has not seen. */
export interface Stored { server: Desk | null; local: Desk | null; dirty: boolean; auto: boolean }
export interface DeskStorage { load(): Stored; save(s: Stored): void }
export interface DeskState { desk: Desk | null; /** nothing waits to be sent */ synced: boolean; /** last problem, '' = none */ error: string }

const MAX_TRIES = 4;
const keyOf = (a: string): string => { try { return normalizeAddr(a); } catch { return a; } };

export function parseStored(raw: string | null): Stored {
  const none: Stored = { server: null, local: null, dirty: false, auto: false };
  if (!raw) return none;
  try {
    const r = JSON.parse(raw) as Record<string, unknown>;
    const local = parseDesk(r.local);
    const server = parseDesk(r.server);
    return { server, local, dirty: !!local && r.dirty === true, auto: !!local && r.auto === true };
  } catch { return none; }
}

export class DeskStore {
  private s: Stored;
  private st: DeskState;
  private subs = new Set<() => void>();
  private flushing = false;
  private again = false;
  private edits = 0;

  private api: DeskApi;
  private storage: DeskStorage;
  private build: () => Desk | null;

  constructor(api: DeskApi, storage: DeskStorage, build: () => Desk | null) {
    this.api = api;
    this.storage = storage;
    this.build = build;
    this.s = storage.load();
    this.st = { desk: this.s.local, synced: !this.s.dirty, error: '' };
  }

  subscribe = (f: () => void): (() => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  getSnapshot = (): DeskState => this.st;

  private set(desk: Desk | null, error = this.st.error): void {
    this.st = { desk, synced: !this.s.dirty, error };
    this.storage.save(this.s);
    this.subs.forEach((f) => f());
  }

  /** Reads the server copy and settles it with mine; builds the first desk when nobody has one and `build` is ready. */
  async load(): Promise<void> {
    const r = await this.api.get().catch(() => null);
    if (!r) { this.set(this.s.local, this.s.local ? '' : 'offline'); return; }
    if (r.desk) {
      const theirs = r.desk;
      if (this.s.dirty && this.s.local && !this.s.auto) {
        this.s = { server: theirs, local: mergeDesk(this.s.server, this.s.local, theirs), dirty: true, auto: false };
      } else {
        this.s = { server: theirs, local: theirs, dirty: false, auto: false };
      }
      this.set(this.s.local, '');
      if (this.s.dirty) await this.flush();
      return;
    }
    // nobody has a desk: mine (made offline or by the default earlier) or the first one
    this.s = { ...this.s, server: null };
    const first = this.s.local ?? this.build();
    if (!first) { this.set(null, ''); return; }
    this.s = { server: null, local: { ...first, rev: 0 }, dirty: true, auto: this.s.local ? this.s.auto : true };
    this.set(this.s.local, '');
    await this.flush();
  }

  /** An edit of mine (the result of a function of desk.ts); it is shown at once and sent in the background. */
  edit(fn: (d: Desk) => Desk): void {
    const cur = this.s.local;
    if (!cur) return;
    this.edits++;
    this.s = { ...this.s, local: fn(cur), dirty: true, auto: false };
    this.set(this.s.local);
    void this.flush();
  }

  /** Sends what waits (also called again when the network is back). */
  async flush(): Promise<void> {
    if (this.flushing) { this.again = true; return; }
    this.flushing = true;
    try {
      for (let tries = 0; this.s.dirty && this.s.local && tries < MAX_TRIES; tries++) {
        const sent = this.s.local;
        const mark = this.edits;
        const res = await this.api.put(sent, this.s.server?.rev ?? 0).catch((): PutResult => ({ error: 'offline' }));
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
          const mine = this.s.auto ? theirs : mergeDesk(this.s.server, this.s.local!, theirs);
          this.s = { server: theirs, local: mine, dirty: !this.s.auto, auto: false };
          this.set(this.s.local, '');
          continue;
        }
        if (res.fatal && res.rejected?.length) {
          // only these addresses cannot be pinned (the share was withdrawn, the object is gone): they are taken out, every
          // other edit - the order, the names, the other pins - is sent again
          const bad = new Set(res.rejected.map(keyOf));
          const keep = (a: string) => !bad.has(keyOf(a));
          const l = this.s.local!;
          this.s = { ...this.s, local: { ...l, pins: l.pins.filter((p) => keep(p.addr)), taskbar: l.taskbar.filter(keep),
            layout: { phone: l.layout.phone.filter(keep), pc: l.layout.pc.filter(keep) } } };
          this.set(this.s.local, res.error);
          continue;
        }
        if (res.fatal) {
          // refused for good (too big, not a desk): the edit is dropped, the server copy comes back
          this.s = { ...this.s, local: this.s.server, dirty: false, auto: false };
          this.set(this.s.local, res.error);
          break;
        }
        this.set(this.s.local, res.error);
        break;
      }
    } finally {
      this.flushing = false;
      if (this.again) { this.again = false; void this.flush(); }
    }
  }
}
