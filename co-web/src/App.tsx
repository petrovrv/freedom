// SPDX-License-Identifier: AGPL-3.0-or-later
import { lazyView } from './lazyView';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { getAuth, onAuth, signIn, type AuthState } from './auth';
import { APP_VERSION } from './config';
// vNEXT: the shell chunk starts loading as soon as this module runs, in parallel with the auth check
const loadShell = import('./Shell');
const Shell = lazyView(() => loadShell);
import { watchSkin } from './skinSync';
// vNEXT: full-window module pages are not needed for the first paint of the shell
const ModulePage = lazyView(() => import('./ModulePage'));
import ObjMirror, { PendingMirror } from './ObjMirrorPage';
import { ObjPopupHost } from './ObjChips';
import { registerObjNav } from './objOpen';
import { overlayOnTop } from './navHistory';
import { CO_AUTO, PUSH_OPEN_EVENT, cancelUntil, clearPending, clearUrlIntent, decideIntent, fromMessage, loadUrlIntent, markHandled, peekPending, readDiag, reportOpen, saveUrlIntent, seenIds, storePending, stripPushParams, urlIntent, workerBranch, type Verdict, type Intent } from './pushOpen';

function Login({ error }: { error?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(error);
  useEffect(() => setErr(error), [error]);
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand">CO</div>
        <p className="muted">AI Workbench · personal access</p>
        <button
          className="btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(undefined);
            try {
              await signIn();
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Waiting for Google…' : 'Sign in with Google'}
        </button>
        {err && <p className="error-text">{err}</p>}
        <p className="tiny muted">v{APP_VERSION}</p>
      </div>
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthState>(getAuth);
  useEffect(() => onAuth(setAuth), []);
  const skinOwner = auth.status === 'signed_out' ? '' : auth.homeEnv;
  useLayoutEffect(() => skinOwner ? watchSkin(skinOwner) : undefined, [skinOwner]);

  // 0.83.1: a tapped push asks the open window to show its chat (sw.js notificationclick); route in place, no reload.
  // 0.150.0 (10f): the same target also waits as a record the service worker wrote (pushOpen.ts), for a window that was frozen
  // or still loading when the message came (Android PWA): taken at start, on coming to the front and with the message.
  // What lies over the page (All, Recent, a panel) is closed, and the same page is not entered twice.
  const navigate = useNavigate();
  const signedIn = auth.status !== 'signed_out';
  // K7b (0.154.0): a swiped-away PWA reaches the sign-in check only some seconds after the tap. The intent of the tap (id, time of
  // the tap, environment of the push; pushOpen.ts) is read (not deleted) as early as possible, also during the check; while signed
  // out it stays in the cache, so it survives an interactive sign-in that reloads the page. Tried again 2, 5 and 10 s after the
  // start, no more. It is applied once (its id is then remembered), only while fresh and for the signed-in environment, and
  // never after the person went somewhere on their own (any navigation not made by this code, Back and a REPLACE included), signed out or
  // changed account: that bumps `gen` (an unfinished read is dropped) and cancels every tap made so far.
  const heldIntent = useRef<{ i: Intent; gen: number } | null>(null);
  const homeEnvRef = useRef('');
  const signedInRef = useRef(signedIn);
  const gen = useRef(0);
  const ownNav = useRef('');
  const envRejected = useRef(new Set<string>());
  const recentLegacy = useRef(new Map<string, Intent>());
  homeEnvRef.current = auth.status === 'signed_out' ? '' : auth.homeEnv;
  signedInRef.current = signedIn;
  const cancelAll = () => {
    gen.current += 1;
    heldIntent.current = null;
    cancelUntil(Date.now());
  };
  /** 'applied' | 'dup' (done before) | 'dropped' (stale, cancelled: ignored on purpose) | 'rejected' (not for this account: the worker falls back to its neutral entry) */
  type Outcome = 'applied' | 'held' | 'dup' | 'dropped' | 'rejected';
  // the url intent (`?push=..&to=..`) stays in the address until it is applied (or refused / expired) or was kept as a record or in
  // sessionStorage; then the parameters are taken off (a replace of the shell itself, not the person's)
  const urlPending = useRef('');
  const stripUrl = () => {
    const search = window.location.search;
    if (new URLSearchParams(search).has('push')) navigate(window.location.pathname + stripPushParams(search) + window.location.hash, { replace: true, state: CO_AUTO });
  };
  const lastVerdict = useRef<Verdict | 'gen' | ''>('');
  const reportWhy = useRef('held');   // how the held intent first reached the page
  // 0.157.1: the outcome goes to the site (push.php open_diag), with the worker's branch from the cache; no path, no id
  const report = (i: Intent, why: string, outcome: Outcome) => {
    void workerBranch().then((wbranch) => reportOpen(i.id, { why, outcome, verdict: lastVerdict.current, wbranch, pwa: window.matchMedia('(display-mode: standalone)').matches, v: APP_VERSION }));
  };
  const applyIntent = (i: Intent, g: number): Outcome => {
    heldIntent.current = null;
    let navigated = false;
    const out = ((): Outcome => {
      if (g !== gen.current) { lastVerdict.current = 'gen'; return 'dropped'; }
      const d = decideIntent(i, Date.now(), homeEnvRef.current, envRejected.current);
      lastVerdict.current = d.verdict;
      if (d.consume) { markHandled(i); void clearPending(i.id); }
      if (d.outcome !== 'applied') return d.outcome;
      window.dispatchEvent(new Event(PUSH_OPEN_EVENT));
      const here = window.location.pathname + window.location.search + window.location.hash;
      if (i.path !== here) { ownNav.current = i.path; navigated = true; navigate(i.path, { replace: overlayOnTop() }); }
      return 'applied';
    })();
    clearUrlIntent(i.id);
    if (urlPending.current === i.id) { urlPending.current = ''; if (!navigated) stripUrl(); }
    return out;
  };
  const applyRef = useRef(applyIntent);
  applyRef.current = applyIntent;
  const offerRef = useRef<(i: Intent, why: string, g: number) => Outcome>(() => 'dropped');
  offerRef.current = (i, why, g) => {
    if (g !== gen.current) return 'dropped';
    if (seenIds().includes(i.id)) { lastVerdict.current = 'seen'; report(i, why, 'dup'); return 'dup'; }
    console.info('[co-push-open]', { id: i.id, why, signedIn: signedInRef.current, at: window.location.pathname });
    if (!signedInRef.current) { heldIntent.current = { i, gen: g }; reportWhy.current = why; return 'held'; }
    const out = applyRef.current(i, g);
    report(i, why, out);
    return out;
  };
  // Any navigation that this code did not make is the person's own (a push, Back / Forward, and a REPLACE too: the shell switches
  // apps and closes drawers with replace). Only the redirects of the shell itself carry state.coAuto (ModulePage, Shell, ObjMirror).
  const locNow = useLocation();
  const navType = useNavigationType();
  const locKey = locNow.pathname + locNow.search + locNow.hash;
  const locAuto = (locNow.state as { coAuto?: boolean } | null)?.coAuto === true;
  const prevLoc = useRef(locKey);
  useEffect(() => {
    if (locKey === prevLoc.current) return;
    prevLoc.current = locKey;
    if (ownNav.current === locKey) { ownNav.current = ''; return; }
    if (locAuto && navType === 'REPLACE') return;
    cancelAll();
  }, [locKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const take = (why: string) => {
      const g = gen.current;
      void peekPending().then(async (i) => {
        if (!i || g !== gen.current) return;
        if (why === 'start') console.info('[co-push-open]', { worker: await readDiag() });
        offerRef.current(i, why, g);
      });
    };
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string } | null;
      if (d?.type !== 'co-open') return;
      // the tap's own time, never the time of receipt (a message of an old worker has none: bounded legacy intent, /e/<env>/ only);
      // what is rejected (not for this account, malformed) is not acknowledged: the worker then falls back to its neutral entry
      const i = fromMessage(d, Date.now(), recentLegacy.current);
      if (i && offerRef.current(i, 'message', gen.current) !== 'rejected') e.ports[0]?.postMessage('ok');
    };
    sw?.addEventListener('message', onMessage);
    sw?.startMessages?.();
    const onVisible = () => { if (document.visibilityState === 'visible') take('visible'); };
    const onShow = () => take('pageshow');
    // the person's own first touch (outside the sign-in card) before the held target is applied cancels it
    const onTouch = (e: Event) => {
      if (!heldIntent.current || (e.target instanceof Element && e.target.closest('.login'))) return;
      cancelAll();
      void clearPending(null);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onShow);
    document.addEventListener('pointerdown', onTouch, true);
    document.addEventListener('keydown', onTouch, true);
    // the worker could not store its record: the intent came in the url (or, after an OAuth return to "/", it is kept in sessionStorage).
    // It is kept as a record and in sessionStorage; the parameters stay in the address until one of them worked or it is applied
    const fromUrl = urlIntent(window.location.search) ?? loadUrlIntent();
    const hasParams = new URLSearchParams(window.location.search).has('push');
    if (fromUrl) {
      const saved = saveUrlIntent(fromUrl);
      if (hasParams && !saved) urlPending.current = fromUrl.id;
      offerRef.current(fromUrl, 'url', gen.current);
      void storePending(fromUrl).then((ok) => {
        if (ok && urlPending.current === fromUrl.id) { urlPending.current = ''; stripUrl(); }
      });
      if (hasParams && saved) stripUrl();
    } else if (hasParams) {
      stripUrl();
    }
    take('start');
    const timers = [2000, 5000, 10000].map((ms) => window.setTimeout(() => take(`retry-${ms / 1000}s`), ms));
    return () => {
      sw?.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
      document.removeEventListener('pointerdown', onTouch, true);
      document.removeEventListener('keydown', onTouch, true);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);
  const accountKey = auth.status === 'signed_out' ? '' : auth.homeEnv;
  const prevAccount = useRef('');
  useEffect(() => {
    if (accountKey !== prevAccount.current && prevAccount.current !== '') {
      // signed out or another account: nothing of the previous one's taps (record, held target, diagnostics) stays
      cancelAll();
      void clearPending(null, true);
    }
    prevAccount.current = accountKey;
    const held = heldIntent.current;
    if (signedIn && held) report(held.i, 'held-' + reportWhy.current, applyRef.current(held.i, held.gen));
  }, [signedIn, accountKey]);

  // F16b-3: chips and the /o/ mirror open objects through the router, as the signed-in environment
  const homeEnv = auth.status === 'signed_out' ? '' : auth.homeEnv;
  useLayoutEffect(() => {
    registerObjNav((to, o) => navigate(to, o), homeEnv);
    return () => registerObjNav(null, '');
  }, [navigate, homeEnv]);

  if (auth.status === 'signed_out' && auth.checking) return <div className="login"><p className="muted">Signing in…</p></div>;
  if (auth.status === 'signed_out') return <Login error={auth.error} />;

  return (
    <>
    <PendingMirror />
    <ObjPopupHost />
    <Routes>
      {/* F16b-3: https mirror of an object address, /o/#<env>/<module>/<type>/<id> */}
      <Route path="/o" element={<ObjMirror home={`/e/${auth.homeEnv}`} />} />
      <Route path="/o/" element={<ObjMirror home={`/e/${auth.homeEnv}`} />} />
      <Route path="/e/:env" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/m/:moduleId/:pageId" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/inbox" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/folder/:folderId" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      {/* F17a.1: the Explorer and Settings are apps of the core; /e/<env> itself is the desk */}
      <Route path="/e/:env/explorer" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/settings" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      {/* F17a.6: Settings → System / Modules folders and their pages */}
      <Route path="/e/:env/settings/:folder" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/settings/:folder/:item" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/p/:projectId" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      <Route path="/e/:env/p/:projectId/c/:chatId" element={<Shell key={`${auth.email}|${auth.homeEnv}`} auth={auth} />} />
      {/* F10: full-window pages of modules (/x/<module>/<page> or an address a module declared); else home */}
      <Route path="*" element={<ModulePage home={`/e/${auth.homeEnv}`} me={auth.homeEnv} owner={!!auth.owner} />} />
    </Routes>
    </>
  );
}
