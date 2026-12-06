# Provider accounts

One sign-in per person and provider for all modules of the person's environment (SPEC §3.6, decision 22.11.2026).

- **Capabilities, not scopes.** A module names what it needs: `mail.read`, `mail.modify`, `mail.compose`, `mail.send`,
  `calendar.read`, `calendar.write`, `drive.appfiles`, `contacts.read`. The provider layer (`home/accounts.py`) maps
  them to its own scopes: `google` (implemented) and `microsoft` (Graph names only; connecting is not implemented yet).
- **One consent, then more rights later.** `accountctl.py connect SLUG --want <caps>` does nothing when everything is
  granted; otherwise the consent asks for the whole set (granted + new), because an installed-app client does not reliably
  return the union of grants. The account is checked, a grant without a refresh token or that lost earlier scopes is not
  saved, and credential + record are replaced together under a lock of the person; if another connect or a disconnect
  changed the grants while the consent was open, nothing is saved. Modules keep working on the old token meanwhile.
- **Where the token lives.** The refresh token goes from the person's browser straight into one encrypted systemd
  credential on the home server, `/etc/credstore.encrypted/account.<slug>.<provider>.cred` (credential name `account`),
  never into a file or keyring of the PC. `/etc/freedom-accounts/<slug>.json` (root, 0600) keeps the account, the
  environment and what was granted, without secrets.
- **Narrowed tokens per module.** A module's unit loads the credential
  (`LoadCredentialEncrypted=account:/etc/credstore.encrypted/account.%i.google.cred`) and mints access tokens with
  `accounts.TokenSource(path, capabilities=[...])`: the refresh asks only for that module's scopes, so a mail process
  never holds a calendar token. A capability that was not granted fails before any request, with a hint to connect.
- **Older credentials.** `accountctl.py migrate SLUG --from /etc/credstore.encrypted/<old>.cred --from-name <name> --env E`
  re-encrypts a module-specific credential as the shared one on the host (the old file stays until it is removed by hand).

- **One switch off.** `accountctl.py disconnect SLUG [--revoke]` removes the credential for all modules of the person
  (running services that load it are stopped, later runs report that the sign-in is gone); `--revoke` also withdraws the grant at Google, from the host, so the
  token never travels to the PC. Without `--revoke` the grant stays at Google (visible in the person's Google account).

A running long-lived service keeps the token it started with; capabilities added later reach it after a restart.
Every module runs the services of a person as the one Unix user of that person, `aiwb-<slug>` (`accountctl.py person SLUG
[--adopt OLD]` creates it, or renames an older module-specific user to it keeping the uid); each module keeps its own data
directory and loads only its own narrowed token.

```
python modules/provider-accounts/home/hub/accountctl.py --host H --user U --key K connect person1 --want mail.read,drive.appfiles --client-credman <target>
python modules/provider-accounts/home/hub/accountctl.py --host H --user U --key K status
```

Validation: `python -m unittest discover -s modules/provider-accounts/home -p "test_*.py"`.

## OAuth client of an install (distribution)

Every install uses its own OAuth client in its own Google Cloud project (the agent sets it up after the base install,
`install/GOOGLE-CLOUD.md`); there is no shared Freedom client.

- Publishing status **In production**, not Testing: in Testing Google expires refresh tokens after 7 days.
- The app stays **unverified**. `gmail.readonly` is a restricted scope and `calendar.*` sensitive: an unverified app
  shows a warning on the consent screen ("Google hasn't verified this app" → Advanced → continue) and is limited to
  100 users for its lifetime. For a family install that is enough; verification (and for restricted scopes a security
  assessment) is only needed beyond that and is not planned.
- Two clients in the same project: a **Web application** client for consent from any device (below) and, optionally,
  the installed-app (Desktop) client for `accountctl connect` from the PC with a loopback redirect.

## Connect from any device (0.2.0)

Each person opens **Accounts** (`/x/provider-accounts/connect`, also linked from module pages, e.g. the Calendar's
"Connect Google") on any phone or computer where they are signed in to CO, ticks what to allow and signs in to Google.

```
connect page (sealed, home-relay)  ->  person's worker (aiwb-<slug>)  ->  home/relay_handler.py  ->  unix socket
                                                                                                    home/accountd.py (root)
start:  accountd makes state + PKCE verifier (kept in memory, 15 min), answers the Google address; the page sends the
        whole window there. Google sends it back to https://<site>/x/provider-accounts/connect?code=..&state=..
finish: the page seals {state, code} to accountd, which exchanges the code with the verifier and the web client's secret,
        checks the account, and saves the refresh token into the person's credential (same locked save as connect)
```

- The site sees the code in the address it is sent back to, but a code is useless without the verifier and the client
  secret; both stay on the home server, and so does the refresh token.
- **Who** is decided by the kernel: accountd serves only a peer whose uid is `aiwb-<slug>`, and a consent can be
  finished only by the person who started it (one use, a wrong state closes it). The environment is the one the person's
  home-relay worker is bound to (`/etc/home-relay/<slug>.env`); a record of another environment is refused.
- The account comes from the home side, never from the page: the owner names it once
  (`accountctl expect SLUG --account A --env E`; `calctl add` does it too, an earlier `connect` counts). Without it the
  page answers `not_expected`: whoever controls the site can act as a page, and must not bind their own Google account to
  a person. A consent with another account is refused. Consents keep every earlier grant (granted + new are asked for;
  a grant that lost some is not saved). **Reconnect** asks again for everything (a grant revoked at Google still looks
  granted on the home server).
- After a save, the person's worker gets the credential (its drop-in) and the services that load the credential are
  restarted a few seconds later, so they mint tokens from the new grant.

Set up once (owner, from the PC):

1. Google Cloud console → the install's project → Clients → the **Web application** client the site signs in with
   (`install/GOOGLE-CLOUD.md` step 4) → add the Authorized redirect URI `https://<your site>/x/provider-accounts/connect`
   → Save (a separate Web application client works too).
2. `accountctl.py web-client --redirect https://<your site>/x/provider-accounts/connect --client-keyring aiwb/google-oauth-web`
   (or `--client-json F`, `--client-stdin`, `--client-credman T`): encrypted on the host as `account-web.google.cred`.
   PKCE keeps the code useless to the site even though the site knows its own sign-in client's secret.
3. `accountctl.py deploy`: the service `freedom-accountd` and the page handler in every person's home-relay worker.
4. Each person: `accountctl expect SLUG --account A --env E` (or `calctl add`), a paired worker (`relayctl pair SLUG`),
   the module enabled on the site.
