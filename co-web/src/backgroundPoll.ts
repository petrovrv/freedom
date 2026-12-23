// SPDX-License-Identifier: AGPL-3.0-or-later
export function backgroundPoll(run: () => void, ms: number): () => void {
  const tick = () => { if (!document.hidden) run(); };
  const timer = window.setInterval(tick, ms);
  document.addEventListener('visibilitychange', tick);
  return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
}
