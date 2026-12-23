// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.169.0: the person's look on the server (look-lib.php: user ops look_get / look_put, kv env/<env> look) is the main copy;
// the browser cache of skins.ts paints the first frame and works offline. Changes of another device or of the person's
// agent (app_action appearance) come through the cheap user op app_events (look_put and the agent's actions record an
// event of app `appearance`) and on focus.
// Nothing saved is dropped: a change is first written to the cache as `dirty` and only an answer for exactly that copy
// clears it (a newer edit made while a request was out stays dirty and goes next); a cache from before 0.169.0 (rev 0,
// never synced) is merged into the server copy, not replaced by it; a merge that would give more than 30 own skins is
// not sent, the person deletes one.
import { getAuth } from './auth';
import { dbAppEvents, dbLookGet, dbLookPut } from './dbapi';
import { SKINS_MAX, applySkin, cleanLook, mergeLook, readSkins, selectedSkin, skinsKey, storeSkins, type SkinState } from './skins';

export const LOOK_EVENT = 'co-look-change';
const POLL_MS = 15000;
const queues = new Map<string, Promise<unknown>>();
/** The server copy this page last saw per environment: the base of a three-way merge. */
const synced = new Map<string, SkinState>();
const same = (a: SkinState, b: SkinState) => JSON.stringify([a.selected, a.custom]) === JSON.stringify([b.selected, b.custom]);
const hasOwn = (s: SkinState) => s.custom.length > 0 || s.selected !== 'system';
const TOO_MANY = `Больше ${SKINS_MAX} своих скинов (вместе с сохранёнными на другом устройстве). Удалите лишний — до этого изменения не отправляются.`;

function keep(env: string, state: SkinState) {
  storeSkins(env, state);
  window.dispatchEvent(new CustomEvent(LOOK_EVENT, { detail: env }));
}

/** One sync after another per environment. */
function queued<T>(env: string, f: () => Promise<T>): Promise<T> {
  const run = (queues.get(env) ?? Promise.resolve()).then(f, f);
  queues.set(env, run.catch(() => undefined));
  return run;
}

/**
 * The base a dirty cache was made from: kept in the cache with it (survives a reload), else the server copy seen here at
 * that revision, else nothing known (a cache of before 0.169.0: all its skins count as added here).
 */
function baseOf(env: string, local: SkinState, theirs: SkinState): SkinState {
  if (local.base && local.base.rev === local.rev) return local.base;
  const b = synced.get(env);
  return b && b.rev === local.rev ? b : { selected: theirs.selected, custom: [], rev: theirs.rev };
}
/** Is `env` still the signed-in environment? Checked before every request and after every await (an account switch). */
const current = (env: string) => { const a = getAuth(); return a.status !== 'signed_out' && a.homeEnv === env; };
const plain = (s: SkinState): SkinState => ({ selected: s.selected, custom: s.custom, rev: s.rev ?? 0 });

/** Sends the dirty cache until the server holds it. Returns an error text for the person, or '' (done or offline). */
async function flush(env: string): Promise<string> {
  for (let i = 0; i < 6; i++) {
    if (!current(env)) return '';
    const local = readSkins(env);
    if (!local.dirty) return '';
    if (local.custom.length > SKINS_MAX) return TOO_MANY;
    const r = await dbLookPut(env, { selected: local.selected, custom: local.custom }, local.rev ?? 0);
    if (!current(env)) return '';
    if ('ok' in r || 'conflict' in r) {
      const theirs = cleanLook(r.look) ?? { selected: 'system', custom: [], rev: 0 };
      const now = readSkins(env); // the person may have changed something while the request was out
      if ('ok' in r) {
        synced.set(env, theirs);
        if (same(now, local)) { keep(env, theirs); return ''; }
        keep(env, { ...plain(now), rev: theirs.rev, dirty: true, base: theirs }); // made from what the server holds now
        continue;
      }
      const merged = mergeLook(baseOf(env, now, theirs), now, theirs);
      synced.set(env, theirs);
      keep(env, { ...plain(merged), dirty: true, base: theirs });
      continue;
    }
    return r.fatal ? r.error : ''; // offline: stays dirty in the cache, sent on the next pull
  }
  return 'Оформление менялось одновременно в другом месте; попробуйте ещё раз.';
}

/** The person's change (Settings → Appearance): applied at once, cached as dirty, then sent. Returns an error text, or ''. */
export function saveSkins(env: string, next: SkinState): Promise<string> {
  const cur = readSkins(env);
  // the base stays the server copy the first pending edit was made from
  const base = cur.dirty ? cur.base : (cur.rev ?? 0) > 0 ? plain(cur) : undefined;
  keep(env, { selected: next.selected, custom: next.custom, rev: cur.rev ?? 0, dirty: true, ...(base ? { base } : {}) });
  if (!env) return Promise.resolve('');
  return queued(env, () => flush(env));
}

/** Reads the server copy: takes it, or sends (merging) what waited here - offline edits and skins of before 0.169.0. */
export function pullLook(env: string): Promise<void> {
  if (!env) return Promise.resolve();
  return queued(env, async () => {
    if (!current(env)) return;
    const r = await dbLookGet(env);
    if (!r || !current(env)) return;
    const local = readSkins(env);
    const server = cleanLook(r.look);
    if (!local.dirty && (local.rev ?? 0) === 0 && hasOwn(local)) {
      // never synced (a cache of before 0.169.0): its skins join the server copy (put from revision 0 merges on conflict)
      keep(env, { ...local, rev: 0, dirty: true });
    } else if (!local.dirty) {
      // an answer older than what another tab of this browser has stored meanwhile is not taken
      if (server && (server.rev ?? 0) >= (local.rev ?? 0)) {
        synced.set(env, server);
        if (!same(server, local) || server.rev !== local.rev) keep(env, server);
      }
      return;
    }
    await flush(env);
  }).catch(() => undefined);
}

/** Fired when an appearance action of the person's agent arrived (app_events): the desk and the own widgets load again. */
export const APPEARANCE_EVENT = 'co-appearance-changed';

/** Applies the look of `env` now and keeps it current (other tabs, other devices, the agent). */
export function watchSkin(env: string) {
  const refresh = () => applySkin(selectedSkin(readSkins(env)));
  const storage = (e: StorageEvent) => { if (e.key === skinsKey(env) || e.key === null) refresh(); };
  refresh();
  window.addEventListener('storage', storage);
  let cursor = -1;
  let stopped = false;
  const tick = async () => {
    if (stopped || document.visibilityState === 'hidden' || !env) return;
    try {
      const r = await dbAppEvents(cursor);
      if (stopped || !current(env)) return;
      const first = cursor < 0;
      const seq = typeof r.seq === 'number' ? r.seq : cursor;
      const hit = !first && Array.isArray(r.events) && r.events.some((e: { app?: unknown }) => e?.app === 'appearance');
      cursor = seq;
      // an appearance change elsewhere, or a change of this page that waited offline
      if (hit || readSkins(env).dirty) await pullLook(env);
      // CO Web 0.171.0: the agent may have changed the desk or the own widgets too (useDesk, useOwnWidgets)
      if (hit) window.dispatchEvent(new Event(APPEARANCE_EVENT));
    } catch { /* offline or a server before app events: the focus pull still works */ }
  };
  const onFront = () => { if (document.visibilityState !== 'hidden') void pullLook(env); };
  // the event cursor first, then the copy: a change saved in between is not missed
  void tick().then(() => pullLook(env));
  // vNEXT: no event polling while the tab is hidden; onFront pulls the look on return
  const timer = window.setInterval(() => { if (!document.hidden) void tick(); }, POLL_MS);
  window.addEventListener('focus', onFront);
  document.addEventListener('visibilitychange', onFront);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener('storage', storage);
    window.removeEventListener('focus', onFront);
    document.removeEventListener('visibilitychange', onFront);
    applySkin();
  };
}
