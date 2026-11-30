// SPDX-License-Identifier: AGPL-3.0-or-later
// ext/1 shell, navigation F14e.1 (SPEC §3.6a п. 9): the apps of CO Web in the centre of the window. F17a.1 (SPEC §3.6c
// п. 4): the bar on top is the shell's strip "← | ⌂ | ▭ | name" over every open object (NavStrip.tsx, drawn by the
// shell); Back of the browser or of Android and Esc leave an app. An app that is left is not destroyed: its iframe is hidden and keeps its state, so switching back
// is instant; the last 3 (phone) or 5 (computer) stay alive (appStack.ts). No window manager of its own: on a computer
// the windows of CO Desktop are the windows of the system (F14e.2).
import { useCallback, useEffect, useRef, useState } from 'react';
import { appKey, findPage, mountOrder, type AppRef } from './appStack';
import type { ModuleInfo } from './extBridge';
import { ModuleFrame, type CoreCalls } from './ModuleSlot';
import { APP_EVENTS_MS, APP_REFRESH, takeAppEvents } from './appEvents';
import { dbAppEvents } from './dbapi';
import { useInterval } from './hooks';

/**
 * F14b-1/F14b-2: an action in an app of my environment (by an agent, or by my Run on its card) refreshes the open pages
 * of that app and its tray chip. Shell keeps this on while an app is alive or a tray chip of a module with actions is
 * shown; the first poll goes at once (an action right after opening is not missed) and the cursor survives pauses.
 */
export function useAppEvents(enabled: boolean) {
  const cursor = useRef(-1);
  const polling = useRef(false);
  const poll = useCallback(() => {
    if (polling.current) return;
    polling.current = true;
    dbAppEvents(cursor.current).then((r) => {
      const t = takeAppEvents(cursor.current, r);
      cursor.current = t.cursor;
      for (const x of t.refresh) window.dispatchEvent(new CustomEvent(APP_REFRESH, { detail: x }));
    }).catch(() => undefined).finally(() => { polling.current = false; });
  }, []);
  useEffect(() => {
    if (enabled) poll();
  }, [enabled, poll]);
  useInterval(poll, APP_EVENTS_MS, enabled);
}

export default function AppHost({ modules, env, live, current, me, owner, makeCoreCalls, onExit }: {
  modules: ModuleInfo[]; env: string; live: AppRef[]; current: AppRef | null; me?: string; owner: boolean;
  /** core calls of the shell for one page frame: each frame keeps its own session for its life */
  makeCoreCalls: () => CoreCalls | undefined; onExit: () => void;
}) {
  const cur = current ? appKey(current) : '';
  // any ui.page lives here (an app of ▦ or a page linked from the side panel)
  const shown = current ? findPage(modules, current) : null;
  // the window title of CO Web comes back when no app is shown
  const baseTitle = useRef(document.title);
  const seq = useRef(new Map<string, number>());
  // a fresh frame for a page that reloaded itself and was closed ("Open it again")
  const [gen, setGen] = useState<Record<string, number>>({});
  // the session of core calls of every mounted frame (a new factory — another Drive root or environment — starts anew)
  const calls = useRef<{ make: typeof makeCoreCalls; byFrame: Map<string, CoreCalls | undefined> }>({ make: makeCoreCalls, byFrame: new Map() });
  if (calls.current.make !== makeCoreCalls) calls.current = { make: makeCoreCalls, byFrame: new Map() };
  const callsOf = (frameKey: string): CoreCalls | undefined => {
    const by = calls.current.byFrame;
    if (!by.has(frameKey)) by.set(frameKey, makeCoreCalls());
    return by.get(frameKey);
  };
  useEffect(() => {
    if (!current) document.title = baseTitle.current;
  }, [current]);
  // sessions of unloaded frames go with them (a page opened again starts a fresh session)
  const mounted = new Set(live.filter((a) => a.env === env).flatMap((a) => {
    const app = findPage(modules, a);
    return app ? [`${appKey(a)}/${app.m.version}/${app.ui.entry}/${gen[appKey(a)] || 0}`] : [];
  }));
  for (const k of [...calls.current.byFrame.keys()]) if (!mounted.has(k)) calls.current.byFrame.delete(k);
  if (!live.length && !current) return null;
  return (
    <div className={`app-host ${current ? 'on' : ''}`}>
      {current && !shown && (
        <div className="empty">{modules.length ? 'This app is not available (the module is off or not installed).' : 'Loading…'}</div>
      )}
      {/* only pages of the current environment: the core calls of the shell (coreCalls) act in it */}
      {/* the frames never move in the DOM (a moved iframe reloads): order of first mount, not of recency */}
      {mountOrder(live.filter((a) => a.env === env), seq.current).map((a) => {
        const app = findPage(modules, a);
        if (!app) return null;
        const on = appKey(a) === cur;
        const frameKey = `${app.m.version}/${app.ui.entry}/${gen[appKey(a)] || 0}`;
        return (
          <div key={appKey(a)} className="app-slot" hidden={!on}>
            <ModuleFrame key={frameKey} m={app.m} ui={app.ui} me={me} owner={owner} mode="fill"
              coreCalls={callsOf(`${appKey(a)}/${frameKey}`)} extra={{ env: a.env, visible: on }} active={on} onEscape={onExit}
              onReopen={() => setGen((g) => ({ ...g, [appKey(a)]: (g[appKey(a)] || 0) + 1 }))} />
          </div>
        );
      })}
    </div>
  );
}
