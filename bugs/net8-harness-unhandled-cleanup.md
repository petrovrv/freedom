# Net8 harness unhandled setup exception retains temporary directory

Confirmed on the pre-fix 1.25.3 harness; candidate repair pending independent review.

A nonexistent --bridge directory throws DirectoryNotFoundException after the
harness allocates its temporary directory. On Windows the unhandled exception
entered crash handling and the diagnostic process stayed alive with that directory
present. The prior reviewer stopped only the verified diagnostic process. Cleanup
after a naturally completed crash was not established. Do not reproduce this by
launching the unfixed harness without a bounded, crash-handler-safe wrapper.

Repair: Main catches exceptions outside RunIsolatedSuite, so its existing finally
restores TEMP/TMP and the hook override and deletes its immutable generated path
before reporting the exception. The complete exception (type, message, stack) goes
to stderr and exit status is 1. Setup failures before the isolation scope are also
reported. Ordinary suite return values and failure diagnostics are unchanged.
Production sources, credential behavior and protected build scripts are unchanged.

Regression: cleanup_regression.py runs freshly built targets with missing bridge,
empty bridge (runtime fixture read failure), TEMP pointing at a file (setup error),
a deliberately corrupted copied golden (ordinary assertion failure), and the full
normal suite. Each subprocess has a 120-second limit. Each case must return its
expected status, leave no harness temp directory and preserve an external sentinel.
Recursive cleanup resolves and checks containment in the owned test workspace.
The script never selects real credential integration and does not run the old crash.
Both Windows-hosted TFMs passed all five cases. No Linux/macOS, real credentials,
process-kill cleanup, fatal CLR failures or forced cleanup-I/O failure coverage is
claimed. Independent review and normal integration gates remain pending.
