// SPDX-License-Identifier: AGPL-3.0-or-later
/** Count only visible foreground use; navigation cancels the visit. */
export function afterVisit(action: () => void, ms = 15000): () => void {
  let remaining = ms, started = 0, timer: ReturnType<typeof setTimeout> | undefined, done = false;
  const pause = () => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; remaining -= performance.now() - started; }
  };
  const sync = () => {
    pause();
    if (!done && document.visibilityState === 'visible' && document.hasFocus()) {
      started = performance.now();
      timer = setTimeout(() => { timer = undefined; done = true; action(); }, Math.max(0, remaining));
    }
  };
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  sync();
  return () => { pause(); document.removeEventListener('visibilitychange', sync); window.removeEventListener('focus', sync); window.removeEventListener('blur', sync); };
}
