# Cordyceps Browser — local preview

Native Windows browser shell on WebView2 Chromium. Explicitly saved device-local page cards, with locators in ISecretStore and representation fingerprints in a bounded atomic index. No automatic history collector. Sites receive no CO host objects or web messages. InPrivate mode is intentional; website sign-in does not survive closing the browser.

`desktop/` is the CO Desktop native module. `wb_open` requires the host-verified owner identity and an enabled module. `preview/` is an independent executable for development. It uses its own profile, `preview` environment and Windows Credential Manager. This module is disabled by default and has not been released.

Build and tests (use a unique local AiwbBuildRoot for this worktree):

```powershell
dotnet build modules/web/preview/Preview.csproj -p:AiwbBuildRoot=C:\temp\web-build\
dotnet run --project modules/web/tests/StoreTests.csproj -p:AiwbBuildRoot=C:\temp\web-build\
dotnet run --project modules/web/preview/Preview.csproj -p:AiwbBuildRoot=C:\temp\web-build\ -- --smoke C:\temp\web-smoke.txt
```

The smoke runs a separate minimized browser on a synthetic virtual-host page, records its result, and closes only its own window. No existing browser is attached or closed. Its temporary synthetic profile is left under the OS temp directory.

Cards currently reserve `aiwb://<env>/web/page/<id>` identities locally. Global obj_get/home-relay routing, account-scoped identity, event queue, graph links and agent browser control are NOT implemented. Do not advertise this preview as a complete Cordyceps keeper. Rendered-text versions cover at most 60,000 characters, exclude iframe contents and store only a fingerprint. Same-address cards are deduplicated locally; website account scopes require a later design before production use.

Downloads, popups and site permission grants are deliberately unavailable in this first preview. Desktop/mobile release integration and Cloudflare compatibility are untested.

Validation: nine store checks, six actual Chromium smoke checks, 34 existing Module host tests, full CO Desktop build. Independent review found no remaining local-preview blockers after fixes to corrupt-index handling, concurrent writes, private profiles and navigation completion generations.
