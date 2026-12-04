# Cordyceps Browser: engine crash from an extension, and activeTab

Observed on 2026-12-04 (browser module 0.4.0, CO Desktop 0.19.3). In Bitwarden's popout tab the person chose Windows Hello; the whole browser process of the WebView2 environment exited. CO Desktop showed "The WebView control is no longer valid because the browser process crashed" (its unhandled-exception dialog) and every tab was dead.

Confirmed: no `ProcessFailed` handler existed; the error came from code touching the dead controls. Fixed in 0.5.0 (CO Desktop 0.19.4): the engine restarts once per crash and personal and parked tabs reopen, tested by killing the browser process in `preview --ui-check`. Not confirmed: why Windows Hello kills the engine (WebAuthn in WebView2 or Bitwarden's biometric path); not reproduced, no account was used.

Limitation, confirmed by probe: popups of our own toolbar do not get the `activeTab` grant of a real toolbar click, so `chrome.tabs.captureVisibleTab` and `chrome.scripting` on the page are refused for extensions without host permissions (Authenticator's QR scan). Workaround: Authenticator + → Import QR images from a saved screenshot.
