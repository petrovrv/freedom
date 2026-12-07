// SPDX-License-Identifier: AGPL-3.0-or-later
import { waitForReady } from './shellReady';
import { dismissDrawer, drawerOverlays, drawerEscapeBlocked } from './drawerEscape';
import { SkinGlyph } from './SkinGlyph';
import { afterVisit } from './visitDwell';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import { archiveScope, buildChatTree, readTreeOpen, trashDue, trashScope, TRASH_DAYS, treeTitle, writeTreeOpen } from './chatTree';
import { SORT_MODES, compareBy, readSortMode, ts as tsOf, writeSortMode, type SortMode } from './sidebarSort';
import ViewerSplit from './ViewerSplit';
import { Resizer, useColumnWidth } from './Resizer';
import { ChatStatusIcon, ProjectRing, chatStatus, isUnread, useSeenVersion } from './status';
import { dbActivity, dbGatewayWaiting, type ChatActivity } from './dbapi';
import { InboxView, useInbox } from './Inbox';
import { ExplorerServiceFolders, ServiceFolderPage, useFolderCounts } from './ServiceFolders';
import { IncomingPage, RecentPage } from './IncomingFolder';
import { guessProject, INBOX_ID, type GuessProject } from './projectGuess';
import { folderBadge } from './folders';
import { useWatchers, WatcherTray, WatchersView } from './Watchers';
import type { Watcher } from './watcherModel';
import { patchSchedule } from './Schedules';
import { configureFast, fastConfigFromOwner } from './pubsub';
import { Navigate, useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { getToken, refresh, signIn, signOut, type AuthState } from './auth';
import ChatView from './ChatView';
import { WebDevConfirmDialog, useWebDeviceRunner } from './WebDevice';
import { useExtDeviceRunner } from './extDevice';
import { PICKABLE_AGENTS, ENVIRONMENTS, HOST_ID, HOSTS, HOST_PREF_KEY, POLL_ACTIVITY_MS, POLL_HOST_MS, POLL_VERSION_MS, POLL_LISTS_MS, type AgentId, type EnvironmentId, type HostId } from './config';
import { pingSiteAgent, SITE_PING_MS } from './siteAgent';
import { categorize } from './errors';
import { useInterval, useLocalDevice, useMediaNarrow, useWindowWidth } from './hooks';
import { ChatActionDialog, ChatMenu, type ChatAction } from './ChatActions';
import { ProjectActionDialog, ProjectMenu, projectActionsFor, type ProjectAction } from './ProjectActions';

// 0.45.0: chat menu actions by access (move/delete need owner; viewers get no menu)
function chatActionsFor(p: { shareRole?: string }, c: { shareRole?: string }): ChatAction[] {
  if (!p.shareRole) return ['rename', 'title', 'move', 'archive', 'delete'];
  if (p.shareRole === 'editor' || c.shareRole === 'editor') return ['rename', 'title', 'archive'];
  return [];
}
import { allProjectChats, latestChats, moveChatGroup, prefetchChats, purgeTrashedChat, restoreChat, saveProjectMeta, trashChat, updateChatMeta } from './workbench';
import { DriveAuthError, SessionChanged, driveAccount, isStaleError, resetFolderCache, sessionGuard } from './drive';
import { applyIfCurrent, keepNewer, replyCurrent } from './projectSync';
import { loadModuleChat, moduleChatViewer, projectModeDefault, type ModeDecl } from './moduleModes';
import { modesOf } from './moduleStore';
import { importCalls } from './importWriter';
import { LimitsBar } from './Limits';
import SidePanel from './Properties';
import { ChatFolder, ProjectWorkspace } from './FolderContents';
import FamilyPanel from './FamilyPanel';
import Explorer from './Explorer';
import DeskPage from './DeskPage';
import { allWidgets, deskSeed } from './deskWidgets';
import { useOwnWidgets } from './useOwnWidgets';
import AllPanel from './AllPanel';
import { NavStrip, RecentsPanel, type RecentCard } from './NavStrip';
import SettingsPage from './SettingsPage';
import { addPin, defaultDesk, deskAddr, isOnTaskbar, isPinned, migrateDesk, pinTaskbar, removePin, targetOf, type Desk, deviceClass, PHONE_MAX_WIDTH } from './desk';
import Taskbar from './Taskbar';
import QuickApps from './QuickApps';
import ProjectApps from './ProjectApps';
import { notifyLinksChanged, useObjLinks } from './LinksSection';
import { targetsOfApp } from './appLinks';
import { altSlot, altTargets, isMacPlatform, moveInList, readTaskbarMin, TASKBAR_CHANGED, taskbarEntries, taskbarMode } from './taskbarPlan';
import { CORE_FOLDERS, infoOf, type Info } from './deskItems';
import { useDesk } from './useDesk';
import { CO_AUTO, PUSH_OPEN_EVENT } from './pushOpen';
import { dropRecent, loadRecents, placeAddr, placeOf, planOfAddr, readDrawerOn, recentKey, saveRecents, touchRecent, writeDrawerOn, type RecentItem } from './recent';
import { canGoBack, ESC_TAKERS, isTyping, overlayOnTop } from './navHistory';
import { activateChip, cardCache } from './objOpen';
import { copyObjLink } from './objLink';
import { coAddr, parseAddr } from './objAddr';
import { SystemFolder, SystemPage, ModulesFolder, ModulePage } from './SettingsFolders';
import { OPEN_SETTINGS, systemSection } from './systemSections';
import { moduleIcon } from './Modules';
import { moduleBadges, moduleImg, onModuleBadges, shellApps } from './extBridge';
import { folderChatId, inAgents, isAgentTalk, readExplorerOn, subtreeOf, writeExplorerOn, type ExplorerPath, type MoveDest } from './explorerTree';
import { placeParent } from './chatTree';
import AppHost, { useAppEvents } from './AppHost';
import { trayWantsRefresh } from './appEvents';
import { appKey, findApp, findPage, liveLimit, pruneApps, touchApp, type AppRef } from './appStack';
import { deviceCaller, THEME_VARS, shellOpen, type ShellApp } from './extBridge';
import { deviceModules, MODULES_LOADED, ModuleFrame, ModuleSlots, modulePages, useModuleChatParts, useModules, type PanelLink } from './ModuleSlot';
import type { Chat, ChatEvent, LimitsFile, Mode, OwnerInfo, Project } from './types';

import { SAFE_ID, formatLocal, mapLimit } from './util';
import { autoHost, HOME, ownBridgeWaiting, SITE, type HostPref } from './routing';
import { applyExecutors, autoOrder, HOST_ID_RE, loadCachedExecutors } from './executors';
import { dbModuleCall, dbExecutors, dbAppLinkSync } from './dbapi';
import { HostLight } from './HostLight';
import { aiSearch, chatRefs, openDocument, projectActivity, projectFreshness, type SearchHit } from './search';
import {
  createProject, dbOnlyHost, ensureInboxProject, discoverRoot, validateTree, hostHealth, listChats, listProjects, listProjectsFast, loadHost, readLimits, readOwner,
  unregisteredBridgeProjects, type HostDirs, type Root,
} from './workbench';

import { useBridgeWatch } from './bridgeWatch';
import { ShareDialog } from './ShareDialog';
import MacOffer from './MacOffer';
import { closePanel, openPanel, togglePanel, useChatPanel } from './chatPanel';
import { dropShare, latestShare, type SharedItem } from './share';
import { gateway, projectConfidential } from './gateway';

type Signed = Exclude<AuthState, { status: 'signed_out' }>;


// 0.161.0: chats active in the last 3 days get their browser copy refreshed in the background (at most every 2 min,
// when the page is idle), so opening one shows it at once and asks the database only for what changed.
let lastPrefetch = 0;
function prefetchActive(list: Chat[]): void {
  if (Date.now() - lastPrefetch < 120_000 || (typeof document !== 'undefined' && document.hidden)) return;
  lastPrefetch = Date.now();
  const since = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  const active = list.filter((c) => !c.draft && !c.archived && !c.trashedUtc && (c.updatedUtc || '') >= since)
    .sort((a, b) => (b.updatedUtc || '').localeCompare(a.updatedUtc || '')).slice(0, 8);
  if (!active.length) return;
  const run = () => void prefetchChats(active);
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(run, { timeout: 10_000 });
  else setTimeout(run, 3000);
}

export default function Shell({ auth }: { auth: Signed }) {
  useBridgeWatch();
  useWebDeviceRunner(auth.email); // 0.49.0: this browser as a device
  useExtDeviceRunner(auth.email); // 0.62.0: CO in the browser extension panel: the panel as a browser_* device
  const params = useParams();
  const navigate = useNavigate();
  const pathname = useLocation().pathname;
  // F10: a page (ui.page) of a module: /e/:env/m/:moduleId/:pageId
  const modulePageRoute = params.moduleId && params.pageId ? { moduleId: params.moduleId, pageId: params.pageId } : null;
  const env = params.env as EnvironmentId;
  const projectId = params.projectId;
  const chatId = params.chatId;
  const authOk = auth.status === 'signed_in';

  const [root, setRoot] = useState<Root | null>(null);
  const rootRef = useRef(root);
  rootRef.current = root;
  const waitRoot = () => waitForReady(() => rootRef.current, 20_000, sessionGuard());
  const [hosts, setHosts] = useState<Record<string, HostDirs> | null>(null);
  const [owners, setOwners] = useState<Record<string, OwnerInfo | null>>({});
  const [limitsByHost, setLimitsByHost] = useState<Record<string, LimitsFile | null>>({});
  // S2 (0.98.0): the executor is chosen automatically (routing.autoHost) unless set by hand in Host and devices.
  const [hostPref, setHostPrefState] = useState<HostPref>(() => {
    const v = localStorage.getItem(HOST_PREF_KEY);
    // F12: any executor id (the server's list may come after the first render)
    return v && (HOSTS.some((h) => h.id === v) || HOST_ID_RE.test(v)) ? (v as HostPref) : 'auto';
  });
  const setHostPref = (p: HostPref) => {
    localStorage.setItem(HOST_PREF_KEY, p);
    setHostPrefState(p);
  };
  const setHostId = (id: HostId) => setHostPref(id as HostPref);
  // 12.11: auto = Home while its Bridge is online (any device), else the Site
  const localDevice = useLocalDevice();
  // F12 (SPEC §3.1a): executors from the server (db.php op executors), in the order auto tries them for this environment
  const [execOrder, setExecOrder] = useState<string[]>(() => {
    loadCachedExecutors();
    return autoOrder();
  });
  const autoIds = execOrder.filter((id) => !hosts || hosts[id]);
  // a hand-picked executor that is gone, switched off or not serving this environment falls back to auto
  const prefOk = hostPref === 'auto' || HOSTS.some((h) => h.id === hostPref);
  const hostId = (!prefOk || hostPref === 'auto' ? autoHost(owners, localDevice, autoIds) : hostPref) as HostId;
  // 0.110.0: CO Desktop on the Bridge PC waits for its own Bridge while it is briefly out: no handover, no failover
  const waitOwn = (!prefOk || hostPref === 'auto') && ownBridgeWaiting(owners, localDevice, autoIds) === hostId;
  const host = hosts?.[hostId] || null;
  const owner = owners[hostId] ?? null;
  const limits = limitsByHost[hostId] ?? null;
  const [fatal, setFatal] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  // 0.154.0: edits of the list (rename, archive, create, delete) count as generations; a Drive listing that was on its way meanwhile is not applied over them
  const projGen = useRef(0);
  const projSeq = useRef(0);
  const mutateProjects: typeof setProjects = (v) => { projGen.current++; setProjects(v); };
  const [chats, setChats] = useState<Chat[] | null>(null);
  const chatReadGeneration = useRef(0);
  const preloadedModuleChats = useRef<{ projectId: string; folderId: string; chats: Chat[] } | null>(null);
  // F15.1: the project whose chats `chats` holds (null while the open project's list loads)
  const [chatsPid, setChatsPid] = useState<string | null>(null);
  // F15.1: Explorer view of the left panel (0.128.0: the default; ☰ → Tree view) and the chats of the other projects it shows
  const [explorerOn, setExplorerOnState] = useState(readExplorerOn);
  // 0.130.0: the project of the Explorer folder shown; the composer warns when the open chat is elsewhere
  const [exFolderProject, setExFolderProject] = useState('');
  const setExplorerOn = (on: boolean) => {
    writeExplorerOn(on);
    setExplorerOnState(on);
  };
  const [exChats, setExChats] = useState<Record<string, { at: number; list: Chat[] }>>({});
  const exLoading = useRef(new Set<string>());
  // 0.40.0: rerender after a tree node is collapsed/expanded (state lives in localStorage)
  const [, setTreeOpenTick] = useState(0);
  // 0.50.0: the active project's chat list collapses on a click on the project; reset when the project changes
  const [projectCollapsed, setProjectCollapsed] = useState(false);
  useEffect(() => {
    setProjectCollapsed(false);
  }, [projectId]);
  const [filter, setFilter] = useState('');
  // 0.83.0: sort order of projects and chats (sidebarSort.ts)
  const [sortMode, setSortModeState] = useState<SortMode>(readSortMode);
  const setSortMode = (m: SortMode) => {
    writeSortMode(m);
    setSortModeState(m);
  };
  const [leftOpen, setLeftOpen] = useState(false);
  // F17a.1 (SPEC §3.6c п. 7): the left drawer (projects and chats) is a switch in ☰, off by default
  const [drawerOn, setDrawerOnState] = useState(readDrawerOn);
  const setDrawerOn = (on: boolean) => {
    writeDrawerOn(on);
    setDrawerOnState(on);
    if (!on) setLeftOpen(false);
  };
  // 0.86.0: ☰ menu (navigation, account). 0.128.0: the side panel (Properties of a folder, System, the family room;
  // chatPanel.ts) instead of the right panel with tabs
  const [menuOpen, setMenuOpen] = useState(false);
  const { panel, nonce: panelNonce, pinned: panelPinned, familyUnread } = useChatPanel();
  // 0.90.3: an open drawer (narrow screens) holds one history entry, so the phone's Back closes it;
  // closing it otherwise (✕, scrim) drops that entry again
  const drawerOpen = leftOpen || !!panel;
  const drawerTrigger = useRef<HTMLElement | null>(null);
  const panelTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (panel) panelTrigger.current = document.activeElement as HTMLElement | null;
  }, [panelNonce]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      const { side, left } = drawerOverlays();
      const overlay = document.querySelector(side ? 'aside.right.side' : 'aside.left.open');
      const blocked = drawerEscapeBlocked(document.querySelectorAll(ESC_TAKERS + ', [role="dialog"], dialog[open]'), overlay);
      dismissDrawer(e, side || left, isTyping(e.target), blocked,
        () => { if (side) return closePanel(); setLeftOpen(false); return true; },
        () => {
          const trigger = (side ? panelTrigger : drawerTrigger).current;
          if (trigger?.isConnected) trigger.focus();
          else if (!side) {
            // The menu item unmounts when selected. Reopen its menu before restoring focus.
            setMenuOpen(true);
            requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-projects-drawer]')?.focus());
          } else document.querySelector<HTMLElement>('.app-menu > button')?.focus();
        });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [leftOpen, panel, panelPinned]);
  useEffect(() => {
    if (!drawerOpen || !window.matchMedia('(max-width: 1100px)').matches) return;
    if (!window.history.state?.coDrawer) window.history.pushState({ ...window.history.state, coDrawer: true }, '');
    const onPop = () => {
      setLeftOpen(false);
      // unsaved edits kept: the panel stays, and so does the entry Back closes it with
      if (!closePanel()) window.history.pushState({ ...window.history.state, coDrawer: true }, '');
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (window.history.state?.coDrawer) window.history.back();
    };
    // 0.128.0: a new page while a drawer stays open (Properties of another chat) gets its own entry, so Back closes the
    // drawer on that page
  }, [drawerOpen, pathname]);
  // 0.90.0: a family push opens /e/<env>?family=1 -> the family room (app 👪)
  const loc = useLocation();
  useEffect(() => {
    if (!new URLSearchParams(loc.search).has('family')) return;
    openPanel('family');
    navigate(loc.pathname, { replace: true, state: CO_AUTO });
  }, [loc.search, loc.pathname, navigate]);
  // 10f: a push about the home server or a backup opens /e/<env>/settings?open=system -> the System folder (F17a.6)
  useEffect(() => {
    if (new URLSearchParams(loc.search).get('open') !== 'system' || !loc.pathname.endsWith('/settings')) return;
    navigate(`${loc.pathname}/system`, { replace: true, state: CO_AUTO });
  }, [loc.search, loc.pathname, navigate]);
  // F17a.6: code without the router (CO Desktop's window.coOpenModules, the model picker) opens a page of Settings
  useEffect(() => {
    const f = (e: Event) => {
      const path = typeof (e as CustomEvent).detail === 'string' ? (e as CustomEvent).detail as string : '';
      navigate(`/e/${encodeURIComponent(env)}/settings${path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : ''}`);
    };
    window.addEventListener(OPEN_SETTINGS, f);
    return () => window.removeEventListener(OPEN_SETTINGS, f);
  }, [env, navigate]);
  const [showNewProject, setShowNewProject] = useState(false);
  const [reconnectErr, setReconnectErr] = useState<string | null>(null);
  const [chatAction, setChatAction] = useState<{ action: ChatAction; chat: Chat } | null>(null);
  const [projectAction, setProjectAction] = useState<{ action: ProjectAction; project: Project } | null>(null);
  // 0.31.0: activity of the env for the status icons (running/queued chats, chats waiting for an answer)
  // 0.52.0: chats stopped while the gateway model was unavailable (F10: the module's op ops.waiting, dbGatewayWaiting)
  const [jobActivity, setJobActivity] = useState<{ running: ChatActivity[]; asking: string[]; gatewayWaiting: string[] } | null>(null);
  // F10: modules (modules_list); their header pages render in ModuleSlots
  const modules = useModules(authOk);
  // 0.131.0: pages of modules that fill parts of the chat folder (ext/1 ui.chatPart)
  useModuleChatParts(modules, auth.homeEnv, !!auth.owner);

  // F14e.1 (SPEC §3.6a п. 9): apps stay alive while hidden (the last 3 on a phone, 5 on a computer), recent ones are
  // icons in the header and the app bar; Back, Esc and "← Chats" leave an app for the page it was opened from
  const navType = useNavigationType();
  const appNow: AppRef | null = useMemo(() => (modulePageRoute ? { env, ...modulePageRoute } : null),
    [env, modulePageRoute?.moduleId, modulePageRoute?.pageId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [liveApps, setLiveApps] = useState<AppRef[]>([]);
  // F14b-2: refresh of app pages and tray chips after an action, also with no app open (a tray chip of a module with actions)
  const trayListens = useMemo(() => trayWantsRefresh(modules), [modules]);
  useAppEvents(authOk && (liveApps.length > 0 || trayListens));
  const { search: locSearch } = useLocation();
  useEffect(() => {
    if (!appNow) return;
    setLiveApps((l) => touchApp(l, appNow, liveLimit(window.matchMedia(`(max-width: ${PHONE_MAX_WIDTH}px)`).matches)));
  }, [appNow, pathname, locSearch, navType]);
  // a page whose module was switched off or removed is unloaded (it stays out of the recent icons by itself); pages of
  // another environment too: the core calls of the shell act in the current one
  // the page shown now comes back when its module is switched on again
  useEffect(() => {
    if (!modules.length) return;
    setLiveApps((l) => {
      const n = pruneApps(l, (a) => a.env === env && !!findPage(modules, a));
      if (!appNow || !findPage(modules, appNow) || n.some((x) => appKey(x) === appKey(appNow))) return n;
      return touchApp(n, appNow, liveLimit(window.matchMedia('(max-width: 760px)').matches));
    });
  }, [modules, env, appNow]);
  // F17a.1 (SPEC §3.6c п. 4.2): Back is the history of the browser; with no page before this one - the desk
  const goBack = useCallback(() => {
    if (canGoBack(window.history.state)) navigate(-1); else navigate(`/e/${env}`, { replace: true });
  }, [env, navigate]);
  const exitApp = goBack;
  const moduleOpening = useRef(false);
  const openApp = useCallback((a: ShellApp) => {
    const dev = deviceModules();
    const op = a.ui.launchOp;
    if (dev?.moduleOp && op && a.m.device?.ops.includes(op)) {
      if (moduleOpening.current) return;
      moduleOpening.current = true;
      const css = getComputedStyle(document.documentElement);
      const theme = Object.fromEntries(THEME_VARS.map((v) => [v, css.getPropertyValue(v).trim()]));
      void dev.moduleOp(a.m.id, op, { theme }, deviceCaller(getToken())).then((result) => {
        const r = result as { ok?: boolean; hint?: string; error?: string } | null;
        if (r?.ok === false) throw new Error(r.hint || r.error || 'Could not open application');
      }).catch((e: unknown) => window.alert(e instanceof Error ? e.message : String(e)))
        .finally(() => { moduleOpening.current = false; });
      return;
    }
    if (a.m.moduleChat) {
      if (moduleOpening.current) return;
      moduleOpening.current = true;
      const from = pathname;
      const checkSession = sessionGuard();
      void dbModuleCall('module_chat', { module: a.m.id }, 120000).then(async (r) => {
        if (!r.ok || typeof r.projectId !== 'string' || typeof r.chatId !== 'string') throw new Error(String(r.message || r.error || 'Could not open module chat'));
        const readyRoot = await waitForReady(() => rootRef.current, 20_000, checkSession);
        const freshProjects = await listProjects(readyRoot, auth.homeEnv, owner);
        const loaded = await loadModuleChat(r.projectId, r.chatId, freshProjects, (p) => listChats(p, auth.homeEnv));
        checkSession();
        // Do not pull someone back after they navigate away while creation is pending.
        if (window.location.pathname !== from) return;
        // Invalidate any poll started before creation and seed the target before changing the URL.
        chatReadGeneration.current++;
        preloadedModuleChats.current = { projectId: loaded.project.projectId, folderId: loaded.project.folderId, chats: loaded.chats };
        mutateProjects(freshProjects);
        setChats(loaded.chats);
        setChatsPid(loaded.project.projectId);
        navigate(`/e/${auth.homeEnv}/p/${r.projectId}/c/${r.chatId}`);
      }).catch((e: unknown) => { if (!(e instanceof SessionChanged)) window.alert(e instanceof Error ? e.message : String(e)); })
        .finally(() => { moduleOpening.current = false; });
      return;
    }
    const desktop = !!(window as unknown as { coDesktop?: unknown }).coDesktop;
    const o = shellOpen(a, env, desktop);
    if (o.target === 'blank') window.open(o.href, '_blank', 'noopener');
    // app to app replaces the entry (Back leaves for where the first came from); so does a choice made in "All" / Recent
    else if (!appNow || appKey(appNow) !== appKey({ env, moduleId: a.m.id, pageId: a.ui.id })) navigate(o.href, { replace: !!appNow || overlayOnTop() });
  }, [env, navigate, appNow, auth.homeEnv, pathname, root, owner]);
  // F15.3 (SPEC §3.6b п. 7): the watchers of the enabled modules - the tray, the menu, the folder; the chat of a watcher is the module's
  const watchers = useWatchers(authOk, modules.some((m) => m.enabled && (m.watchers?.length ?? 0) > 0));
  const openWatcherChat = useCallback((w: Watcher) => {
    // a watcher schedule talks in the chat Bridge runs it in; a module's watcher in the module's own chat
    if (w.kind === 'schedule') {
      if (w.projectId && w.chatId) navigate(`/e/${encodeURIComponent(auth.homeEnv)}/p/${encodeURIComponent(w.projectId)}/c/${encodeURIComponent(w.chatId)}`);
      return;
    }
    const a = shellApps(modules).find((x) => x.m.id === w.module && x.m.moduleChat);
    if (a) openApp(a);
  }, [modules, openApp, navigate, auth.homeEnv]);
  const pauseWatcherSchedule = useCallback(async (w: Watcher, paused: boolean): Promise<string | null> => {
    const p = (projects || []).find((x) => x.projectId === w.projectId && x.environmentId === auth.homeEnv);
    if (!p) return 'the project is not in the list (yet)';
    try {
      await patchSchedule(p.folderId, w.id, { enabled: !paused });
      return null;
    } catch (e) {
      return categorize(e).message;
    }
  }, [projects, auth.homeEnv]);
  useSeenVersion();
  useColumnWidth('--left-w', 'co.leftW', 270, 180, 560);
  useColumnWidth('--right-w', 'co.rightW', 340, 260, 720);
  // 0.25.0: archive (projects and chats are hidden from the lists, not deleted)
  const [showArchivedChats, setShowArchivedChats] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const purging = useRef(new Set<string>()); // F15.2: chats being deleted by the 30-day trash clean-up
  const chatsNow = useRef<Chat[] | null>(null); // F15.2: the newest chat list for the clean-up's re-check
  const [showArchivedProjects, setShowArchivedProjects] = useState(false);
  // CO Web 0.14.0: text/links/files shared from another app (service worker share target)
  const [share, setShare] = useState<SharedItem | null>(null);
  const handledShares = useRef(new Set<string>());

  // Pick up pending shares on mount, focus and when the tab becomes visible
  useEffect(() => {
    const check = () => {
      latestShare()
        .then((s) => {
          if (s && !handledShares.current.has(s.id)) setShare((prev) => (prev?.id === s.id ? prev : s));
        })
        .catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // 29.11 (SPEC §3.4a п. 9a.2a): every person, the owner of the installation included, works only in their own
  // environment; what others share with them comes into it (projects 'shared')
  const envValid = ENVIRONMENTS.some((e) => e.id === env) && env === auth.homeEnv;

  // Bootstrap: locate AI-Workbench and host transport.
  const [bootTry, setBootTry] = useState(0);
  // another Google account: nothing of the previous one's Drive tree stays in the state
  const driveAcct = authOk ? driveAccount() : '';
  useEffect(() => {
    setRoot(null);
    setHosts(null);
    setOwners({});
    setLimitsByHost({});
    setFatal(null);
    // the previous account's project list (and its folder ids) goes too, and no reply still on its way may bring it back
    setProjects(null);
    projSeq.current++;
  }, [driveAcct]);
  useEffect(() => {
    if (!authOk || root) return;
    let bootRetry: number | undefined;
    let cancelled = false; // the effect ran again (account, retry) or the page went: this start is over
    const chk = sessionGuard();
    const live = () => { chk(); if (cancelled) throw new SessionChanged(); };
    (async () => {
      try {
        // 0.154.0: folder ids come from the last visit and are used after Drive confirms them (name, parent, not in the trash);
        // a stale one drops the account's cache and the walk is done again, once
        const open = async () => {
          const r = await discoverRoot(chk);
          await validateTree(r, [HOME, SITE], chk);
          const loaded: Record<string, HostDirs> = {};
          // F12: other executors take their jobs from the database only; no Drive folders are made for them
          await Promise.all(HOSTS.map(async (h) => { loaded[h.id] = h.id === HOME || h.id === SITE ? await loadHost(r, h.id, chk) : dbOnlyHost(h.id); }));
          return { r, loaded };
        };
        let got;
        try { got = await open(); } catch (e) {
          // the remembered ids are dropped only when Drive says they are stale; a network failure, a 5xx or a limit keeps them
          // (the database desk of the next load needs them) and the start is simply tried again later
          if (e instanceof DriveAuthError || e instanceof SessionChanged || !isStaleError(e)) throw e;
          live();
          resetFolderCache(chk);
          got = await open();
        }
        live();
        setFatal(null);
        setRoot(got.r);
        setHosts(got.loaded);
        // the host reads follow the account only: setRoot above re-runs this effect (cancelled = true), which must not drop them
        await readHosts(got.loaded, () => { try { chk(); return true; } catch { return false; } });
      } catch (e) {
        if (e instanceof SessionChanged || cancelled) return;
        setFatal(categorize(e).message);
        // Drive is only one of the sources: the desk of the database stays on screen and the start is tried again
        bootRetry = window.setTimeout(() => setBootTry((n) => n + 1), 30_000);
      }
    })();
    return () => { cancelled = true; window.clearTimeout(bootRetry); };
  }, [authOk, root, bootTry, driveAcct]);

  // 0.154.0: the hosts, owner.json and limits.json of one host all at once; a read still running is not started twice
  const hostsReading = useRef(new Map<string, Promise<void>>());
  async function readHosts(hs: Record<string, HostDirs>, alive: () => boolean = () => true) {
    await Promise.all(Object.entries(hs).map(([id, h]) => {
      const running = hostsReading.current.get(id);
      if (running) return running;
      const p = (async () => {
        const [o, l] = await Promise.all([
          readOwner(h).then((x) => ({ x }), () => null),
          readLimits(h).catch(() => null),
        ]);
        if (!alive()) return; // another account signed in meanwhile
        if (o) setOwners((prev) => ({ ...prev, [id]: newerOwner(prev[id] ?? null, o.x) }));
        if (o) setLimitsByHost((prev) => ({ ...prev, [id]: l }));
      })().finally(() => { hostsReading.current.delete(id); });
      hostsReading.current.set(id, p);
      return p;
    }));
  }
  const refreshOwner = useCallback(async () => {
    if (!hosts || !authOk) return;
    await readHosts(hosts);
  }, [hosts, authOk]); // eslint-disable-line react-hooks/exhaustive-deps
  useInterval(refreshOwner, POLL_HOST_MS, !!hosts && authOk);

  // F12: the executor list and the owner.json copies the Bridges send to the database (a Linux server has no Drive)
  const hostsRef = useRef<Record<string, HostDirs> | null>(null);
  hostsRef.current = hosts;
  const refreshExecutors = useCallback(async () => {
    if (!authOk || !env) return;
    const list = await dbExecutors(env);
    if (!list) return;
    applyExecutors(list);
    setExecOrder((prev) => {
      const next = autoOrder();
      return prev.join(',') === next.join(',') ? prev : next;
    });
    setOwners((prev) => {
      let next = prev;
      for (const e of list) {
        if (!e.owner) continue;
        const o = newerOwner(prev[e.id] ?? null, e.owner);
        if (o !== prev[e.id]) next = { ...next, [e.id]: o };
      }
      return next;
    });
    const fresh = list.filter((e) => !hostsRef.current?.[e.id]);
    if (fresh.length && hostsRef.current) {
      setHosts((prev) => {
        const next = { ...(prev || {}) };
        for (const e of fresh) if (!next[e.id]) next[e.id] = dbOnlyHost(e.id);
        return next;
      });
    }
  }, [authOk, env]);
  useEffect(() => { void refreshExecutors(); }, [refreshExecutors]);
  useInterval(refreshExecutors, POLL_HOST_MS, authOk);

  // The site agent is started on demand by the web server; keep it alive while it is selected.
  const pingSite = useCallback(() => {
    if ((hostId === 'site' || hostPref === 'auto') && authOk) void pingSiteAgent();
  }, [hostId, hostPref, authOk]);
  useEffect(pingSite, [pingSite]);
  // S2: in auto mode the site agent is kept alive too, so that the light and the failover see it
  useInterval(pingSite, SITE_PING_MS, (hostId === 'site' || hostPref === 'auto') && authOk);

  // F10: generic core calls a module page may use (each refused unless its manifest declares the point's permission)
  const projectsRef = useRef<Project[] | null>(null);
  projectsRef.current = projects;
  // navigate changes with every address; the sessions of the page frames must not
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // a factory: every page frame gets its own session of core calls for its life (a hidden app keeps its import session)
  const pageCalls = useCallback(() => (root ? importCalls({
    root, env, projects: () => projectsRef.current,
    onFinished: async (open) => {
      await refreshProjectsRef.current();
      if (open !== undefined) navigateRef.current(open ? `/e/${env}/p/${open}` : `/e/${env}`);
    },
  }) : undefined), [root, env]); // eslint-disable-line react-hooks/exhaustive-deps
  const envNow = useRef(env);
  envNow.current = env;
  const refreshProjects = useCallback(async () => {
    if (!root || !authOk || !envValid) return;
    // 0.154.0: the newest request wins, and a reply is applied only if the person did not edit the list while it was on its way
    // (then it is asked once more); a newer revision already shown is kept
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = { seq: ++projSeq.current, gen: projGen.current };
      try {
        const full = await listProjects(root, env, owner);
        if (envNow.current !== env) return;
        const now = { seq: projSeq.current, gen: projGen.current };
        if (replyCurrent(t, now)) { setProjects((prev) => keepNewer(full, prev)); return; }
        if (t.seq !== now.seq) return; // a newer request answers
      } catch (e) {
        console.warn(e);
        return;
      }
    }
  }, [root, authOk, env, envValid, owner?.projects ? JSON.stringify(owner.projects) : '']); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setProjects(null);
  }, [env]);
  // 0.154.0: the database does not wait for Drive: the list is read at once from the database and the remembered folder ids; the
  // Drive listing (above) follows when Drive is ready and replaces it
  useEffect(() => {
    if (!authOk || !envValid) return;
    const chk = sessionGuard(); // the fast read is applied only while this account and this effect are still the current ones
    let live = true;
    void listProjectsFast(env, owner, chk).then((fast) => {
      applyIfCurrent(() => { chk(); if (!live || envNow.current !== env) throw new SessionChanged(); }, fast, (f) => setProjects((prev) => prev ?? f));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [authOk, envValid, env, driveAcct]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);
  useInterval(refreshProjects, POLL_LISTS_MS, !!root && authOk);
  const refreshProjectsRef = useRef(refreshProjects);
  refreshProjectsRef.current = refreshProjects;
  const refreshJobActivity = useCallback(async () => {
    if (!authOk) return;
    const [a, w] = await Promise.all([dbActivity(env), dbGatewayWaiting(env)]);
    if (a) setJobActivity({ ...a, gatewayWaiting: w.map((x) => x.chatId) });
  }, [authOk, env]);
  useEffect(() => {
    void refreshJobActivity();
  }, [refreshJobActivity]);
  useInterval(refreshJobActivity, 10000, authOk);
  // 0.71.0: what agents wait on (sidebar badge + page); opening a chat marks its items read
  const inbox = useInbox(env, authOk);
  const inboxMark = inbox.mark;
  const folderCounts = useFolderCounts(authOk && env === auth.homeEnv).counts; // 10e: Schedule, Watchers, System
  const inboxItems = inbox.items;
  useEffect(() => {
    if (!chatId || !inboxItems) return;
    const ids = inboxItems.filter((x) => x.chatId === chatId && x.kind !== 'memory' && x.unread).map((x) => x.id);
    if (ids.length) void inboxMark(ids, 'read');
  }, [chatId, inboxItems, inboxMark]);
  const runningByChat = new Map((jobActivity?.running || []).map((r) => [r.chatId, r.state] as const));
  const askingSet = new Set(jobActivity?.asking || []);
  const gatewaySet = new Set(jobActivity?.gatewayWaiting || []);
  const workingByProject = new Map<string, number>();
  for (const r of jobActivity?.running || []) workingByProject.set(r.projectId, (workingByProject.get(r.projectId) || 0) + 1);
  const statusOf = (c: Chat) =>
    chatStatus({
      running: runningByChat.get(c.chatId),
      gateway: gatewaySet.has(c.chatId),
      asking: askingSet.has(c.chatId) && c.chatId !== chatId,
      unread: c.chatId !== chatId && isUnread(c.chatId, c.updatedUtc),
      scheduled: c.title.startsWith('⏰'),
    });
  const shownTitle = (t: string) => t.replace(/^⏰\s*/u, '');
  // 0.83.0: "waiting first" — inbox items (questions, confirmations, failed jobs) and asking chats, then unread answers
  const inboxByChat = new Set<string>();
  const inboxByProject = new Map<string, number>();
  for (const x of inboxItems || []) {
    const main = x.kind !== 'memory' && x.kind !== 'tools';
    if (main && x.chatId) inboxByChat.add(x.chatId);
    if (x.projectId) inboxByProject.set(x.projectId, (inboxByProject.get(x.projectId) || 0) + (main ? 10 : 1));
  }
  const chatWaitRank = (c: Chat) =>
    inboxByChat.has(c.chatId) || askingSet.has(c.chatId) ? 2 : c.chatId !== chatId && isUnread(c.chatId, c.updatedUtc) ? 1 : 0;

  // Projects are listed by their newest chat activity (chat.json changes on every message).
  const [activity, setActivity] = useState<Record<string, string>>({});
  const projectKey = (projects || []).map((p) => p.folderId).join(',');
  const refreshActivity = useCallback(async () => {
    if (!projects?.length || !authOk) return;
    try {
      setActivity(projectActivity(await chatRefs(projects)));
    } catch (e) {
      console.warn('activity', e);
    }
  }, [projectKey, authOk]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void refreshActivity(), [refreshActivity]);
  useInterval(refreshActivity, POLL_ACTIVITY_MS, !!projects?.length && authOk);

  // A new deployment changes the hashed main bundle in index.html. CO Desktop keeps one page open for days,
  // so the page checks and offers a reload instead of running an old version.
  const [updateReady, setUpdateReady] = useState(false);
  const checkVersion = useCallback(async () => {
    const mine = document.querySelector<HTMLScriptElement>('script[src*="/assets/main-"]')?.getAttribute('src');
    if (!mine) return;
    try {
      const html = await (await fetch('/', { cache: 'no-store' })).text();
      const live = /src="([^"]*\/assets\/main-[^"]+\.js)"/.exec(html)?.[1];
      if (live && live !== mine) setUpdateReady(true);
    } catch {
      /* offline: try again later */
    }
  }, []);
  useInterval(checkVersion, POLL_VERSION_MS, !updateReady);

  const [searchStep, setSearchStep] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  async function runSearch() {
    const text = filter.trim();
    if (!text || !projects || searchStep) return;
    setSearchErr(null);
    setSearchHits(null);
    setSearchStep('Starting…');
    try {
      setSearchHits(await aiSearch(projects, text, setSearchStep));
    } catch (e) {
      setSearchErr(categorize(e).message);
    } finally {
      setSearchStep(null);
    }
  }
  function clearSearch() {
    setFilter('');
    setSearchHits(null);
    setSearchErr(null);
  }

  const project = useMemo(() => projects?.find((p) => p.projectId === projectId) || null, [projects, projectId]);

  useEffect(() => {
    chatsNow.current = chats;
  }, [chats]);
  // F15.2: trashed chats of an own project are deleted for good 30 days after deletion, when the project is opened
  useEffect(() => {
    if (!chats || !root || !hosts || !project || project.shareRole || chatsPid !== project.projectId) return;
    const due = trashDue(chats, Date.now()).filter((c) => !purging.current.has(c.chatId));
    if (!due.length) return;
    for (const c of due) purging.current.add(c.chatId);
    void (async () => {
      const done = new Set<string>();
      for (const c of due) {
        try {
          // re-checked right before: restored here since the list was read; a restore elsewhere is caught by the server
          const here = (chatsNow.current || []).find((x) => x.folderId === c.folderId);
          if (!here || !trashDue([here], Date.now()).length) continue;
          if (await purgeTrashedChat(root, here)) done.add(c.folderId);
        } catch (e) {
          console.warn('trash clean-up', c.chatId, e);
        }
      }
      for (const c of due) purging.current.delete(c.chatId);
      if (done.size) setChats((prev) => (prev || []).filter((x) => !done.has(x.folderId)));
    })();
  }, [chats, chatsPid, root, hosts, project]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshChats = useCallback(async () => {
    if (!project || !authOk) return;
    const generation = ++chatReadGeneration.current;
    try {
      const fresh = await listChats(project, env); // 0.48.0: preview-aware
      if (generation !== chatReadGeneration.current) return;
      setChats(fresh);
      setChatsPid(project.projectId);
      prefetchActive(fresh);
    } catch (e) {
      console.warn(e);
    }
  }, [project, authOk, env]);
  useEffect(() => {
    chatReadGeneration.current++;
    const loaded = preloadedModuleChats.current;
    if (loaded && loaded.projectId === project?.projectId && loaded.folderId === project.folderId) {
      setChats(loaded.chats);
      setChatsPid(loaded.projectId);
    } else {
      setChats(null);
      setChatsPid(null);
    }
    preloadedModuleChats.current = null;
    void refreshChats();
    return () => { chatReadGeneration.current++; };
  }, [project?.folderId]); // eslint-disable-line react-hooks/exhaustive-deps
  useInterval(refreshChats, POLL_LISTS_MS, !!project && authOk);

  const chat = useMemo(() => chats?.find((c) => c.chatId === chatId) || null, [chats, chatId]);

  // ---- F17a.1 (SPEC §3.6c): the desk, "All", Recent and the one navigation ----
  const place = useMemo(() => placeOf(pathname, locSearch, env), [pathname, locSearch, env]);
  // by the route of the shell, not by the end of the path: a page of a module may be called "inbox" or "watchers"
  // 0.154.0: the desk needs the database only; what needs Drive (chats, files, new chat) waits for it by its own checks
  const deskFromDb = place.view === 'desk' && projects !== null;
  const inboxRoute = place.view === 'inbox'; // 0.71.0: "Waiting for you"
  // the environment that owns a project (a project shared with me is addressed by its owner's, SPEC §3.6c п. 9)
  const projectEnv = (pid: string) => projects?.find((p) => p.projectId === pid)?.environmentId || env;
  const [allOpen, setAllOpen] = useState(false);
  const [recentsOpen, setRecentsOpen] = useState(false);
  // 0.157.0: the list is of the signed-in account of this environment; another account (or nobody) starts with an empty one
  const recentsKey = auth.email ? recentKey(auth.email, env) : '';
  const [recentsBox, setRecentsBox] = useState<{ key: string; list: RecentItem[] }>(() => ({ key: recentsKey, list: recentsKey ? loadRecents(recentsKey) : [] }));
  if (recentsBox.key !== recentsKey) setRecentsBox({ key: recentsKey, list: recentsKey ? loadRecents(recentsKey) : [] });
  const recents = recentsBox.key === recentsKey ? recentsBox.list : [];
  const setRecents = (fn: (l: RecentItem[]) => RecentItem[]) => {
    if (!recentsKey) return;
    setRecentsBox((b) => {
      const n = fn(b.key === recentsKey ? b.list : []);
      saveRecents(recentsKey, n);
      return { key: recentsKey, list: n };
    });
  };
  const [modulesReady, setModulesReady] = useState(false);
  useEffect(() => {
    const f = () => setModulesReady(true);
    window.addEventListener(MODULES_LOADED, f);
    return () => window.removeEventListener(MODULES_LOADED, f);
  }, []);
  const [, setBadgeTick] = useState(0);
  useEffect(() => onModuleBadges(() => setBadgeTick((n) => n + 1)), []);
  const narrow = useMediaNarrow();
  const cls = deviceClass(narrow);
  // F17a.2 (SPEC §3.6c п. 6): the taskbar of a wide window; a narrower one drops it, nothing else changes
  const winW = useWindowWidth();
  const [tbMin, setTbMin] = useState(readTaskbarMin);
  useEffect(() => {
    const f = () => setTbMin(readTaskbarMin());
    window.addEventListener(TASKBAR_CHANGED, f);
    return () => window.removeEventListener(TASKBAR_CHANGED, f);
  }, []);
  const tbMode = taskbarMode(winW, tbMin);
  const waitingN = (x: { kind: string }) => x.kind !== 'memory' && x.kind !== 'tools';
  const inboxChatN = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of inboxItems || []) if (waitingN(x) && x.chatId) m.set(x.chatId, (m.get(x.chatId) || 0) + 1);
    return m;
  }, [inboxItems]);
  const inboxProjectN = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of inboxItems || []) if (waitingN(x) && x.projectId) m.set(x.projectId, (m.get(x.projectId) || 0) + 1);
    return m;
  }, [inboxItems]);
  // the first desk: the default of an environment with no projects yet, else the migration (SPEC §3.6c п. 2)
  // CO Web 0.170.0: the widgets the person has (the core's and those of the modules that are on for them) and the first
  // pages of a desk that has none (Recent, Search, the modules' default widgets; Grunge Home its own board)
  // CO Web 0.171.0: and the person's own widgets (made by their agent, app `appearance`)
  const ownSpecs = useOwnWidgets(env, authOk && envValid);
  const widgetSpecs = useMemo(() => allWidgets(modules, ownSpecs), [modules, ownSpecs]);
  const seed = deskSeed(widgetSpecs);
  const buildDesk = (): Desk | null => {
    if (!modulesReady || projects === null) return null;
    const apps = shellApps(modules).map((a) => ({ moduleId: a.m.id, pageId: a.ui.id }));
    const household = ENVIRONMENTS.length > 1;
    const mine = projects.filter((p) => !p.family && !p.inbox && !p.archived);
    if (!mine.length) return defaultDesk({ env, apps, household, seed });
    const cmp = compareBy('waiting');
    const key = (p: Project) => ({ id: p.projectId, title: p.title, created: tsOf(p.createdUtc), fresh: tsOf(projectFreshness(p, activity)), waiting: inboxByProject.get(p.projectId) || 0 });
    // a shared project keeps the address of its owner's environment (the server resolves nothing else)
    const sorted = [...mine].sort((a, b) => cmp(key(a), key(b))).map((p) => ({ id: p.projectId, env: p.environmentId || env }));
    const here = recents.flatMap((r) => { const t = targetOf(r.addr, env); return t ? [t] : []; });
    const recentApps = here.flatMap((t) => (t.kind === 'app' ? [{ moduleId: t.moduleId, pageId: t.pageId }] : []));
    const recentChats = recents.filter((r) => r.kind === 'chat' && targetOf(r.addr, env)).map((r) => r.addr);
    return migrateDesk({ env, apps, household, projects: sorted, recentApps, recentChats, seed });
  };
  const desk = useDesk(env, authOk && envValid, modulesReady && projects !== null, buildDesk, seed);
  const pinTaskbarOp = (addr: string, on: boolean) => {
    desk.edit((d) => {
      const r = pinTaskbar(d, addr, on);
      if ('error' in r) { window.setTimeout(() => window.alert(r.error), 0); return d; }
      return r.desk;
    });
  };
  const moveTaskbarOp = (addr: string, delta: number) => desk.edit((d) => {
    const i = d.taskbar.indexOf(addr);
    return i < 0 ? d : { ...d, taskbar: moveInList(d.taskbar, addr, i + delta) };
  });
  const pinOp = (addr: string, on: boolean) => {
    desk.edit((d) => {
      const r = on ? addPin(d, addr) : { desk: removePin(d, addr) };
      if ('error' in r) { window.setTimeout(() => window.alert(r.error), 0); return d; }
      return r.desk;
    });
  };
  // apps that came after the person's desk was made are marked "new" in All until opened or pinned (SPEC §3.6c п. 2.4)
  const seenKey = `co.seenApps.${env}`;
  const [seen, setSeen] = useState<Set<string>>(() => { try { return new Set<string>(JSON.parse(localStorage.getItem(seenKey) || 'null') ?? []); } catch { return new Set(); } });
  const appAddrs = shellApps(modules).map((a) => deskAddr.app(env, a.m.id, a.ui.id));
  const [seenSeeded, setSeenSeeded] = useState(false);
  useEffect(() => {
    if (seenSeeded || !desk.desk || !modulesReady) return;
    setSeenSeeded(true);
    if (localStorage.getItem(seenKey) !== null) return;
    const all = new Set<string>(appAddrs);
    try { localStorage.setItem(seenKey, JSON.stringify([...all])); } catch { /* private mode */ }
    setSeen(all);
  }, [desk.desk, modulesReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const markSeen = (addr: string) => setSeen((s) => {
    if (s.has(addr)) return s;
    const n = new Set(s).add(addr);
    try { localStorage.setItem(seenKey, JSON.stringify([...n])); } catch { /* private mode */ }
    return n;
  });
  const isNewApp = (addr: string) => !!desk.desk && seenSeeded && !seen.has(addr) && !isPinned(desk.desk, addr) && appAddrs.includes(addr);

  // the titles the shell knows, for a shortcut before its card is there and for Recent
  const knownChats = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of chats || []) m.set(c.chatId, c.title);
    for (const e of Object.values(exChats)) for (const c of e.list) m.set(c.chatId, c.title);
    return m;
  }, [chats, exChats]);
  const infoCtx = {
    modules,
    projectTitle: (id: string) => projects?.find((p) => p.projectId === id)?.title,
    chatTitle: (id: string) => knownChats.get(id),
  };
  const infoAddr = (addr: string): Info | null => infoOf(targetOf(addr, env), infoCtx);
  const countOf = (addr: string): string => {
    const t = targetOf(addr, env);
    if (!t) return '';
    const n = (v: number) => (v > 0 ? (v > 99 ? '99+' : String(v)) : '');
    if (t.kind === 'app') return moduleBadges().get(t.moduleId) || '';
    if (t.kind === 'coreApp') return t.id === 'family' ? n(familyUnread) : '';
    if (t.kind === 'folder') return t.id === 'waiting' ? n(inboxItems?.filter(waitingN).length || 0) : t.id in (folderCounts || {}) ? folderBadge((folderCounts as unknown as Record<string, number>)[t.id]) : '';
    if (t.kind === 'chat') return n(inboxChatN.get(t.chatId) || 0);
    if (t.kind === 'project') return n(inboxProjectN.get(t.projectId) || 0);
    return '';
  };
  const anyBadge = familyUnread > 0 || inbox.unread > 0 || shellApps(modules).some((a) => moduleBadges().has(a.m.id));

  // opening an address: the route, the family room, a Settings panel, or the card when the object is not open to the reader
  const openAddr = (addr: string) => {
    const plan = planOfAddr(addr, env);
    const t = targetOf(addr, env);
    if (t?.kind === 'app') markSeen(addr);
    if (!plan || 'chat' in plan) { void activateChip(addr); return; }
    if ('panel' in plan) { openPanel(plan.panel); return; }
    if (t?.kind === 'app') {
      const a = findApp(modules, { env, moduleId: t.moduleId, pageId: t.pageId });
      if (a) { openApp(a); return; }
    }
    navigate(plan.to, { replace: overlayOnTop() });
  };
  const openPath = (to: string) => navigate(to, { replace: overlayOnTop() });
  const propertiesOf = (addr: string) => {
    const t = targetOf(addr, env);
    if (!t) return;
    if (t.kind === 'chat') {
      void cardCache.get(addr).then((c) => {
        try {
          const pa = c?.place ? parseAddr(c.place.addr) : null;
          const pid = pa && pa.module === 'co' && pa.path.length === 1 && pa.path[0].type === 'project' ? pa.path[0].id : '';
          if (pid) openPanel('chat', { projectId: pid, chatId: t.chatId });
        } catch { /* no project: nothing to show */ }
      });
    } else if (t.kind === 'project') openPanel('project', { projectId: t.projectId });
    // F17a.6: an app's Properties are the window of its module; a Settings icon is its own page
    else if (t.kind === 'app') openAddr(deskAddr.setting(env, `module.${t.moduleId}`));
    else if (t.kind === 'setting') openAddr(addr);
    else openAddr(deskAddr.coreApp(env, 'settings'));
  };
  const navCtx = {
    env, open: openAddr, openPath, pinned: (a: string) => isPinned(desk.desk, a), pin: pinOp, properties: propertiesOf,
    copyLink: (a: string) => { void copyObjLink(a); },
    taskbarPinned: (a: string) => isOnTaskbar(desk.desk, a),
    pinTaskbar: pinTaskbarOp,
  };
  const goDesk = () => { if (place.view !== 'desk') navigate(`/e/${env}`); };

  // Recent (SPEC §3.6c п. 1.6, 4.3): what a page of the shell is, written down when it is shown
  const chatNow = chat && chat.chatId === chatId && !chat.draft ? chat : null;
  const placeTitle = (): { title: string; icon: string; img?: string } => {
    switch (place.view) {
      case 'desk': return { title: 'Desk', icon: '⌂' };
      case 'explorer': return place.projectId ? { title: projects?.find((p) => p.projectId === place.projectId)?.title || 'Explorer', icon: '📁' } : { title: 'Explorer', icon: '🗂' };
      case 'settings': {
        if (place.folder === 'system') {
          const s = place.item ? systemSection(place.item) : undefined;
          return s ? { title: s.label, icon: s.icon } : { title: 'System', icon: '🖥' };
        }
        if (place.folder === 'modules') {
          const m = place.item ? modules.find((x) => x.id === place.item) : undefined;
          return place.item ? { title: m?.title || place.item, icon: m ? moduleIcon(m) : '🧩', img: moduleImg(m) || undefined } : { title: 'Modules', icon: '🧩' };
        }
        return { title: 'Settings', icon: '⚙️' };
      }
      case 'inbox': return { title: 'Waiting for you', icon: '⏳' };
      case 'folder': { const f = CORE_FOLDERS[place.id]; return { title: f?.label || place.id, icon: f?.icon || '🗂' }; }
      case 'app': { const a = findPage(modules, { env, moduleId: place.moduleId, pageId: place.pageId }); return { title: a ? a.label : place.pageId, icon: a?.icon || '▫', img: a?.img }; }
      case 'project': return { title: project?.title || '', icon: '📁' };
      case 'chat': return { title: chatNow?.title ? shownTitle(chatNow.title) : chat && chat.chatId === chatId ? 'New chat' : '', icon: '💬' };
      default: return { title: '', icon: '' };
    }
  };
  const here = placeTitle();
  useEffect(() => {
    const pa = placeAddr(place, env, projectEnv);
    if (!pa || !here.title || (place.view === 'chat' && !chatNow)) return;
    const path = place.view === 'project' ? `/e/${encodeURIComponent(env)}/explorer?p=${encodeURIComponent(place.projectId)}` : pathname + locSearch;
    return afterVisit(() => setRecents((l) => touchRecent(l, { addr: pa.addr, kind: pa.kind, title: here.title, icon: here.icon, path, t: Date.now() })));
  }, [place, env, recentsKey, here.title, chatNow?.chatId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (panel?.kind !== 'family') return;
    return afterVisit(() => setRecents((l) => touchRecent(l, { addr: deskAddr.coreApp(env, 'family'), kind: 'app', title: 'Family', icon: '👪', t: Date.now() })));
  }, [panel?.kind, env, recentsKey]);
  const liveSet = new Set(liveApps.map((a) => deskAddr.app(a.env, a.moduleId, a.pageId)));
  const hereAddr = placeAddr(place, env, projectEnv)?.addr;
  const recentCards: RecentCard[] = recents.flatMap((item) => {
    const t = targetOf(item.addr, env);
    if (!t) return [];
    const i = infoAddr(item.addr);
    const kindLabel = { chat: 'Chat', project: 'Project', app: 'App', folder: 'Folder', setting: 'Settings' }[item.kind];
    return [{ item, label: i?.label || '', icon: i?.icon || item.icon || '▫', ...(i?.img ? { img: i.img } : {}), kindLabel, live: liveSet.has(item.addr), here: item.addr === hereAddr, badge: countOf(item.addr) }];
  });
  // F17a.3 (SPEC §3.6c п. 5): the manifests of the enabled modules propose the link of their app to the project of that name;
  // an open app with a confirmed link gets "💬 Project" in the strip
  const modKey = modules.filter((m) => m.enabled).map((m) => `${m.id}@${m.version}`).join();
  useEffect(() => {
    if (!authOk || !modulesReady || !modKey) return;
    void dbAppLinkSync().then((n) => { if (n > 0) notifyLinksChanged(); });
  }, [authOk, modulesReady, modKey]);
  const appRows = useObjLinks(place.view === 'app' ? deskAddr.app(env, place.moduleId, place.pageId) : null);
  const appTarget = appRows ? targetsOfApp(appRows)[0] : undefined;
  const tbEntries = taskbarEntries(desk.desk?.taskbar ?? [], recents, tbMode);
  const altRef = useRef<{ addrs: string[]; open: (addr: string) => void }>({ addrs: [], open: () => undefined });
  altRef.current = { addrs: altTargets(tbEntries).map((e) => e.addr), open: openAddr };
  const barOn = tbMode !== 'none' && !fatal;
  const shellRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  // the tray stays where it is in the DOM (its pages are not reloaded); in a wide window CSS lays it over the right end of the
  // taskbar, and the bar keeps that much room free
  useEffect(() => {
    const tray = trayRef.current;
    const shell = shellRef.current;
    if (!barOn || !tray || !shell) return;
    const set = () => shell.style.setProperty('--tray-w', `${Math.ceil(tray.getBoundingClientRect().width)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(tray);
    return () => { ro.disconnect(); shell.style.removeProperty('--tray-w'); };
  }, [barOn]);
  const openRecent = (c: RecentCard) => {
    setRecentsOpen(false);
    const t = targetOf(c.item.addr, env);
    // a chat or a project goes by the route it was seen at; an app and the rest by their address
    if (c.item.path && (t?.kind === 'chat' || t?.kind === 'project')) openPath(c.item.path);
    else openAddr(c.item.addr);
  };
  const removeRecent = (c: RecentCard) => {
    setRecents((l) => dropRecent(l, c.item.addr));
    const t = targetOf(c.item.addr, env);
    // an app that is off the list is unloaded (the one on the screen stays)
    if (t?.kind === 'app') setLiveApps((l) => l.filter((a) => !(a.moduleId === t.moduleId && a.pageId === t.pageId && a.env === env) || (!!appNow && appKey(a) === appKey(appNow))));
  };
  const clearRecents = () => {
    setRecents((l) => l.filter((x) => x.addr === hereAddr));
    setLiveApps((l) => l.filter((a) => !!appNow && appKey(a) === appKey(appNow)));
  };

  // 10f: a tap on a push (App.tsx) goes to its page; what lies over the page (All, Recent, the drawer, a panel) gives way
  useEffect(() => {
    const f = () => { setAllOpen(false); setRecentsOpen(false); setLeftOpen(false); if (!panelPinned) closePanel(); };
    window.addEventListener(PUSH_OPEN_EVENT, f);
    return () => window.removeEventListener(PUSH_OPEN_EVENT, f);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // keys (SPEC §3.6c п. 4.5): Esc / Alt+← back (Alt+← is the browser's own), Alt+Shift+D desk, Alt+Shift+R Recent, Ctrl+K All
  useEffect(() => {
    const f = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      // Alt+1...9: the first nine icons of the taskbar (nothing while there is no taskbar)
      const slot = altSlot(e, { typing: isTyping(e.target), mac: isMacPlatform(navigator as never), desktop: !!(window as unknown as { coDesktop?: unknown }).coDesktop });
      if (slot >= 0) {
        // not over a dialog or a menu (All and Recent are closed by the key, as by the others)
        if ([...document.querySelectorAll(ESC_TAKERS)].some((el) => !el.classList.contains('all-scrim'))) return;
        const a = altRef.current.addrs[slot];
        if (a) { e.preventDefault(); setAllOpen(false); setRecentsOpen(false); altRef.current.open(a); }
        return;
      }
      const k = e.key.toLowerCase();
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (k === 'd' || k === 'r')) {
        e.preventDefault();
        if (k === 'd') { setAllOpen(false); setRecentsOpen(false); goDesk(); } else { setAllOpen(false); setRecentsOpen((v) => !v); }
        return;
      }
      // the Explorer on the left keeps its own Ctrl+K (it jumps to a project or chat there)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === 'k' && !document.querySelector('aside.left .explorer')) {
        e.preventDefault();
        setRecentsOpen(false);
        setAllOpen(true);
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented || place.view === 'desk' || place.view === 'other') return;
      // The drawer listener owns this Escape, regardless of effect registration order.
      const overlays = drawerOverlays();
      if (overlays.left || overlays.side) return;
      // a menu, dialog, popup or overlay takes Esc first; a field with text only loses the focus (nothing typed is left)
      if (document.querySelector(ESC_TAKERS)) return;
      const t = e.target as HTMLInputElement | null;
      if (isTyping(t) && (t?.isContentEditable ? !!t.textContent : !!t?.value)) { t?.blur(); return; }
      e.preventDefault();
      goBack();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [place.view, goBack, env]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0.128.0: the Properties of a chat show the open chat and follow it - another chat is opened first (its settings
  // live in its ChatView), then the request drops its ids; any open request closes the projects drawer of a phone
  useEffect(() => {
    if (!panel) return;
    if (window.matchMedia('(max-width: 1100px)').matches) setLeftOpen(false);
    if (panel.kind === 'chat' && panel.chatId) {
      // the drawer's own history entry (a phone) is replaced, so Back does not lead to the chat left behind
      if (panel.projectId && panel.chatId !== chatId) navigate(`/e/${env}/p/${panel.projectId}/c/${panel.chatId}`, { replace: !!window.history.state?.coDrawer });
      openPanel('chat');
    }
  }, [panelNonce]); // eslint-disable-line react-hooks/exhaustive-deps
  // Alt+Enter: the Properties of the open chat, else of the open project, else System (the Explorer handles its items)
  useEffect(() => {
    const f = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      if (projectId && chatId) togglePanel('chat');
      else if (projectId) togglePanel('project');
      // F17a.6: System is a folder of Settings, not a panel
      else navigate(`/e/${encodeURIComponent(env)}/settings/system`);
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [projectId, chatId, env, navigate]);

  // F15.1: the Explorer browses any project; chats of the open project come from `chats`, the others load on demand.
  // A generation per environment: answers and queued loads of the previous environment are dropped.
  const exGen = useRef(0);
  useEffect(() => {
    exGen.current++;
    setExChats({});
    exLoading.current.clear();
  }, [env]);
  const exLoad = useCallback(async (pid: string, gen: number) => {
    const p = projects?.find((x) => x.projectId === pid);
    if (gen !== exGen.current || !p || !authOk || exLoading.current.has(pid)) return;
    exLoading.current.add(pid);
    try {
      const list = await listChats(p, env);
      if (gen === exGen.current) setExChats((m) => ({ ...m, [pid]: { at: Date.now(), list } }));
    } catch (e) {
      console.warn('explorer chats', e);
    } finally {
      if (gen === exGen.current) exLoading.current.delete(pid);
    }
  }, [projects, authOk, env]);
  // fresh for half the list poll, so the Explorer's poll of the shown project reloads it every time
  const exFresh = (pid: string) => Date.now() - (exChats[pid]?.at ?? 0) < POLL_LISTS_MS / 2;
  const exLoadOne = (pid: string) => {
    if (pid !== projectId && !exFresh(pid)) void exLoad(pid, exGen.current);
  };
  const exLoadAll = () => {
    const gen = exGen.current;
    const todo = (projects || []).filter((p) => !p.family && !p.inbox && !p.archived && p.projectId !== projectId && !exFresh(p.projectId));
    void mapLimit(todo, 4, (p) => exLoad(p.projectId, gen));
  };
  // the open project: only its own list (`chats`), never an older copy, so the Explorer finds a new chat's folder
  const exChatsOf = useCallback(
    (pid: string): Chat[] | null => (pid === projectId ? (chatsPid === pid ? chats : null) : exChats[pid]?.list ?? null),
    [projectId, chatsPid, chats, exChats],
  );

  // F15.2: a move in the Explorer - inside a project only the chat's place changes; to another project the chat goes
  // with the chats under it. Resolves to the undo, which puts everything back where it was.
  const exReload = (pids: string[]) => {
    for (const pid of new Set(pids)) {
      if (pid === projectId) void refreshChats();
      else void exLoad(pid, exGen.current);
    }
  };
  const exMove = async (c: Chat, d: MoveDest): Promise<() => Promise<void>> => {
    const from = c.projectId;
    const prev = c.folder;
    const src = projects?.find((p) => p.projectId === from);
    const dst = projects?.find((p) => p.projectId === d.projectId);
    if (!src || !dst) throw new Error('The project is not loaded yet.');
    if (d.projectId === from) {
      await updateChatMeta(c, { folder: d.folder });
      exReload([from]);
      return async () => {
        const [now] = await latestChats(src, [c]);
        await updateChatMeta(now, { folder: prev });
        exReload([from]);
      };
    }
    const readyRoot = await waitRoot();
    const follow = (group: Chat[], to: string) => {
      if (chatId && group.some((x) => x.chatId === chatId)) navigate(`/e/${env}/p/${to}/c/${chatId}`);
    };
    // the whole project (the list shown is capped), so no chat under it is left behind
    const group = await moveChatGroup(readyRoot, subtreeOf(c, await allProjectChats(src)), src, dst, d.folder);
    exReload([from, d.projectId]);
    follow(group, d.projectId);
    return async () => {
      const now = await latestChats(dst, group);
      const back = await moveChatGroup(readyRoot, now.map((x, i) => (i === 0 ? { ...x, folder: d.folder } : x)), dst, src, prev);
      exReload([from, d.projectId]);
      follow(back, from);
    };
  };

  // F10 (ext/1 chat.mode viewer): "?<param>=<path relative to AI-Workbench>" of a mode with a viewer shows the module's
  // viewer (ui.panel) left of the chat of that document. On a project URL the chat of the document (chat[<key>Doc])
  // opens if there is one; otherwise a new chat with the mode on is made by the first question.
  const search = useLocation().search;
  const modes = useMemo(() => modesOf(modules), [modules]);
  const viewer = useMemo(() => {
    const q = new URLSearchParams(search);
    for (const m of modes) {
      const doc = m.viewer ? q.get(m.viewer.param) : null;
      const mod = doc ? modules.find((x) => x.enabled && (x.modes || []).some((y) => y.key === m.key)) : null;
      const ui = mod?.ui.find((u) => u.slot === 'ui.panel' && u.id === m.viewer!.panel);
      if (doc && mod && ui) return { mode: m, doc, mod, ui };
    }
    return moduleChatViewer(modules, chat);
  }, [search, modes, modules, chat]);
  const viewerPath = viewer?.doc ?? null;
  const viewerChat = useMemo(
    () => (viewer && !chatId ? (chats || []).find((c) => (c as unknown as Record<string, unknown>)[viewer.mode.key + 'Doc'] === viewer.doc && !c.archived) || null : null),
    [viewer, chatId, chats],
  );
  const [viewerEvents, setViewerEvents] = useState<ChatEvent[] | null>(null);
  const [viewerAsk, setViewerAsk] = useState<{ text: string; files: File[]; nonce: number; send?: boolean } | null>(null);
  const [viewerCanAsk, setViewerCanAsk] = useState(false);
  useEffect(() => {
    setViewerEvents(null);
    setViewerAsk(null);
  }, [viewerPath, chatId]);
  const viewerWrap = (node: ReactNode) => {
    if (!viewer || !root) return node;
    const link: PanelLink = {
      // 0.135.0: projectId too (a page knows the core takes chat.ask send:false)
      chat: { id: chat?.chatId || null, title: chat?.title || '', projectId: chat?.projectId || null },
      events: viewerEvents,
      canAsk: !!authOk && viewerCanAsk,
      ask: (text, files, send = true) => setViewerAsk({ text, files, nonce: Date.now(), send }),
      reveal: (id) => {
        const el = document.getElementById(`ev-${id}`);
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1600);
      },
      close: () => navigate(pathname, { replace: true }),
    };
    return (
      <ViewerSplit key={chatId || viewer.doc} mobileTabs={'moduleChat' in viewer}
        pane={
          // another document starts with a clean viewer
          <ModuleFrame key={`${viewer.mod.id}/${viewer.ui.id}/${viewer.mod.version}/${viewer.doc}`} m={viewer.mod} ui={viewer.ui} me={auth.homeEnv} owner={!!auth.owner}
            mode="fill" extra={{ uiId: viewer.ui.id, params: !('moduleChat' in viewer) && viewer.mode.viewer ? { [viewer.mode.viewer.param]: viewer.doc } : {}, chat: link.chat }} rootId={root.id} panel={link} />
        }
        chat={node}
      />
    );
  };

  const capabilities = owner?.capabilities || [];
  // Pub/Sub fast transport exists only for the home Bridge.
  const homeOwner = owners[HOST_ID] ?? null;
  useEffect(() => configureFast(fastConfigFromOwner(homeOwner, env)), [homeOwner, env]);
  const health = hostHealth(owner);

  if (!envValid) return <Navigate to={`/e/${auth.homeEnv}`} replace state={CO_AUTO} />;

  const envName = ENVIRONMENTS.find((e) => e.id === env)?.displayName || env;
  const f = filter.trim().toLowerCase();
  const projectCmp = compareBy(sortMode);
  const projectSortKey = (p: Project) => ({
    id: p.projectId,
    title: p.title,
    created: tsOf(p.createdUtc),
    fresh: tsOf(projectFreshness(p, activity)),
    waiting: inboxByProject.get(p.projectId) || 0,
  });
  const visibleProjects = (projects || [])
    .filter((p) => !p.family && !p.inbox) // F15.4: the Inbox project has its own folder; 0.90.0: the family room lives in its own place (0.128.0: the app 👪)
    .filter((p) => !f || p.title.toLowerCase().includes(f) || p.projectId.toLowerCase().includes(f))
    .map((p) => ({ p, k: projectSortKey(p) }))
    .sort((a, b) => projectCmp(a.k, b.k))
    .map((x) => x.p);
  const matchingChats = (chats || []).filter((c) => !f || c.title.toLowerCase().includes(f));
  const visibleChats = matchingChats.filter((c) => !c.archived);
  // F15.2: a trashed chat is archived too (hidden wherever archived ones are) and listed only under Trash
  const archivedChats = matchingChats.filter((c) => c.archived && !c.trashedUtc);
  const trashedChats = matchingChats.filter((c) => !!c.trashedUtc);
  // 0.40.0: child chats under their parent (chatTree.ts)
  const treeRows = buildChatTree(visibleChats, {
    isWorking: (id) => runningByChat.has(id),
    selectedChatId: chatId,
    isOpen: readTreeOpen,
    sort: sortMode,
    waitRank: chatWaitRank,
  });
  // 0.70.0: the archive keeps the chat tree too (folders and subchats), collapsed by default
  const archivedRows = showArchivedChats
    ? buildChatTree(archivedChats, { isWorking: () => false, selectedChatId: chatId, isOpen: readTreeOpen, sort: sortMode === 'waiting' ? 'activity' : sortMode })
    : [];
  const toggleTree = (e: SyntheticEvent, id: string, open: boolean) => {
    e.stopPropagation();
    e.preventDefault();
    writeTreeOpen(id, !open);
    setTreeOpenTick((n) => n + 1);
  };
  const onToggleKey = (e: KeyboardEvent, id: string, open: boolean) => {
    if (e.key === 'Enter' || e.key === ' ') toggleTree(e, id, open);
  };
  const archivedProjects = visibleProjects.filter((p) => p.archived);
  // F15.1: the Explorer view sorts projects like the tree (newest chat activity, waiting items)
  const exProjectFresh = (p: Project) => projectFreshness(p, activity);
  const exProjectWait = (p: Project) => inboxByProject.get(p.projectId) || 0;

  // F15.2: the archived chats and the trash of the open project - under its chats in the tree, in its folder in the Explorer
  const archiveAndTrash = (p: Project) => (
    <>
      {archivedChats.length > 0 && (
        <>
          <button className="btn tiny ghost" onClick={() => setShowArchivedChats((v) => !v)} aria-expanded={showArchivedChats}>
            {showArchivedChats ? '▾' : '▸'} Archived ({archivedChats.length})
          </button>
          {showArchivedChats && (
            <ul className="archived-list">
              {archivedRows.map(({ chat: c, depth, hasChildren, open }) => (
                <li
                  key={c.folderId}
                  className={'chat-li tree-d' + (depth > 0 ? ' tree-child' : '')}
                  style={{ paddingLeft: depth * 14, ['--tree-x' as string]: depth * 14 - 8 + 'px' }}
                >
                  <button
                    className={c.chatId === chatId ? 'active' : ''}
                    title={c.summary || undefined}
                    onClick={() => {
                      if (c.chatId === chatId && hasChildren) {
                        writeTreeOpen(c.chatId, !open);
                        setTreeOpenTick((n) => n + 1);
                        return;
                      }
                      navigate(`/e/${env}/p/${p.projectId}/c/${c.chatId}`);
                      setLeftOpen(false);
                    }}
                  >
                    {hasChildren ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="tree-toggle"
                        aria-expanded={open}
                        aria-label={open ? 'Collapse child chats' : 'Expand child chats'}
                        onClick={(e) => toggleTree(e, c.chatId, open)}
                        onKeyDown={(e) => onToggleKey(e, c.chatId, open)}
                        onKeyUp={(e) => {
                          if (e.key === ' ') {
                            e.stopPropagation();
                            e.preventDefault();
                          }
                        }}
                      >
                        {open ? '\u{1F4C2}' : '\u{1F4C1}'}
                      </span>
                    ) : (
                      <span className="tree-spacer" aria-hidden="true" />
                    )}
                    <span className="nav-title">{shownTitle(treeTitle(c.title || '', depth))}</span>
                    <span className="nav-date">{formatLocal(c.updatedUtc)}</span>
                  </button>
                  <ChatMenu archived actions={chatActionsFor(p, c)} onPick={(action) => void pickChatAction(action, c)} onProperties={() => openPanel('chat', { projectId: p.projectId, chatId: c.chatId })} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {trashedChats.length > 0 && (
        <>
          <button className="btn tiny ghost" onClick={() => setShowTrash((v) => !v)} aria-expanded={showTrash}>
            {showTrash ? '▾' : '▸'} 🗑 Trash ({trashedChats.length})
          </button>
          {showTrash && (
            <ul className="archived-list">
              <li className="hint small">Deleted for good {TRASH_DAYS} days after deletion.</li>
              {trashedChats.map((c) => (
                <li key={c.folderId} className="chat-li">
                  <button
                    className={c.chatId === chatId ? 'active' : ''}
                    title={c.summary || undefined}
                    onClick={() => {
                      navigate(`/e/${env}/p/${p.projectId}/c/${c.chatId}`);
                      setLeftOpen(false);
                    }}
                  >
                    <span className="nav-title">{shownTitle(c.title || '')}</span>
                    <span className="nav-date" title="Moved to trash">{formatLocal(c.trashedUtc || '')}</span>
                  </button>
                  <ChatMenu actions={chatActionsFor(p, c).includes('delete') ? ['restore', 'purge'] : []} onPick={(action) => void pickChatAction(action, c)} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );

  const exOpenChat = (pid: string, cid: string) => { navigate(`/e/${env}/p/${pid}/c/${cid}`); setLeftOpen(false); };
  // 0.128.0: content of a folder in the Explorer besides its chats: the files of the open chat (in its own folder and
  // in the folder it sits in), the workspace of a project, the archive and trash of the open project.
  // 0.129.0: the folder of the open chat with its parts (FolderContents.tsx ChatFolder) instead of its files
  const exFolderExtra = (path: ExplorerPath, top = false) => {
    // 10e: the service folders at the root of the Explorer, next to the projects
    if (!path.projectId) return top && env === auth.homeEnv ? <ExplorerServiceFolders counts={folderCounts} waiting={inboxItems?.filter(waitingN).length || 0} onOpen={(id) => openAddr(deskAddr.folder(env, id))} /> : null;
    const p = projects?.find((x) => x.projectId === path.projectId);
    if (!p) return null;
    // 0.128.2: in a chat's "Agent talks" folder the files of an open agent talk, in the chat folder those of the others
    const here = folderChatId(path);
    const talks = inAgents(path);
    let filesHere = false;
    if (chat && p.projectId === projectId) {
      const up = placeParent(chat);
      const shownIn = up && chats?.some((c) => c.chatId === up && !c.archived) ? up : undefined;
      filesHere = (here === chat.chatId && !talks) || (here === shownIn && (!shownIn || isAgentTalk(chat) === talks));
    }
    return (
      <>
        {top && !here && !talks && !p.family && <ProjectApps addr={coAddr.project(p.environmentId, p.projectId) || ''} ctx={navCtx} info={infoAddr} />}
        {top && filesHere && chat && <ChatFolder key={chat.chatId} chat={chat} project={p} chats={chats} root={root} authOk={authOk} showSubchats={false} onOpenChat={exOpenChat} />}
        {!top && !here && <ProjectWorkspace project={p} owner={owner} root={root} authOk={authOk} />}
        {!top && !here && p.projectId === projectId && <div className="ex-archive">{archiveAndTrash(p)}</div>}
      </>
    );
  };

  // F15.1 / F17a.1: the Explorer in the left drawer (filter of the drawer, the open route) or as an app of the centre
  // (SPEC §3.6c п. 7.2: the whole centre; starts in the project of ?p=; Ctrl+K belongs to "All")
  const explorerEl = (aside: boolean) => projects && (
    <Explorer
      rootLabel={envName}
      projects={projects}
      chatsOf={exChatsOf}
      loadChats={exLoadOne}
      loadAll={exLoadAll}
      routeProjectId={aside ? projectId : place.view === 'explorer' ? place.projectId : undefined}
      routeChatId={aside ? chatId : undefined}
      sort={sortMode}
      filter={aside ? filter : ''}
      statusOf={statusOf}
      workingOf={(pid) => workingByProject.get(pid) || 0}
      projectFresh={exProjectFresh}
      projectWait={exProjectWait}
      chatWait={chatWaitRank}
      onOpenChat={exOpenChat}
      onOpenProject={(pid) => { navigate(`/e/${env}/p/${pid}`); setLeftOpen(false); }}
      onMove={exMove}
      onProperties={(t) => (t.projectId ? openPanel(t.chatId ? 'chat' : 'project', t) : navigate(`/e/${encodeURIComponent(env)}/settings/system`))}
      folderTop={(path) => exFolderExtra(path, true)} folderExtra={exFolderExtra}
      onFolderProject={setExFolderProject}
      ctrlK={aside}
    />
  );
  // the project of a new chat started from the desk: the most recently active of those the person may write in
  const deskProjects = [...(projects || [])]
    .filter((p) => !p.family && !p.inbox && !p.archived && p.shareRole !== 'viewer')
    .sort((a, b) => projectFreshness(b, activity).localeCompare(projectFreshness(a, activity)))
    .map((p) => ({ id: p.projectId, title: p.title }));
  // F15.4: the projects a new chat may be guessed into: the person's own (never one shared with them or of another environment: a hint
  // must not name a project the person only sees through a share), with the titles of their recent chats
  const guessPool: GuessProject[] = (projects || [])
    .filter((p) => p.environmentId === env && !p.shareRole && !p.family && !p.inbox && !p.archived)
    .map((p) => ({ id: p.projectId, title: p.title, description: p.description, updated: projectFreshness(p, activity),
      chatTitles: (exChatsOf(p.projectId) || []).filter((c) => !c.draft && !c.archived).slice(0, 15).map((c) => c.title) }));
  const guessDesk = (text: string) => guessProject(text, guessPool);
  const startDeskChat = async (pid: string, text: string) => {
    const go = (to: string) => navigate(`/e/${env}/p/${to}`, text ? { state: { deskNew: { text, id: Date.now() } } } : undefined);
    if (pid !== INBOX_ID) { go(pid); return; }
    // the Inbox project is made on the first need
    const readyRoot = await waitRoot();
    let r;
    try { r = await ensureInboxProject(readyRoot, env, projects || []); } catch (e) { throw new Error(categorize(e).message); }
    if (r.created) mutateProjects((prev) => ((prev || []).some((x) => x.projectId === r.project.projectId) ? prev : [r.project, ...(prev || [])]));
    go(r.project.projectId);
  };

  async function pickProjectAction(action: ProjectAction, p: Project) {
    // F10: a chat mode of a module for new chats of the project (<key>Default)
    if (action.startsWith('mode:')) {
      const key = action.slice(5);
      try {
        const updated = await saveProjectMeta(p, { [key + 'Default']: !projectModeDefault(p, key) } as Partial<Project>);
        mutateProjects((prev) => (prev || []).map((x) => (x.folderId === updated.folderId ? updated : x)));
      } catch (e) {
        alert(categorize(e).message);
      }
      return;
    }
    if (action !== 'archive') {
      setProjectAction({ action, project: p });
      return;
    }
    try {
      const updated = await saveProjectMeta(p, { archived: !p.archived });
      mutateProjects((prev) => (prev || []).map((x) => (x.folderId === updated.folderId ? updated : x)));
    } catch (e) {
      alert(categorize(e).message);
    }
  }

  // F15.2: Delete moves the chat with its subchats to the trash; Restore brings them back with trashed parents
  async function trashOrRestore(c: Chat, trash: boolean) {
    if (!hosts || !!c.trashedUtc === trash) return; // already there
    const scope = trashScope(chats || [], c.chatId, trash);
    if (scope.some((x) => purging.current.has(x.chatId))) {
      alert('The trash is being cleaned up (30 days passed); try again in a moment.');
      return;
    }
    const changed = new Map<string, Chat>();
    let failed = 0;
    for (const x of scope.length ? scope : [c]) {
      try {
        const updated = trash ? await trashChat(x, hosts) : await restoreChat(x);
        changed.set(updated.folderId, updated);
      } catch (e) {
        if (x.chatId === c.chatId) {
          alert(categorize(e).message);
          return;
        }
        failed++;
      }
    }
    setChats((prev) => (prev || []).map((x) => changed.get(x.folderId) ?? x));
    if (trash && chatId && [...changed.values()].some((x) => x.chatId === chatId)) navigate(`/e/${env}/p/${c.projectId}`);
    if (failed) alert(`${failed} related chat(s) could not be changed.`);
  }

  async function pickChatAction(action: ChatAction, c: Chat) {
    if (action === 'delete' || action === 'restore') return trashOrRestore(c, action === 'delete');
    if (c.trashedUtc && action !== 'purge' && action !== 'rename' && action !== 'title') {
      alert('This chat is in the trash; restore it first.');
      return;
    }
    if (action !== 'archive') {
      setChatAction({ action, chat: c });
      return;
    }
    // 0.70.0: archive takes the subchats along; restore also brings back archived parents, so the tree stays whole
    const scope = archiveScope(chats || [], c.chatId, !c.archived);
    const changed = new Map<string, Chat>();
    let failed = 0;
    // The chat itself goes first (archiveScope order); when it fails, its relatives are left alone
    for (const x of scope.length ? scope : [c]) {
      try {
        const updated = await updateChatMeta(x, { archived: !c.archived });
        changed.set(updated.folderId, updated);
      } catch (e) {
        if (x.chatId === c.chatId) {
          alert(categorize(e).message);
          return;
        }
        failed++;
      }
    }
    setChats((prev) => (prev || []).map((x) => changed.get(x.folderId) ?? x));
    if (failed) alert(`${failed} related chat(s) could not be changed.`);
  }

  // Projects unknown to the Bridge config run in Chat mode when the environment allows it.
  const projectModes: Mode[] =
    (project && owner?.projects?.[project.projectId]?.allowedModes) ||
    (owner?.chatProjectEnvironments?.[env] ? (capabilities.includes('chat-cowork') ? ['chat', 'cowork'] : ['chat']) : ['cowork']);
  const pendingBridge = projects ? unregisteredBridgeProjects(owner, env, projects) : [];

  const loadShareChats = async (pid: string) => {
    const p = projects?.find((x) => x.projectId === pid);
    if (!p) return [];
    const list = await listChats(p, env); // 0.48.0: preview-aware
    const ts = (c: Chat) => Date.parse(c.updatedUtc) || 0;
    return [...list].sort((a, b) => ts(b) - ts(a)).map((c) => ({ chatId: c.chatId, title: c.title }));
  };

  const openShare = async (pid: string, chatIdSel: string | null) => {
    if (!share) return;
    const p = projects?.find((x) => x.projectId === pid);
    if (!p) throw new Error('Project not found');
    handledShares.current.add(share.id);
    // 0.17.0: "New chat" opens the project's draft; the chat is created with the first message.
    navigate(chatIdSel ? `/e/${env}/p/${pid}/c/${chatIdSel}` : `/e/${env}/p/${pid}`, { state: { shareId: share.id } });
    setShare(null);
  };

  const cancelShare = () => {
    if (!share) return;
    handledShares.current.add(share.id);
    dropShare(share.id).catch(() => undefined);
    setShare(null);
  };

  const deskEl = (
    <DeskPage desk={desk.desk} cls={cls} error={desk.error} notice={desk.notice} onNotice={desk.dismissNotice} ctx={navCtx} info={infoAddr} count={countOf} onEdit={desk.edit} onSwipeUp={() => { setRecentsOpen(false); setAllOpen(true); }}
      widgets={{ env, projects, specs: widgetSpecs, me: auth.homeEnv,
        openChat: (pid, cid) => navigate(`/e/${encodeURIComponent(env)}/p/${encodeURIComponent(pid)}/c/${encodeURIComponent(cid)}`),
        openProject: (pid) => navigate(`/e/${encodeURIComponent(env)}/p/${encodeURIComponent(pid)}`) }}
      newChat={{ projects: deskProjects, guess: guessDesk, start: startDeskChat }} />
  );
  return (
    // a document viewer next to the chat takes the whole width: the side panes become drawers (☰ menu)
    <div ref={shellRef} className={`shell env-${env}${viewer ? ' viewer-on' : ''}${barOn ? ' has-taskbar' : ''}`}>
      <WebDevConfirmDialog />
      <MacOffer />
      {share && projects && (
        <ShareDialog
          item={share}
          projects={[...projects]
            .sort((a, b) => projectFreshness(b, activity).localeCompare(projectFreshness(a, activity)))
            .map((p) => ({ projectId: p.projectId, title: p.title }))}
          loadChats={loadShareChats}
          onOpen={openShare}
          onCancel={cancelShare}
        />
      )}
      {auth.status === 'expired' && (
        <div className="banner" role="alert">
          <span>Google Drive session expired. Running jobs continue on the home agent.</span>
          <button
            className="btn small"
            onClick={async () => {
              setReconnectErr(null);
              try {
                if (!(await refresh())) await signIn();
              } catch (e) {
                setReconnectErr((e as Error).message);
              }
            }}
          >
            Reconnect Google Drive
          </button>
          {reconnectErr && <span className="error-text">{reconnectErr}</span>}
        </div>
      )}

      {updateReady && (
        <div className="banner" role="status">
          <span>A new version of CO is available.</span>
          <button className="btn small" onClick={() => window.location.reload()}>Reload</button>
        </div>
      )}

      <header className="topbar">
        <div className="app-menu">
          <button className="icon-btn" aria-label="Menu" data-email={auth.email} aria-expanded={menuOpen} title="Menu: the projects drawer, Properties, account (the desk is ⌂, apps, projects and settings are in ▦ All)" onClick={() => setMenuOpen((v) => !v)}><SkinGlyph icon="☰" /></button>
          {menuOpen && (
            <>
              <div className="app-menu-scrim" onClick={() => setMenuOpen(false)} />
              <div className="app-menu-list" role="menu" onClick={() => setMenuOpen(false)}>
                {/* F17a.1 (SPEC §3.6c п. 7): the old left drawer (projects and chats) comes back as a switch, remembered in this browser */}
                <button role="menuitemcheckbox" aria-checked={drawerOn} title="Keep the old left panel with the projects and chats (the desk stays the first page)" onClick={() => setDrawerOn(!drawerOn)}>
                  📂 Projects drawer{drawerOn ? ' ✓' : ''}
                </button>
                {drawerOn && (
                  <button role="menuitem" data-projects-drawer className="only-mobile" onClick={(e) => { drawerTrigger.current = e.currentTarget; closePanel(); setLeftOpen((v) => !v); }}>📂 Projects and chats</button>
                )}
                {/* 0.128.0: the Explorer is the default view of the panel; the tree is a switch, remembered in this browser */}
                {drawerOn && (
                  <button role="menuitemcheckbox" aria-checked={!explorerOn} title="Projects and chats as a tree instead of the Explorer (folders with a path bar, Properties, Ctrl+K)" onClick={() => setExplorerOn(!explorerOn)}>
                    🌳 Tree view{explorerOn ? '' : ' ✓'}
                  </button>
                )}
                <button role="menuitem" title="Properties of the open chat or project (Alt+Enter)" disabled={!projectId}
                  onClick={() => openPanel(chatId ? 'chat' : 'project')}>ⓘ Properties</button>
                <div className="app-menu-sep" />
                <div className="app-menu-who small muted">{envName} · {auth.email}</div>
                <button role="menuitem" onClick={signOut}>Sign out</button>
              </div>
            </>
          )}
        </div>
        <img className="brand-logo" src="/icon.svg" alt="" />
        <div className="brand-sm">CO</div>
        <div className="env-badge" title="Active environment">
          <span className="dot" />
          {envName}
        </div>
        <HostLight owners={owners} ids={execOrder} env={env} pref={hostPref} effective={hostId} onAdvanced={() => navigate(`/e/${encodeURIComponent(env)}/settings/system/executors`)} />
        <div className="spacer" />
        <QuickApps modules={modules} onOpen={openApp} />
        {/* ext/1 shell: the tray (small ui.header status pages of enabled modules, SPEC §3.6) and the launcher of apps */}
        <div ref={trayRef} className={`module-tray${barOn ? ' in-taskbar' : ''}`}>
          <ModuleSlots slot="ui.header" modules={modules} me={auth.homeEnv} owner={!!auth.owner} />
          {env === auth.homeEnv && <WatcherTray env={auth.homeEnv} {...watchers} onOpenChat={openWatcherChat} onSchedulePause={pauseWatcherSchedule} />}
        </div>
        {/* F17a.1 (SPEC §3.6c п. 3): ▦ is "All": search, apps, projects, folders, Settings */}
        {!barOn && <button type="button" className="launcher-btn" title="Recent (Alt+Shift+R)" aria-label="Recent" aria-expanded={recentsOpen} onClick={() => { setAllOpen(false); setRecentsOpen((v) => !v); }}>◷</button>}
        {!barOn && <div className="launcher">
          <button type="button" className={`launcher-btn ${allOpen ? 'open' : ''}`} aria-haspopup="dialog" aria-expanded={allOpen}
            title="All: search, apps, projects, folders, Settings (Ctrl+K)" aria-label="All" onClick={() => { setRecentsOpen(false); setAllOpen((v) => !v); }}>
            <span aria-hidden="true"><SkinGlyph icon={"\u25a6"} /></span>
            {anyBadge && <span className="launcher-dot" aria-hidden="true" />}
          </button>
        </div>}
        {familyUnread > 0 && (
          <button type="button" className="fam-top" title="New messages in the family chat" onClick={() => openPanel('family')}>
            👪 <span className="fam-badge">{familyUnread > 99 ? '99+' : familyUnread}</span>
          </button>
        )}
        <LimitsBar limits={limits} />
      </header>

      {fatal && !deskFromDb ? (
        <div className="fatal">
          <h2>Cannot open AI-Workbench</h2>
          <p>{fatal}</p>
        </div>
      ) : (
        <div className={`panes${panel ? ' panel-on' : ''}${panel && panelPinned ? ' panel-pinned' : ''}${drawerOn ? '' : ' no-drawer'}`}>
          <nav className="amber-only minimal-nav" aria-label="Main navigation">
            <button aria-current={place.view === 'desk' ? 'page' : undefined} onClick={goDesk}><span aria-hidden="true"><SkinGlyph icon={"\u2302"} /></span>Home</button>
            <button aria-current={place.view === 'explorer' ? 'page' : undefined} onClick={() => navigate(`/e/${env}/explorer`)}><span aria-hidden="true"><SkinGlyph icon={"\u25b1"} /></span>Projects & files</button>
            <button onClick={() => { setAllOpen(false); setRecentsOpen(true); }}><span aria-hidden="true"><SkinGlyph icon={"\u25f7"} /></span>Recent</button>
            <button onClick={() => navigate(`/e/${env}/inbox`)}><span aria-hidden="true"><SkinGlyph icon={"\u2193"} /></span>Inbox</button>
            <button onClick={() => { setRecentsOpen(false); setAllOpen(true); }}><span aria-hidden="true"><SkinGlyph icon={"\u25a6"} /></span>Apps & tools</button>
            <button aria-current={place.view === 'settings' ? 'page' : undefined} onClick={() => navigate(`/e/${env}/settings`)}><span aria-hidden="true"><SkinGlyph icon={"\u2699"} /></span>Settings</button>
          </nav>
          {drawerOn && <Resizer cssVar="--left-w" storageKey="co.leftW" side="left" def={270} min={180} max={560} />}
          {panel && <Resizer cssVar="--right-w" storageKey="co.rightW" side="right" def={340} min={260} max={720} />}
          {drawerOn && <aside className={`left ${leftOpen ? 'open' : ''}`}>
            <div className="search-row">
              <input
                className="search"
                placeholder="Filter, or Enter for AI search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runSearch();
                  if (e.key === 'Escape') clearSearch();
                }}
                aria-label="Filter projects and chats; Enter searches by meaning"
              />
              <button
                className="btn tiny"
                disabled={!filter.trim() || !projects || !!searchStep}
                onClick={() => void runSearch()}
                title="AI search: finds chats and projects by meaning, in any language, including message text"
              >
                AI
              </button>
            </div>
            {(searchStep || searchHits || searchErr) && (
              <div className="search-results">
                <div className="section-head">
                  <span>Search</span>
                  <button className="btn tiny" onClick={clearSearch} title="Close search (Esc)">×</button>
                </div>
                {searchStep && <div className="muted small pad">{searchStep}</div>}
                {searchErr && <div className="error-text small pad">{searchErr}</div>}
                {searchHits?.length === 0 && <div className="muted small pad">Nothing found.</div>}
                <ul className="nav-list">
                  {searchHits?.map((h) => (
                    <li key={`${h.projectId}/${h.chatId || ''}/${h.docPath || ''}`}>
                      <button
                        className={h.docPath ? '' : h.chatId ? (h.chatId === chatId ? 'active' : '') : h.projectId === projectId && !chatId ? 'active' : ''}
                        title={h.docPath ? `${h.docPath}\n\n${h.why}` : h.why}
                        onClick={() => {
                          if (h.docPath) {
                            openDocument(projects || [], h).catch((e) => setSearchErr(e instanceof Error ? e.message : String(e)));
                            return;
                          }
                          navigate(h.chatId ? `/e/${env}/p/${h.projectId}/c/${h.chatId}` : `/e/${env}/p/${h.projectId}`);
                          setLeftOpen(false);
                        }}
                      >
                        <span className="nav-title">{h.docPath ? `📄 ${h.title}` : h.chatId ? h.title : `📁 ${h.title}`}</span>
                        <span className="nav-date">{h.chatId || h.docPath ? `${h.projectTitle} · ` : ''}{h.activityUtc ? formatLocal(h.activityUtc) : ''}</span>
                        {h.why && <span className="search-why">{h.why}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              className={`inbox-link ${inboxRoute ? 'active' : ''}`}
              onClick={() => { navigate(`/e/${env}/inbox`); setLeftOpen(false); void inbox.refresh(); }}
              title="Questions, captcha and browser confirmations, failed jobs and memory candidates waiting for you"
            >
              <span>Waiting for you</span>
              {!!inbox.items?.length && <span className={`badge ${inbox.unread ? 'unread' : ''}`}>{inbox.unread || inbox.items.length}</span>}
            </button>

            <div className="section-head">
              <span>Projects</span>
              <span>
                <select
                  className="sort-select"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  aria-label="Sort projects and chats"
                  title={`Sort projects and chats: ${SORT_MODES.find((m) => m.id === sortMode)?.title}`}
                >
                  {SORT_MODES.map((m) => (
                    <option key={m.id} value={m.id} title={m.title}>{m.label}</option>
                  ))}
                </select>{' '}
                {/* F10: pages of enabled modules (e.g. an import of chats from another service) */}
                {modulePages(modules).filter(({ ui }) => !ui.app).map(({ m, ui }) => (
                  <span key={`${m.id}/${ui.id}`}>
                    <button className="btn tiny" onClick={() => navigate(`/e/${env}/m/${m.id}/${ui.id}`)} disabled={!root} title={ui.title || m.title}>{ui.label || ui.title || m.title}</button>{' '}
                  </span>
                ))}
                <button className="btn tiny" onClick={() => setShowNewProject(true)} disabled={!root}>+ New</button>
              </span>
            </div>
            {projects === null && <div className="muted small pad">Loading…</div>}
            {projects?.length === 0 && <div className="muted small pad">No projects in {envName}.</div>}
            {/* F15.1: the Explorer view (☰ → Explorer view); the tree below stays the default */}
            {explorerOn && projects && explorerEl(true)}
            {!explorerOn && (<>
            <ul className="nav-list">
              {visibleProjects.filter((p) => !p.archived || p.projectId === projectId).map((p) => (
                <li key={p.folderId}>
                  <div className="chat-li proj-row">
                  <button
                    className={p.projectId === projectId ? 'active' : ''}
                    onClick={() => {
                      // 0.50.0: on the active project's draft (no chat open) a row click toggles its chat list;
                      // otherwise it opens the project draft expanded, so a new chat can still be started from a chat
                      if (p.projectId === projectId && !chatId) {
                        setProjectCollapsed((v) => !v);
                      } else {
                        setProjectCollapsed(false);
                        navigate(`/e/${env}/p/${p.projectId}`);
                      }
                    }}
                  >
                    <span
                      className="proj-toggle"
                      role="button"
                      tabIndex={0}
                      aria-expanded={p.projectId === projectId && !projectCollapsed}
                      aria-label={p.projectId === projectId && !projectCollapsed ? 'Collapse chats' : 'Expand chats'}
                      onClick={(e) => {
                        // 0.50.0: the chevron always toggles the active project; a non-active project opens expanded
                        e.stopPropagation();
                        e.preventDefault();
                        if (p.projectId === projectId) {
                          setProjectCollapsed((v) => !v);
                        } else {
                          setProjectCollapsed(false);
                          navigate(`/e/${env}/p/${p.projectId}`);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.stopPropagation();
                          e.preventDefault();
                          if (p.projectId === projectId) {
                            setProjectCollapsed((v) => !v);
                          } else {
                            setProjectCollapsed(false);
                            navigate(`/e/${env}/p/${p.projectId}`);
                          }
                        }
                      }}
                      onKeyUp={(e) => {
                        // Keep Space from activating the row button on keyup
                        if (e.key === ' ') {
                          e.stopPropagation();
                          e.preventDefault();
                        }
                      }}
                    >
                      {p.projectId === projectId && !projectCollapsed ? '\u25BE' : '\u25B8'}
                    </span>
                    <span className="nav-title">{p.title}</span>
                    <ProjectRing count={workingByProject.get(p.projectId) || 0} />
                    {p.legacy && <span className="tag">legacy</span>}
                    {p.archived && <span className="tag">archived</span>}
                    {p.kind && p.kind !== 'work' && <span className="tag">{p.kind}</span>}
                    {projectConfidential(p) && <span className="tag" title={`Confidential (${gateway().employerTitle} data)`}>conf</span>}
                    {/* 0.45.0: projects shared with me */}
                    {p.shareRole && (() => { const o = ENVIRONMENTS.find(e => e.id === p.environmentId)?.displayName ?? p.environmentId; return <span className="tag" title={`Shared by ${o}: ${p.shareRole === 'editor' ? 'can edit' : 'can view'}${p.shareVia === 'chat' ? ', selected chats only' : ''}`}>{'\u{1F465} ' + o}</span>; })()}
                  </button>
                  {/* 0.58.0: project menu; "as a chat with subchats" only without chat trees (known for the open project) */}
                  <ProjectMenu
                    archived={p.archived}
                    modes={modes.filter((m) => m.projectLabel).map((m) => ({ key: m.key, label: `${m.icon} ${m.projectLabel}`.trim(), on: projectModeDefault(p, m.key) }))}
                    actions={projectActionsFor(p, p.projectId === projectId && !!chats?.some((c) => c.parent), modes.filter((m) => m.projectLabel).map((m) => m.key))}
                    onPick={(action) => void pickProjectAction(action, p)}
                    onProperties={() => openPanel('project', { projectId: p.projectId })}
                  />
                  </div>
                  {p.projectId === projectId && !projectCollapsed && (
                    <div className="chat-list">
                      {chats === null && <div className="muted small pad">Loading chats…</div>}
                      <ul>
                        {treeRows.map(({ chat: c, depth, hasChildren, open }) => (
                          <li
                            key={c.folderId}
                            className={'chat-li tree-d' + (depth > 0 ? ' tree-child' : '')}
                            style={{ paddingLeft: depth * 14, ['--tree-x' as string]: depth * 14 - 8 + 'px' }}
                          >
                            <button
                              className={c.chatId === chatId ? 'active' : ''}
                              title={c.summary || undefined}
                              onClick={() => {
                                // 0.50.0: a click on the active chat toggles its child chats; opening a parent expands them
                                if (c.chatId === chatId && hasChildren) {
                                  writeTreeOpen(c.chatId, !open);
                                  setTreeOpenTick((n) => n + 1);
                                  return;
                                }
                                if (hasChildren && !open) {
                                  writeTreeOpen(c.chatId, true);
                                  setTreeOpenTick((n) => n + 1);
                                }
                                navigate(`/e/${env}/p/${p.projectId}/c/${c.chatId}`);
                                setLeftOpen(false);
                              }}
                            >
                              {hasChildren ? (
                                <span
                                  role="button"
                                  tabIndex={0}
                                  className="tree-toggle"
                                  aria-expanded={open}
                                  aria-label={open ? 'Collapse child chats' : 'Expand child chats'}
                                  onClick={(e) => toggleTree(e, c.chatId, open)}
                                  onKeyDown={(e) => onToggleKey(e, c.chatId, open)}
                                  onKeyUp={(e) => {
                                    // Keep Space from activating the row button on keyup
                                    if (e.key === ' ') {
                                      e.stopPropagation();
                                      e.preventDefault();
                                    }
                                  }}
                                >
                                  {open ? '\u{1F4C2}' : '\u{1F4C1}'}
                                </span>
                              ) : (
                                <span className="tree-spacer" aria-hidden="true" />
                              )}
                              <ChatStatusIcon status={statusOf(c)} />
                              <span className="nav-title">{shownTitle(treeTitle(c.title || '', depth))}</span>
                              <span className="nav-date" title={sortMode === 'created' ? 'Created' : 'Last activity'}>{formatLocal(sortMode === 'created' ? c.createdUtc : c.updatedUtc)}</span>
                            </button>
                            <ChatMenu actions={chatActionsFor(p, c)} onPick={(action) => void pickChatAction(action, c)} onProperties={() => openPanel('chat', { projectId: p.projectId, chatId: c.chatId })} />
                          </li>
                        ))}
                      </ul>
                      {archiveAndTrash(p)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {archivedProjects.length > 0 && (
              <div className="archived-projects">
                <button className="btn tiny ghost" onClick={() => setShowArchivedProjects((v) => !v)} aria-expanded={showArchivedProjects}>
                  {showArchivedProjects ? '▾' : '▸'} Archived projects ({archivedProjects.length})
                </button>
                {showArchivedProjects && (
                  <ul className="nav-list archived-list">
                    {archivedProjects.filter((p) => p.projectId !== projectId).map((p) => (
                      <li key={p.folderId} className="chat-li">
                        <button onClick={() => navigate(`/e/${env}/p/${p.projectId}`)}>
                          <span className="nav-title">{p.title}</span>
                        </button>
                        <ProjectMenu archived modes={modes.filter((m) => m.projectLabel).map((m) => ({ key: m.key, label: `${m.icon} ${m.projectLabel}`.trim(), on: projectModeDefault(p, m.key) }))} actions={projectActionsFor(p, false, modes.filter((m) => m.projectLabel).map((m) => m.key))} onPick={(action) => void pickProjectAction(action, p)} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {/* 0.128.0: the files of the open chat and the project workspace (in the Explorer: inside their folders); 0.129.0: the chat folder */}
            {project && (
              <div className="tree-extra">
                {chat && <ChatFolder key={chat.chatId} chat={chat} project={project} chats={chats} root={root} authOk={authOk} showSubchats onOpenChat={exOpenChat} />}
                <ProjectWorkspace project={project} owner={owner} root={root} authOk={authOk} />
              </div>
            )}
            </>)}
            {pendingBridge.length > 0 && (
              <div className="pending-bridge">
                <div className="section-head"><span>On home agent, not in Drive</span></div>
                {pendingBridge.map((id) => (
                  <button
                    key={id}
                    className="btn tiny wide"
                    title="Create project.json in AI-Workbench for this Bridge project"
                    onClick={async () => {
                      if (!root) return;
                      const p = await createProject(root, { projectId: id, environmentId: env, title: id, description: '', defaultAgentId: 'claude' });
                      mutateProjects((prev) => [p, ...(prev || [])]);
                      navigate(`/e/${env}/p/${p.projectId}`);
                    }}
                  >
                    + {id}
                  </button>
                ))}
              </div>
            )}
          </aside>}

          <main className="center">
            {/* F17a.1 (SPEC §3.6c п. 4.1): "← | ⌂ | ▭ | name" over any open object */}
            {root && host && place.view !== 'other' && (
              <NavStrip title={here.title || '…'} icon={here.icon} img={here.img} atDesk={place.view === 'desk'} dot={anyBadge} onBack={goBack} onDesk={goDesk}
                projectLink={appTarget ? { label: appTarget.fn, onOpen: () => openAddr(appTarget.addr) } : undefined}
                recentsOpen={recentsOpen} onRecents={() => { setAllOpen(false); setRecentsOpen((v) => !v); }} />
            )}
            {fatal && deskFromDb && <p className="error-text small pad">Google Drive is not available ({fatal}). Chats and files open when it is back; trying again.</p>}
            {!root || !host ? (
              deskFromDb ? deskEl : <div className="empty">Connecting to AI-Workbench…</div>
            ) : inboxRoute ? (
              <InboxView env={env} inbox={inbox} />
            ) : place.view === 'folder' && place.id === 'watchers' && env === auth.homeEnv ? (
              <WatchersView env={auth.homeEnv} {...watchers} selected={new URLSearchParams(search).get('w')} onOpenChat={openWatcherChat} onSchedulePause={pauseWatcherSchedule} />
            ) : place.view === 'folder' && place.id === 'incoming' ? (
              <IncomingPage own={env === auth.homeEnv} inboxes={(projects || []).filter((x) => x.inbox && x.environmentId === env && !x.shareRole && !x.archived)} pool={guessPool}
                onMove={async (c, pid) => { await exMove(c, { projectId: pid, folder: '' }); }} onOpenChat={(pid, cid) => navigate(`/e/${env}/p/${pid}/c/${cid}`)} />
            ) : place.view === 'folder' && place.id === 'recent' ? (
              <RecentPage own={env === auth.homeEnv} cards={recentCards} onOpen={openRecent} onRemove={removeRecent} onClear={clearRecents} />
            ) : place.view === 'folder' ? (
              <ServiceFolderPage env={env} own={env === auth.homeEnv} id={place.id} projects={(projects || []).filter((x) => x.environmentId === env)} modules={modules} rootId={root.id}
                chatUpdated={(cid) => { for (const e of Object.values(exChats)) { const c = e.list.find((x) => x.chatId === cid); if (c) return c.updatedUtc || null; } return chats?.find((x) => x.chatId === cid)?.updatedUtc || null; }}
                onOpenChat={(pid, cid) => navigate(`/e/${env}/p/${pid}/c/${cid}`)} onProperties={(pid) => openPanel('project', { projectId: pid })} onInbox={() => navigate(`/e/${env}/inbox`)} />
            ) : place.view === 'explorer' ? (
              <div className="explorer-app">{explorerEl(false)}</div>
            ) : place.view === 'settings' && place.folder === 'system' ? (
              place.item
                ? <SystemPage key={place.item} id={place.item} owner={owner} health={health} limits={limits} host={host} hostPref={hostPref} onHostPref={setHostPref} env={env} />
                : <SystemFolder ctx={navCtx} hasHost={!!owner} />
            ) : place.view === 'settings' && place.folder === 'modules' ? (
              place.item
                ? <ModulePage key={place.item} m={modules.find((x) => x.id === place.item)} me={auth.homeEnv} owner={!!auth.owner}
                    onOpenApp={(m) => { const a = shellApps([m])[0]; if (a) openApp(a); }}
                    onRemoved={() => navigate(`/e/${encodeURIComponent(env)}/settings/modules`, { replace: true })} />
                : <ModulesFolder ctx={navCtx} modules={modules} owner={!!auth.owner} />
            ) : place.view === 'settings' ? (
              <SettingsPage env={env} open={openAddr} here={{ chat: !!chat, project: !!project }} onResetDesk={() => { const d = buildDesk(); if (d) desk.replace(d); }} />
            ) : modulePageRoute ? null : viewerChat ? (
              // 0.135.0: the state goes along (chat.open draft: the line for the message box)
              <Navigate to={`/e/${env}/p/${viewerChat.projectId}/c/${viewerChat.chatId}${search}`} replace state={{ ...(loc.state as object | null), ...CO_AUTO }} />
            ) : chat && project ? viewerWrap(
              <ChatView
                key={chat.folderId}
                viewer={viewer ? { mode: viewer.mode, doc: viewer.doc } : undefined}
                viewerAsk={viewer ? viewerAsk : null}
                onEvents={viewer ? setViewerEvents : undefined}
                onCanAsk={viewer ? setViewerCanAsk : undefined}
                root={root}
                host={host}
                hosts={hosts!}
                owners={owners}
                hostAuto={hostPref === 'auto' && !waitOwn}
                holdOwn={waitOwn}
                env={env}
                project={project}
                chat={chat}
                authOk={authOk}
                author={auth.email}
                capabilities={capabilities}
                hostHealth={health}
                owner={owner}
                limits={limits}
                onChatUpdated={refreshChats}
                projectChats={chats}
                folderProjectId={drawerOn && explorerOn ? exFolderProject : undefined}
                onChatAction={(action) => void pickChatAction(action, chat)}
                onChatCreated={(c) => {
                  // 0.33.0: branch / follow-up opened from this chat
                  setChats((prev) => [c, ...(prev || []).filter((x) => x.chatId !== c.chatId)]);
                  navigate(`/e/${env}/p/${c.projectId}/c/${c.chatId}`);
                }}
                onProjectChanged={(p) => mutateProjects((prev) => (prev || []).map((x) => (x.folderId === p.folderId ? p : x)))}
              />
            ) : project && (!viewer || chats) ? viewerWrap(
              // 0.17.0: selecting a project opens a new chat at once; it is saved with the first message.
              <ChatView
                key={`draft:${project.projectId}${viewer ? ':' + viewer.mode.key : ''}`}
                viewer={viewer ? { mode: viewer.mode, doc: viewer.doc } : undefined}
                viewerAsk={viewer ? viewerAsk : null}
                onEvents={viewer ? setViewerEvents : undefined}
                onCanAsk={viewer ? setViewerCanAsk : undefined}
                onHostChange={(id) => { if (hostPref !== 'auto' && HOSTS.some((h) => h.id === id)) setHostId(id as HostId); }}
                root={root}
                host={host}
                hosts={hosts!}
                owners={owners}
                hostAuto={hostPref === 'auto' && !waitOwn}
                holdOwn={waitOwn}
                env={env}
                project={project}
                chat={{
                  chatId: '', projectId: project.projectId, title: 'New chat', rootBranchId: 'BR-root',
                  createdUtc: '', updatedUtc: '', folderId: '', defaultMode: projectModes[0], draft: true,
                  ...(viewer ? { [viewer.mode.key]: true } : {}),
                }}
                authOk={authOk}
                author={auth.email}
                capabilities={capabilities}
                hostHealth={health}
                owner={owner}
                limits={limits}
                onChatUpdated={refreshChats}
                onChatAction={() => undefined}
                onProjectChanged={(p) => mutateProjects((prev) => (prev || []).map((x) => (x.folderId === p.folderId ? p : x)))}
                onChatCreated={(c) => {
                  setChats((prev) => [c, ...(prev || []).filter((x) => x.chatId !== c.chatId)]);
                  setViewerAsk(null);
                  navigate(`/e/${env}/p/${project.projectId}/c/${c.chatId}${viewer ? search : ''}`);
                }}
              />
            ) : place.view === 'desk' ? (
              // F17a.1 (SPEC §3.6c п. 2): the desk is the first page; a new project is made in the Explorer (+) or the drawer
              deskEl
            ) : (
              <div className="empty">
                <h2>{envName}</h2>
                <p className="muted">Nothing here. <button className="link" onClick={goDesk}>Go to the desk</button></p>
              </div>
            )}
            {/* mounted on every page of the shell, so that hidden apps keep their state (also while the inbox is open) */}
            {root && (
              <AppHost modules={modules} env={env} live={liveApps} current={appNow} me={auth.homeEnv} owner={!!auth.owner}
                makeCoreCalls={pageCalls} onExit={exitApp} />
            )}
          </main>

          <FamilyPanel
            root={root}
            host={host}
            hosts={hosts}
            owners={owners}
            env={auth.homeEnv}
            author={auth.email}
            owner={owner}
            capabilities={capabilities}
            hostHealth={health}
            limits={limits}
            authOk={authOk}
          />
          {panel && (
            <aside className={`right side ${panelPinned ? 'pinned' : 'overlay'} kind-${panel.kind}`}>
              <SidePanel
                projects={projects}
                chats={chats}
                env={env}
                project={project}
                chat={chat}
                owner={owner}
                authOk={authOk}
                host={host}
                onProjectChanged={(p) => mutateProjects((prev) => (prev || []).map((x) => (x.folderId === p.folderId ? p : x)))}
              />
            </aside>
          )}
          {leftOpen && <div className="scrim only-mobile drawer-scrim" onClick={() => setLeftOpen(false)} />}
          {panel && <div className={`scrim side-scrim${panelPinned ? ' pinned' : ''}`} onClick={closePanel} />}
        </div>
      )}

      {/* F17a.2 (SPEC §3.6c п. 6): the taskbar of a wide window; below 900 px there is none and the tray is in the header */}
      {barOn && (
        <Taskbar mode={tbMode as 'full' | 'icons'} pinned={tbEntries.pinned} recent={tbEntries.recent} ctx={navCtx} info={infoAddr}
          remembered={(a) => { const r = recents.find((x) => x.addr === a); return r && r.kind !== 'chat' && r.kind !== 'project' ? { title: r.title, icon: r.icon } : undefined; }}
          count={countOf} hereAddr={hereAddr} live={liveSet} atDesk={place.view === 'desk'} allOpen={allOpen} recentsOpen={recentsOpen} dot={anyBadge}
          onDesk={goDesk} onAll={() => { setRecentsOpen(false); setAllOpen((v) => !v); }} onRecents={() => { setAllOpen(false); setRecentsOpen((v) => !v); }}
          onMove={moveTaskbarOp} />
      )}

      <AllPanel
        open={allOpen}
        onClose={() => setAllOpen(false)}
        ctx={navCtx}
        modules={modules}
        projects={projects || []}
        chatsOf={exChatsOf}
        loadAll={exLoadAll}
        count={countOf}
        isNew={isNewApp}
        here={{ chat: !!chat, project: !!project }}
        onSettingsPanel={(k) => openPanel(k)}
        family={ENVIRONMENTS.length > 1}
      />
      <RecentsPanel open={recentsOpen} cards={recentCards} onClose={() => setRecentsOpen(false)} onOpen={openRecent} onRemove={removeRecent} onClear={clearRecents} />

      {chatAction && root && hosts && (
        <ChatActionDialog
          action={chatAction.action}
          chat={chatAction.chat}
          root={root}
          hosts={hosts}
          projects={projects || []}
          onClose={() => setChatAction(null)}
          onDone={({ chat: updated, deleted }) => {
            const orig = chatAction.chat;
            setChatAction(null);
            if (deleted) {
              setChats((prev) => (prev || []).filter((c) => c.folderId !== orig.folderId));
              if (orig.chatId === chatId) navigate(`/e/${env}/p/${orig.projectId}`);
            } else if (updated) {
              if (updated.projectId !== orig.projectId) {
                setChats((prev) => (prev || []).filter((c) => c.folderId !== orig.folderId));
                navigate(`/e/${env}/p/${updated.projectId}/c/${updated.chatId}`);
              } else {
                setChats((prev) => (prev || []).map((c) => (c.folderId === updated.folderId ? updated : c)));
              }
            }
          }}
        />
      )}

      {projectAction && root && hosts && (
        <ProjectActionDialog
          action={projectAction.action}
          project={projectAction.project}
          root={root}
          hosts={hosts}
          projects={projects || []}
          onClose={() => setProjectAction(null)}
          onDone={({ project: updated, deleted, movedTo, hub }) => {
            const orig = projectAction.project;
            setProjectAction(null);
            if (deleted) mutateProjects((prev) => (prev || []).filter((x) => x.folderId !== orig.folderId));
            else if (updated) mutateProjects((prev) => (prev || []).map((x) => (x.folderId === updated.folderId ? updated : x)));
            if (movedTo) {
              setProjectCollapsed(false);
              if (movedTo.projectId === projectId) void refreshChats();
              navigate(hub ? `/e/${env}/p/${movedTo.projectId}/c/${hub.chatId}` : `/e/${env}/p/${movedTo.projectId}`);
            } else if (deleted && orig.projectId === projectId) navigate(`/e/${env}`);
            void refreshProjects();
          }}
        />
      )}

      {showNewProject && root && (
        <NewProjectDialog
          modes={modes}
          env={env}
          onClose={() => setShowNewProject(false)}
          onCreate={async (input) => {
            const p = await createProject(root, { ...input, environmentId: env });
            mutateProjects((prev) => [p, ...(prev || [])]);
            setShowNewProject(false);
            navigate(`/e/${env}/p/${p.projectId}`);
          }}
        />
      )}
    </div>
  );
}

function NewProjectDialog({
  env, onClose, onCreate, modes,
}: {
  env: EnvironmentId;
  onClose: () => void;
  onCreate: (i: { projectId: string; title: string; description: string; defaultAgentId: AgentId } & Record<string, unknown>) => Promise<void>;
  modes: ModeDecl[];
}) {
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [agent, setAgent] = useState<AgentId>('claude');
  const [modeDefaults, setModeDefaults] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const idOk = SAFE_ID.test(projectId);
  return (
    <div className="modal-back" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!idOk || !title.trim()) return;
          setBusy(true);
          setErr(null);
          try {
            const defs = Object.fromEntries(Object.entries(modeDefaults).filter(([, on]) => on).map(([k]) => [k + 'Default', true]));
            await onCreate({ projectId, title: title.trim(), description, defaultAgentId: agent, ...defs });
          } catch (x) {
            setErr((x as Error).message);
            setBusy(false);
          }
        }}
      >
        <h3>New project in {env}</h3>
        <label>
          Project ID
          <input value={projectId} onChange={(e) => setProjectId(e.target.value)} placeholder="e.g. grad-programmes-2027" autoFocus />
        </label>
        <p className="hint">
          Must match a project key in BridgeAgent <code>config.json</code> with <code>environmentId: "{env}"</code>. Otherwise the home
          agent rejects jobs. Letters, digits, <code>-</code>, <code>_</code>, max 40.
        </p>
        {projectId && !idOk && <p className="error-text">Invalid project ID.</p>}
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Description
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Default agent
          <select value={agent} onChange={(e) => setAgent(e.target.value as AgentId)}>
            {PICKABLE_AGENTS.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
          </select>
        </label>
        {/* F10: new chats of the project start with a mode of a module on (each chat can switch it) */}
        {modes.filter((m) => m.projectLabel).map((m) => (
          <label key={m.key} className="check">
            <input type="checkbox" checked={!!modeDefaults[m.key]} onChange={(e) => setModeDefaults((d) => ({ ...d, [m.key]: e.target.checked }))} />
            {`${m.icon} ${m.newProjectHint || m.projectLabel}`.trim()}
          </label>
        ))}
        {err && <p className="error-text">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !idOk || !title.trim()}>{busy ? 'Creating…' : 'Create'}</button>
        </div>
      </form>
    </div>
  );
}

// F12: of two copies of a host's owner.json (Drive, database) the one written last
function newerOwner(a: OwnerInfo | null, b: OwnerInfo | null): OwnerInfo | null {
  if (!a) return b;
  if (!b) return a;
  const ta = Date.parse(a.updatedUtc || '') || 0;
  const tb = Date.parse(b.updatedUtc || '') || 0;
  return tb >= ta ? b : a;
}
