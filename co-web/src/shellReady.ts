// SPDX-License-Identifier: AGPL-3.0-or-later
/** Read current state, not the snapshot captured by an early click. */
export async function waitForReady<T>(read: () => T | null, timeoutMs = 20_000, check = () => {}): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    check();
    const value = read();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new Error('The workbench is not loaded yet.');
    await new Promise((resolve) => setTimeout(resolve, Math.min(50, deadline - Date.now())));
  }
}
