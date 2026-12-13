# Module files (cards of files)

Keeper of the **business cards of files** on the home server (SPEC §3.4c, stage F16d.1; code on the branch `agent/keepers-v2`, **not deployed**).
A card is the canonical record of one file: a permanent opaque id `aiwb://<env>/files/file/<id>` (26 Crockford characters issued here), where it lies
(Drive, a device volume, a path), which versions were seen, what was done with it (`discover` / `read` / `use` / `write`) and its links. The channel of the
home relay is encrypted, so the store, indexes, journals and error texts stay at home; the site sees the address, the action name and the call time.

`home/cardstore.py` (SQLite objects / versions / events / links, idempotency, ids, pair rule, feed, secret filter of free text) is the same, byte for byte, as in
`modules/web/home/` (a test compares them); `home/keeper.py` has the locators `file_locators` and the rules of identity.

## Actions (`via: home-relay`, all `outward: false`; the arguments of the relay are FLAT: strings, integers, booleans)

| Action | Agent (`agentActions`) | Page (`pageActions`) | Arguments |
|---|---|---|---|
| `observe` | yes, handler `observe_agent` | **no** | `events`: a JSON array in a STRING of at most 65 536 characters (an array in `args` is refused by the relay) |
| `catalog_bind` | yes, handler `catalog_bind_agent` | no | `items`: a JSON array in a string, `[{ev_id, msg_addr, kind, name}]` (made by `tools/toolbox/apps.py catalog-bind`) |
| `resolve` | yes | yes | `account`, `provider_id`, `device`, `volume`, `file_id`, `created_utc`, `path` (flat fields); creates nothing |
| `obj_get` | yes | yes | `addr` (exactly the canonical string; anything else is `not_found`) |
| `obj_links` | yes | yes | `addr`, optional `dir`, `limit`, `before`, `live`, `state`; by the address of a chat the links of its messages come too |
| `obj_changes` | yes | yes | `after`, `limit` |
| `status` | yes | yes | counters, limits, error codes of the last 7 days |
| `link_decide` | no | yes | `id`, `state` (`confirmed` / `rejected`); the only writer of `by: person:<env>` |
| `recent` | **no** | yes (0.3.0) | optional `limit` (1-50): the objects seen last -> `{items: [{addr, kind, title, state, last_seen, last_event, links, proposed}]}` |
| `proposed` | **no** | yes (0.3.0) | optional `limit`: links in state `proposed` -> `{items: [link + {object, title}], more}`, newest change first |

**The page (0.3.0, `ui/app.html`, ext/1 `ui.page`, sandboxed iframe).** The state of the keeper (`status`: objects, events, links by state, last observation and last event
time, error codes of the last 7 days), the recent files (name, kind, last event, number of links, links waiting) and the proposed links with Confirm / Reject, which call
`link_decide` through the home relay (`<module>_status` and `<module>_call` of `server/ops.php` only name the module; the site carries ciphertext). A decision is the person's own click on
the page, an inward change of their own register: nothing leaves the home server, so no delay is needed (`home-relay/APPROVALS.md`: only outward page operations need one). The agent has
none of `recent`, `proposed`, `link_decide`. Everything from the keeper is put into the page as text. Tests: `python -m pytest home`, `node tests/page-app.mjs` (Playwright, synthetic coExt/HomeRelay), `php tests/server.php`.

**Origin comes from the call path, not from the fields.** The agent path writes `by: module:files` and a rule with `.agent`
(`files.use.agent.v1`, `files.catalog-bind.agent.v1`), state `proposed`, weight 0.5; the hub CLI writes `by: module:files` without `.agent`;
`actor`, `via` and `job_id` of an event are only stored as claims (`claimed_*`). Links the keeper puts itself (`possibly-same`) are
`by: module:files`, rule `files.identity.v1`. Pair rule: `UNIQUE(end_a, end_b, base)` over the unordered pair of ends; a rejected link never comes back;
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

Homehub (`hub/filesctl.py`: `plan`, `deploy`, `add <slug> --env <env>`, `status`, `forget <slug> <addr>`): code `/opt/aiwb-files/`, env file `/etc/aiwb-files/<slug>.env` with one
variable `AIWB_ENV`, data `/srv/data/aiwb-files/<slug>/cards.sqlite3` (owner `aiwb-<slug>`, folder 0700). The prefix `aiwb-` keeps it apart from
`cordyceps-browser` (`/opt/web`, `/etc/web`, `webctl.py`). `AIWB_ENV` must equal `HOME_RELAY_ENV` of the worker, otherwise every call is `bad_binding`.
The register of mentions is read by an agent job on the home PC, not by the hub: `python tools/toolbox/apps.py catalog-bind --module files`.

Tests (synthetic data, no network, no host): `python -m unittest test_keeper test_hubctl` in `home/`. Not deployed.

## Locators and versions (SPEC §3.4c п. 3.2-3.4)

- `object`: `{addr}` of a known card, or `{name?, drive: {account, provider_id}, local: {device, volume, file_id, created_utc?}, path: {device, path}}`.
  `account` = the first 12 hex of sha256 of the mail address of the Drive account. The path is a temporary key (`path_key`: NFC, `/`, lower case on Windows; `path_show`: as it came).
- A `local` locator without `created_utc` is weak: the object stays `provisional`. The same `file_id` with another `created_utc` is another file: the old locator is closed,
  a new object, `files.possibly-same`. A path-only object takes a stronger locator only if size and `sha256`/`md5` (what is on both sides) equal its last version; else a new object + `possibly-same`.
  `drive` on A and `local` on B in one event: no merge, the event goes to A, `possibly-same`. Never an auto-merge by name, path or hash.
- `version`: `{revision? | sha256?, md5?, size?, mtime_utc?, modified_utc?}`; key `drive:<revision>`, else `sha256:<hex>`, else `meta:<size>:<mtime_utc>` (weak). A weak version is promoted
  to `sha256:` (keys of events and links rewritten in the same transaction) when the same size and mtime come with a hash. Current version = the full-state event (`read`, `write`,
  `discover` with a version) with the greatest `observed_utc`; a tie is decided by `modified_utc` / `mtime_utc`, a full tie marks both; a late old event never rolls it back.
- A temporary path object takes a stronger locator only if size and hash agree: when a hash exists on either side it must be comparable and equal (the size alone is enough only if no hash exists anywhere). A weak `meta:` event after the `sha256:` version of the same size and time is that version.
- Names, titles and paths: a name or title that the filter of free text recognizes as a secret is not stored as the title and not returned (`файл .pdf`, or `файл`); since 0.3.1 every textual locator component is checked with `secret_reason` before any object/locator write. Secret-bearing locators are rejected with `refused_secret`, never masked into another identity. Refused values appear in neither storage nor response/logs. Existing path/title output filtering remains as defense in depth; this change does not migrate old stores.
- `live` / `missing` follow the order of observations (`objects.state_at`): an observation older than the one that set the state does not change it (a late old read does not revive a `gone` file, a late old `gone` does not hide a live one). Version promotion moves `rev` and `change_seq` of the links.
- Locators follow the order of observations too: a delayed sighting of a file at a path it has left (older than the active path locator's `since`) is written into the history of the locators (`active=0`, `since..until`), the active locator and the card's place do not change; a newer sighting is a real move.
- `discover` with `gone: true` makes the object `missing`; an unreachable device is not `missing`.
- `catalog_bind`: a name never creates an object; its journal line has the type `bind`, which is not history, not familiarity and touches neither `state` nor `last_seen` nor `rev` of the card (`msg_addr` must be a message, `/msg/N`). `files.mentions` (message -> file, base `mentions`) only when the keeper has exactly one live file of that name (NFC, lower case, spaces) and the
  name is not a common one (`readme.md`, `report.docx`, `untitled*`, `scan*`, `img_*`, `screenshot*`, ...: `GENERIC_NAMES` in `keeper.py`). The id of the event is the first 32 hex of sha256 of `catalog-bind\n<ev_id>\n<module>`.


### Exact local timestamps (0.3.2)

Optional `version.mtime_ns` and `object.local.created_ns` are JSON integers: signed 64-bit Unix nanoseconds (booleans, floats, strings and overflow refused). Omitted/null leaves the old contract intact. They are stored as SQLite INTEGER, never converted through float. The legacy `mtime_utc`/`created_utc` fields remain six-digit microsecond timestamps. When both forms are supplied they must match after truncation to microseconds; otherwise the event is refused before writes. An exact-only event derives its UTC view using integer division.

Weak exact versions use `meta-ns:<size>:<mtime_ns>`; content hashes and Drive revisions retain precedence. Hash promotion requires the same exact timestamp, so neighbouring nanoseconds never collapse. A coarse old version and an exact version are conservatively distinct, even if they share a microsecond. Current-version ties use exact local mtime after the existing observation/source-time comparisons.

Local birth time is compared exactly when both sides know nanoseconds; otherwise the old microsecond comparison applies. A matching old locator is enriched in place; old events never erase exact metadata. `resolve` also accepts integer `created_ns`. Additive SQLite migrations retain existing rows. The shared cardstore change is mirrored in web 0.3.2; web observation contracts are unchanged.

## 0.4.0 — explicit immutable result provenance (C2-5)

The existing `observe` action accepts an additive use variant:

```json
{"contract":1,"event_id":"0123456789abcdef0123456789abcdef","type":"use",
 "observed_utc":"2026-12-04T12:00:00Z","tool":"synthetic-result","tool_version":"1",
 "job_id":"JOB-SYNTHETIC","message":"aiwb://synthetic/co/chat/CHAT-20261204000000-TEST/msg/1",
 "purpose":"Calculation from selected pages",
 "result":{"source_event":"11111111111111111111111111111111","output_event":"22222222222222222222222222222222"}}
```

References must already exist in THIS authenticated environment's keeper: source is a versioned `read`, output a versioned `write`, each on an existing, distinct file object. No object/locator/version/fragment fields may be supplied in this variant. The keeper takes the versions and read fragment from the referenced events, not from current paths. Canonical same-env message and nonempty filtered purpose are required. No new relay permission or caller authentication claim is introduced. Job is stored as `claimed_job`; link origin comes from the call path (`module:files`, proposed, rule `files.result.agent.v1` for agents).

An output → source `files.derived-from` link (base `related`, existing unordered pair rule) is returned by `obj_links` in both directions. Its `evidence` array contains source/output event IDs and immutable version keys, the original read fragment, message, purpose, claimed_job, use event ID and path. Evidence is also attached to the incremental `obj_changes` feed. New evidence bumps link rev/sequence, but never rewrites older evidence. Repeat `(source_event, output_event, message, purpose)` does not add evidence; standard identical-event replay and event_conflict rules remain. A rejected pair stays rejected and gains no evidence. Other existing pair types/directions are refused, never overwritten. A link supports at most 100 distinct evidence rows; excess refuses atomically with history_full, rather than hiding older rows. Forget cascades evidence deletion; tombstones have no evidence or private ends.

A separately installed compatible toolbox may use `file_receipts(tool, kind, path)` to select saved read/write IDs (including state), then `observe_result(tool, version, source_id, output_id, message=..., purpose=...)`. Queued references must precede result; unknown/refused references are not inferred or retried as dependencies. Ordinary read/discover/write never asserts use. Legacy use/object/version and catalog_bind remain unchanged. The source event and evidence may have a weak metadata version: exact size/mtime_ns is retained, no content hash is invented. Hash promotion never rewrites a recorded evidence snapshot.

Deliberate limits: file→file only; in-place version derivation, cross-keeper provenance and references to inaccessible/foreign stores are refused. No output text, source content or diagnostics are stored. No recovery drainer, UI/enrichment/watchdog changes or live activation. Independent review/gate still required.


## 0.5.0 — local exclusions / no re-registration (C2-5, not activated)

The person's module page has three new **page-only** actions through the existing authenticated, environment-bound encrypted home relay. No action is added to `provides.actions`, agent registration, shared/restricted access, or the site data model:

- `exclusion_list {}` returns `{items:[{id,kind,selector,at}]}`. `selector` is canonical JSON encoded as a string, only inside the sealed reply to the person's page.
- `exclusion_set {kind:"object",addr}` snapshots the known identity keys of an existing same-env object. Other kinds are described below. Returns `{ok:true,id}`; duplicate identical rules have the same id and do not change timestamps.
- `exclusion_remove {id}` explicitly removes only that rule, idempotently. It does not replay events, recreate cards, restore deleted history or override another matching rule.

The additive local SQLite `exclusions` table is in the existing private per-environment store. Folder/site selectors stay there; object rules retain only an opaque old object address and SHA-256 digests of known identity keys (not names/raw locators). These hashes are **not encryption** against a local database reader. Existing OS permissions and relay trust remain required. Status adds only an exclusion count; recent page rows add `excluded`. The page loads private selectors only on an explicit list request or after its own explicit policy change, renders text nodes, and discards stale results on context change. Unknown write outcome is shown without automatically retrying the write. The ordinary site heartbeat still exposes only its existing counters, never selectors.

Every matching deny rule wins; no allow/priority override exists. It runs inside the existing observation transaction **before duplicate receipts**, object/locator/version writes and link creation. Catalog-bind duplicates also obey current policy. Result/use checks both already-recorded source and output objects. A denied observation returns `excluded` with the item index; only the aggregate error counter changes. Exclusion keeps all existing objects, versions, links and immutable provenance unchanged and still visible under the existing same-env access rules: it is not hiding, erasure or an original-file delete.

`forget` still deletes derived memory in its previous scope, but atomically creates a **separate reversible object deny rule first**. Deletion never clears that rule. This conservative default resolves the unspecified re-registration choice without pretending that deleting memory expresses consent to collect it again. The page labels the opaque address of the forgotten object; cancelling its rule is an explicit subsequent action. No original file or site is modified. If policy capacity is exhausted, forget fails atomically rather than delete and leave the identity unprotected. Limits: 1000 rules, 512 KiB total selector bytes, no automatic age expiry or eviction; `history_full` leaves all prior rules intact. Removing a nonexistent id is successful and reveals no other environment's rule.

Folder: `exclusion_set {kind:"folder",device,value}` requires a non-root absolute path and an explicit device id. Existing NFC/slash normalization and Windows case folding apply, plus lexical dot-segment collapse **only for policy comparison**, without changing file identity/version algorithms. Match the directory itself or a descendant at a slash boundary: `C:/Docs` excludes `C:/Docs/a`, not `C:/Docs2/a`, and never another device. No filesystem traversal. Object keys include all known path/Drive/local locators; local identity denies conservatively across birth-time changes, and a reused path stays denied until explicit removal. Every textual locator is validated by the existing secret filter before the rule is written.

Remaining gaps / deliberately conservative behavior:

- Enforcement here is **keeper ingress and replay**, not the SPEC's earlier client **before-outbox-enqueue** point. Existing clients may retain queued private locators; excluded deliveries get a refusal. Bundled observer/recovery and tools library are untouched in this step. No claim of full V4/V5 completion.
- No inference across unknown aliases, symlinks, filesystem junctions, Drive folder membership, unknown moves, other devices or undiscovered equivalent web URLs. Known historical locators remain conservative deny keys even after a move. Forget before this upgrade cannot retroactively recover deleted identity keys.
- Removing an exclusion permits later explicitly submitted observations; it does not restore provenance erased by forget or deliver a pending queue. Recovery remains blocked by its separate authenticated-context contract. No background service, cron, history scan, pilot expansion or activation is included.




## 0.7.0 — person descriptions (C2-5, not activated)

Confirmed scope: SPEC-document-web-cards v0.2 (2026-11-30), sections 5, 6, 9, 10 and 12.5/12.11/12.12; project SPEC 3.4c. This implements only explicit manual descriptions, not automatic enrichment or a new observer.

The existing module page opens a card's description editor. The person chooses a known source version or explicitly unknown, enters plain text (up to 4000 characters), optional language/topics, and whole/fragment/unknown coverage. Whole coverage is the person's assertion, not evidence that an agent read the material; known truncated material cannot be described as whole. The editor supports page/line/character ranges. The home API also accepts the existing typed sheet/range/selector fragments. HTML is never rendered. Original documents are never opened or changed by this operation.

New page-only inward actions (not agent actions):

- `annotate {addr, request_id, expected_rev, text, version_key, coverage, fragment?, language?, topics?}`. `request_id` is 32 lowercase hex characters; `fragment` and `topics` are flat JSON strings. Empty version key explicitly means unknown; empty text withdraws the selected version's description while preserving history. A same-id identical retry returns the prior revision. Changed payload or stale `expected_rev` returns `description_conflict`. The page never automatically retries an unknown write outcome.
- `description_history {addr, before?}` returns at most ten immutable revisions, `more` and `next`. Existing `obj_get` adds the first history page, `description_rev`, and `enrichment:{enabled:false,state:"not_implemented"}`. No prior card fields are removed.

Additive SQLite storage stays in the existing home per-environment keeper. Each revision has source `user`, fixed author `person:<env>`, receipt time, language/topics, coverage and an immutable source-version snapshot. Caller-supplied authors/source/environment are refused. Secret-looking text is rejected before writes. An unknown source never silently becomes current. Later observations cannot overwrite person text; old-version edits remain historical/stale. Proven weak-version promotion updates only an effective lookup key, preserving the original snapshot/key. Familiarity, links and use provenance are not changed by annotation. Existing card readers retain their current access scope; the ordinary site status exposes no description text.

Limits: 100 revisions per object and 100000 per store; full history refuses new edits, with no age deletion. Existing forget removes derived descriptions with the object and retains its separate no-reregister rule. Exclusion alone preserves existing description history. Pagination exposes all retained revisions; the version picker is limited to the card's existing last ten versions. The initial editor prefills from the first ten description revisions; older revisions remain available through history. Editing is optimistic with an explicit reread after conflict/error.

Remaining gaps: automatic metadata/extracted/agent descriptions, model/procedure provenance, enrichment scheduling/dedup/retry and generation policy are not implemented or activated. No automatic history analysis, model calls, scheduler, pilot expansion or recovery changes. V4/V5 and independent security/OS/release gates remain open.


## 0.8.0 — bounded home enrichment (C2-5, not activated)

Source: SPEC-document-web-cards v0.2 (2026-11-30), sections 5/6/9/12, and project SPEC 3.4c. Manual person revisions remain separate. This implements the internal queue/executor/result workflow; it does not configure a production producer, model, cloud policy, credentials or scheduler.

`keeper.enrichment.offer(addr=..., event_id=..., procedure="summary.v1", coverage=..., fragment=..., text=..., source="extracted")` is a **local code integration API only**, absent from every relay/agent/page allowlist. The integrating producer must have independent permission to supply the text. An existing event verifies object/version/coverage evidence; it does not grant content access. There is no automatic fetch, filesystem scan, browser/history read or cache lookup. `metadata` is the other supported source and its generated description is marked an assumption. No agent receives an input, enqueue, executor-selection or generate action.

The queue persists only metadata: object, immutable original version snapshot/key, effective promotion key, source event, coverage/fragment, versioned procedure identifier, input digest/byte count, priority, attempts/lease/state. Input text is held only in bounded memory of this keeper instance, never in SQLite. After restart the producer must explicitly supply the exact same text/digest again; until then the job is unavailable for execution. This is not durable input recovery. Duplicate same-key input is idempotent, conflicting text/source is refused. Key: object + exact original version + coverage/fragment + procedure version. Unknown source version stays unknown. Proven promotion preserves the snapshot, updating only the effective key; existing original-version dedup keys are not merged.

Queue priorities are actual same-version use, read, repeated observations, other (write); discover-only evidence is skipped regardless of repetition. Claim rechecks current evidence so later use/read raises priority, without adding any jobs in observe. Ties use creation time and id. Whole coverage is refused for a known partial event or truncated representation; a truncated source requires an explicit fragment. No generation changes familiarity, links or observation evidence.

Defaults/hard caps: paused initially; 1000 retained jobs/store, 100/object; 16 KiB/input, 512 KiB memory cache per keeper instance; 4000 characters and 16 KiB/output, 1 MiB persisted output total; 3 attempts/job; one item/run, at most 5 seconds for claim+generator acceptance, plus existing SQLite lock waits and at most 0.5 seconds child teardown. A local generator runs in a short-lived spawned process with bounded output framing; timeout terminates the child. This is computation containment, **not an OS security sandbox**; a trusted callable must not spawn descendants or perform external side effects. No external model callable is supplied. Queue capacity rejects new work without deleting pending/history; refusals/overflow are counters, errors are fixed codes. Completed jobs remain dedup receipts. Forget removes queue/results through foreign keys; no automatic retention purge.

The internal `run_once(LocalExecutor(procedure, name, callable, model=None))` is explicit, never scheduled. No executor means unavailable and zero calls. A missing input, procedure mismatch, empty queue or pause likewise makes no generator call. `run_once()` without an argument is the production default. Synthetic test executor is a fixture, not a production integration. Durable CAS claims permit only one accepted output. Expired/abandoned claims become an error; retry is explicit, never automatic, and cannot reset attempts. Pause revokes unexpired in-flight claims, returns them to pending and refunds only the interrupted attempt; unpausing makes them available again. Claims at or past their lease deadline become lease_expired errors without a refund and require explicit retry. Exhausted inputs are pruned on pause. Unknown/late old claims cannot commit. Exclusion is checked before enqueue, claim and result commit under the existing writer transaction; forget/exclusion cannot resurrect results. Excluded/forgotten inputs are discarded from the current memory cache when checked. No promise of instantaneous cross-process RAM erasure.

Generated text goes into its own immutable table, with source, source event, procedure, optional model, configured executor, receipt time, original version snapshot and coverage. Generated card rows expose current/stale/unknown/ambiguous freshness. Late old-version results remain historical and never overwrite a new-version result or any person revision. Language/topics are currently unspecified (empty), not inferred. Secret-like input/output is refused; executor exceptions do not leak their messages. Observation/card creation is independent of generation failures.

Page-only actions: `enrichment_status {}`, `enrichment_pause {paused:bool}`, `enrichment_retry {id}`. Existing encrypted page route, no agent actions added. Status reports counts, errors, oldest pending/error age, memory/output bytes, quotas/refusal/overflow and explicitly `producer=unconfigured`, `executor=unconfigured`. Module heartbeat/site counters remain unchanged. The existing card editor displays these controls, at most ten recent job states and ten generated descriptions as text, separately from the person's editor/history. Retry merely queues another bounded attempt; it cannot configure/start a model or restore absent input. No automatic repeat after unknown write outcome.

Remaining gates: independently authorized input producer and content/read-guard policy, real local/model adapter, cloud choice/credentials/budgets, operational scheduling and full historical generated-result pagination. These are unconfigured, not claimed complete. No recovery/admission/auth/Windows changes, no live data/model calls or pilot expansion. V4/V5 and independent reviews/OS/final gates remain open.

## 0.8.1 — enrichment queue lifecycle fixes

Done, discarded and exhausted jobs release cached input, including receipts completed by another keeper; retryable errors retain input for explicit retry. Terminal duplicate offers do not refill the cache. Pending/retryable-error offers may replace input and source without resetting attempts; running and completed inputs remain immutable. A mismatched completion procedure discards the matching claim and releases its input, while stale claims cannot change a newer claim. Joined executor processes are explicitly closed.

## Functional-only port 0.8.2

Includes local exclusions, versioned person descriptions and dormant enrichment. Modules remain disabled by default; enrichment starts paused with producer and executor unconfigured. No observer adapter or admission service is installed by this port. The policy_check action is deliberately absent. Accepted pending/error input replacement updates displayed source-event provenance; running and terminal provenance stays immutable.


## 0.9.0 — F16d in-file card proposals

`observe` accepts optional `embedded` on `discover`, `read` and `write` events.
The v1 payload is `{v:1, addr, kind, fn, rev, at, links:[{type,base,to,state}], abstract?}`;
`note` and string or index-style description variants are accepted for import.
The normal event must carry independently observed locators, never `object.addr`.
The embedded address does not participate in locate/identity. Index name, revision,
versions and person descriptions remain authoritative.

Every imported payload is separately retained in `file_embedded_proposals`, with
`by: file`, `state: proposed`, `tainted: true` assigned by the keeper. `obj_get`
exposes the latest ten as `embedded_proposals` (with `more`), marked `untrusted`;
this is not the active index description. Secret-bearing payloads are refused
before object/locator writes, including secrets in discarded claimed-provenance
fields. The existing secret filter is applied to syntactically checked address
components without treating the installation `@` as URL credentials.

Outgoing links use the normal pair/rejection rule and are proposed `by: file`.
`file_embedded_links` retains their source taint even after a human confirms them;
`obj_links`, `obj_changes` and the page's `proposed` action expose it. The rule is
`files.embedded.agent.v1` for the agent route, `files.embedded.v1` for CLI.
A different observed object gets its own address and a proposed `files.copy-of`
link to the embedded origin, never an identity merge. Foreign/unresolved origins
remain untrusted claims, are not fetched, and are not rewritten to local authority.

Own installation binding uses the shared `aiwb_objaddr.normalize` resolver:
`AIWB_SITE_URL`, `RELAY_URL`, `AIWB_DB_URL`, or install.json `site.url`.
Own env@DNS addresses normalize to local addresses; foreign or unconfigured
installation qualifiers remain external. Embedded contents remain untrusted.

Limits: 24,000 characters per embedded payload, 100 links, 10 description variants
of at most 1,500 characters, 100 distinct embedded payloads per object. Re-reading
an unchanged copy does not create another proposal or link. Forget cascades to
both new tables. No payload is written back by the keeper. Explicit owner-only
file embedding and read-guard wrapping/scanning of adapter/agent-facing text
are in the toolbox client; the keeper does not import a tool-library dependency.

Synthetic tests: `python -m unittest test_embedded` and
`python -m unittest discover -p 'test_*.py'` from `modules/files/home`.
The checked-in release manifest/signature must be rebuilt by the normal release
procedure before deployment; this candidate branch is signed locally but not deployed.
