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
- Names, titles and paths: a name or title that the filter of free text recognizes as a secret is not stored as the title and not returned (`файл .pdf`, or `файл`); a path that looks like a secret is shown as `(путь скрыт)` in `place` (the locator itself stays, it is the identity). The card filters again on the way out.
- `live` / `missing` follow the order of observations (`objects.state_at`): an observation older than the one that set the state does not change it (a late old read does not revive a `gone` file, a late old `gone` does not hide a live one). Version promotion moves `rev` and `change_seq` of the links.
- Locators follow the order of observations too: a delayed sighting of a file at a path it has left (older than the active path locator's `since`) is written into the history of the locators (`active=0`, `since..until`), the active locator and the card's place do not change; a newer sighting is a real move.
- `discover` with `gone: true` makes the object `missing`; an unreachable device is not `missing`.
- `catalog_bind`: a name never creates an object; its journal line has the type `bind`, which is not history, not familiarity and touches neither `state` nor `last_seen` nor `rev` of the card (`msg_addr` must be a message, `/msg/N`). `files.mentions` (message -> file, base `mentions`) only when the keeper has exactly one live file of that name (NFC, lower case, spaces) and the
  name is not a common one (`readme.md`, `report.docx`, `untitled*`, `scan*`, `img_*`, `screenshot*`, ...: `GENERIC_NAMES` in `keeper.py`). The id of the event is the first 32 hex of sha256 of `catalog-bind\n<ev_id>\n<module>`.
