// SPDX-License-Identifier: AGPL-3.0-or-later
// Fixture of the desk (CO Web 0.170.0) for tests/desk-widgets.test.mjs: the real DeskPage, useDesk and DeskStore against a
// db.php answered by the test (desk_get / desk_put / recent_chats / search_chats / obj_get), a module with a widget.
// ?skin=grunge - Grunge Home; ?old=1 - the server keeps a desk of 0.168 (no pages).
import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import '../src/styles.css';
import '../src/amber.css';
import '../src/grunge.css';
import { applySkin, SKINS } from '../src/skins';
import DeskPage from '../src/DeskPage';
import { addPin, deskAddr, deviceClass, migrateDesk, removePin, type Desk } from '../src/desk';
import { allWidgets, deskSeed } from '../src/deskWidgets';
import { useOwnWidgets } from '../src/useOwnWidgets';
import type { NavCtx } from '../src/deskUi';
import type { ModuleInfo } from '../src/extBridge';
import { useMediaNarrow } from '../src/hooks';
import { useDesk } from '../src/useDesk';
import type { Project } from '../src/types';

const q = new URLSearchParams(location.search);
if (q.get('skin')) applySkin(SKINS.find((s) => s.id === q.get('skin')));
const ENV = 'design-test';
const projects = ['University notes', 'Exam preparation', 'Software for Mac', 'Personal'].map((title, i) => ({ projectId: 'p' + i, title, archived: false, environmentId: ENV })) as Project[];
const cal: ModuleInfo = {
  id: 'calendar-x', version: '1.0.0', title: 'Agenda', description: 'Upcoming events', enabled: true, standard: true, permissions: ['ui.navigate'], uiOps: [], personal: null,
  ui: [{ slot: 'ui.widget', id: 'next', entry: 'ui/widget.html', title: 'Upcoming', icon: '📅', size: { min: [2, 1], max: [8, 4], default: [4, 2] }, default: true }],
};
const modules = q.get('nomod') ? [] : [cal];
const w = window as unknown as { openedChat?: string; openedAddr?: string };

function App() {
  const narrow = useMediaNarrow();
  const cls = deviceClass(narrow);
  // CO Web 0.171.0: the person's own widgets come from the user op own_widgets (answered by the test)
  const own = useOwnWidgets(ENV, true);
  const specs = useMemo(() => allWidgets(modules, own), [own]);
  const seed = deskSeed(specs);
  const build = (): Desk => migrateDesk({ env: ENV, apps: [], household: false, projects: projects.map((p) => ({ id: p.projectId, env: ENV })), seed });
  const desk = useDesk(ENV, true, true, build, seed);
  const nav: NavCtx = {
    env: ENV, open: (a) => { w.openedAddr = a; }, openPath: () => {}, pinned: () => true,
    pin: (a, on) => desk.edit((d) => (on ? (addPin(d, a) as { desk: Desk }).desk : removePin(d, a))), properties: () => {}, copyLink: () => {},
  };
  const label = (a: string) => a.split('/').pop() || a;
  return (
    <div className="shell" style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div className="center" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <DeskPage desk={desk.desk} cls={cls} error={desk.error} ctx={nav} info={(a) => ({ icon: a.includes('/project/') ? '📁' : '⏳', label: label(a), kind: 'app' })}
          count={() => ''} onEdit={desk.edit} onSwipeUp={() => { document.body.dataset.all = '1'; }}
          newChat={{ projects: [], guess: () => null, start: async () => {} }}
          widgets={{ env: ENV, projects, specs, me: ENV, openChat: (p, c) => { w.openedChat = p + '/' + c; }, openProject: (p) => { w.openedChat = 'project:' + p; } }} />
      </div>
    </div>
  );
}
void deskAddr;
createRoot(document.getElementById('root')!).render(<MemoryRouter><App /></MemoryRouter>);
