// SPDX-License-Identifier: AGPL-3.0-or-later
// F16b-3 (SPEC §3.4a п. 1.3c): the https mirror /o/#<env>/<module>/<type>/<id>… - after sign-in the page reads the
// fragment, restores the aiwb:// address and opens the object with the usual rights check. Whatever goes wrong (no such
// object, no access, a broken fragment) is one and the same neutral message.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { addrFromHash, takeMirrorHash } from './objMirror';
import { ObjCardView } from './ObjChips';
import { cardCache, openObject } from './objOpen';
import { CO_AUTO } from './pushOpen';

/** After the sign-in redirect the browser comes back to '/': a /o/ hash kept before it is opened from there. */
export function PendingMirror() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (/^\/o\/?$/.test(pathname)) return;
    const h = takeMirrorHash();
    if (h) navigate({ pathname: '/o/', hash: h }, { replace: true, state: CO_AUTO });
  }, [pathname, navigate]);
  return null;
}

export default function ObjMirror({ home }: { home: string }) {
  const { hash } = useLocation();
  const [failed, setFailed] = useState(false);
  const [card, setCard] = useState<string | null>(null); // the object is not opened, but its card is shown at the reader's level
  useEffect(() => {
    let gone = false;
    const kept = takeMirrorHash(); // always cleared, so it cannot open later
    const h = hash || kept || '';
    setFailed(false);
    setCard(null);
    const addr = addrFromHash(h);
    if (!addr) { setFailed(true); return; }
    void openObject(addr, { replace: true }).then(async (ok) => {
      if (ok || gone) return;
      // a closed door, a stone, an object without a CO route: the card of that level; level 0 and a missing address: nothing
      const c = await cardCache.get(addr);
      if (gone) return;
      if (c) setCard(addr); else setFailed(true);
    });
    return () => { gone = true; };
  }, [hash]);
  if (card) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="brand">CO</div>
          <ObjCardView addr={card} />
          <Link className="btn" to={home}>Go to CO</Link>
        </div>
      </div>
    );
  }
  if (!failed) return <div className="login"><p className="muted">Opening…</p></div>;
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand">CO</div>
        <p>This object is not available.</p>
        <Link className="btn" to={home}>Go to CO</Link>
      </div>
    </div>
  );
}
