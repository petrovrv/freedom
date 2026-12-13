# Remote browser (0.11.0)

In the home Windows browser choose **⋮ → Удалённый доступ: включить / остановить**. Keep CO Desktop and the browser running. In CO on another device open the **Cordyceps Browser** application and press **Подключиться**. The client needs no installation. One client controls a separate window sharing the personal Chromium profile and its sign-ins; local tabs and agent tabs are not transmitted. The window stays minimized. The same menu or **Забрать управление** on the home PC revokes access immediately. Closing its owning window or disabling the module stops the host. Enabling is explicit for each browser run, not a persistent unattended service.

The client has tabs, an address bar, Back/Forward/Reload, mouse clicks, wheel/touch scroll and keyboard input. For phone keyboards and IME use the text field and its input button. Coordinates use a fixed 1100 by 700 page viewport, scaled to the client's display. Website content is drawn as a JPEG, never inserted into CO's DOM.

## Transport and trust

Both endpoints call authenticated module operations on the CO origin over HTTPS. No incoming port, raw CDP endpoint, agent tool or ordinary job queue is introduced. This release uses short HTTPS polls; WebSocket/WebRTC are future optimizations, not prerequisites. Network filtering can still block CO itself; no guarantee is made for a particular corporate network.

Only an authenticated owner can use the relay. The server derives the environment from the authenticated identity; it never accepts an environment from the request. The desktop generates an ephemeral RSA-2048 key; the client wraps a fresh AES-256 key with RSA-OAEP/SHA-256. Frames and input use AES-GCM with random 96-bit nonces and authenticated direction, session and sequence. Private keys and symmetric keys remain in process memory. CO stores only the latest encrypted frame, bounded encrypted input and public lease metadata. The public-key exchange trusts the authenticated CO server; it does not protect against a malicious CO deployment substituting keys or client code.

There is one host lease (30 seconds) and one controller lease (15 seconds) per environment. IDs are lease identifiers, not credentials. The host drains commands once; retries cannot repeat them. A new connection gets a fresh session and key. A maximum of 16 commands is accepted per request and 64 may wait; the host gives an entire received batch at most 5 seconds. An uncertain input result stops the host and cancels pending operations. Commands bind to the last captured tab/navigation generation; mismatched or older-than-10-second frames are refused. Local stop cancels input before attempting relay revocation. A failed revocation expires with the lease. Expired server state is cleared on the next authenticated exchange. Ciphertext has no durable decrypting key after the endpoints exit.

## Limits

Page capture does not include native menus, extension popups, file choosers, password/passkey/permission dialogs or OS windows. Files and clipboard are not transferred between devices. Audio, camera/microphone and calls are not forwarded. Browser features requiring native dialogs may need local interaction. Windows lock, session disconnect and logoff are not certified by the minimized-window test. Do not rely on them until an actual lock/unlock test succeeds on the target machine.

## Verification

- `tests/remote.php`: owner/environment isolation, leases, key binding, sequence bounds, queue limits, rejection of plaintext and stale input, disconnect and revoke.
- `preview --remote-check <output>`: real synthetic WebView2 capture/input, minimized window, JPEG dimensions and encryption authentication.
- `preview --remote-relay-check <output> <php> <tests/remote-router.php>`: real RemoteHost, real PHP relay via local subprocesses, RSA/AES handshake, encrypted WebView input/frames, ACK, no replay, ciphertext-only state and revoke. No personal profile or external website is used.

The HTTP fixture is CLI-only and is never an unauthenticated production route.
