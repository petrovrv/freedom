// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.171.0: the person's own desk widgets as entries of the widget list (ownWidgets.ts). Loaded on start, when the
// window comes back, every few minutes and at once when the person's agent changed the appearance (skinSync.ts event);
// the last answer is kept in the browser so the desk draws them before the server answers.
import { useEffect, useState } from 'react';
import { dbOwnWidgets } from './dbapi';
import { ownWidgetSpecs, parseOwnWidgets } from './ownWidgets';
import { APPEARANCE_EVENT } from './skinSync';
import type { WidgetSpec } from './deskWidgets';

const KEY = (env: string) => `co.ownWidgets.${env}`;
const POLL_MS = 5 * 60_000;

function cached(env: string): WidgetSpec[] {
  try { return ownWidgetSpecs(parseOwnWidgets(JSON.parse(localStorage.getItem(KEY(env)) || 'null'))); } catch { return []; }
}

export function useOwnWidgets(env: string, enabled: boolean): WidgetSpec[] {
  const [specs, setSpecs] = useState<WidgetSpec[]>(() => cached(env));
  useEffect(() => {
    setSpecs(cached(env));
    if (!enabled || !env) return;
    let live = true;
    const load = async () => {
      const r = await dbOwnWidgets(env);
      if (!live || r === null) return;
      try { localStorage.setItem(KEY(env), JSON.stringify(r)); } catch { /* private mode */ }
      setSpecs(ownWidgetSpecs(parseOwnWidgets(r)));
    };
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    const vis = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener(APPEARANCE_EVENT, load);
    document.addEventListener('visibilitychange', vis);
    return () => { live = false; clearInterval(t); window.removeEventListener(APPEARANCE_EVENT, load); document.removeEventListener('visibilitychange', vis); };
  }, [env, enabled]);
  return specs;
}
