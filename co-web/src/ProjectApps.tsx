// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.3 (SPEC §3.6c п. 5.4): in the folder of a project in the Explorer the shortcuts of its apps come first - the apps linked
// to it (a link "<module>.app-for" or "co.app-for", confirmed) that this reader reads in full. A shortcut gives no access: what it
// shows is the card the server gives this reader, and a closed or missing app is not listed at all.
import { appsOfProject } from './appLinks';
import { kindIcon, type Info } from './deskItems';
import type { NavCtx } from './deskUi';
import { useObjLinks } from './LinksSection';
import { useCard } from './ObjChips';

function AppShortcut({ addr, ctx, info }: { addr: string; ctx: NavCtx; info: Info | null }) {
  const card = useCard(addr);
  if (card === null || (card && (card.status !== 'live' || card.level < 4))) return null;
  const icon = (card as { photo?: string } | undefined)?.photo || info?.icon || kindIcon('app');
  const label = card?.fn || info?.label || '…';
  return (
    <button type="button" className="ex-app" role="listitem" title={`${label}: open the app`} onClick={() => ctx.open(addr)}>
      <span aria-hidden="true">{icon}</span> <span>{label}</span>
    </button>
  );
}

export default function ProjectApps({ addr, ctx, info }: { addr: string; ctx: NavCtx; info: (addr: string) => Info | null }) {
  const rows = useObjLinks(addr);
  const apps = rows ? appsOfProject(rows) : [];
  if (!apps.length) return null;
  return (
    <div className="ex-apps" role="list" aria-label="Apps of this project">
      {apps.map((a) => <AppShortcut key={a} addr={a} ctx={ctx} info={info(a)} />)}
    </div>
  );
}
