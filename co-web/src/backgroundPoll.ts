// SPDX-License-Identifier: AGPL-3.0-or-later
import { travelOn, TRAVEL_POLL_FACTOR } from './travelMode';
export function backgroundPoll(run: () => void, ms: number): () => void {
  // vNEXT: on the road every TRAVEL_POLL_FACTOR-th tick only; coming back to the tab still runs at once
  let n = 0;
  const tick = () => { if (!document.hidden) run(); };
  const timer = window.setInterval(() => { if (!travelOn() || n++ % TRAVEL_POLL_FACTOR === 0) tick(); }, ms);
  document.addEventListener('visibilitychange', tick);
  return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
}
