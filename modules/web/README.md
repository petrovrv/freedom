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

Cards currently reserve `aiwb://<env>/web/page/<id>` identities locally. Global obj_get/home-relay routing, verified website-account identity, offline delivery queue and agent browser control are NOT implemented. Do not advertise this preview as a complete Cordyceps keeper. Rendered-text versions cover at most 60,000 characters, exclude iframe contents and store only a fingerprint. Same-address cards are deduplicated only within an explicitly isolated browser context. Each new window session starts a new Chromium profile context; New context resets tabs and isolates cookies. This is not automatic identification of website accounts: changing accounts inside a context remains the user’s responsibility. Existing cards remain accessible, but their identity is never silently attached to a new context.

Downloads, popups and site permission grants are deliberately unavailable in this first preview. Desktop/mobile release integration and Cloudflare compatibility are untested.

Validation for 0.2.0: 22 store checks and seven actual Chromium smoke checks, full CO Desktop build. The prior core caller change also passed 34 Module host tests. Independent review found no remaining local-preview blockers after fixes to corrupt-index handling, concurrent writes, private profiles and navigation completion generations.


## Local keeper contract (0.2.0)

`wb_obj_get {addr}`, `wb_obj_links {addr,limit?}`, `wb_obj_changes {since?,limit?}` are native device operations requiring the host-verified owner identity. Environment is derived from that identity, never from request arguments. They disclose opaque card metadata, event history and proposed links only; no locator, title or captured text. This is a local integration boundary, not a declaration that the site can already route these operations.

Atomic ledger schema 1 replaces the old card array on first write without deleting its cards. Observations have stable event IDs and committed monotonic sequences. Reusing an ID with different data is an error. Read records refer to one exact rendered-text fingerprint and UTF-16 character count (maximum 60,000), excluding iframe contents. Historical versions are not evicted. Limits are 500 cards, 100 versions per card, 10,000 events, 5,000 links and a 16 MiB index; exhaustion fails visibly rather than silently deleting history. A failed registration does not close an already displayed text window. A durable delivery/retry queue remains future work.

The use dialog records the selected card’s latest read event, including A→B→A histories. Links carry the exact version-qualified source endpoint, ULID, proposed state and a canonical same-environment chat address. The chat address is syntax-checked only: no existence/access claim is made. The link cannot become confirmed before verification by the chat keeper. Get resolves version endpoints emitted by Links and refuses unknown versions. No raw target URLs or free-form notes enter the ledger.

Review of 0.2.0 found and fixed wrong latest-version selection and unresolvable version-qualified link endpoints; regressions cover both. No remaining local-preview blockers in follow-up review.
