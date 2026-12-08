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
