# Cordyceps Browser 0.3.0

Windows browser application using the Evergreen WebView2 Chromium engine. It has its own native window, tabs, explicit page cards and agent controls. This is a browser shell, not a fork of the Chromium engine. Sites receive no CO host objects or web messages. InPrivate contexts isolate sessions; closing the window loses website sign-in. New context resets tabs and cookies. Account changes inside one context remain the person's responsibility.

## Use

Open the Browser application (globe icon) on the CO desktop, then **Открыть браузер**. The native module must be enabled on this Windows device. Save a card with **Визитка**, capture a version with **Получить текст**, and record a proposed versioned chat link with **Использовано в чате**. **Забрать управление** immediately invalidates pending agent calls; **Разрешить агенту** permits fresh calls. Website sending remains refused by the agent controls.

The agent tools are web_open, web_read, web_use, web_snapshot, web_click, web_type, web_select, web_press, web_scroll, web_status and web_back. They reuse the existing isolated-world browser policy through an in-process WebView2 CDP adapter; no debugging socket is exposed. Updated Bridge and Desktop are required: signed protocol v3 binds the environment and chat. Legacy calls without that identity fail closed. Local/private addresses and the device blocked-site list remain blocked. OTP/payment handling and action confirmations use the core policy. Human control changes and context changes cancel stale operations.

## Cards and delivery

Identities are aiwb://<env>/cordyceps-browser/page/<opaque-id>. URLs live only in ISecretStore on the browser device, never in the ledger or home keeper. Rendered-text versions cover at most 60,000 characters, exclude iframe contents and retain a fingerprint rather than text. Discovery, read and explicit use have stable event IDs and committed sequence numbers. A→B→A reads resolve to the most recent read, not the most recently added unique version. Links have type cordyceps-browser.used-in, proposed state and a version-qualified source. Chat targets are syntax-checked; the chat keeper must verify access before confirmation.

The local atomic ledger is also a durable outbox. While the Browser app page is mounted in CO Desktop, it delivers bounded batches over encrypted home-relay with retries. The keeper acknowledges only a complete transaction and rejects cursor gaps, conflicting retries and use events without their links. Closing the app pauses delivery; reopening resumes from the keeper cursor. This release has no standalone background synchronizer.

The home keeper supports obj_get, obj_links, obj_changes and search. Generic web object routing uses the declared home-relay transport; shared chat lookups do not fall back to private home data. Search currently accepts opaque IDs or canonical addresses, not page text or titles. The tool library follows authorized neighbors to depth two.

Native operations wb_obj_get, wb_obj_links, wb_obj_changes and wb_sync_batch require the verified owner identity. Local limits: 500 cards, 100 versions/card, 10,000 events, 5,000 links and a 16 MiB index. History exhaustion fails visibly rather than evicting records. Home keeper limit: 100,000 events. Existing 0.1 card arrays migrate on first write without deleting cards.

## Install and verification

The release consists of Desktop, Bridge v3 capability, CO Web tray SDK/object route, the signed web module, a private home keeper and the toolbox update. Use `python modules/cordyceps-browser/home/webctl.py plan` to inspect the exact registration. After approval, `webctl.py deploy` installs the keeper through home-relay, then `webctl.py add <slug> --env <env>` binds an existing person (the stored person record must agree). The reviewable example is home/relay-registration.json. Bind WEB_STORE to a private per-environment directory and AIWB_ENV to that environment; the relay supplies HOME_RELAY_ENV and HOME_RELAY_MODULE. The site receives only encrypted payloads. Never store credentials in the registration or environment file.

Build with a unique -p:AiwbBuildRoot directory. StoreTests.csproj checks ledger semantics; preview/Preview.csproj --smoke <report> runs a minimized disposable Chromium window on synthetic data and closes only that window. home/test_keeper.py checks transactions and isolation; tests/server.php checks relay bindings. The preview executable has its own preview environment and profile.

Downloads, popups and website permission grants are not supported in this release. Native Chromium is Windows-only; the mobile CO interface shows the application and cards but cannot host the Windows browser. Cloudflare acceptance has not been tested or guaranteed. No challenge bypass or identity spoofing is implemented.
