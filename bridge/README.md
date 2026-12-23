# BridgeAgent v0.8.0

Windows tray bridge between Google Drive transport and local Claude Code / Codex / Gemini (Antigravity) CLI.

## Proven baseline

Before v0.5 both providers completed live end-to-end tests on the deployment host:

```text
ChatGPT -> Drive -> Bridge -> provider CLI -> workspace -> artifact -> Drive -> ChatGPT
```

Cyrillic filenames/content, UTF-8 stdin/stdout, structured completion, provider session IDs and SHA-256 artifact export were verified.

## v0.5 / v0.5.1 additions

- Protocol v3 while retaining v2 request compatibility.
- `conversation.operation = new | resume | fork`.
- Codex native resume and fork.
- Claude native resume.
- verified input attachments staged under `.co-attachments/<jobId>`.
- `cancel/<jobId>.cancel` remote cancellation.
- `owner.json` advertises bridge version and capabilities for the web UI.
- example Codex profile corrected to the deployment-tested `codex exec --json --approve-for-me -`.
- native `codex.exe` / `claude.exe` invocation; no `cmd.exe /c` wrapper in the example config.

## v0.6.0 additions

- Protocol v3 minor 1 (`protocolMinor: 1`); v3 and v2 requests remain valid.
- `mode = chat | cowork`: chat runs in a per-chat scratch folder under Drive, cowork in the project workspace.
- `model` and `effort` selected from a local catalog; Codex models are read from `models_cache.json`.
- Auto-export of new and modified workspace files as artifacts (limits, `.coignore`).
- `result.json` reports `mode`, `model`, `effort`, `modelReported`, `usage`, `exportSkipped`.
- `owner.json` publishes the agent catalog and project list (no local paths).
- Workspaces may live on Google Drive; `workspaceDriveRelativePath` lets the web UI browse them.

## Agents on a hidden desktop (1.26.0)

On Windows every agent CLI (Claude Code, Codex, Gemini) runs on the hidden desktop `AIWB-Agents` of the user's
window station: Bridge starts itself with `--agent-desktop-run`, that process creates or opens the desktop, starts the
CLI there with the same stdin/stdout/stderr and returns its exit code (the Windows Job Object still holds the whole
tree). Claude Code 2.1 starts some children (`reg.exe`, its PowerShell command parser) with a new console; on the
user's desktop each became a window that took the focus.

- A console handed off to Windows Terminal (default terminal "Let Windows decide") opens on the user's desktop
  even from the hidden one, so Bridge sets the default terminal to Windows Console Host
  (`HKCU\Console\%%Startup`, `DelegationConsole`/`DelegationTerminal`) when it is undecided; a terminal the user
  chose explicitly is kept and logged as a warning.
- The agent sees `AIWB_AGENT_DESKTOP=AIWB-Agents`. A tool that shows a window to the person switches its thread to
  `WinSta0\Default` first (`secret-prompt`, `gmail-attachments`, `geo-presence`); processes started over WMI (the
  browser-agent daemon, and through it Cordyceps/Edge) start on the user's desktop anyway.
- `"agentDesktop": "visible"` in `config.json` turns it off; jobs under `runAs` are never moved.

## Warm Claude sessions (vNEXT)

A Claude job of the owner's chat that ends with a successful result keeps its process (stdin open) for
`warm.idleMinutes` (default 10, `0` = off). The next job of the chat that resumes the same session with the same launch
(executable, arguments, model, effort, permissions, MCP config, workspace, role, `AIWB_*` settings) is written into it as
one more stream-json message: no CLI start. Every Claude job gets a `bridge`/`warm` event
(`{"warm":true|false,"reason":...}`). At most `warm.max` processes (default 3) live; pause, update drain and exit end
them. `job_wait` may answer `"prewarm": ["CHAT-..."]`: Bridge starts the chat's last successful launch with `--resume`
and keeps it idle for `warm.prewarmMinutes` (default 5). Cold as before: household members, isolated files,
voice/WhatsApp, devices, schedules, subtasks, `runAs`. The process keeps the first job's environment: the current job's
`AIWB_*` are in `AIWB_ENV_FILE` (JSON; tools: `toolbox/jobenv.py`), Bash sources them through `CLAUDE_ENV_FILE`.
Details: `BridgeWarm.cs`.

## Build

```bat
build.cmd
```

The release still targets the inbox .NET Framework compiler and needs no IDE/SDK when the framework `csc.exe` is present.

Linux (Bridge 1.19.0+): `bash install.sh --help` — the .NET 8 headless build (`net8/`), a gnome-keyring service on a
server without a desktop, the update launcher and channel of Windows in `net8/UnixLauncher.cs`, a systemd user service
with linger. Guide: `install/PILOT-FRIEND.md`, section "Linux".

## Upgrade

A v0.5 `config.json` runs unchanged: projects without `allowedModes` accept only `cowork`, agents without `modes` use their base `arguments`, requests without `model`/`effort` use the CLI defaults, and auto-export is off unless `project.autoExport` or `request.output.autoExport` enables it.

To use the v0.6 features, compare `config.json` with `config.json.example`: add `modes`, `modelArguments`, `effortArguments`, `models` or `modelCatalogFile`, `efforts` per agent and `allowedModes`, `autoExport` per project.

Codex profiles in the example use `--skip-git-repo-check` and `requiresGitRepository: false`, so that document workspaces on Google Drive work without Git. Keep `requiresGitRepository: true` in a mode profile when code projects must be Git work trees.

### Gemini (Antigravity CLI `agy`, Bridge 1.22.0)

The `gemini` agent of `config.json.example` runs `agy` (installed and signed in on the host) with `outputProtocol` `agy-stream-json`.
Models `gemini-4-hydrogen` (efforts low..xhigh, default with `high`) and `gemini-3.8-flash` (low..high); agy's own Claude and
GPT-OSS models are not offered. Home PC Bridge only. Limitations:

- No MCP servers: `agy --settings` rejects `mcpServers`, and agy reads MCP servers only from its global config
  (`agy mcp add`), which a job must not change. So the tool library (`aiwb-tools`) and the device tools of CO Desktop are
  not available to Gemini; a job that names devices fails with "does not support device tools". Add the servers to agy by hand
  (`agy mcp add`) if the owner accepts them for every agy session.
- Permissions: every job runs with `--dangerously-skip-permissions` (a non-interactive agy cannot answer prompts). agy has
  no usable read-only mode (probed on 1.4.2): `--mode plan` ends in an implementation plan that waits for an approval nobody
  can give, `--sandbox` blocks only the shell while the file tool still writes. So `files = "read"`, `shell = false` and
  `isolated` are refused with a clear error; web off cannot be enforced (CO Web says so); context folders are always writable.
- An existing `config.json` needs the change by hand: add the `gemini` agent entry of `config.json.example` and `"gemini"` to the `allowedAgents` of the owner's `chatProjectEnvironments` entry and of every project of the owner that should offer it (jobs naming an agent outside the list fail with "agent not allowed"). The example lists it for the owner (`anna`) only.
- Household members' jobs are refused (no read-guard hooks or credential-store deny for agy); do not list `gemini` in a member's `allowedAgents`.
- The base arguments carry `--disable-slash-commands`, so prompt text starting with `/` is not expanded into skills or commands.
- If agy dies before its result line, the text it had streamed is kept as the partial answer; the cause of an ERROR result
  (quota, sign-in) is passed on as an agent error message, which the server appends to the job error.
- Resume = `--conversation <id>`; no fork. No follow-up input while a job runs.
- No limits source: the quota of the Workspace plan is not read, the limits panel has no entry.
- Only a result `status` `SUCCESS` is success; `error_message` steps before it (agy retries) are recorded, not failures.

Restart BridgeAgent after config changes. Rollback: stop BridgeAgent, start the v0.5.1 executable with its own config.

## Protocol

See `PROTOCOL.md` and `TZ-CO-WEB.md`.

## Trust model

See `AUDIT-CONTEXT.md`. The Drive inbox is intentionally an owner-controlled command channel; this is a design requirement, not an accidental remote-execution exposure.
