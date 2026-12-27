# C2-7 silence-only offline STT probe 0.1.8

Source candidate for independent review. **Execution has not been authorized or
tested.** This directory is disconnected from modules, manifests, module entrypoints,
voice and synthetic S2. It creates no services, accounts or scheduled tasks.

Default (any supported Python host, no Docker/SSH/model import):

```
python -B probes/c2_7_stt/harness.py
python -B -m unittest discover -s probes/c2_7_stt -p "test_*.py" -v
```

Only after independent source acceptance and a separate owner execution decision,
in an agreed quiet window, the following deliberately gated command is intended
to run locally on the Linux host where the report's image/model already exist:

```
sudo python3 -B probes/c2_7_stt/harness.py --execute --quiet-window-confirmed --approval C2-7-REVIEWED-SILENCE-ONLY-EXECUTION-APPROVED
```

The literal is an interlock, **not proof of authorization**. Do not run that command
as part of review/testing. No SSH command, deployment or installation is included.
An operator reporting live-service degradation must interrupt this foreground
command (Ctrl-C); it closes the supervisor control pipe. The probe never queries
live-service content to judge degradation. Available memory and load are sampled
before launch and throughout the attempt; less than 8 GiB or load1 >=4 aborts.
Root is required only for host Docker/cgroup inspection. The container uses
65534:1000 (uid nobody; gid 1000 only to traverse the image's mode-750 /home/ubuntu, found from the 27 Dec start refusal); inability to read the exact model fails closed, never changes modes.

## Fixed contract

`policy.py` pins the previously installed image digest, small snapshot and model
repository location. It rejects missing files, special files, directory symlinks,
escaping links and unexpected model size. It mounts the single repository (with
snapshots/blobs/refs) read-only, preserving links. Snapshot/blob names and size
are identity metadata, **not an independent weight hash or provenance audit**.
No fallback, download, model write, other model, input path, microphone, TTS,
provider or service API exists. The existing cache must remain quiescent during
the quiet window: a read-only bind does not stop another privileged host writer.

The only input is 64000 zero bytes of signed 16-bit little-endian mono PCM at
16 kHz, exactly two seconds, generated in memory. NumPy converts those samples
to float32 for faster-whisper 1.1.1 / CTranslate2 4.5.0. CPU int8, two threads,
one worker, beam 1, English and no VAD are fixed. The segment iterator is consumed.
Silence yielding text is represented by `words_present`, without decoded text.

Container: local image only, overridden entrypoint, disabled healthcheck (verified),
verified /tmp working directory, no restart/network/ports,
private PID/IPC/cgroup namespaces, non-root, all caps dropped, no-new-privileges,
read-only root/model/code, default seccomp and docker-default AppArmor required.
No devices, socket/config/home/state mounts. Docker CLI uses a private empty config
location and explicit local Unix daemon endpoint, ignoring shell Docker context.
HF offline/telemetry flags and an empty tmpfs HOME/cache add defense in depth.
Docker logging is disabled; native/library stdout/stderr are redirected to null.

Limits: CPU quota 2, shares 128, RAM 3 GiB, memory+swap 3 GiB (no swap), pids64,
core0; explicit writable tmpfs budgets are `/tmp` 63 MiB + `/dev/shm` 1 MiB.
Docker's standard pseudo-filesystem mounts still exist; cgroup memory limits
cover their charged memory. No relaxed security or limit fallback. The host
checks inspect configuration and actual cgroup values. The worker independently
checks memory.max, memory.swap.max, cpu.max and pids.max, UID, effective caps,
seccomp, NoNewPrivs and loopback-only interfaces **before importing/loading**.
It also waits for a host release after these checks; absent supervisor/release
cannot load the model. Default AppArmor/seccomp are retained, not replaced.

## Supervisor and termination

The foreground client forks a local detached session before Docker mutation.
The child takes a nonblocking exclusive host flock before readiness; a concurrent
invocation is refused. The empty root-owned 0600 `/run/lock/c2-7-stt-probe.lock`
inode is retained (unlinking a flock file creates a split-lock race); no service
or scheduled task is installed. Process exit releases the lock.
The child signals readiness and requires the parent's explicit one-byte launch
gate. It alone owns and starts containers; it never shares their IDs with a
production worker. Parent cancellation/death/SSH HUP closes the control pipe;
the detached supervisor notices EOF and stops. A vanished SSH connection that
does not deliver EOF is still bounded by the independent attempt deadline.
No inherited terminal stdout/stderr is retained by the supervisor.

At most two sequential attempts: a completion attempt, then a cancellation probe
only after proven cleanup of a completed first attempt. Each is capped at 90s
including creation/loading and the full stop/proof/removal tail, with a 300s
session budget. The work deadline is start+82s: eight seconds reserve one second
of uncertain-create recovery, five seconds termination/proof, 1.5s removal and
0.5s margin. No normal operation receives a deadline beyond the work deadline;
cleanup deadlines never extend beyond the attempt/session hard limits. The second probe cancels at the first *observed*
load/decode phase; fast completion is `cancel_window_missed`, never a claimed
decode-time cancellation. All Docker CLI calls cap work time at .4s plus .1s child
reap and output at 64 KiB. Each composed adapter operation shares one absolute
deadline through all its commands; spawn time is charged and reap is reserved
inside that deadline. A late successful response or unreaped child fails closed.
TERM and KILL each reserve their inspect+signal pair (up to 1s), rather than
assuming one command per operation. Pre-KILL proof polling cannot consume the
KILL reservation. Removal reserves fresh proof+rm+positive absence (up to 1.5s). Slow/refused Docker operations fail closed; this
deliberately conservative timeout may refuse on a busy machine.

Cancellation invalidates the result generation before termination I/O. TERM
is sent to an exact owned 64-hex ID only, followed by KILL within two seconds
unless stopped/empty already proved. Within five seconds of cancellation (two
for TERM, further three for proof), require Docker stopped/PID0 and the captured
exact cgroup absent or empty with populated0. Never infer death from a future,
CLI timeout, S2 acknowledgement or missing Docker response. If cgroup capture or
termination/absence proof is uncertain, block further attempts and retain
diagnostic identity; never force remove/prune or kill globally. Unknown create
outcomes are inspected by the fresh name/label only to acquire an ID for cleanup;
they are never started or retried. Daemon failure can prevent proof: report it
as failure, not a guarantee of termination. No userspace supervisor can guarantee
cleanup after host/kernel/supervisor destruction or an unresponsive daemon.

Only stopped/proven task IDs are removed, without `--force` or volume deletion.
The copied two-file disposable payload is removed after proven container cleanup;
if uncertain it is retained for review. Explicit creation state distinguishes
never-created, uncertain, known-ID and verified-absent. An empty ID set is never
sufficient by itself. A failed exact-name lookup remains uncertain, including
when an earlier daemon request could still complete. A private task directory retains the
metrics report (the printed path), including after SSH loss. No audio/transcript
files are created. Metrics contain pinned identities, fixture hash, exit enums,
load/decode/elapsed/termination times, last sampled cgroup peak memory/OOM, segment count,
words-present boolean, observed cancellation phase and cleanup results. For an
early preflight/creation refusal some metrics are unavailable, never invented.
The foreground command exits 0 only for completed-first/cancelled-second with
proven cleanup; 2 means refusal/incomplete evidence, 3 means cancellation with
cleanup/report still pending. Inspect the eventual metrics file before deciding
anything further. Absence of a report is uncertainty, never success.

## Review and evidence limits

Fake adapters test control flow, refusal ordering, bounds, exact-ID ownership,
generation invalidation and cleanup uncertainty. They **do not prove** Docker
accepts these flags, actual isolation/UID compatibility, enforcement, real
supervisor survival, native termination latency, inference compatibility or
model quality. Linux-only detached execution, cgroup and payload integration
remain unexecuted pending independent review and the owner's decision. Default
dry-run and refusal tests do not invoke Docker, SSH or inference. A symlink test
may explicitly skip on Windows without symlink privileges; never count a skip
as containment proof. There is no speech-accuracy, live-meeting, consent,
retention, crash-durability or physical-memory-erasure acceptance.

Review should examine the full live adapter as well as policy tests, particularly
the Linux fork/pipe lifecycle, create/start uncertainty, Docker mount inspection,
cgroup association and deadlines. Do not merge/sign/push/deploy this candidate
before independent review. Full C2-7 remains open; C2-9 is untouched.

## Remaining pre-execution gates for 0.1.2

- Exact pinned image Config.Env was read as sanitized nonsecret metadata. The
  source requires its exact nine-entry allowlist (including values), rejects
  duplicates before mapping, and refuses unknown/missing/changed image entries
  before creation. All effective environment values are passed explicitly:
  fixed hostname, system PATH, temporary HOME/cache, offline/telemetry settings,
  two-thread library settings and disabled Python user site/bytecode writes.
  Existing inert server settings are retained exactly; the entrypoint stays the
  absolute pinned Python worker, never the service. No ambient host environment
  is forwarded. Exact Config.Env is verified before start and again before
  release; extra loader/Python/provider variables, even empty, fail closed.
  This is source-level validation, not a native compatibility result. Docker's
  generated effective Env (including HOSTNAME), Python/package initialization
  and model compatibility still need separately authorized native evidence.
  No container was created to acquire such a fixture. Do not relax mismatches.
- Verify Docker 29.9.3 represents disabled Healthcheck.Test as ["NONE"], WorkingDir
  as /tmp, security options and recursive read-only binds as required. Current
  tests use handcrafted fixtures, not daemon evidence; refusal is not relaxed.
- Absolute budgets are cooperative userspace control, not an OS watchdog.
  Popen, filesystem traversal/cgroup reads, signals, scheduling and daemon work
  cannot be preempted by this Python clock. Supervisor setup/payload/report I/O
  outside Session is not covered by its 300s clock. Separately authorized Linux
  fork/pipe/flock/EOF/signal and spawn/reap fault tests, plus native termination
  and overall timing measurements, remain required. Do not claim a hard OS
  guarantee from the fake timings. An unresolved container requires operator
  resolution before another invocation; supervisor exit releases its flock.
- Repository traversal now raises on enumeration errors, including optional
  subtrees. Actual Linux permission/link/race behavior and a quiescent cache still
  require verification. No weight-content integrity claim is added.

R1/R2/R3 were scoped source-accepted at the preceding candidate; their fake
regressions remain intact. R4 now closes owned stdout in an outer finally even
when poll/kill/wait fails, while propagating errors and retaining uncertainty.
Descriptor closure is not termination proof. Fresh independent review of this
environment/R4 candidate remains required. These are not deployed fixes.

## Explicit bind propagation repair (0.1.3)

(Superseded for `/model` by 0.1.4 below.) Both model and code mounts explicitly passed `bind-propagation=rprivate` together
with `readonly,bind-recursive=readonly`. The native Docker 29.9.3 CLI rejects the
recursive-readonly option without that explicit propagation argument before a
create request. The existing effective-mount check already requires `rprivate`;
this repair makes creation request the same contract. No fallback or relaxation
of mount, environment, resource, timing or model-release controls is added.

A native CLI help/argument-parse check is not container isolation evidence.
Independent exact-commit review and all uncompleted native configuration,
supervisor and silence inference gates remain required.

## Model bind propagation rslave (0.1.4)

The Docker daemon rejects `rprivate` for a bind source inside its root
(`/var/lib/docker`, where the model volume lives): it requires `rslave` or
`rshared`. The model mount now uses `bind-propagation=rslave` with
`bind-recursive=readonly` (mounts propagate only host to container, never out;
read-only is not relaxed; no model copy). The code mount (source outside the
daemon root) stays `rprivate`. The effective-config check requires
`Propagation=rslave` for `/model`, `rprivate` for `/probe`, read-only, non-root.

With explicit `rslave` the host mount holding the source must be shared or slave.
If start fails with "not a shared or slave mount", stop and report; do not work
around it with `rshared` or `rprivate`. Residual risk: recursive-readonly is
applied once at start, so a mount the host itself creates under the model
directory during a probe would propagate in with its own flags. That needs host
root and is unreachable from the container (no CAP_SYS_ADMIN).

## Model as read-only volume subpath (0.1.5)

Docker 29.9.3: the CLI allows `bind-recursive=readonly` only with `rprivate`,
the daemon allows a bind source inside `/var/lib/docker` only with `rslave` or
`rshared`, so the model cannot be a recursive-readonly bind. The model is now
`--mount type=volume,src=whisper_hf-cache,dst=/model,volume-subpath=models--Systran--faster-whisper-small,readonly`
(Engine 26+, no bind, no propagation, no copy). `/probe` is unchanged (rprivate
recursive-readonly bind from a temporary directory). verify_config requires
Mounts[] Type=volume, Name=whisper_hf-cache, RW=false, and HostConfig.Mounts
VolumeOptions.Subpath equal to the repository directory, ReadOnly, no Binds.
Non-root read access is shown by the worker (user 65534) loading the model.

AppArmor (0.1.6): Docker reports AppArmorProfile as empty until the container starts (found live on homehub). verify_config accepts empty or docker-default before start and requires exactly docker-default once State.Running; the second verify_config runs after start and before the model release.

## Refusal diagnostics and runtime user (0.1.7)

Every refused attempt now carries `diagnostic`: the Session stage, exception class and,
for a failed Docker CLI call, its command, exit code and stderr (at most 4 KiB). No
deadline or policy changes. Found statically (from the 27 Dec
daemon journal, "container not created", and the image listing): the image's
`/home/ubuntu` is mode 750 owned by 1000:1000, so uid/gid 65534 could not execute the
entrypoint python; runc failed to create the container at `docker start`. The probe now
runs as `65534:1000` (still unprivileged nobody uid, no capabilities; gid 1000 only gives
the group `r-x` that traverses that one directory). All other entries under /home/ubuntu are
world-readable. The model mount is read-only and nothing is writable by that gid.

## Post-review hardening (0.1.8)

Independent post-merge review (Codex, 28 Dec) of 0.1.5-0.1.7. P2-1: refusal diagnostics no
longer keep raw Docker stderr; it is read (4 KiB), mapped to a reason from a closed set
(`permission_denied`, `invalid_mount`, `no_such_object`, `oci_runtime`, `invalid_argument`,
`daemon_error`, `other`, `empty`) and discarded, so metrics carry stage, command, exit code
and reason only. P2-2: preflight inspects the volume (driver local, scope local, no options,
Mountpoint equal to the host directory that was checked) and verify_config requires the
effective mount Driver `local` and Source equal to that Mountpoint. Also verify_config now
requires HostConfig `/probe` BindOptions `{Propagation: rprivate, ReadOnlyForceRecursive: true}`.
Negative tests cover foreign Source/Driver/Options and the weakened /probe options. This
is source hardening only: no container was started for it and the module stays off.
