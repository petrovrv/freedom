// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.1 (SPEC §3.6c п. 1.5): the desk of the signed-in environment as React state. The browser copy (localStorage) is
// shown at once, the server copy settles with it (deskStore.ts) on start, every minute, when the window comes back and
// when the network does; `build` makes the first desk (default or migration) once the lists it needs are loaded.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { getAuth } from './auth';
import { dbDeskGet, dbDeskPut } from './dbapi';
import { parseDesk, storedHasPages, type Desk, type PageSeed } from './desk';
import { DeskStore, parseStored, type DeskState } from './deskStore';
import { APPEARANCE_EVENT } from './skinSync';

const KEY = (env: string) => `co.desk.${env}`;
const POLL_MS = 60_000;

/** Who is signed in now ('' = nobody): a desk store is made for one account and goes quiet when it changes. */
const accountNow = (): string => { const a = getAuth(); return a.status === 'signed_out' ? '' : `${a.email}|${a.homeEnv}`; };

/** seed (CO Web 0.170.0): the widgets of the first pages of a desk that has none yet (deskWidgets.ts deskSeed) */
export function useDesk(env: string, enabled: boolean, ready: boolean, build: () => Desk | null, seed?: PageSeed) {
  const buildRef = useRef(build);
  buildRef.current = build;
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const seedNow: PageSeed | undefined = seed && { layout: (c) => (seedRef.current ?? seed).layout(c), limits: (t) => (seedRef.current ?? seed).limits(t) };
  const acct = accountNow();
  const store = useMemo(() => new DeskStore(
    {
      get: async () => {
        const r = await dbDeskGet();
        if (!r) return null;
        if ('unsupported' in r) return r;
        return { desk: r.desk ? parseDesk(r.desk, seedNow) : null, upgrade: !!r.desk && !storedHasPages(r.desk) };
      },
      put: async (d, rev) => {
        const r = await dbDeskPut(d, rev);
        if ('ok' in r) { const x = parseDesk(r.desk, seedNow); return x ? { ok: true, desk: x } : { error: 'bad reply' }; }
        if ('conflict' in r) { const x = parseDesk(r.desk, seedNow); return x ? { conflict: true, desk: x } : { error: 'bad reply' }; }
        return r;
      },
    },
    {
      load: () => { try { return parseStored(localStorage.getItem(KEY(env)), seedNow); } catch { return parseStored(null); } },
      save: (s) => { try { localStorage.setItem(KEY(env), JSON.stringify(s)); } catch { /* private mode */ } },
    },
    () => buildRef.current(),
    accountNow,
  ), [env, acct]); // eslint-disable-line react-hooks/exhaustive-deps
  // the store of the account that has left must not send or merge anything any more
  const prevStore = useRef<DeskStore | null>(null);
  useEffect(() => {
    if (prevStore.current && prevStore.current !== store) prevStore.current.dispose();
    prevStore.current = store;
  }, [store]);
  const state: DeskState = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    if (!enabled) return;
    const sync = () => void store.load();
    if (ready) sync();
    const t = setInterval(() => { if (!document.hidden) sync(); }, POLL_MS);
    const vis = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('online', sync);
    window.addEventListener(APPEARANCE_EVENT, sync);
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); window.removeEventListener('online', sync); window.removeEventListener(APPEARANCE_EVENT, sync); document.removeEventListener('visibilitychange', vis); };
  }, [store, enabled, ready]);
  const edit = useCallback((fn: (d: Desk) => Desk) => store.edit(fn), [store]);
  /** Replaces the whole desk (Settings → Reset desk): the migration again, nothing else is touched. */
  const replace = useCallback((next: Desk) => store.edit((d) => ({ ...next, rev: d.rev })), [store]);
  return { ...state, edit, replace, dismissNotice: store.dismissNotice };
}
