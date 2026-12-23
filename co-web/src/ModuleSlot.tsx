// SPDX-License-Identifier: AGPL-3.0-or-later
// Freedom F10 (SPEC §3.6): slots for module pages. CO Web knows no module by name: it asks db.php modules_list which
// modules are on, and shows each page a module declared for a slot in a sandboxed iframe without same-origin:
//   ui.header   - inline in the header, sized by the page;  ui.page - a whole page in the centre (ModulePage);
//   ui.composer - in the action row of the message box;  ui.hint - a hidden page that reads the composer text
//                 (permission composer.read) and answers with a hint.
// The page talks to CO Web only through ext/1 (extBridge.ts): context, calls of its own declared ops, generic core calls
// of the points it has the permission for (coreCalls, given by the place that shows the slot), its size, its hint; with
// permissions also the message box, microphone and speech of the composer slot (composerMedia.ts), uploads and a little
// storage. A module with data about people (manifest personal) asks a person whose switch is "ask" right in the slot.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioCapture, audioFileName, AudioPlayback, mediaSupport, platformDictation, SpeechCapture } from './composerMedia';
import { dbAppData, dbAppNotify, dbModuleCall, dbModuleList, dbModulePerson, dbModuleUpload } from './dbapi';
import { callRoute, capabilityRefusal, chatDraftText, chatOpenPath, deviceCaller, deviceOpSlot, moduleUrl, navTarget, parseExtMessage, partCountsOf, reqRefusal, setModuleBadge, SLOT_PERMISSION, THEME_VARS, type ExtRequest, type ModuleHint, type ModuleInfo, type ModuleUi } from './extBridge';
import { setModuleList } from './moduleStore';
import { fileService } from './moduleServices';
import type { ChatEvent } from './types';

import { useInterval } from './hooks';
import {Tray, useTray} from './Tray';
import {trayItems, trayPosition} from './trayModel';
import { getToken } from './auth';
import { useNavigate } from 'react-router-dom';
import { envOfPath, shellRoute } from './appStack';
import { APP_REFRESH } from './appEvents';
import { askAboutFile, type FileAskState } from './FileViewer';
import { setImportSources } from './importPoint';
import { MODULE_PARTS, modulePartCount, pruneModulePartCounts, registerChatPart, setModulePartCounts, type ChatPartId, type ChatRef } from './chatFolder';
import { cardPage, type ModuleCardRef } from './messageCards';

/** Handlers of generic core calls ("core.<point>.<call>") a slot offers its pages; refused unless the manifest declares the permission. */
export type CoreCalls = Record<string, (args: Record<string, unknown>, caller: ModuleInfo) => Promise<unknown>>;

const RELOAD_MS = 5 * 60 * 1000;
export const MODULES_CHANGED = 'co-modules-changed';
export const MODULES_LOADED = 'co-modules-loaded';
let lastList: ModuleInfo[] = [];

/** The list the shell loaded last (useModules), for places deeper in the tree such as the composer. */
export function useModuleList(): ModuleInfo[] {
  const [list, setList] = useState<ModuleInfo[]>(lastList);
  useEffect(() => {
    const f = () => setList(lastList);
    f();
    window.addEventListener(MODULES_LOADED, f);
    return () => window.removeEventListener(MODULES_LOADED, f);
  }, []);
  return list;
}

/** The module part of window.coDesktop (CO Desktop, CO Resident): device ops and the per-device switch (ext/1 device.tools). */
export interface DeviceModules {
  moduleOp?: (module: string, op: string, args: Record<string, unknown>, caller?: { token: string }) => Promise<unknown>;
  moduleDevice?: () => Promise<{ id: string; on: boolean; active: boolean; tools: string[]; problem: string; warning: string }[]>;
  moduleDeviceSet?: (module: string, on: boolean) => Promise<unknown>;
}
export function deviceModules(): DeviceModules | null {
  const d = (window as unknown as { coDesktop?: DeviceModules }).coDesktop;
  return d && typeof d.moduleOp === 'function' ? d : null;
}

/** Enabled modules of the signed-in person (the owner also gets the disabled ones); reloads on MODULES_CHANGED. */
export function useModules(authOk: boolean): ModuleInfo[] {
  const [list, setList] = useState<ModuleInfo[]>([]);
  const load = useCallback(async () => {
    if (!authOk) return;
    try {
      const { modules: l, importLabels } = await dbModuleList();
      // a source an enabled module declares wins over the label of a switched-off one
      setImportSources([...importLabels, ...l.filter((m) => m.enabled).flatMap((m) => m.imports || [])]);
      lastList = l;
      setList(l);
      setModuleList(l);
      window.dispatchEvent(new Event(MODULES_LOADED));
    } catch { /* keep the last list (database down, schema < 27) */ }
  }, [authOk]);
  // vNEXT: the first load follows the first paint (idle, at most 300 ms later); a hidden page (CO Desktop in the tray) loads when shown
  useEffect(() => {
    let done = false;
    let idle: number | undefined;
    const run = () => { if (done) return; done = true; document.removeEventListener('visibilitychange', onVis); void load(); };
    const onVis = () => { if (!document.hidden) run(); };
    if (document.hidden) document.addEventListener('visibilitychange', onVis);
    else if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run, { timeout: 300 });
    else idle = window.setTimeout(run, 50);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', onVis);
      if (idle !== undefined) { if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle); window.clearTimeout(idle); }
    };
  }, [load]);
  useEffect(() => {
    const f = () => void load();
    window.addEventListener(MODULES_CHANGED, f);
    return () => window.removeEventListener(MODULES_CHANGED, f);
  }, [load]);
  useInterval(() => void load(), RELOAD_MS, authOk);
  return list;
}

/** The list the shell loaded (useModules), for slots deeper in the page such as the composer; follows its reloads. */
export function useLoadedModules(): ModuleInfo[] {
  const [list, setList] = useState<ModuleInfo[]>(lastList);
  useEffect(() => {
    const f = () => setList(lastList);
    window.addEventListener(MODULES_LOADED, f);
    f();
    return () => window.removeEventListener(MODULES_LOADED, f);
  }, []);
  return list;
}

/** The message box as the ui.composer slot sees it (ext/1 composer.input). */
export interface ComposerInput {
  /** text of the current input session (and its grey interim tail); done ends the session */
  set(text: string, interim: string, done: boolean): void;
  /** caret to the end of the box (platform voice typing types there itself) */
  focus(): void;
  /** ext/1 composer.send: the text goes out as the chat's next message with the composer's agent and model */
  send?(text: string): Promise<void>;
  /** ext/1 chat.read in the composer: the messages of the chat (voice mode waits for the agent's answer) */
  events?: ChatEvent[];
}

const STORE_PREFIX = 'co.ext.';
const SEND_TOUCH_MS = 10 * 60_000;
const SEND_PER_TOUCH = 10;
/** The composer sent its message: composer pages get the event 'sent', speech recognition stops without a last result. */
export const COMPOSER_SENT = 'co-composer-sent';

function theme(el: HTMLElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!el) return out;
  const cs = getComputedStyle(el);
  for (const v of THEME_VARS) {
    const x = cs.getPropertyValue(v).trim();
    if (x) out[v] = x;
  }
  out.font = cs.fontFamily;
  out.skinStyle = document.documentElement.dataset.skinStyle || "";
  out.scheme = cs.colorScheme === 'dark' ? 'dark' : 'light';
  return out;
}

interface FrameProps {
  m: ModuleInfo; ui: ModuleUi; me?: string; owner: boolean;
  /** inline: sized by the page (header); fill: the whole box (page); hidden: no box at all (hint);
   * block: the width of its place, the height the page asks for (a part of a chat folder, 0.131.0);
   * widget: the box of a widget of the desk, sized by the person in cells (0.170.0) */
  mode?: 'inline' | 'fill' | 'hidden' | 'block' | 'widget';
  coreCalls?: CoreCalls;
  /** extra context of the place (e.g. the environment of a page) */
  extra?: Record<string, unknown>;
  /** text of the composer for a ui.hint page (only sent when the module has the slot's permission) */
  composer?: string;
  onHint?: (h: ModuleHint | null) => void;
  input?: ComposerInput;
  /** Drive root for the file services of ext/1 (file.*) */
  rootId?: string | null;
  /** a viewer pane of a chat mode (ui.panel): its chat and what it may do there */
  panel?: PanelLink;
  /** a full-window page shown now (false: an app kept alive while hidden, F14e.1); its title applies only while shown */
  active?: boolean;
  /** Esc the page did not use itself (ext/1 'key'): the shell leaves the app */
  onEscape?: () => void;
  /** "Open it again" of a full-window page that reloaded itself and was closed (the shell mounts a fresh frame) */
  onReopen?: () => void;
}

/** What a viewer pane (ui.panel of a chat mode) is linked to: its chat, and what it may do there. */
export interface PanelLink {
  chat: { id: string | null; title: string; projectId?: string | null };
  events: ChatEvent[] | null;
  canAsk: boolean;
  ask: (text: string, files: File[], send?: boolean) => void;
  reveal: (eventId: string) => void;
  close: () => void;
}

// the fields of chat events a viewer gets (permission chat.read)
const slimEvent = (e: ChatEvent) => ({ eventId: e.eventId, type: e.type, text: e.text ?? '', status: e.status ?? null, createdUtc: e.createdUtc, jobId: e.jobId ?? null });

/** Core services of ext/1 for a page (modules/EXT1.md; the permission is checked by the caller). */
async function service(name: string, args: Record<string, unknown>, rootId: string | null, panel: PanelLink | undefined): Promise<{ data: unknown; transfer: Transferable[] }> {
  if (name.startsWith('file.')) {
    if (!rootId) throw new Error('Google Drive is not ready yet.');
    return fileService(rootId, name, args);
  }
  if (!panel) throw new Error('not_a_panel');
  if (name === 'chat.ask') {
    if (!panel.canAsk) throw new Error('This chat does not take questions now.');
    const text = typeof args.text === 'string' ? args.text.slice(0, 100_000) : '';
    if (!text.trim()) throw new Error('empty question');
    const files = (Array.isArray(args.files) ? args.files : []).slice(0, 10).flatMap((f) => {
      const x = f as { name?: unknown; type?: unknown; bytes?: unknown };
      if (typeof x?.name !== 'string' || !(x.bytes instanceof ArrayBuffer) || /[/\\]/.test(x.name)) return [];
      return [new File([x.bytes], x.name.slice(0, 120), { type: typeof x.type === 'string' ? x.type : 'application/octet-stream' })];
    });
    // 0.135.0: send false - only into the message box of the chat; the person adds the question and sends it
    panel.ask(text, files, args.send !== false);
    return { data: { ok: true }, transfer: [] };
  }
  if (name === 'chat.reveal') {
    if (typeof args.eventId !== 'string') throw new Error('invalid eventId');
    panel.reveal(args.eventId);
    return { data: { ok: true }, transfer: [] };
  }
  if (name === 'panel.close') {
    panel.close();
    return { data: { ok: true }, transfer: [] };
  }
  throw new Error('unknown_request');
}

export function ModuleFrame({ m, ui, me, owner, mode = 'inline', coreCalls, extra, composer, onHint, input, rootId, panel, active = true, onEscape, onReopen }: FrameProps) {
  const registerTray=useTray(); const trayToken=useRef({}); const trayAnchor=useRef<DOMRect|null>(null);
  const [declarativeTray,setDeclarativeTray]=useState(false);
  useEffect(()=>()=>{registerTray?.(trayToken.current,null);},[registerTray]);
  const frame = useRef<HTMLIFrameElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<{ w: number; h: number; overlay: boolean }>({ w: 0, h: 0, overlay: false });
  const [closed, setClosed] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const mod = useRef(m);
  mod.current = m;
  const calls = useRef(coreCalls);
  calls.current = coreCalls;
  const hintCb = useRef(onHint);
  hintCb.current = onHint;
  const routerNav = useNavigate();
  const escCb = useRef(onEscape);
  escCb.current = onEscape;
  const activeRef = useRef(active);
  activeRef.current = active;
  // the window title a full-window page asked for; a hidden app gets it back when it is shown again
  const pageTitle = useRef('');
  useEffect(() => {
    if (active && pageTitle.current && mode === 'fill' && ui.slot === 'ui.page') document.title = pageTitle.current;
  }, [active, mode, ui.slot]);
  const src = moduleUrl(m, ui.entry);
  const extraKey = JSON.stringify(extra ?? {});

  const ctx = useCallback(() => ({
    ext: 1, module: m.id, version: m.version, slot: ui.slot, me, owner, vw: window.innerWidth, tray: ui.slot === 'ui.header',
    theme: theme(wrap.current), person: m.personal?.mode ?? null,
    ...(ui.slot === 'ui.composer' ? { media: mediaSupport() } : {}), ...(JSON.parse(extraKey) as Record<string, unknown>),
  }), [m.id, m.version, m.personal?.mode, ui.slot, me, owner, extraKey]);

  // ext/1 runs over a MessageChannel handed to the page on its first hello: a page the frame navigates to later (only
  // 'self' and the Google sign-in are allowed by frame-src) gets the same window and the same 'null' origin, but not
  // the port. A second load of the frame means it navigated or reloaded itself: the channel closes, the slot goes dark
  // (an update of the module changes the key of the frame, so it mounts fresh).
  const port = useRef<MessagePort | null>(null);
  const loads = useRef(0);
  const [dead, setDead] = useState(false);
  const send = useCallback((msg: Record<string, unknown>, transfer: Transferable[] = []) => { port.current?.postMessage({ ext: 1, ...msg }, transfer); }, []);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const rootRef = useRef(rootId);
  rootRef.current = rootId;
  // a viewer pane gets the messages of its chat (chat.read); so does a composer page (voice mode waits for the answer)
  const composerChat = ui.slot === 'ui.composer' && !!input?.events;
  const chatOn = (!!panel || composerChat) && m.permissions.includes('chat.read');
  const evs = panel ? panel.events : input?.events;
  const canAsk = panel ? !!panel.canAsk : !!input?.send;
  const slim = useMemo(() => (chatOn ? (evs || []).map(slimEvent) : null), [chatOn, evs]);
  const chatRef = useRef({ slim, canAsk });
  chatRef.current = { slim, canAsk };
  const sendChat = useCallback(() => {
    if (chatRef.current.slim) send({ t: 'chat', events: chatRef.current.slim, canAsk: chatRef.current.canAsk });
  }, [send]);
  useEffect(() => sendChat(), [slim, canAsk, sendChat]);
  const inputRef = useRef(input);
  inputRef.current = input;
  // microphone and speech run here on the page's behalf (ext/1 media.audio / media.speech); one of each per frame
  const audio = useRef<AudioCapture | null>(null);
  const speech = useRef<SpeechCapture | null>(null);
  const player = useRef<AudioPlayback | null>(null);
  useEffect(() => () => { audio.current?.cancel(); speech.current?.dispose(); player.current?.stop(); }, []);
  // composer.send needs the person: a click into this frame (the frame takes the focus) allows up to SEND_PER_TOUCH
  // messages within SEND_TOUCH_MS (a voice conversation), so a page cannot send on its own
  const touch = useRef({ at: 0, sent: 0 });
  useEffect(() => {
    if (ui.slot !== 'ui.composer' || !m.permissions.includes('composer.send')) return;
    const f = () => setTimeout(() => {
      if (document.activeElement === frame.current) touch.current = { at: Date.now(), sent: 0 };
    }, 0);
    window.addEventListener('blur', f);
    return () => window.removeEventListener('blur', f);
  }, [ui.slot, m.permissions]);
  // ext/1 F14b-1: an agent ran an action of this module (appEvents.ts): its pages load their data again
  useEffect(() => {
    const f = (e: Event) => {
      const d = (e as CustomEvent<{ module: string; actions: string[] }>).detail;
      if (d?.module === m.id) send({ t: 'event', type: 'refresh', data: { by: 'agent', actions: d.actions } });
    };
    window.addEventListener(APP_REFRESH, f);
    return () => window.removeEventListener(APP_REFRESH, f);
  }, [m.id, send]);
  useEffect(() => {
    if (ui.slot !== 'ui.composer') return;
    const f = () => {
      speech.current?.dispose();
      send({ t: 'event', type: 'sent', data: null });
    };
    window.addEventListener(COMPOSER_SENT, f);
    return () => window.removeEventListener(COMPOSER_SENT, f);
  }, [ui.slot, send]);

  const capability = useCallback(async (r: ExtRequest): Promise<unknown> => {
    switch (r.t) {
      case 'input': {
        const box = inputRef.current;
        if (!box) throw new Error('no_message_box');
        if (r.focus) box.focus();
        else box.set(r.text, r.interim, r.done);
        return null;
      }
      case 'audio': {
        audio.current ??= new AudioCapture((u) => send({ t: 'event', type: 'audio', data: u }));
        if (r.action === 'start') {
          await audio.current.start(r.maxSeconds, r.silenceMs);
          return null;
        }
        if (r.action === 'cancel') {
          audio.current.cancel();
          return null;
        }
        const blob = await audio.current.stop();
        return blob ? { file: blob, filename: audioFileName(blob.type), type: blob.type } : null;
      }
      case 'speech': {
        if (r.action === 'platform') {
          const p = platformDictation();
          if (!p) throw new Error('no_platform_dictation');
          inputRef.current?.focus();
          await p();
          return null;
        }
        speech.current ??= new SpeechCapture((u) => send({ t: 'event', type: 'speech', data: u }));
        if (r.action === 'start') speech.current.start(r.lang);
        else speech.current.stop();
        return null;
      }
      case 'send': {
        const box = inputRef.current;
        if (!box?.send) throw new Error('no_message_box');
        const t = touch.current;
        if (Date.now() - t.at > SEND_TOUCH_MS || t.sent >= SEND_PER_TOUCH) throw new Error('needs_user_touch');
        t.sent++;
        await box.send(r.text);
        return { ok: true };
      }
      case 'play': {
        player.current ??= new AudioPlayback();
        if (r.action === 'stop' || !r.bytes) {
          player.current.stop();
          return null;
        }
        return player.current.play(r.bytes, r.type);
      }
      case 'upload':
        return dbModuleUpload(mod.current.id, r.name, r.file, r.filename, r.fields);
      case 'storage': {
        const key = `${STORE_PREFIX}${mod.current.id}.${r.key}`;
        try {
          if (r.action === 'get') return localStorage.getItem(key);
          if (r.value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, r.value);
        } catch { /* private mode: nothing kept */ }
        return null;
      }
      default:
        throw new Error('unknown_request');
    }
  }, [send]);

  const onPortMsg = useCallback((e: MessageEvent) => {
    const items=trayItems(e.data);
    if(items && ui.slot==='ui.header' && registerTray && mod.current.enabled && port.current) {
      setDeclarativeTray(true);
      registerTray(trayToken.current,{key:mod.current.id+'/'+ui.id,items,activate:(id,rect)=>{trayAnchor.current=rect;send({t:'tray.activate',id});}});
      return;
    }
    const r = parseExtMessage(e.data);
    if (!r) return;
    if (r.t === 'size') {
      setSize(r);
      if (!r.overlay) setClosed({ w: r.w, h: r.h });
    } else if (r.t === 'badge') {
      if (mod.current.enabled) setModuleBadge(mod.current.id, r.value);
    } else if (r.t === 'call') {
      if (r.error) {
        send({ t: 'result', id: r.id, ok: false, error: r.error });
        return;
      }
      const dev = deviceModules();
      // device ops only from the module's settings page or its app, never from an always-visible slot
      const to = callRoute(mod.current, r.op, !!dev && deviceOpSlot(ui));
      if ('error' in to) {
        send({ t: 'result', id: r.id, ok: false, error: to.error });
        return;
      }
      let run: Promise<unknown>;
      if (r.op.startsWith('core.')) {
        // answered by CO Web itself; a slot that offers no such call refuses it
        const h = calls.current?.[r.op];
        run = h ? h(r.args, mod.current) : Promise.reject(new Error('core_call_unavailable'));
      } else if (to.route === 'device') {
        // a device op goes to the app this page runs in (CO Desktop / CO Resident), which checks it again
        // K10b: the app verifies who is calling by the token of THIS window's sign-in; the page's args cannot say it
        run = dev!.moduleOp!(mod.current.id, r.op, r.args, deviceCaller(getToken()));
      } else {
        run = dbModuleCall(r.op, r.args, r.timeoutMs);
      }
      run.then(
        (data) => send({ t: 'result', id: r.id, ok: true, data }),
        (err) => send({ t: 'result', id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    } else if (r.t === 'req') {
      // core services of ext/1: files, the chat of a viewer pane (modules/EXT1.md)
      const why = reqRefusal(mod.current, r.name, ui.slot);
      if (why) {
        send({ t: 'result', id: r.id, ok: false, error: why });
        return;
      }
      // 0.131.0: counts of the module's own chat-folder part (ui.chatPart): which chats have something there
      if (r.name === 'chat.partCounts') {
        const pc = partCountsOf(mod.current, r.args);
        if (!pc) {
          send({ t: 'result', id: r.id, ok: false, error: 'invalid counts' });
          return;
        }
        setModulePartCounts(mod.current.id, pc.part, pc.counts);
        send({ t: 'result', id: r.id, ok: true, data: { ok: true } });
        return;
      }
      // 0.129.2: open a chat of the person (in the shell; from a bare page or an app window in a new tab of CO)
      if (r.name === 'chat.open') {
        const env = envOfPath(window.location.pathname);
        // 0.129.3: a viewer only of the module's own chat modes: `mode` names one, else its first mode with a viewer
        const own = (mod.current.modes || []).filter((x) => x.viewer);
        const viewerParam = (typeof r.args.mode === 'string' ? own.find((x) => x.key === r.args.mode) : own[0])?.viewer?.param || '';
        const path = chatOpenPath(r.args, env || me || '', viewerParam);
        if (!path) {
          send({ t: 'result', id: r.id, ok: false, error: 'invalid chat' });
          return;
        }
        // 0.135.0: `draft` - a line for the message box of that chat (permission chat.post too); never sent by itself
        const draft = r.args.draft == null ? null : chatDraftText(r.args.draft);
        if (draft !== null && !mod.current.permissions.includes('chat.post')) {
          send({ t: 'result', id: r.id, ok: false, error: 'permission_not_declared' });
          return;
        }
        if (draft === '') {
          send({ t: 'result', id: r.id, ok: false, error: 'invalid draft' });
          return;
        }
        const state: FileAskState | undefined = draft ? { fileAsk: { text: draft, nonce: Date.now() } } : undefined;
        if (env) routerNav(path, state ? { state } : undefined);
        else window.open(path, '_blank', 'noopener');
        // a new tab of CO does not get the draft: `draft: false` tells the page
        send({ t: 'result', id: r.id, ok: true, data: { ok: true, ...(draft ? { draft: !!env } : {}) } });
        return;
      }
      // 0.132.0 file.ask: the chat of the file (or the open chat) with "About the file <path>: «quote»" in its message
      // box; the person writes the question and sends it. Only inside the shell (a bare page has no chat to go to).
      if (r.name === 'file.ask') {
        const path = typeof r.args.path === 'string' ? r.args.path : '';
        const quote = typeof r.args.quote === 'string' ? r.args.quote : '';
        // a plain path of a file (no control characters, at most 512): the text the person sees is ours, not the page's
        const ok = !!envOfPath(window.location.pathname) && path.length <= 512 && /^projects\/[^\u0000-\u001f\u007f]+$/.test(path)
          && !path.split('/').includes('..')
          && askAboutFile(routerNav, path, quote);
        send(ok ? { t: 'result', id: r.id, ok: true, data: { ok: true } } : { t: 'result', id: r.id, ok: false, error: 'no_chat' });
        return;
      }
      // F14b-3: a push of the module to the signed-in person; the server applies limits, the switch and the journal
      // F14c: data.* - the app's data kept by the core for the signed-in person (permission data.env)
      const run = r.name === 'notify.push'
        ? dbAppNotify(mod.current.id, r.args).then((data) => ({ data, transfer: [] as Transferable[] }))
        : r.name.startsWith('data.')
          ? dbAppData(mod.current.id, r.name.slice(5), r.args).then((data) => ({ data, transfer: [] as Transferable[] }))
          : service(r.name, r.args, rootRef.current ?? null, panelRef.current);
      run.then(
        ({ data, transfer }) => send({ t: 'result', id: r.id, ok: true, data }, transfer),
        (err) => send({ t: 'result', id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    } else if (r.t === 'navigate') {
      const url = navTarget(mod.current, r.url, window.location.href);
      if (!url) return;
      if (r.target === 'blank') { window.open(url, '_blank', 'noopener'); return; }
      // F14e.1: an app page of this site opens in the shell as a new history entry (Back and "← Chats" return here);
      // a full reload with replace left a bare page with no way back (the mail tray chip, 23.11)
      const u = new URL(url);
      const inShell = u.origin === window.location.origin
        ? shellRoute(u.pathname, u.search, envOfPath(window.location.pathname)) : null;
      if (inShell) routerNav(inShell);
      else window.location.replace(url);
    } else if (r.t === 'title') {
      if (mode === 'fill' && ui.slot === 'ui.page') {
        pageTitle.current = r.text;
        if (activeRef.current) document.title = r.text;
      }
    } else if (r.t === 'key') {
      if (activeRef.current) escCb.current?.();
    } else if (r.t === 'hint') {
      hintCb.current?.(r.hint);
    } else if (r.t === 'input') {
      // no answer: the box simply follows the page's session (a refused input is dropped)
      if (!capabilityRefusal(mod.current, ui.slot, r)) void capability(r).catch(() => undefined);
    } else if (r.t !== 'hello') {
      const why = capabilityRefusal(mod.current, ui.slot, r);
      if (why) {
        send({ t: 'result', id: r.id, ok: false, error: why });
        return;
      }
      capability(r).then(
        (data) => send({ t: 'result', id: r.id, ok: true, data }),
        (err) => send({ t: 'result', id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }, [send, capability, ui.slot, mode]);

  // the composer text goes only to a page of a slot whose permission the module declared
  const feedOk = !SLOT_PERMISSION[ui.slot] || m.permissions.includes(SLOT_PERMISSION[ui.slot]);
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const feedRef = useRef(feedOk);
  feedRef.current = feedOk;
  useEffect(() => {
    if (feedOk && composer !== undefined) send({ t: 'composer', text: composer });
  }, [composer, feedOk, send]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      // the page is sandboxed without same-origin, so its origin is 'null'; only its first hello opens the channel
      if (!frame.current || e.source !== frame.current.contentWindow || e.origin !== 'null') return;
      if (port.current || loads.current > 1 || parseExtMessage(e.data)?.t !== 'hello') return;
      const ch = new MessageChannel();
      ch.port1.onmessage = onPortMsg;
      port.current = ch.port1;
      // the frame has an opaque origin, so '*' is the only target; the port goes to that window only
      frame.current.contentWindow?.postMessage({ ext: 1, t: 'init', ctx: ctxRef.current() }, '*', [ch.port2]);
      sendChat();
      if (feedRef.current && composerRef.current !== undefined) ch.port1.postMessage({ ext: 1, t: 'composer', text: composerRef.current });
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onPortMsg, sendChat]);
  useEffect(() => () => { port.current?.close(); port.current = null; }, []);
  const onLoad = () => {
    loads.current += 1;
    if (loads.current > 1) {
      port.current?.close();
      port.current = null;
      registerTray?.(trayToken.current,null);
      setDead(true);
    }
  };

  // context changes (window width, theme, the person's switch) go to the page
  useEffect(() => { send({ t: 'context', ctx: ctx() }); }, [ctx, send]);
  useEffect(() => {
    const f = () => send({ t: 'context', ctx: ctx() });
    window.addEventListener('resize', f);
    window.addEventListener('co-skin-change', f);
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', f);
    return () => { window.removeEventListener('resize', f); window.removeEventListener('co-skin-change', f); mq.removeEventListener('change', f); };
  }, [ctx, send]);

  // an open popover of the page closes on a click anywhere else in CO Web
  // an open popover follows its slot when the tray scrolls sideways, the page scrolls or the window is resized
  const [, setPlace] = useState(0);
  useEffect(() => {
    if (!size.overlay) return;
    const f = () => setPlace((n) => n + 1);
    window.addEventListener('scroll', f, true);
    window.addEventListener('resize', f);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(f) : null;
    if (wrap.current) ro?.observe(wrap.current);
    return () => { window.removeEventListener('scroll', f, true); window.removeEventListener('resize', f); ro?.disconnect(); };
  }, [size.overlay]);
  useEffect(() => {
    if (!size.overlay) return;
    const f = (e: PointerEvent) => { if (e.target !== frame.current) send({ t: 'blur' }); };
    const close=()=>send({t:'blur'});
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){send({t:'blur'});(document.activeElement as HTMLElement)?.focus();}};
    document.addEventListener('pointerdown', f, true);document.addEventListener('keydown',key);window.addEventListener('co-tray-close',close);
    return () => {document.removeEventListener('pointerdown', f, true);document.removeEventListener('keydown',key);window.removeEventListener('co-tray-close',close);};
  }, [size.overlay, send]);

  if (!src || dead) {
    if (mode !== 'fill' || !dead) return null;
    return (
      <div className="muted pad">
        This page of {m.title} reloaded itself and was closed.{' '}
        {onReopen ? <button type="button" className="btn small" onClick={onReopen}>Open it again</button> : 'Open it again.'}
      </div>
    );
  }
  if (mode === 'block') {
    return (
      <span ref={wrap} className="module-block" style={{ height: closed.h || 40 }} data-module={m.id}>
        <iframe ref={frame} src={src} title={ui.title || m.title} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
          onLoad={onLoad} className="module-frame" style={{ width: '100%', height: closed.h || 40 }} />
      </span>
    );
  }
  if (mode === 'widget') {
    return (
      <span ref={wrap} className="module-widget" data-module={m.id}>
        <iframe ref={frame} src={src} title={ui.title || m.title} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
          onLoad={onLoad} className="module-frame" />
      </span>
    );
  }
  if (mode !== 'inline') {
    return (
      <span ref={wrap} className={mode === 'fill' ? 'module-page' : 'module-hidden'} data-module={m.id} aria-hidden={mode === 'hidden' || undefined}>
        <iframe
          ref={frame}
          src={src}
          title={ui.title || m.title}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          onLoad={onLoad}
          tabIndex={mode === 'hidden' ? -1 : undefined}
          className="module-frame"
        />
      </span>
    );
  }
  return (
    <span ref={wrap} className="module-slot" style={{ width: declarativeTray ? 0 : closed.w, height: declarativeTray ? 0 : closed.h || 28 }} data-module={m.id}>
      <iframe
        ref={frame}
        src={src}
        title={ui.title || m.title}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        onLoad={onLoad}
        className={size.overlay ? 'module-frame overlay' : 'module-frame'}
        style={size.overlay ? trayPosition(trayAnchor.current || wrap.current?.getBoundingClientRect() || null,size.w,size.h || 28,window.innerWidth,window.innerHeight) : { width: declarativeTray ? 0 : size.w, height: declarativeTray ? 0 : size.h || 28, visibility: declarativeTray ? 'hidden' : undefined }}
      />
    </span>
  );
}

/**
 * An open popover of a tray page is drawn fixed over the page at the place of its slot, kept inside the window: the tray
 * may scroll or clip sideways on a narrow screen, the popover must not be cut by it.
 */

/**
 * 0.131.0 ext/1 ui.chatPart: each such page of an enabled module fills its part of the chat folder (FolderContents),
 * one frame per open chat folder with ctx.chat {projectId, chatId}; the part shows when the module reported a count for
 * that chat (chat.partCounts, usually from its tray).
 */
export function useModuleChatParts(modules: ModuleInfo[], me: string | undefined, owner: boolean): void {
  const parts = useMemo(() => modules.filter((m) => m.enabled).flatMap((m) => m.ui
    .filter((u) => u.slot === 'ui.chatPart' && MODULE_PARTS.includes(u.part as ChatPartId))
    .map((ui) => ({ m, ui, part: ui.part as ChatPartId }))), [modules]);
  // counts belong to the signed-in person: another one starts empty
  useEffect(() => () => pruneModulePartCounts(new Set()), [me]);
  useEffect(() => {
    pruneModulePartCounts(new Set(modules.filter((m) => m.enabled).map((m) => m.id)));
    const off = parts.map(({ m, ui, part }) => registerChatPart({
      part,
      key: `module.${m.id}.${ui.id}`,
      count: (chat: ChatRef) => modulePartCount(m.id, part, chat.chatId),
      render: (chat: ChatRef) => (
        <ModuleFrame key={`${m.id}/${ui.id}/${m.version}/${chat.chatId}`} m={m} ui={ui} me={me} owner={owner} mode="block"
          extra={{ uiId: ui.id, chat: { projectId: chat.projectId, chatId: chat.chatId }, count: modulePartCount(m.id, part, chat.chatId) }} />
      ),
    }));
    return () => off.forEach((f) => f());
  }, [parts, modules, me, owner]);
}

/**
 * 0.138.0 ext/1 ui.messageCard: the card page of one [[card …]] line of a finished agent answer (messageCards.ts), with
 * ctx.card {id} and ctx.chat {projectId, chatId}; keyed by environment, chat and answer, so another chat never gets
 * this frame. `live` false (shared, family or read-only chat, imported answer) or no enabled module declaring the card:
 * a line of text, no frame and no request.
 */
export function MessageCard({ modules, card, me, chat, eventId, live }: {
  modules: ModuleInfo[]; card: ModuleCardRef; me?: string; chat: ChatRef; eventId: string; live: boolean;
}) {
  const page = live ? cardPage(modules, card) : null;
  if (!page) {
    return (
      <div className="msg-card-off muted small">
        📇 {live ? 'This card is not available (its module is off or has no such card).' : 'Cards are shown only in your own chat.'}
      </div>
    );
  }
  const { m, ui } = page;
  return (
    <div className="msg-card">
      <ModuleFrame key={`${me}/${m.id}/${ui.id}/${m.version}/${chat.chatId}/${eventId}/${card.id}`} m={m} ui={ui} me={me} owner={false} mode="block"
        extra={{ uiId: ui.id, card: { id: card.id }, chat: { projectId: chat.projectId, chatId: chat.chatId }, eventId }} />
    </div>
  );
}

/**
 * 0.170.0 ext/1 ui.widget: a module's widget on the desk, with ctx.widget {id, w, h, cls} (its size in cells; a new size
 * comes as a context event, the frame stays). Keyed by environment, module and widget item, so another desk never gets it.
 */
export function ModuleWidget({ m, ui, me, item, cls }: { m: ModuleInfo; ui: ModuleUi; me?: string; item: { id: string; w: number; h: number }; cls: 'phone' | 'pc' }) {
  return <ModuleFrame key={`${me}/${m.id}/${ui.id}/${m.version}/${item.id}`} m={m} ui={ui} me={me} owner={false} mode="widget"
    extra={{ uiId: ui.id, widget: { id: item.id, w: item.w, h: item.h, cls } }} />;
}

/** The pages one module declared for `slot` (Host → Modules shows ui.settings this way). */
export function ModulePages({ slot, m, me, owner }: { slot: string; m: ModuleInfo; me?: string; owner: boolean }) {
  if (!m.enabled) return null;
  return <>{m.ui.filter((u) => u.slot === slot).map((u) => <ModuleFrame key={`${me}/${owner}/${m.id}/${u.id}/${m.version}/${u.entry}`} m={m} ui={u} me={me} owner={owner} />)}</>;
}

/** "Show me in <module>?" for a person whose own switch of a personal module is still "ask". */
function PersonAsk({ m, onDone }: { m: ModuleInfo; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = async (mode: 'auto' | 'off') => {
    setBusy(true);
    try {
      await dbModulePerson(m.id, mode);
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="module-ask-wrap">
      <button type="button" className="module-ask" title={`${m.title}: your choice`} onClick={() => setOpen((o) => !o)}>{m.title} ?</button>
      {open && (
        <>
          <div className="app-menu-scrim" onClick={() => setOpen(false)} />
          <div className="module-ask-pop" role="dialog" aria-label={m.title}>
            <div><b>{m.title}</b></div>
            <div className="small">{m.personal?.question || m.description}</div>
            <div className="small muted">Only you decide this; change it any time in Host → Modules.</div>
            <div className="module-ask-btns">
              <button className="btn small primary" type="button" disabled={busy} onClick={() => void set('auto')}>Yes, show me</button>
              <button className="btn small ghost" type="button" disabled={busy} onClick={() => void set('off')}>No</button>
            </div>
            {err && <div className="small" style={{ color: 'var(--bad)' }}>{err}</div>}
          </div>
        </>
      )}
    </span>
  );
}

/** Every module page declared for `slot`, in the order of the module list. */
export function ModuleSlots({ slot, modules, me, owner, input }: { slot: string; modules: ModuleInfo[]; me?: string; owner: boolean; input?: ComposerInput }) {
  const changed = () => window.dispatchEvent(new Event(MODULES_CHANGED));
  const content = (
    <>
      {modules.filter((m) => m.enabled).map((m) => (
        <span key={m.id} className="module-group">
          {m.personal?.mode === 'ask' && slot === 'ui.header' && <PersonAsk m={m} onDone={changed} />}
          {m.ui.filter((u) => u.slot === slot).map((u) => <ModuleFrame key={`${me}/${owner}/${m.id}/${u.id}/${m.version}/${u.entry}`} m={m} ui={u} me={me} owner={owner} input={slot === 'ui.composer' ? input : undefined} />)}
        </span>
      ))}
    </>
  );
  return slot==='ui.header' ? <Tray key={`${me}/${owner}`} scope={me || 'signed-out'}>{content}</Tray> : content;
}

/** Pages (ui.page) of the enabled modules, for links in the sidebar: [module, page]. */
export function modulePages(modules: ModuleInfo[]): { m: ModuleInfo; ui: ModuleUi }[] {
  return modules.filter((m) => m.enabled).flatMap((m) => m.ui.filter((u) => u.slot === 'ui.page').map((ui) => ({ m, ui })));
}

/** One ui.page of a module, filling the centre of CO Web (route /e/:env/m/:module/:page). */
export function ModulePage({ modules, moduleId, pageId, me, owner, coreCalls, extra }: {
  modules: ModuleInfo[]; moduleId: string; pageId: string; me?: string; owner: boolean; coreCalls?: CoreCalls; extra?: Record<string, unknown>;
}) {
  const m = modules.find((x) => x.id === moduleId && x.enabled);
  const ui = m?.ui.find((u) => u.slot === 'ui.page' && u.id === pageId);
  if (!m || !ui) return <div className="empty">{modules.length ? 'This module page is not available (the module is off or not installed).' : 'Loading…'}</div>;
  return <ModuleFrame key={`${m.id}/${ui.id}/${m.version}/${ui.entry}`} m={m} ui={ui} me={me} owner={owner} mode="fill" coreCalls={coreCalls} extra={extra} />;
}

const HINT_DEBOUNCE_MS = 400;

/**
 * Hidden ui.hint pages of the enabled modules that declare composer.read: they get the composer text (debounced) and
 * answer with a hint; onHint gets the first hint of the list (null = none). CO Web shows it and never applies it.
 */
export function ModuleHints({ modules, text, me, owner, onHint }: {
  modules: ModuleInfo[]; text: string; me?: string; owner: boolean; onHint: (h: ModuleHint | null) => void;
}) {
  const [fed, setFed] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setFed(text), HINT_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);
  const pages = modules.filter((m) => m.enabled && m.permissions.includes(SLOT_PERMISSION['ui.hint']))
    .flatMap((m) => m.ui.filter((u) => u.slot === 'ui.hint').map((ui) => ({ m, ui })));
  const hints = useRef<Record<string, ModuleHint | null>>({});
  const order = pages.map((p) => `${p.m.id}/${p.ui.id}`).join(',');
  const cb = useRef(onHint);
  cb.current = onHint;
  const publish = useCallback(() => {
    const first = order.split(',').map((k) => hints.current[k]).find((h) => !!h) ?? null;
    cb.current(first);
  }, [order]);
  useEffect(() => publish(), [publish]);
  if (!pages.length) return null;
  return (
    <>
      {pages.map(({ m, ui }) => {
        const k = `${m.id}/${ui.id}`;
        return (
          <ModuleFrame key={`${k}/${m.version}/${ui.entry}`} m={m} ui={ui} me={me} owner={owner} mode="hidden" composer={fed}
            onHint={(h) => { hints.current[k] = h; publish(); }} />
        );
      })}
    </>
  );
}
