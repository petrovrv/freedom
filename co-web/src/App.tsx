// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { onAuth, signIn, type AuthState } from './auth';
import { APP_VERSION } from './config';
import Shell from './Shell';
import ModulePage from './ModulePage';
import ObjMirror, { PendingMirror } from './ObjMirrorPage';
import { ObjPopupHost } from './ObjChips';
import { registerObjNav } from './objOpen';
import { overlayOnTop } from './navHistory';
import { PUSH_OPEN_EVENT, safePath, takePending } from './pushOpen';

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
  const [auth, setAuth] = useState<AuthState>({ status: 'signed_out' });
  useEffect(() => onAuth(setAuth), []);

  // 0.83.1: a tapped push asks the open window to show its chat (sw.js notificationclick); route in place, no reload.
  // 0.150.0 (10f): the same target also waits as a record the service worker wrote (pushOpen.ts), for a window that was frozen
  // or still loading when the message came (Android PWA): taken at start, on coming to the front and with the message.
  // What lies over the page (All, Recent, a panel) is closed, and the same page is not entered twice.
  const navigate = useNavigate();
  const signedIn = auth.status !== 'signed_out';
  useEffect(() => {
    const go = (raw: unknown) => {
      const path = safePath(raw);
      if (!path) return;
      window.dispatchEvent(new Event(PUSH_OPEN_EVENT));
      if (path !== window.location.pathname + window.location.search + window.location.hash) navigate(path, { replace: overlayOnTop() });
    };
    const take = () => { void takePending().then((p) => { if (p) go(p); }); };
    const sw = navigator.serviceWorker;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; path?: string } | null;
      if (d?.type !== 'co-open') return;
      go(d.path);
      void takePending(); // the message did it; the record must not send the window there again
      e.ports[0]?.postMessage('ok');
    };
    sw?.addEventListener('message', onMessage);
    sw?.startMessages?.();
    const onVisible = () => { if (document.visibilityState === 'visible') take(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', take);
    if (signedIn) take();
    return () => {
      sw?.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', take);
    };
  }, [navigate, signedIn]);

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
      <Route path="/e/:env" element={<Shell auth={auth} />} />
      <Route path="/e/:env/m/:moduleId/:pageId" element={<Shell auth={auth} />} />
      <Route path="/e/:env/inbox" element={<Shell auth={auth} />} />
      <Route path="/e/:env/folder/:folderId" element={<Shell auth={auth} />} />
      {/* F17a.1: the Explorer and Settings are apps of the core; /e/<env> itself is the desk */}
      <Route path="/e/:env/explorer" element={<Shell auth={auth} />} />
      <Route path="/e/:env/settings" element={<Shell auth={auth} />} />
      <Route path="/e/:env/p/:projectId" element={<Shell auth={auth} />} />
      <Route path="/e/:env/p/:projectId/c/:chatId" element={<Shell auth={auth} />} />
      {/* F10: full-window pages of modules (/x/<module>/<page> or an address a module declared); else home */}
      <Route path="*" element={<ModulePage home={`/e/${auth.homeEnv}`} me={auth.homeEnv} owner={!!auth.owner} />} />
    </Routes>
    </>
  );
}
