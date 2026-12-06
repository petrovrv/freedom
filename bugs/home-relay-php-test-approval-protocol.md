# home-relay PHP test fails at "bad id refused"

Observed on 2026-12-06 on main (f555af9): `php tests/server.php` in `modules/home-relay` stops with
`failed: bad id refused` (line 34). Found while testing provider-accounts 0.2.0; not caused by it (same failure on main).

Likely cause (assumption, not verified): since 0.2.0 `co_relay_call` answers `relay_upgrade_required` before it checks
the id when the worker status of the module lacks `relayApprovalProtocol: 1`, and the test's worker status (`$stm`) does
not report it, so the call never reaches the id check.

Reproduce: `cd modules/home-relay && php tests/server.php` (PHP 8.3 in WSL Ubuntu).
Fix: add `relayAppProtocol`/`relayApprovalProtocol` to the test's module status (as the real worker reports), or check
the request shape before the protocol gate; then run the remaining checks, which never ran since.
