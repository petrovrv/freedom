# Module web (cards of web pages)

Keeper of the **business cards of web pages** on the home server (SPEC §3.4c, stage F16d.1; code on the branch `agent/keepers-v2`, **not deployed**).
A card is the canonical record of one page: a permanent opaque id `aiwb://<env>/web/page/<id>` (public kind `web.page`), the normalized address (never the raw one),
the representations seen (hash, time, truncation flag; the text itself is never kept), what was done with the page and its links. A page card is always `tainted`.
It is another object than `cordyceps-browser/page` (private, URL only on the device of the browser): the two keepers are independent. The channel of the home relay is
encrypted; the site sees the address, the action name and the call time.

`home/cardstore.py` is the same, byte for byte, as in `modules/files/home/` (a test compares them); `home/keeper.py` has the pages, the normalization and the URL filter.

## Actions (`via: home-relay`, all `outward: false`; the arguments of the relay are FLAT: strings, integers, booleans)

| Action | Agent (`agentActions`) | Page (`pageActions`) | Arguments |
|---|---|---|---|
| `observe` | yes, handler `observe_agent` | **no** | `events`: a JSON array in a STRING of at most 65 536 characters (an array in `args` is refused by the relay) |
| `catalog_bind` | yes, handler `catalog_bind_agent` | no | `items`: a JSON array in a string, `[{ev_id, msg_addr, kind, name}]` (made by `tools/toolbox/apps.py catalog-bind`) |
| `resolve` | yes | yes | `url`, `scope`, `partial` (flat fields); creates nothing |
| `obj_get` | yes | yes | `addr` (exactly the canonical string; anything else is `not_found`) |
| `obj_links` | yes | yes | `addr`, optional `dir`, `limit`, `before`, `live`, `state`; by the address of a chat the links of its messages come too |
| `obj_changes` | yes | yes | `after`, `limit` |
| `status` | yes | yes | counters, limits, error codes of the last 7 days |
| `link_decide` | no | yes | `id`, `state` (`confirmed` / `rejected`); the only writer of `by: person:<env>` |
| `recent` | **no** | yes (0.3.0) | optional `limit` (1-50): the objects seen last -> `{items: [{addr, kind, title, state, last_seen, last_event, links, proposed}]}` |
| `proposed` | **no** | yes (0.3.0) | optional `limit`: links in state `proposed` -> `{items: [link + {object, title}], more}`, newest change first |

**The page (0.3.0, `ui/app.html`, ext/1 `ui.page`, sandboxed iframe).** The state of the keeper (`status`: objects, events, links by state, last observation and last event
time, error codes of the last 7 days), the recent pages (name, kind, last event, number of links, links waiting) and the proposed links with Confirm / Reject, which call
`link_decide` through the home relay (`<module>_status` and `<module>_call` of `server/ops.php` only name the module; the site carries ciphertext). A decision is the person's own click on
the page, an inward change of their own register: nothing leaves the home server, so no delay is needed (`home-relay/APPROVALS.md`: only outward page operations need one). The agent has
none of `recent`, `proposed`, `link_decide`. Everything from the keeper is put into the page as text. Tests: `python -m pytest home`, `node tests/page-app.mjs` (Playwright, synthetic coExt/HomeRelay), `php tests/server.php`.

**Origin comes from the call path, not from the fields.** The agent path writes `by: module:web` and a rule with `.agent`
(`web.use.agent.v1`, `web.catalog-bind.agent.v1`), state `proposed`, weight 0.5; the hub CLI writes `by: module:web` without `.agent`;
`actor`, `via` and `job_id` of an event are only stored as claims (`claimed_*`). Links the keeper puts itself (`possibly-same`) are
`by: module:web`, rule `web.identity.v1`. Pair rule: `UNIQUE(end_a, end_b, base)` over the unordered pair of ends; a rejected link never comes back;
a second `use` of the same pair with another version updates `version_key`, `at`, `rev` and makes no second link.

Answers (closed list of codes, no echo of a path, URL or name): `observe` / `catalog_bind` -> `{results: [{i, ok, addr, version_key, dup, link?, flags?} |
{i, ok: false, code}], counts}`, `code` in `bad_event`, `bad_locator`, `refused_secret`, `event_conflict`, `history_full`, `skipped_ambiguous`,
`skipped_unknown`, `skipped_generic`, `skipped_partial`, `skipped_hook`, `skipped_truncated`; a refused event is not written. `obj_links` -> `{items, links, more, cursor}`
(`links` = `items`, the toolbox reads `links`); `obj_changes` -> `{items, next}`; `link_decide` -> `{id, state, rev}`.

## Event (an element of `events`)

`event_id` (32 hex, kept on a retry), `contract: 1`, `type` (`discover|read|use|write`), `observed_utc` (the future is cut to the receipt time), `tool`,
`tool_version`, claims `actor`, `via`, `job_id`, `chat` or `message` (canonical `aiwb://<env>/co/chat/CHAT-.../[msg/N]` of the same environment;
`use` needs one of them), `fragment` (`pages`/`lines`/`chars` `[a, b]`, `sheet` + `range`, `selector`), `purpose` (`use` only, 300 characters, through the secret filter),
`gone: true` (`discover` only), `object`, `version`. The same `event_id` with the same hash of the canonical JSON gives the same answer (`dup: true`); another hash is `event_conflict`.


## Where it runs

Homehub (`hub/webkeeperctl.py`: `plan`, `deploy`, `add <slug> --env <env>`, `status`, `forget <slug> <addr>`): code `/opt/aiwb-web/`, env file `/etc/aiwb-web/<slug>.env` with one
variable `AIWB_ENV`, data `/srv/data/aiwb-web/<slug>/cards.sqlite3` (owner `aiwb-<slug>`, folder 0700). The prefix `aiwb-` keeps it apart from
`cordyceps-browser` (`/opt/web`, `/etc/web`, `webctl.py`). `AIWB_ENV` must equal `HOME_RELAY_ENV` of the worker, otherwise every call is `bad_binding`.
The register of mentions is read by an agent job on the home PC, not by the hub: `python tools/toolbox/apps.py catalog-bind --module web`.

Tests (synthetic data, no network, no host): `python -m unittest test_keeper test_hubctl` in `home/`. Not deployed.

## Pages, versions, secrets (SPEC §3.4c п. 3.4-3.5)

- `object`: `{addr}` or `{url, scope?: public|<12 hex>, partial?: bool, title?, redirect?, canonical?}`; the key is (`scope`, `norm_url`, `partial`). `partial` = the address has its query and fragment cut
  (a candidate of the register); a partial and a full page never merge, at most `web.possibly-same`.
- `version`: `{fetched_utc, sha256?, repr?: text|html|snapshot, truncated?, chars?, etag?, last_modified?}`; key `sha256:<hex>`, else `fetched:<utc>` (weak); `fetched_utc` is kept in `mtime_utc`.
  `redirect` / `canonical` are kept in `page_aliases` (same filter), they merge nothing. A title of 200 characters goes through the filter of free text; when it fires, the title is empty and the event is accepted.
- Normalization is conservative: scheme and host lower case, IDN as punycode, default port off, empty path -> `/`, only trackers (`utm_*`, `fbclid`, `gclid`, `dclid`, `msclkid`, `mc_cid`, `mc_eid`, `_ga`,
  `_gl`, `igshid`, `yclid`, `ref_src`) removed, order and values of other parameters kept, fragment dropped unless `#!...` / `#/...`. The raw URL is not stored, only `norm_url`.
- **Secret filter.** Every form (as it is, after one and after two rounds of percent-decoding) is refused whole (`refused_secret`; the URL is written nowhere, the answer has the code and the item number) on: userinfo;
  a parameter name (also a `;`-parameter of the path such as `;jsessionid=`) that CONTAINS `token`, `secret`, `pass`, `pwd`, `auth`, `sess`, `sid`, `sig`, `key`, `code`, `otp`, `nonce`, `ticket`, `saml`, `jwt`, `cred`,
  `hash`, `invite`, `magic`, `reset`, `verify`, `confirm`, `oob`, `state`, `x-amz-`, `x-goog-`, `policy`; a "random" value or path segment (split by `-_.~+`; a part of 16+ characters of letters and digits mixed,
  and the whole segment or value is measured before any splitting: alphabet `[A-Za-z0-9_-]`, 16+ characters and three classes of characters (upper, lower, digits), or 2+ digits with at least len/4 letter-digit changes, or 16+ hex with digits and letters a-f, or - without `-`/`_` - a digit or upper case and entropy of 3.5 bits per character; an element of a query without `=` is a value; so `how-to-build-a-2024-guide` passes); `sk-`, `ghp_`, `gho_`, `xox`, `AKIA`, JWT, webhook addresses, plain base64/hex longer than 32, base64url (with `-` `_`) longer than 32 with three classes; and a nested URL in a value, recursively.
  Trackers are removed first (a long `gclid` is not a secret); the fragment is checked even when it is dropped. Known limits: a short token in a path (`/invite/Ab12Cd`) is not caught; Google Docs/Drive
  addresses (an id of about 44 characters) and many invitation links are always refused - for documents use the `drive` locator of the module files. False positives are allowed (`?state=open` is refused).
- `discover` with `gone: true` makes a page `missing`; a later `read` brings it back. A partial page and a full page of the same address cut at the query (`/a` and `/a?id=1`) get `web.possibly-same`. `etag` / `last_modified` that look like a secret are dropped.
- A page title that the filter recognizes is empty, on the way in and out. `live` / `missing` follow the order of observations (`objects.state_at`): a late old read does not revive a `gone` page, a late old `gone` does not hide a live one.
- `catalog_bind`: skips a path with `...` (`skipped_partial`), hosts of webhooks and bots (`hooks.slack.com`, `api.telegram.org`, `discord.com/api/webhooks`, `outlook.office.com/webhook`: `skipped_hook`) and names of 120 characters
  or more (`skipped_truncated`); the rest is a `discover` with scope `public` and `partial: true` and `web.mentions` (message -> page). The id of the event is the first 32 hex of sha256 of `catalog-bind\n<ev_id>\n<module>`.


0.3.2: shared cardstore adds optional integer mtime_ns storage/migration for files-keeper compatibility; web observation contracts are unchanged.


## 0.4.0 — local exclusions / no re-registration (C2-5, not activated)

The person's module page has three new **page-only** actions through the existing authenticated, environment-bound encrypted home relay. No action is added to `provides.actions`, agent registration, shared/restricted access, or the site data model:

- `exclusion_list {}` returns `{items:[{id,kind,selector,at}]}`. `selector` is canonical JSON encoded as a string, only inside the sealed reply to the person's page.
- `exclusion_set {kind:"object",addr}` snapshots the known identity keys of an existing same-env object. Other kinds are described below. Returns `{ok:true,id}`; duplicate identical rules have the same id and do not change timestamps.
- `exclusion_remove {id}` explicitly removes only that rule, idempotently. It does not replay events, recreate cards, restore deleted history or override another matching rule.

The additive local SQLite `exclusions` table is in the existing private per-environment store. Folder/site selectors stay there; object rules retain only an opaque old object address and SHA-256 digests of known identity keys (not names/raw locators). These hashes are **not encryption** against a local database reader. Existing OS permissions and relay trust remain required. Status adds only an exclusion count; recent page rows add `excluded`. The page loads private selectors only on an explicit list request or after its own explicit policy change, renders text nodes, and discards stale results on context change. Unknown write outcome is shown without automatically retrying the write. The ordinary site heartbeat still exposes only its existing counters, never selectors.

Every matching deny rule wins; no allow/priority override exists. It runs inside the existing observation transaction **before duplicate receipts**, object/locator/version writes and link creation. Catalog-bind duplicates also obey current policy. Result/use checks both already-recorded source and output objects. A denied observation returns `excluded` with the item index; only the aggregate error counter changes. Exclusion keeps all existing objects, versions, links and immutable provenance unchanged and still visible under the existing same-env access rules: it is not hiding, erasure or an original-file delete.

`forget` still deletes derived memory in its previous scope, but atomically creates a **separate reversible object deny rule first**. Deletion never clears that rule. This conservative default resolves the unspecified re-registration choice without pretending that deleting memory expresses consent to collect it again. The page labels the opaque address of the forgotten object; cancelling its rule is an explicit subsequent action. No original file or site is modified. If policy capacity is exhausted, forget fails atomically rather than delete and leave the identity unprotected. Limits: 1000 rules, 512 KiB total selector bytes, no automatic age expiry or eviction; `history_full` leaves all prior rules intact. Removing a nonexistent id is successful and reveals no other environment's rule.

Site: `exclusion_set {kind:"site",value:"https://example.org/path"}` first uses the existing secret-rejecting URL normalizer, then stores only the exact lower-case/IDNA hostname with its final dot removed. It excludes all paths, schemes, ports and account scopes on that exact host; subdomains and suffix-collision hosts are separate. The UI explicitly says whole host/all paths/accounts, not a path-prefix rule. No path-specific site exclusion is inferred. Object rules use existing normalized URLs and known canonical/redirect aliases in their own account scope; partial/full representations of that exact URL are conservatively denied together. Query/path identity normalization is unchanged.

Remaining gaps / deliberately conservative behavior:

- Enforcement here is **keeper ingress and replay**, not the SPEC's earlier client **before-outbox-enqueue** point. Existing clients may retain queued private locators; excluded deliveries get a refusal. Bundled observer/recovery and tools library are untouched in this step. No claim of full V4/V5 completion.
- No inference across unknown aliases, symlinks, filesystem junctions, Drive folder membership, unknown moves, other devices or undiscovered equivalent web URLs. Known historical locators remain conservative deny keys even after a move. Forget before this upgrade cannot retroactively recover deleted identity keys.
- Removing an exclusion permits later explicitly submitted observations; it does not restore provenance erased by forget or deliver a pending queue. Recovery remains blocked by its separate authenticated-context contract. No background service, cron, history scan, pilot expansion or activation is included.




## 0.6.0 — person descriptions (C2-5, not activated)

Confirmed scope: SPEC-document-web-cards v0.2 (2026-11-30), sections 5, 6, 9, 10 and 12.5/12.11/12.12; project SPEC 3.4c. This implements only explicit manual descriptions, not automatic enrichment or a new observer.

The existing module page opens a card's description editor. The person chooses a known source version or explicitly unknown, enters plain text (up to 4000 characters), optional language/topics, and whole/fragment/unknown coverage. Whole coverage is the person's assertion, not evidence that an agent read the material; known truncated material cannot be described as whole. The editor supports page/line/character ranges. The home API also accepts the existing typed sheet/range/selector fragments. HTML is never rendered. Original documents are never opened or changed by this operation.

New page-only inward actions (not agent actions):

- `annotate {addr, request_id, expected_rev, text, version_key, coverage, fragment?, language?, topics?}`. `request_id` is 32 lowercase hex characters; `fragment` and `topics` are flat JSON strings. Empty version key explicitly means unknown; empty text withdraws the selected version's description while preserving history. A same-id identical retry returns the prior revision. Changed payload or stale `expected_rev` returns `description_conflict`. The page never automatically retries an unknown write outcome.
- `description_history {addr, before?}` returns at most ten immutable revisions, `more` and `next`. Existing `obj_get` adds the first history page, `description_rev`, and `enrichment:{enabled:false,state:"not_implemented"}`. No prior card fields are removed.

Additive SQLite storage stays in the existing home per-environment keeper. Each revision has source `user`, fixed author `person:<env>`, receipt time, language/topics, coverage and an immutable source-version snapshot. Caller-supplied authors/source/environment are refused. Secret-looking text is rejected before writes. An unknown source never silently becomes current. Later observations cannot overwrite person text; old-version edits remain historical/stale. Proven weak-version promotion updates only an effective lookup key, preserving the original snapshot/key. Familiarity, links and use provenance are not changed by annotation. Existing card readers retain their current access scope; the ordinary site status exposes no description text.

Limits: 100 revisions per object and 100000 per store; full history refuses new edits, with no age deletion. Existing forget removes derived descriptions with the object and retains its separate no-reregister rule. Exclusion alone preserves existing description history. Pagination exposes all retained revisions; the version picker is limited to the card's existing last ten versions. The initial editor prefills from the first ten description revisions; older revisions remain available through history. Editing is optimistic with an explicit reread after conflict/error.

Remaining gaps: automatic metadata/extracted/agent descriptions, model/procedure provenance, enrichment scheduling/dedup/retry and generation policy are not implemented or activated. No automatic history analysis, model calls, scheduler, pilot expansion or recovery changes. V4/V5 and independent security/OS/release gates remain open.


## 0.7.0 — bounded home enrichment (C2-5, not activated)

Source: SPEC-document-web-cards v0.2 (2026-11-30), sections 5/6/9/12, and project SPEC 3.4c. Manual person revisions remain separate. This implements the internal queue/executor/result workflow; it does not configure a production producer, model, cloud policy, credentials or scheduler.

`keeper.enrichment.offer(addr=..., event_id=..., procedure="summary.v1", coverage=..., fragment=..., text=..., source="extracted")` is a **local code integration API only**, absent from every relay/agent/page allowlist. The integrating producer must have independent permission to supply the text. An existing event verifies object/version/coverage evidence; it does not grant content access. There is no automatic fetch, filesystem scan, browser/history read or cache lookup. `metadata` is the other supported source and its generated description is marked an assumption. No agent receives an input, enqueue, executor-selection or generate action.

The queue persists only metadata: object, immutable original version snapshot/key, effective promotion key, source event, coverage/fragment, versioned procedure identifier, input digest/byte count, priority, attempts/lease/state. Input text is held only in bounded memory of this keeper instance, never in SQLite. After restart the producer must explicitly supply the exact same text/digest again; until then the job is unavailable for execution. This is not durable input recovery. Duplicate same-key input is idempotent, conflicting text/source is refused. Key: object + exact original version + coverage/fragment + procedure version. Unknown source version stays unknown. Proven promotion preserves the snapshot, updating only the effective key; existing original-version dedup keys are not merged.

Queue priorities are actual same-version use, read, repeated observations, other (write); discover-only evidence is skipped regardless of repetition. Claim rechecks current evidence so later use/read raises priority, without adding any jobs in observe. Ties use creation time and id. Whole coverage is refused for a known partial event or truncated representation; a truncated source requires an explicit fragment. No generation changes familiarity, links or observation evidence.

Defaults/hard caps: paused initially; 1000 retained jobs/store, 100/object; 16 KiB/input, 512 KiB memory cache per keeper instance; 4000 characters and 16 KiB/output, 1 MiB persisted output total; 3 attempts/job; one item/run, at most 5 seconds for claim+generator acceptance, plus existing SQLite lock waits and at most 0.5 seconds child teardown. A local generator runs in a short-lived spawned process with bounded output framing; timeout terminates the child. This is computation containment, **not an OS security sandbox**; a trusted callable must not spawn descendants or perform external side effects. No external model callable is supplied. Queue capacity rejects new work without deleting pending/history; refusals/overflow are counters, errors are fixed codes. Completed jobs remain dedup receipts. Forget removes queue/results through foreign keys; no automatic retention purge.

The internal `run_once(LocalExecutor(procedure, name, callable, model=None))` is explicit, never scheduled. No executor means unavailable and zero calls. A missing input, procedure mismatch, empty queue or pause likewise makes no generator call. `run_once()` without an argument is the production default. Synthetic test executor is a fixture, not a production integration. Durable CAS claims permit only one accepted output. Expired/abandoned claims become an error; retry is explicit, never automatic, and cannot reset attempts. Pause revokes unexpired in-flight claims, returns them to pending and refunds only the interrupted attempt; unpausing makes them available again. Claims at or past their lease deadline become lease_expired errors without a refund and require explicit retry. Exhausted inputs are pruned on pause. Unknown/late old claims cannot commit. Exclusion is checked before enqueue, claim and result commit under the existing writer transaction; forget/exclusion cannot resurrect results. Excluded/forgotten inputs are discarded from the current memory cache when checked. No promise of instantaneous cross-process RAM erasure.

Generated text goes into its own immutable table, with source, source event, procedure, optional model, configured executor, receipt time, original version snapshot and coverage. Generated card rows expose current/stale/unknown/ambiguous freshness. Late old-version results remain historical and never overwrite a new-version result or any person revision. Language/topics are currently unspecified (empty), not inferred. Secret-like input/output is refused; executor exceptions do not leak their messages. Observation/card creation is independent of generation failures.

Page-only actions: `enrichment_status {}`, `enrichment_pause {paused:bool}`, `enrichment_retry {id}`. Existing encrypted page route, no agent actions added. Status reports counts, errors, oldest pending/error age, memory/output bytes, quotas/refusal/overflow and explicitly `producer=unconfigured`, `executor=unconfigured`. Module heartbeat/site counters remain unchanged. The existing card editor displays these controls, at most ten recent job states and ten generated descriptions as text, separately from the person's editor/history. Retry merely queues another bounded attempt; it cannot configure/start a model or restore absent input. No automatic repeat after unknown write outcome.

Remaining gates: independently authorized input producer and content/read-guard policy, real local/model adapter, cloud choice/credentials/budgets, operational scheduling and full historical generated-result pagination. These are unconfigured, not claimed complete. No recovery/admission/auth/Windows changes, no live data/model calls or pilot expansion. V4/V5 and independent reviews/OS/final gates remain open.

## 0.7.1 — enrichment queue lifecycle fixes

Done, discarded and exhausted jobs release cached input, including receipts completed by another keeper; retryable errors retain input for explicit retry. Terminal duplicate offers do not refill the cache. Pending/retryable-error offers may replace input and source without resetting attempts; running and completed inputs remain immutable. A mismatched completion procedure discards the matching claim and releases its input, while stale claims cannot change a newer claim. Joined executor processes are explicitly closed.

## Functional-only port 0.7.2

Includes local exclusions, versioned person descriptions and dormant enrichment. Modules remain disabled by default; enrichment starts paused with producer and executor unconfigured. No observer adapter or admission service is installed by this port. The policy_check action is deliberately absent. Accepted pending/error input replacement updates displayed source-event provenance; running and terminal provenance stays immutable.
