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
