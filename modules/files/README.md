# Module files (cards of files)

Keeper of the **business cards of files** on the home server (SPEC §3.4c, stage F16d.1; code on the branch `agent/keepers-v2`,
**not deployed**). A card is the canonical record of one file: a permanent opaque id `aiwb://<env>/files/file/<id>` (26 Crockford
characters issued here), where it lies (Drive, a device volume, a path), which versions were seen, what was done with it
(`discover` / `read` / `use` / `write`) and its links. The site carries only end-to-end encrypted envelopes of the module
`home-relay`: paths and names never reach the CO server.

| What | Where |
|---|---|
| handler of the relay worker, CLI | `home/keeper.py` (`relay-handler`, `observe`, `resolve`, `get`, `links`, `changes`, `status`, `forget`, `catalog-bind`) |
| SQLite, events, links, feed, secret filter | `home/cardstore.py` - **the same, byte for byte, as in modules/web/home/** (a test compares them) |
| hub script (SSH to the home server) | `home/hub/filesctl.py` (`plan`, `deploy`, `add SLUG --env E`, `status`, `forget`, `catalog-bind`) |
| data | `/srv/data/files/<slug>/cards.sqlite3`, owner `aiwb-<slug>`, folder 0700 |

Actions for the agent and the page (`via: home-relay`, all `outward: false`): `observe` (package of 1-100 events), `resolve` (find
without creating), `obj_get` (the card), `obj_links`, `obj_changes`, `status`. The page may also confirm or reject a link
(`link_state`); an agent never. `provides.objects.keeper: home-relay` lets `obj_search` / `obj_about` of the toolbox ask this keeper.

Identity (SPEC §3.4c п. 3.2): locator `drive` {account, provider_id}, `local` {device, volume, file_id}, `path` {device, path}; the path
is a temporary key (`identity: provisional`) that a stronger locator of the same path takes over. The same path with another strong
locator is a NEW object plus the link `files.possibly-same` (state proposed); a file id given out again by the OS (size and creation
time both differ) likewise. No merge by name, path or hash. The current version is the one with the greatest `modified_utc` at the
source, not the last one received. `missing` only from an observation "no such file" (`discover` with `gone: true`).

Environment: `AIWB_ENV` of the env file `/etc/files-keeper/<slug>.env` must equal `HOME_RELAY_ENV` of the worker, otherwise every
call is refused (`bad_binding`); the environment is never an argument. Everything that comes from a file or an adapter is untrusted data.

Tests (synthetic data, no network, no host): `python -m unittest test_keeper test_hubctl` in `home/`.

Not here yet: adapters of the tools (F16d.2), descriptions, snapshots, a page with the card (only the CLI and the actions).
