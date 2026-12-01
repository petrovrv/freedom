# Module web (cards of web pages)

Keeper of the **business cards of web pages** on the home server (SPEC §3.4c, stage F16d.1; code on the branch `agent/keepers-v2`,
**not deployed**). A card is the canonical record of one page: a permanent opaque id `aiwb://<env>/web/page/<id>` (public kind name
`web.page`), the normalized address, the representations seen (hash, time, truncation flag; the text itself is never kept), what was
done with the page and its links. The site carries only end-to-end encrypted envelopes of the module `home-relay`; no URL reaches
the CO server. A page card is always `tainted`. It is a different kind of object from `cordyceps-browser/page` (private, URL only on
the device of the browser): the two keepers are independent; a link `same-as` between them is for later (SPEC §3.4c п. 1.4).

| What | Where |
|---|---|
| handler of the relay worker, CLI | `home/keeper.py` (`relay-handler`, `observe`, `resolve`, `get`, `links`, `changes`, `status`, `forget`, `catalog-bind`) |
| SQLite, events, links, feed, secret filter | `home/cardstore.py` - **the same, byte for byte, as in modules/files/home/** (a test compares them) |
| hub script (SSH to the home server) | `home/hub/webctl.py` (`plan`, `deploy`, `add SLUG --env E`, `status`, `forget`, `catalog-bind`) |
| data | `/srv/data/web/<slug>/cards.sqlite3`, owner `aiwb-<slug>`, folder 0700 |

Actions (`via: home-relay`, all `outward: false`): `observe`, `resolve`, `obj_get`, `obj_links`, `obj_changes`, `status`; the page may
also confirm or reject a link (`link_state`), an agent never.

Key of a page: `(scope, norm_url)`, `scope` = `public` or an opaque account key (12 hex). Normalization is conservative: scheme and host
in lower case, IDN as punycode, default port off, empty path -> `/`; only trackers (`utm_*`, `fbclid`, `gclid`, `dclid`, `msclkid`,
`mc_cid`, `mc_eid`, `_ga`, `_gl`, `igshid`, `yclid`, `ref_src`) are removed, the order and values of other parameters stay, the fragment
goes unless it is `#!...` or `#/...`. `redirect` and `canonical` of an event are kept as aliases and merge nothing.

**Secrets.** The filter of SPEC §3.4b п. 4.2 (userinfo, parameter names such as `token`, `key`, `sig`, `x-amz-*`, `sk-...`, JWT, long
base64/hex) reads the URL as it is and after one and two rounds of percent-decoding, with the fragment. A hit refuses the whole event
(`refused_secret`): the URL is written nowhere - not into the database, not into a journal, not into an error - the answer is the code and
the item number. All URLs and the title of an event are checked before the first write. A long slug of a path (33+ letters and digits
without a separator) also trips the "blob" rule: that is the filter of §3.4b, kept as it is.

Environment: `AIWB_ENV` of `/etc/web-keeper/<slug>.env` must equal `HOME_RELAY_ENV` of the worker, otherwise every call is refused.

Tests (synthetic data, no network, no host): `python -m unittest test_keeper test_hubctl` in `home/`.
