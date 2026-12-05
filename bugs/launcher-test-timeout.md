# co-web tests/launcher.test.mjs times out

Observed on 2026-12-05 on main b64eafe (CO Web 0.169.0) and on the branch of CO Web 0.170.0 alike:
`node tests/launcher.test.mjs` ends with `TimeoutError` (a locator waits 30 s). `tests/quick-apps.test.mjs` ends the
same way. Both start their own Vite server (`createServer`), unlike the other browser tests that use the server on
127.0.0.1:5187; the Vite log shows "Re-optimizing dependencies because vite config has changed" right before.

Not caused by the desk change (the same result on the clean main tree). To look at: whether the in-process Vite of
these two tests needs `optimizeDeps` warm-up or a longer first wait after the re-optimization, or whether the launcher
markup they wait for changed with the desk/taskbar work of F17a.
