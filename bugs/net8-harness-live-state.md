# Net8 harness touches live hook files and Windows credentials

Confirmed at 531eaf6; candidate fix pending independent review.

Default Main invokes shared hooks and existing argument/read-guard/job-role tests.
SubagentHookFiles.Ensure uses GetFolderPath(LocalApplicationData), which is not
isolated by changing LOCALAPPDATA on Windows. The default credential roundtrip
overwrites/deletes a fixed target, and the runAs probe reads another OS target.
Do not run the original entrypoint against a real user profile to reproduce this.

Repair: the net8 entrypoint scopes a GUID temporary hook base and TEMP/TMP, restores
them and removes its directory in finally. Internal hook base override defaults to
null; the production GetFolderPath fallback is unchanged. ApplyRunAs keeps the
original method and reader by default; its overload permits an injected reader.
The test probe injects a missing-secret result and asserts exact reader call count.
Default secret roundtrip uses MemorySecrets. The real Windows adapter roundtrip
requires --credential-integration-disposable, a GUID target and an absent-target
check. That flag is an operator attestation: use only in a disposable Windows user
environment. It is NOT RUN on the owner's profile and is not unit-test coverage.

Regression: normal net8.0 and net8.0-windows entrypoints exercise temporary hooks,
including arguments/read-guard/job-role, with zero failures. A path assertion checks
the actual generated settings directory against the injected base; runAs checks
the injected reader is called once on Windows, zero times on non-Windows.
Real Windows credentials, Unix keyrings, and runAs profile setup remain integration
coverage gaps. No live hook or credential operations were used for before evidence.
