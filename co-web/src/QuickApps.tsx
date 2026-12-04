// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef } from 'react';
import { getToken } from './auth';
import { deviceModules } from './ModuleSlot';
import { deviceCaller, shellApps, THEME_VARS, type ModuleInfo, type ShellApp } from './extBridge';

/** Module-declared shortcuts. Native calls still verify this window's signed-in identity. */
export default function QuickApps({ modules, onOpen }: { modules: ModuleInfo[]; onOpen: (app: ShellApp) => void }) {
  const opening = useRef(false);
  const launch = async (app: ShellApp) => {
    if (opening.current) return;
    const dev = deviceModules();
    const op = app.ui.launchOp;
    if (!dev?.moduleOp || !op || !app.m.device?.ops.includes(op)) { onOpen(app); return; }
    opening.current = true;
    try {
      const css = getComputedStyle(document.documentElement);
      const theme = Object.fromEntries(THEME_VARS.map((v) => [v, css.getPropertyValue(v).trim()]));
      await dev.moduleOp(app.m.id, op, { theme }, deviceCaller(getToken()));
    } catch (e) { window.alert(e instanceof Error ? e.message : String(e)); }
    finally { opening.current = false; }
  };
  useEffect(() => {
    const open = () => {
      const app = shellApps(modules).find((a) => a.ui.role === 'assistant');
      if (app) onOpen(app); else window.alert('Личный помощник пока не установлен.');
    };
    window.addEventListener('co-open-assistant', open);
    return () => window.removeEventListener('co-open-assistant', open);
  }, [modules, onOpen]);
  return <>{shellApps(modules).filter((a) => a.ui.quickAccess).map((a) =>
    <button key={`${a.m.id}/${a.ui.id}`} className="icon-btn" aria-label={a.ui.label || a.ui.title}
      title={a.ui.label || a.ui.title} onClick={() => void launch(a)}>{a.ui.icon || '▫'}</button>)}</>;
}
