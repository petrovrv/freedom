# Cordyceps Browser 0.4.0

Windows browser application using the Evergreen WebView2 Chromium engine. It has its own native window, tabs, explicit page cards and agent controls. This is a browser shell, not a fork of the Chromium engine. Sites receive no CO host objects or web messages. Ordinary tabs use the persistent personal profile `main` (sign-ins, extensions, parked pages survive a restart). Private tabs (⋮ → Новая приватная вкладка, Ctrl+Shift+N) and every agent tab live in an InPrivate context; **Новый приватный контекст** throws that context away and keeps personal tabs. Account changes inside one context remain the person's responsibility.

## Use

Open the Browser application (globe icon) on the CO desktop, then **Открыть браузер**. The native module must be enabled on this Windows device. Save a card with **Визитка**, capture a version with **Получить текст**, and record a proposed versioned chat link with **Использовано в чате**. **Забрать управление** immediately invalidates pending agent calls; **Разрешить агенту** permits fresh calls. Website sending remains refused by the agent controls.

The agent tools are web_open, web_read, web_use, web_snapshot, web_click, web_type, web_select, web_press, web_scroll, web_status and web_back. They reuse the existing isolated-world browser policy through an in-process WebView2 CDP adapter; no debugging socket is exposed. Updated Bridge and Desktop are required: signed protocol v3 binds the environment and chat. Legacy calls without that identity fail closed. Local/private addresses and the device blocked-site list remain blocked. OTP/payment handling and action confirmations use the core policy. Human control changes and context changes cancel stale operations.

## Extensions and parked pages

⋮ → **Расширения…** installs an extension by Chrome Web Store id or link (the CRX is downloaded from the store's update service, unpacked into `<profile>/extensions/<id>` without `_metadata`, entries outside the folder refused) or from an unpacked folder, and enables, disables or removes it. WebView2 has no extension toolbar: **Открыть** and **Настройки** open the extension's popup or options page as a tab. Extensions run only in the personal profile, never in private or agent tabs. There is no automatic update; reinstalling keeps the folder and therefore the extension id and its data. Manifest V2 extensions (for example the full uBlock Origin) are not delivered for current Chromium; use their MV3 versions (uBlock Origin Lite). `<profile>/extensions-pending.json` (a list of store ids) is installed at the next start.

Right-click a tab → **Запарковать** keeps a personal page as an icon that opens at every start and is not closed by × or Ctrl+W. The list is device-local `<profile>/parked.json` (address at parking time and title, up to 20).

## Cookie banners

Consent-O-Matic answers known consent banners with "only necessary". A personal tab that still shows a banner 3–7 s after loading is answered by AI (⋮ → **Cookies: ИИ оставляет только необходимые**, on by default): an isolated-world script finds the banner (consent words, dialog or fixed box with buttons, open shadow roots; main frame only) and the server op `web_cookie_choice` sends Haiku only the site host and the button texts (at most 15, 80 characters each; 300 calls per environment and day). The model names one button: reject / only necessary / save selection, else settings, else the OK of a purely informative banner; up to three steps per banner. A button whose text accepts everything is never clicked, whatever the model answers. The steps that closed the banner are kept per host in `<profile>/cookie-choices.json` (up to 2000 hosts) and replayed without a model call; "no suitable button" is remembered for 7 days. ⋮ → **Cookies: забыть решение для этого сайта** removes it. Private and agent tabs are not touched.

## Cards and delivery

Identities are aiwb://<env>/cordyceps-browser/page/<opaque-id>. URLs live only in ISecretStore on the browser device, never in the ledger or home keeper. Rendered-text versions cover at most 60,000 characters, exclude iframe contents and retain a fingerprint rather than text. Discovery, read and explicit use have stable event IDs and committed sequence numbers. A→B→A reads resolve to the most recent read, not the most recently added unique version. Links have type cordyceps-browser.used-in, proposed state and a version-qualified source. Chat targets are syntax-checked; the chat keeper must verify access before confirmation.

The local atomic ledger is also a durable outbox. While the Browser app page is mounted in CO Desktop, it delivers bounded batches over encrypted home-relay with retries. The keeper acknowledges only a complete transaction and rejects cursor gaps, conflicting retries and use events without their links. Closing the app pauses delivery; reopening resumes from the keeper cursor. This release has no standalone background synchronizer.

The home keeper supports obj_get, obj_links, obj_changes and search. Generic web object routing uses the declared home-relay transport; shared chat lookups do not fall back to private home data. Search currently accepts opaque IDs or canonical addresses, not page text or titles. The tool library follows authorized neighbors to depth two.

Native operations wb_obj_get, wb_obj_links, wb_obj_changes and wb_sync_batch require the verified owner identity. Local limits: 500 cards, 100 versions/card, 10,000 events, 5,000 links and a 16 MiB index. History exhaustion fails visibly rather than evicting records. Home keeper limit: 100,000 events. Existing 0.1 card arrays migrate on first write without deleting cards.

## Install and verification

The release consists of Desktop, Bridge v3 capability, CO Web tray SDK/object route, the signed web module, a private home keeper and the toolbox update. Use `python modules/cordyceps-browser/home/webctl.py plan` to inspect the exact registration. After approval, `webctl.py deploy` installs the keeper through home-relay, then `webctl.py add <slug> --env <env>` binds an existing person (the stored person record must agree). The reviewable example is home/relay-registration.json. Bind WEB_STORE to a private per-environment directory and AIWB_ENV to that environment; the relay supplies HOME_RELAY_ENV and HOME_RELAY_MODULE. The site receives only encrypted payloads. Never store credentials in the registration or environment file.

Build with a unique -p:AiwbBuildRoot directory. StoreTests.csproj checks ledger semantics; preview/Preview.csproj --smoke <report> runs a minimized disposable Chromium window on synthetic data and closes only that window. home/test_keeper.py checks transactions and isolation; tests/server.php checks relay bindings. The preview executable has its own preview environment and profile.

Downloads and website permission grants are not supported in this release. A personal page that opens a new window gets a new personal tab; private and agent pages cannot open windows. Native Chromium is Windows-only; the mobile CO interface shows the application and cards but cannot host the Windows browser. Cloudflare acceptance has not been tested or guaranteed. No challenge bypass or identity spoofing is implemented.
