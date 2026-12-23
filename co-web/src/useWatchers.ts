// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useEffect, useState } from 'react';
import { dbWatchers } from './dbapi';
import { useInterval } from './hooks';
import { applyOverrides, parseWatchers, watcherKey as key, type PauseOverride, type Watcher } from './watcherModel';
const POLL_MS = 60000;
const IDLE_POLL_MS = 5 * 60000;
/** how long the person's own pause of a schedule watcher is shown before the server must have seen schedules.json */
const OVERRIDE_MS = 5 * 60000;

/** Pause or resume one watcher: a module's through the server, a schedule's by its switch in schedules.json (the shell
 *  writes it on Drive). Returns an error to show, or null. */
export type SchedulePause = (w: Watcher, paused: boolean) => Promise<string | null>;

export interface WatcherState {
  list: Watcher[];
  refresh: () => Promise<void>;
  /** remember the person's own pause until the server shows it */
  hold: (w: Watcher, paused: boolean) => void;
}

/** The watchers of this person, refreshed every minute while the page is visible (no poll when there are no modules with
 *  watchers and no project has a watcher schedule). */
export function useWatchers(enabled: boolean, hasWatchers: boolean): WatcherState {
  const [list, setList] = useState<Watcher[]>([]);
  const [over, setOver] = useState<ReadonlyMap<string, PauseOverride>>(() => new Map());
  const refresh = useCallback(async () => {
    const j = await dbWatchers();
    if (j) setList(parseWatchers(j));
  }, []);
  const hold = useCallback((w: Watcher, paused: boolean) => {
    setOver((m) => new Map(m).set(key(w), { paused, until: Date.now() + OVERRIDE_MS }));
  }, []);
  const schedules = list.some((w) => w.kind === 'schedule');
  useEffect(() => { if (enabled) void refresh(); }, [enabled, hasWatchers, refresh]);
  // with none yet the list is still asked now and then: a schedule marked "watcher": true later shows up without a reload
  useInterval(() => { void refresh(); }, hasWatchers || schedules ? POLL_MS : IDLE_POLL_MS, enabled);
  // a module switched off may still be in the last answer: its watchers go with it; schedule watchers come from projects
  const shown = hasWatchers ? list : list.filter((w) => w.kind === 'schedule');
  return { list: applyOverrides(shown, over, Date.now()), refresh, hold };
}

