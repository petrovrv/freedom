# Concierge does not know where it was opened from

Confirmed (2026-12-04): the 🛎 Concierge button in the Cordyceps Browser window (cordyceps-browser 0.3.4) opens the same assistant dialogue as the bell in the CO shell, with no information about the caller. The agent therefore cannot tell that a request about "plugins" or "browser behaviour" concerns the Cordyceps Browser. Observed: the request "install Bitwarden, Authenticator, uBlock Origin, Google Maps button; auto-accept required cookies" was sent from the Cordyceps Browser; the agent inspected the CO browser (Edge of CO Desktop, %LOCALAPPDATA%\CO\browser), found everything already installed there and answered about that browser first.

Path (code read, not traced at runtime): BrowserWindow.Chrome.cs ActionButton "🛎 Concierge" → WebModule.cs `window.OpenConcierge = context.OpenAssistant` → App.cs `OpenAssistant = () => main.OpenAssistant()` → MainWindow.OpenAssistant dispatches `new Event('co-open-assistant')` without detail → QuickApps.tsx opens the `role: assistant` app. `ConnectorModule.OpenAssistant` is `Action?` with no arguments, so the origin is lost already in the desktop contract.

Reproduction: open the Browser app → Открыть браузер → 🛎 Concierge → ask about plugins. The job text carries no hint of Cordyceps Browser.

Proposed fix (hypothesis): pass an origin (`{source:"cordyceps-browser", version, current tab domain only if the person allows}`) through OpenAssistant → `CustomEvent('co-open-assistant', {detail})` → the concierge dialogue, which adds a hidden note "[Opened from: Cordyceps Browser 0.3.4]" to the next request. Until then the concierge rules should tell the agent to ask which browser is meant when the request is about plugins or browser behaviour and the origin is unknown.

Workaround: write "в браузере Cordyceps" in the request.

Related: Cordyceps Browser 0.3.4 has no extension support (WebView2 InPrivate profile, no AreBrowserExtensionsEnabled), so the original request cannot be carried out there without a module change.
