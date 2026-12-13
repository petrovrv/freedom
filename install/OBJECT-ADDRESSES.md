# Installation-qualified addresses

PHP `co-agent/web/agent/objects-lib.php` owns parsing and normalization. Python uses
`install/aiwb_objaddr.py`; byte-identical deployment copies accompany files, web,
calendar, home-relay and toolbox (independent deployments). Run `install/tests/test_objaddr.py`
to check grammar parity against the PHP/TypeScript fixtures and the deployed copies.

The local DNS identity is read from server `co_site_config('site_url')`, or Python
`install.json site.url` (`AIWB_DB_URL` for site agents). A home-relay worker derives it from its configured `RELAY_URL`
and passes `AIWB_SITE_URL` to its handlers. Direct keeper CLI processes may set
`AIWB_SITE_URL`. There is no request-Host fallback. The web client obtains the DNS
from the authenticated `members` response (`install.installation`). Missing identity
leaves every qualified address remote. DNS case is folded; ports in aiwb authority
are invalid, even if the configured HTTPS site uses a port.

`co_obj_addr_external($addr, $self = null)` (PHP) and
`aiwb_objaddr.to_external(addr, self=None)` (Python) export a canonical local address
with `env@own-dns`. A remote authority remains remote. Export of a local address
without configured identity raises an error; it never invents an installation.
Pass an explicit DNS for deterministic export tools and tests. F16d file-card copies
can use these functions before writing their address outside the installation.

Remote get/about/search results contain `status: remote`, `install`, the normalized
input address, empty `fn`/`kind`, and `level: 0`. This is a statement about the supplied
authority, not confirmation that the object exists. No remote transport is attempted.
A local level-0 result remains indistinguishable from a nonexistent local object.

Core links start at a locally writable object and may end at a remote address.
Only the author with access to the local end sees that external end. Home keepers
store links on their private side; calendar accepts remote sources without asking
a local source resolver. Cross-installation transport is not implemented.
