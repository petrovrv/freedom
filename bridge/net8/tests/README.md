# Net8 regression harness

Run the normal entrypoint from the repository root:

```powershell
dotnet run --project bridge/net8/tests -f net8.0 -- --bridge bridge
dotnet run --project bridge/net8/tests -f net8.0-windows -- --bridge bridge
```

Default execution scopes hook files and TEMP/TMP to a unique temporary directory,
uses an injected missing-secret reader for runAs, and tests secret roundtrips in
memory. It starts only its own test processes, not agent CLIs. Skipped platform
integration checks are printed explicitly. This does not isolate arbitrary custom
--config/--samples inputs; normal tests should use repository synthetic fixtures.

Real Windows Credential Manager integration is separate and opt-in:
`--credential-integration-disposable`. Use it ONLY in a disposable Windows user
environment; never run it on the owner's profile. It creates a unique target,
refuses an existing target, and deletes its own target in finally. A passing default
run gives no credit for this integration or for real Unix keyrings/runAs profiles.

For JSON changes use `make-json-golden.cmd` on Windows: it compiles and runs the
shared cases against the real Framework serializer. Audit every changed case
against current input/type changes before accepting the fixture. Never generate
the expected fixture with the compatibility serializer under test.

Exceptional setup/runtime failures are reported with a full exception on stderr and
exit 1 after the isolation scope unwinds; ordinary test results retain their status.
To check cleanup and both full normal suites with freshly built DLLs:

```powershell
python bridge/net8/tests/cleanup_regression.py --bridge bridge --dll <net8.0/BridgeNet8Tests.dll> --dll <net8.0-windows/BridgeNet8Tests.dll> --evidence <log-directory>
```

This bounded check also corrupts only a disposable copy of the golden fixture to
verify ordinary assertion failures. It keeps logs, checks an external sentinel,
and refuses recursive cleanup outside its own resolved test workspace. Run only
against a fixed harness; it is not a crash-handler wrapper for the old binary.
