// SPDX-License-Identifier: AGPL-3.0-or-later
// F17a.5 (SPEC §3.6c п. 8.5): ⛶ in the strip and the taskbar - the full-screen mode of the CO Desktop window. Only inside
// CO Desktop (window.coDesktop.setFullscreen); in a browser F11 is the browser's own and CO does not touch it. CO Desktop
// owns the mode (F11, tray menu, the strip at the top edge leave it without this page) and tells the page when it changes.
import { useEffect, useState } from 'react';
import type { DesktopBridge } from './deviceInfo';

const bridge = (): DesktopBridge | undefined => {
  const d = (window as unknown as { coDesktop?: DesktopBridge & { app?: string } }).coDesktop;
  return d && d.app === 'co-desktop' && typeof d.setFullscreen === 'function' ? d : undefined;
};

export function FullscreenButton({ className }: { className?: string }) {
  // a module window of CO Desktop (?window=1) has no full-screen mode of its own: the mode belongs to the main window
  const d = new URLSearchParams(window.location.search).has('window') ? undefined : bridge();
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!d) return;
    let alive = true;
    d.fullscreen?.().then((r) => alive && setOn((r as { on?: unknown } | null)?.on === true)).catch(() => undefined);
    const f = (e: Event) => setOn((e as CustomEvent).detail === true);
    window.addEventListener('coDesktop:fullscreen', f);
    return () => { alive = false; window.removeEventListener('coDesktop:fullscreen', f); };
  }, [d]);
  if (!d) return null;
  const label = on ? 'Exit full screen (F11)' : 'Full screen (F11)';
  return (
    <button type="button" className={className} title={label} aria-label={label} aria-pressed={on}
      onClick={() => { void d.setFullscreen!(!on).then((r) => setOn((r as { on?: unknown } | null)?.on === true)).catch(() => undefined); }}>
      <span aria-hidden="true">{on ? '⤢' : '⛶'}</span>
    </button>
  );
}
