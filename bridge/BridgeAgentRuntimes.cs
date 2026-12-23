// SPDX-License-Identifier: AGPL-3.0-or-later
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

namespace AiWorkbenchBridge
{
    // v1.4.0: common contract of the agent CLIs (command line, stream parsing, resume, devices, limits).
    // How to add a CLI agent:
    // 1. Subclass AgentRuntime (non-abstract, public parameterless ctor) with a unique Protocol string.
    // 2. Implement CreateParser: map the CLI's JSON lines to sessionId / finalResponse / usage / limits /
    //    success / errors (subclass AgentStreamParser, see BridgeAgentParsers.cs).
    // 3. Optionally override:
    //    - ContextFolderArguments, PermissionArguments, DefaultModelFillsModelArguments, SubagentArguments
    //    - BuildContinueArguments (resume/fork)
    //    - AddDeviceArguments (MCP servers of CO Desktop devices)
    //    - LimitsAgentId, ReadOfflineLimits
    // 4. The registry finds the class by reflection; no registration code is needed.
    // 5. In config.json set the agent's "executable", "arguments" (end with "-" when the prompt goes to stdin,
    //    with "promptToStdin": true), "outputProtocol": <Protocol>, "requireStructuredSuccess".
    // Example: a stream-json CLI such as Antigravity agy = one AgentRuntime subclass + its parser
    // + one agent entry in config.json with "outputProtocol" set to the new Protocol.

    internal abstract class AgentRuntime
    {
        private static readonly object RegistryLock = new object();
        private static Dictionary<string, AgentRuntime> registry;

        public abstract string Protocol { get; }

        private static Dictionary<string, AgentRuntime> Registry()
        {
            lock (RegistryLock)
            {
                if (registry == null)
                {
                    Dictionary<string, AgentRuntime> map = new Dictionary<string, AgentRuntime>(StringComparer.Ordinal);
                    Type[] types;
                    try { types = typeof(AgentRuntime).Assembly.GetTypes(); }
                    catch (ReflectionTypeLoadException ex) { types = ex.Types.Where(delegate(Type t) { return t != null; }).ToArray(); }
                    foreach (Type t in types)
                    {
                        if (!t.IsClass || t.IsAbstract || !t.IsSubclassOf(typeof(AgentRuntime))) continue;
                        ConstructorInfo ctor = t.GetConstructor(Type.EmptyTypes);
                        if (ctor == null || !ctor.IsPublic) continue;
                        AgentRuntime runtime = (AgentRuntime)ctor.Invoke(null);
                        string protocol = runtime.Protocol;
                        if (map.ContainsKey(protocol))
                            throw new InvalidOperationException("Duplicate outputProtocol '" + protocol + "': " + map[protocol].GetType().FullName + ", " + t.FullName);
                        map[protocol] = runtime;
                    }
                    registry = map;
                }
                return registry;
            }
        }

        public static AgentRuntime Get(string protocol)
        {
            string key = String.IsNullOrEmpty(protocol) ? "raw" : protocol;
            AgentRuntime runtime;
            if (Registry().TryGetValue(key, out runtime)) return runtime;
            throw new InvalidOperationException("Unsupported outputProtocol: " + protocol);
        }

        public static bool IsKnown(string protocol)
        {
            if (String.IsNullOrEmpty(protocol)) return false;
            return Registry().ContainsKey(protocol);
        }

        public static string[] KnownProtocols()
        {
            return Registry().Keys.OrderBy(delegate(string k) { return k; }, StringComparer.Ordinal).ToArray();
        }

        public static string ConversationOperation(JobRequest request)
        {
            return request.conversation == null || String.IsNullOrEmpty(request.conversation.operation) ? "new" : request.conversation.operation;
        }

        public virtual string LimitsAgentId(string agentId)
        {
            return agentId;
        }

        // Claude true; caller passes BridgeApplicationContext.CloudDeniedTools() only then, else null.
        public virtual bool UsesCloudDeniedTools
        {
            get { return false; }
        }

        // Builds the agent command line from local configuration only. The request
        // contributes validated ids (session id, catalog model/effort), never raw arguments.
        public string[] BuildArguments(AgentProfile agent, ModeProfile modeProfile, JobRequest request, List<string> cloudDenied)
        {
            string operation = ConversationOperation(request);
            List<string> selection = BuildSelectionArguments(agent, request, cloudDenied);
            string[] baseArguments = BaseArguments(modeProfile != null && modeProfile.arguments != null && modeProfile.arguments.Length > 0
                ? modeProfile.arguments
                : (agent.arguments ?? new string[0]), request);
            string[] resumeExtra = BaseArguments(modeProfile != null && modeProfile.resumeExtraArguments != null
                ? modeProfile.resumeExtraArguments
                : new string[0], request);
            if (operation == "new") return InsertBeforeStdinMarker(baseArguments, selection);
            return BuildContinueArguments(operation, baseArguments, resumeExtra, selection, request.conversation.sessionId);
        }

        // v1.27.0: a runtime may drop configured arguments that contradict the job's permissions.
        protected virtual string[] BaseArguments(string[] configured, JobRequest request)
        {
            return configured;
        }

        protected virtual string[] BuildContinueArguments(string operation, string[] baseArguments, string[] resumeExtra, List<string> selection, string sessionId)
        {
            throw new InvalidOperationException("Agent protocol '" + Protocol + "' does not support conversation " + operation + ".");
        }

        public List<string> BuildSelectionArguments(AgentProfile agent, JobRequest request, List<string> cloudDenied)
        {
            List<string> args = new List<string>();
            if (request.resolvedContexts != null && request.resolvedContexts.Count > 0)
                args.AddRange(ContextFolderArguments(request.resolvedContexts));
            bool member = JobRole.Of(request.environmentId, Modules.OwnerEnv) == "member";
            args.AddRange(PermissionArguments(request.permissions, cloudDenied, JobRole.IsConfirmedOwner(request.environmentId)));
            // v1.2.1: a Claude-based agent with a defaultModel (dispatcher) gets its modelArguments also when the user left "Default": they carry the gateway delegation policy.
            string model = request.model;
            if (String.IsNullOrEmpty(model) && DefaultModelFillsModelArguments) model = agent.defaultModel;
            if (!String.IsNullOrEmpty(model) && agent.modelArguments != null)
                foreach (string template in agent.modelArguments) args.Add(template.Replace("{value}", model));
            args.AddRange(SubagentArguments(agent, model, member));
            string effort = request.effort;
            if (String.IsNullOrEmpty(effort) && DefaultEffortFillsEffortArguments) effort = DefaultEffort(agent, model);
            if (!String.IsNullOrEmpty(effort) && agent.effortArguments != null)
                foreach (string template in agent.effortArguments) args.Add(template.Replace("{value}", effort));
            return args;
        }

        protected virtual List<string> ContextFolderArguments(List<ResolvedContext> contexts)
        {
            return new List<string>();
        }

        protected virtual List<string> PermissionArguments(PermissionsRequest p, List<string> cloudDenied, bool owner)
        {
            return new List<string>();
        }

        // v1.8.0: true when SubagentArguments install the read-guard hooks (the agent's tools then leave wrapping to them).
        public virtual bool HasReadGuardHooks
        {
            get { return false; }
        }

        protected virtual bool DefaultModelFillsModelArguments
        {
            get { return false; }
        }

        // v1.22.0: true = a job without effort gets the agent's defaultEffort (agy has no safe default of its own).
        protected virtual bool DefaultEffortFillsEffortArguments
        {
            get { return false; }
        }

        protected virtual string DefaultEffort(AgentProfile agent, string model)
        {
            return agent.defaultEffort;
        }

        // v1.22.0: the first bytes written to the agent's stdin for the prompt (plain text + newline by default).
        public virtual byte[] PromptInput(string prompt)
        {
            if (!prompt.EndsWith("\n", StringComparison.Ordinal)) prompt += "\n";
            return new UTF8Encoding(false).GetBytes(prompt);
        }

        protected virtual List<string> SubagentArguments(AgentProfile agent, string model, bool member)
        {
            return new List<string>();
        }

        // v1.20.0: start without the user's MCP servers (account connectors, plugins, settings); only servers this
        // command line names itself (devices) stay. Agents without such a switch start as usual.
        public virtual string[] AddLeanArguments(string[] args, string emptyConfigPath)
        {
            return args;
        }

        public virtual string[] AddDeviceArguments(string[] args, DeviceLaunch launch)
        {
            throw new InvalidOperationException("Agent protocol '" + Protocol + "' does not support device tools.");
        }

        public abstract AgentStreamParser CreateParser(AgentProfile agent, JobRequest request);

        // Exceptions propagate to the caller.
        public virtual AgentLimits ReadOfflineLimits(AgentProfile agent)
        {
            return null;
        }

        // "-" last = prompt from stdin (Codex); options precede it.
        public static string[] InsertBeforeStdinMarker(string[] baseArguments, List<string> extra)
        {
            List<string> args = new List<string>(baseArguments);
            if (extra.Count == 0) return args.ToArray();
            if (args.Count > 0 && args[args.Count - 1] == "-") args.InsertRange(args.Count - 1, extra);
            else args.AddRange(extra);
            return args.ToArray();
        }
    }

    internal sealed class DeviceLaunch
    {
        public string Exe;
        public List<DeviceServer> Servers;
        public string McpConfigPath;
        public string ApproveShortName; // null = no --permission-prompt-tool
        public int ToolTimeoutSec;
        public string Operation;

        public DeviceLaunch()
        {
            Servers = new List<DeviceServer>();
        }
    }

    internal sealed class DeviceServer
    {
        public string ShortName;
        public string[] ProxyArgs;
    }

    internal sealed class RawAgentRuntime : AgentRuntime
    {
        public override string Protocol
        {
            get { return "raw"; }
        }

        public override AgentStreamParser CreateParser(AgentProfile agent, JobRequest request)
        {
            return new RawStreamParser();
        }
    }

    internal sealed class ClaudeAgentRuntime : AgentRuntime
    {
        public override string Protocol
        {
            get { return "claude-stream-json"; }
        }

        // v1.1.6: every Claude-based agent (claude, dispatcher) reports the same subscription: one "claude" entry.
        public override string LimitsAgentId(string agentId)
        {
            return "claude";
        }

        public override bool UsesCloudDeniedTools
        {
            get { return true; }
        }

        protected override bool DefaultModelFillsModelArguments
        {
            get { return true; }
        }

        public override AgentStreamParser CreateParser(AgentProfile agent, JobRequest request)
        {
            return new ClaudeStreamParser();
        }

        protected override List<string> ContextFolderArguments(List<ResolvedContext> contexts)
        {
            List<string> args = new List<string>();
            foreach (ResolvedContext rc in contexts)
            {
                args.Add("--add-dir");
                args.Add(rc.fullPath);
            }
            return args;
        }

        // Since 1.1.2 Claude runs with --permission-mode bypassPermissions, so this list is the only gate on the Host side.
        // cloudDenied = tools of Claude account connectors the user did not tick (v1.1.6).
        protected override List<string> PermissionArguments(PermissionsRequest p, List<string> cloudDenied, bool owner)
        {
            List<string> args = new List<string>();
            if (p == null)
            {
                // No chat permissions: only the connector boxes apply.
                if (cloudDenied == null || cloudDenied.Count == 0) return args;
                p = new PermissionsRequest();
            }
            bool isolated = p.files == "isolated";
            bool readOnly = p.files == "read" || isolated;
            bool shell = !isolated && (!p.shell.HasValue || p.shell.Value);
            bool web = !p.web.HasValue || p.web.Value;
            List<string> denied = new List<string>();
            if (isolated)
            {
                // v1.21.0: nothing on this computer is readable or runnable; no CLAUDE.md, skills, plugins, hooks or MCP
                args.Add("--safe-mode");
                // allow-list of built-in tools: a deny list missed Workflow, Cron*, worktrees (checked 15.11 on 2.1.310)
                args.Add("--tools");
                args.Add(web ? "WebSearch,WebFetch" : "");
                denied.AddRange(new string[] { "Read", "Glob", "Grep", "LS", "NotebookRead", "Task", "Agent", "Skill", "SlashCommand" });
            }
            if (readOnly) denied.AddRange(new string[] { "Write", "Edit", "MultiEdit", "NotebookEdit", "mcp__aiwb-tools__tool_run" }); // 1.3.4: tool library may write
            if (!shell) denied.AddRange(new string[] { "Bash", "PowerShell" });
            if (!web) denied.AddRange(new string[] { "WebSearch", "WebFetch" });
            if (cloudDenied != null) denied.AddRange(cloudDenied);
            if (denied.Count > 0)
            {
                args.Add("--disallowedTools");
                args.Add(String.Join(",", denied.ToArray()));
            }
            return args;
        }

        public override bool HasReadGuardHooks
        {
            get { return ReadGuard.ScriptPath != null; }
        }

        // v1.2.4: the agent's policy reaches its subagents through a SubagentStart hook (--settings file).
        // v1.8.0: the same settings file carries the read-guard hooks (PostToolUse/PreToolUse).
        // v1.18.0: member = a household member's job; its PreToolUse also covers Grep/Glob (own keyring per person).
        protected override List<string> SubagentArguments(AgentProfile agent, string model, bool member)
        {
            List<string> args = new List<string>();
            bool guard = ReadGuard.ScriptPath != null;
            if (!String.IsNullOrEmpty(agent.subagentContext) || guard)
            {
                string context = String.IsNullOrEmpty(agent.subagentContext)
                    ? null
                    : agent.subagentContext.Replace("{value}", model ?? "");
                args.Add("--settings");
                args.Add(SubagentHookFiles.Ensure(context, guard, member));
            }
            return args;
        }

        protected override string[] BuildContinueArguments(string operation, string[] baseArguments, string[] resumeExtra, List<string> selection, string sessionId)
        {
            if (operation == "fork")
                throw new InvalidOperationException("Native Claude fork is not supported by this Bridge release. " + "Create a new session from the selected branch context instead.");
            List<string> args = new List<string>(InsertBeforeStdinMarker(baseArguments, selection));
            args.AddRange(resumeExtra);
            args.Add("--resume");
            args.Add(sessionId);
            return args.ToArray();
        }

        // vNEXT: keep variadic MCP values away from the positional stdin marker.
        internal static string[] AddMcpConfig(string[] args, string path, bool strict)
        {
            List<string> extra = new List<string>();
            if (Array.IndexOf(args, path) < 0) extra.AddRange(new string[] { "--mcp-config", path });
            if (strict && Array.IndexOf(args, "--strict-mcp-config") < 0) extra.Add("--strict-mcp-config");
            // A non-variadic flag terminates --mcp-config even if strict was already present.
            if (extra.Count > 0) extra.Add("--verbose");
            return InsertBeforeStdinMarker(args, extra);
        }

        public override string[] AddLeanArguments(string[] args, string emptyConfigPath)
        {
            File.WriteAllText(emptyConfigPath, "{\"mcpServers\":{}}", new UTF8Encoding(false));
            return AddMcpConfig(args, emptyConfigPath, true);
        }

        internal static string[] AddPartialArguments(string[] args)
        {
            if (Array.IndexOf(args, "--include-partial-messages") >= 0) return args;
            return InsertBeforeStdinMarker(args, new List<string> { "--include-partial-messages" });
        }

        internal static bool UseLean(JobRequest request, ClaudeMcpConfig config)
        {
            return UseLean(request, config, false);
        }

        // runAs: the CLI user cannot read the owner's job dir, nor the owner its profile, so only voice/whatsapp
        // keep their (empty) lean config there, as before.
        internal static bool UseLean(JobRequest request, ClaudeMcpConfig config, bool runAs)
        {
            if (request.voice != null || request.whatsapp != null) return true;
            if (runAs) return false;
            if (request.permissions != null && request.permissions.files == "isolated") return false;
            return !request.fullTools && (config == null || config.mode != "full");
        }

        // Read at launch, including the nearest project scope explicitly selected by keep.
        internal static void WriteLeanConfig(string profile, string workspace, string path, ClaudeMcpConfig config)
        {
            Dictionary<string, object> root = File.Exists(Path.Combine(profile, ".claude.json"))
                ? JsonUtil.DeserializeObject(File.ReadAllText(Path.Combine(profile, ".claude.json"))) as Dictionary<string, object>
                : null;
            Dictionary<string, object> servers = new Dictionary<string, object>();
            object value;
            if (root != null && root.TryGetValue("mcpServers", out value) && value is Dictionary<string, object>)
                foreach (KeyValuePair<string, object> pair in (Dictionary<string, object>)value) servers[pair.Key] = pair.Value;
            if (root != null && config != null && config.keep != null && root.TryGetValue("projects", out value)
                && value is Dictionary<string, object>)
            {
                string current = Path.GetFullPath(workspace).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                Dictionary<string, object> project = null;
                int longest = -1;
                foreach (KeyValuePair<string, object> pair in (Dictionary<string, object>)value)
                {
                    string dir;
                    try { dir = Path.GetFullPath(pair.Key).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar); }
                    catch { continue; }
                    StringComparison comparison = Environment.OSVersion.Platform == PlatformID.Win32NT
                        ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
                    if (dir.Length > longest && (String.Equals(current, dir, comparison) || current.StartsWith(dir + Path.DirectorySeparatorChar, comparison)))
                    { longest = dir.Length; project = pair.Value as Dictionary<string, object>; }
                }
                if (project != null && project.TryGetValue("mcpServers", out value) && value is Dictionary<string, object>)
                    foreach (KeyValuePair<string, object> pair in (Dictionary<string, object>)value)
                        if (Array.IndexOf(config.keep, pair.Key) >= 0) servers[pair.Key] = pair.Value;
            }
            File.WriteAllText(path, JsonUtil.Serialize(new Dictionary<string, object> { { "mcpServers", servers } }), new UTF8Encoding(false));
        }

        public override string[] AddDeviceArguments(string[] args, DeviceLaunch launch)
        {
            List<string> list = new List<string>(args);
            Dictionary<string, object> servers = new Dictionary<string, object>();
            List<string> allow = new List<string>();
            foreach (DeviceServer d in launch.Servers)
            {
                Dictionary<string, object> s = new Dictionary<string, object>();
                s["type"] = "stdio";
                s["command"] = launch.Exe;
                s["args"] = d.ProxyArgs;
                servers["dev_" + d.ShortName] = s;
                allow.Add("mcp__dev_" + d.ShortName);
            }
            Dictionary<string, object> cfg = new Dictionary<string, object>();
            cfg["mcpServers"] = servers;
            File.WriteAllText(launch.McpConfigPath, JsonUtil.Serialize(cfg), new UTF8Encoding(false));
            List<string> extra = new List<string> { "--mcp-config", launch.McpConfigPath };
            // Device tools enforce their own confirmations; Claude must not prompt for them again.
            int ai = list.FindIndex(delegate(string a) { return a == "--allowedTools" || a == "--allowed-tools"; });
            if (ai >= 0 && ai + 1 < list.Count)
            {
                list[ai + 1] = list[ai + 1] + "," + String.Join(",", allow.ToArray());
            }
            else
            {
                extra.Add("--allowedTools");
                extra.Add(String.Join(",", allow.ToArray()));
            }
            if (launch.ApproveShortName != null)
            {
                extra.Add("--permission-prompt-tool");
                extra.Add("mcp__dev_" + launch.ApproveShortName + "__approve");
            }
            extra.Add("--verbose"); // vNEXT: terminate variadic MCP/allowedTools before stdin.
            return InsertBeforeStdinMarker(list.ToArray(), extra);
        }
    }

    internal sealed class CodexAgentRuntime : AgentRuntime
    {
        public override string Protocol
        {
            get { return "codex-jsonl"; }
        }

        // v1.27.0: without -c model_reasoning_effort Codex took the effort of ~/.codex/config.toml (Codex Desktop
        // writes "low" there) while CO showed the agent's defaultEffort; 414 of 617 sessions ran at low.
        protected override bool DefaultEffortFillsEffortArguments
        {
            get { return true; }
        }

        // Codex reads the whole disk in workspace-write; only writable folders need to be listed.
        // TOML literal strings avoid backslash escaping.
        protected override List<string> ContextFolderArguments(List<ResolvedContext> contexts)
        {
            List<string> args = new List<string>();
            List<string> writable = contexts
                .Where(delegate(ResolvedContext rc) { return rc.write; })
                .Select(delegate(ResolvedContext rc) { return "'" + rc.fullPath + "'"; })
                .ToList();
            if (writable.Count > 0)
            {
                args.Add("-c");
                args.Add("sandbox_workspace_write.writable_roots=[" + String.Join(",", writable.ToArray()) + "]");
            }
            return args;
        }

        // Read-only: approval_policy="never" rejects every escalation and every app tool that asks for approval.
        // v1.27.0: the owner's write job runs like Claude's bypassPermissions: no sandbox, no approvals, no automatic
        // reviewer (it saw no chat and refused actions the owner had ordered; the sandbox could not write to G:).
        // "owner" = the job's environment is push.ownerEnv written in config.json (JobRole.IsConfirmedOwner); any other
        // write job (household member, no environment, guessed owner) keeps the sandbox: approvals go to Codex's automatic reviewer (same as
        // --approve-for-me), writes to Google Drive for Desktop (G:) run as reviewed escalations, and connector tools
        // (codex_apps google_drive.upload_file etc.) need an approval too; "never" rejected both.
        protected override List<string> PermissionArguments(PermissionsRequest p, List<string> cloudDenied, bool owner)
        {
            List<string> args = new List<string>();
            // MCP stdio receives a filtered environment. Forward names, never job values:
            // each new/resumed invocation inherits only its own Bridge process context.
            // Keep the member credential guard alongside the identity.
            // v1.25.1: only when aiwb-tools is in the Codex config: a -c key of an undefined server stops Codex
            // with "invalid transport" (installs without the tool library, homehub).
            bool aiwbTools = ConfiguresAiwbTools();
            if (aiwbTools)
            {
                args.Add("-c");
                args.Add("mcp_servers.aiwb-tools.env_vars=[\"AIWB_JOB_ID\",\"AIWB_CHAT_ID\",\"AIWB_JOB_ENV\",\"AIWB_JOB_ROLE\",\"AIWB_GUARD_EVENTS\",\"PYTHONPATH\",\"PYTHON_KEYRING_BACKEND\",\"AIWB_APP_PIPE\",\"AIWB_JOB_NONCE\"]");
            }
            if (p == null) return args; // No chat permissions: Codex keeps its defaults.
            // v1.21.0: Codex has no switch that hides its file reads; an isolated job must not start on it
            if (p.files == "isolated")
                throw new InvalidOperationException("permissions.files=isolated is supported only by Claude.");
            bool readOnly = p.files == "read";
            bool shell = !p.shell.HasValue || p.shell.Value;
            bool web = !p.web.HasValue || p.web.Value;
            bool full = FullAccess(p, owner);
            args.Add("-c");
            args.Add(readOnly || full ? "approval_policy=\"never\"" : "approval_policy=\"on-request\"");
            if (!full)
            {
                args.Add("-c");
                args.Add(readOnly ? "approvals_reviewer=\"user\"" : "approvals_reviewer=\"auto_review\"");
            }
            args.Add("-c");
            args.Add(readOnly ? "sandbox_mode=\"read-only\"" : full ? "sandbox_mode=\"danger-full-access\"" : "sandbox_mode=\"workspace-write\"");
            if (!readOnly && !full && web)
            {
                // 1.5.3: workspace-write blocks outbound connections from the shell (aiwb-chat to the CO database
                // failed with WinError 10061); web allowed = network allowed, as for Claude.
                args.Add("-c");
                args.Add("sandbox_workspace_write.network_access=true");
            }
            if (readOnly && aiwbTools)
            {
                // 1.3.4: tool library (aiwb-tools MCP) may write files; under "never" an approval request = blocked.
                args.Add("-c");
                args.Add("mcp_servers.aiwb-tools.default_tools_approval_mode=\"prompt\"");
            }
            if (!shell)
            {
                args.Add("--disable");
                args.Add("shell_tool");
                args.Add("--disable");
                args.Add("unified_exec");
            }
            if (!web)
            {
                args.Add("-c");
                args.Add("web_search=\"disabled\"");
            }
            return args;
        }

        private static bool FullAccess(PermissionsRequest p, bool owner)
        {
            return p != null && owner && p.files != "read" && p.files != "isolated";
        }

        // --approve-for-me in the mode arguments selects the automatic reviewer and workspace-write: dropped for a
        // full-access job so that only the explicit -c settings decide.
        protected override string[] BaseArguments(string[] configured, JobRequest request)
        {
            if (!FullAccess(request.permissions, JobRole.IsConfirmedOwner(request.environmentId))) return configured;
            return configured.Where(delegate(string a) { return a != "--approve-for-me"; }).ToArray();
        }

        // Tests set this; null = CODEX_HOME\config.toml, else %USERPROFILE%\.codex\config.toml.
        internal static string ConfigFileOverride;

        internal static bool ConfiguresAiwbTools()
        {
            string path = ConfigFileOverride;
            if (path == null)
            {
                string home = Environment.GetEnvironmentVariable("CODEX_HOME");
                if (String.IsNullOrEmpty(home))
                    home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codex");
                path = Path.Combine(home, "config.toml");
            }
            try
            {
                if (!File.Exists(path)) return false;
                return TomlDefinesTable(File.ReadAllText(path), "mcp_servers", "aiwb-tools");
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        // Small TOML scan (no parser in .NET Framework): true when a table header, a dotted key or a key of the
        // current table puts something under first.second. Comments and strings (also multiline) are skipped,
        // keys may be bare, "quoted" or 'literal' with spaces around the dots.
        internal static bool TomlDefinesTable(string text, string first, string second)
        {
            List<string> table = new List<string>();
            int i = 0, n = text.Length;
            while (i < n)
            {
                // start of a statement: skip blanks and empty lines
                while (i < n && (text[i] == ' ' || text[i] == '\t' || text[i] == '\r' || text[i] == '\n')) i++;
                if (i >= n) break;
                List<string> path = null;
                if (text[i] == '#') { SkipLine(text, ref i); continue; }
                if (text[i] == '[')
                {
                    bool array = i + 1 < n && text[i + 1] == '[';
                    int j = i + (array ? 2 : 1);
                    List<string> keys = ParseTomlKey(text, ref j);
                    if (keys != null && j < n && text[j] == ']') { table = keys; path = keys; }
                    i = j;
                    SkipLine(text, ref i);
                }
                else
                {
                    int j = i;
                    List<string> keys = ParseTomlKey(text, ref j);
                    if (keys != null && j < n && text[j] == '=')
                    {
                        path = new List<string>(table);
                        path.AddRange(keys);
                        if (InlineTableDefines(text, j + 1, path, first, second)) return true;
                        i = j + 1;
                        SkipTomlValue(text, ref i);
                    }
                    else
                        SkipTomlValue(text, ref i);
                }
                if (path != null && path.Count >= 2 && path[0] == first && path[1] == second) return true;
            }
            return false;
        }

        // mcp_servers = { aiwb-tools = { ... } }: keys of an inline table (nested ones too) under prefix.
        private static bool InlineTableDefines(string text, int i, List<string> prefix, string first, string second)
        {
            int n = text.Length;
            while (i < n && (text[i] == ' ' || text[i] == '\t')) i++;
            if (i >= n || text[i] != '{') return false;
            i++;
            while (i < n)
            {
                while (i < n && Char.IsWhiteSpace(text[i])) i++;
                if (i >= n || text[i] == '}') return false;
                List<string> keys = ParseTomlKey(text, ref i);
                if (keys == null || i >= n || text[i] != '=') return false;
                List<string> path = new List<string>(prefix);
                path.AddRange(keys);
                if (path.Count >= 2 && path[0] == first && path[1] == second) return true;
                i++;
                while (i < n && (text[i] == ' ' || text[i] == '\t')) i++;
                if (i < n && text[i] == '{')
                {
                    if (InlineTableDefines(text, i, path, first, second)) return true;
                }
                // skip this value up to its ',' or the closing '}'
                int depth = 0;
                while (i < n)
                {
                    char c = text[i];
                    if (c == '"' || c == '\'') { SkipTomlString(text, ref i); continue; }
                    if (c == '{' || c == '[') depth++;
                    else if (c == '}' || c == ']') { if (depth == 0) return false; depth--; }
                    else if (c == ',' && depth == 0) { i++; break; }
                    else if (c == '\n' && depth == 0) return false;
                    i++;
                }
            }
            return false;
        }

        private static void SkipLine(string text, ref int i)
        {
            while (i < text.Length && text[i] != '\n') i++;
        }

        // Dotted key up to '=' or ']' (index left on it); null when it is not a key.
        private static List<string> ParseTomlKey(string text, ref int i)
        {
            List<string> keys = new List<string>();
            int n = text.Length;
            while (true)
            {
                while (i < n && (text[i] == ' ' || text[i] == '\t')) i++;
                if (i >= n) return null;
                StringBuilder key = new StringBuilder();
                char c = text[i];
                if (c == '"' || c == '\'')
                {
                    i++;
                    while (i < n && text[i] != c && text[i] != '\n')
                    {
                        if (c == '"' && text[i] == '\\' && i + 1 < n)
                        {
                            char e = text[i + 1];
                            int hex = e == 'u' ? 4 : e == 'U' ? 8 : 0;
                            int code;
                            if (hex > 0 && i + 2 + hex <= n && Int32.TryParse(text.Substring(i + 2, hex), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code)
                                && code >= 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF))
                            {
                                key.Append(Char.ConvertFromUtf32(code));
                                i += 2 + hex;
                                continue;
                            }
                            if (hex > 0) return null;
                            key.Append(e == 'n' ? '\n' : e == 't' ? '\t' : e == 'r' ? '\r' : e == 'b' ? '\b' : e == 'f' ? '\f' : e);
                            i += 2;
                            continue;
                        }
                        key.Append(text[i]);
                        i++;
                    }
                    if (i >= n || text[i] != c) return null;
                    i++;
                }
                else
                {
                    while (i < n && (Char.IsLetterOrDigit(text[i]) || text[i] == '_' || text[i] == '-')) key.Append(text[i++]);
                    if (key.Length == 0) return null;
                }
                keys.Add(key.ToString());
                while (i < n && (text[i] == ' ' || text[i] == '\t')) i++;
                if (i < n && text[i] == '.') { i++; continue; }
                return (i < n && (text[i] == '=' || text[i] == ']')) ? keys : null;
            }
        }

        // Value to the end of its line: strings (multiline ones may span lines), brackets, comment.
        private static void SkipTomlValue(string text, ref int i)
        {
            int n = text.Length;
            int depth = 0;
            while (i < n)
            {
                char c = text[i];
                if (c == '"' || c == '\'') { SkipTomlString(text, ref i); continue; }
                if (c == '#') { SkipLine(text, ref i); if (depth == 0) return; continue; }
                if (c == '[' || c == '{') depth++;
                else if ((c == ']' || c == '}') && depth > 0) depth--;
                else if (c == '\n' && depth == 0) { i++; return; }
                i++;
            }
        }

        // One string from its opening quote: basic, literal or multiline (may span lines); index left after it.
        private static void SkipTomlString(string text, ref int i)
        {
            int n = text.Length;
            char c = text[i];
            string triple = new string(c, 3);
            if (String.CompareOrdinal(text, i, triple, 0, 3) == 0)
            {
                int end = i + 3;
                while (true)
                {
                    end = text.IndexOf(triple, end, StringComparison.Ordinal);
                    if (end < 0) { i = n; return; }
                    if (c == '"' && IsEscaped(text, end)) { end++; continue; }
                    break;
                }
                i = end + 3;
                while (i < n && text[i] == c) i++;   // """a"""" ends with up to two quotes of content
                return;
            }
            i++;
            while (i < n && text[i] != c && text[i] != '\n')
            {
                if (c == '"' && text[i] == '\\') i++;
                i++;
            }
            if (i < n && text[i] == c) i++;
        }

        private static bool IsEscaped(string text, int at)
        {
            int slashes = 0;
            for (int k = at - 1; k >= 0 && text[k] == '\\'; k--) slashes++;
            return slashes % 2 == 1;
        }

        protected override string[] BuildContinueArguments(string operation, string[] baseArguments, string[] resumeExtra, List<string> selection, string sessionId)
        {
            if (operation == "resume" || operation == "fork")
            {
                // codex exec resume|fork [OPTIONS] <SESSION_ID> -
                List<string> args = new List<string> { "exec", operation, "--json" };
                args.AddRange(resumeExtra);
                args.AddRange(selection);
                args.Add(sessionId);
                args.Add("-");
                return args.ToArray();
            }
            return base.BuildContinueArguments(operation, baseArguments, resumeExtra, selection, sessionId);
        }

        public override string[] AddDeviceArguments(string[] args, DeviceLaunch launch)
        {
            List<string> list = new List<string>(args);
            List<string> extra = new List<string>();
            foreach (DeviceServer d in launch.Servers)
            {
                string key = "mcp_servers.dev_" + d.ShortName;
                extra.Add("-c");
                extra.Add(key + ".command='" + launch.Exe + "'");
                extra.Add("-c");
                extra.Add(key + ".args=[" + String.Join(",", d.ProxyArgs.Select(delegate(string a) { return "'" + a + "'"; }).ToArray()) + "]");
                extra.Add("-c");
                extra.Add(key + ".tool_timeout_sec=" + launch.ToolTimeoutSec.ToString(CultureInfo.InvariantCulture));
            }
            // Options precede "<SESSION_ID> -" for resume/fork and "-" for a new session.
            string op = launch.Operation;
            int at = list.Count;
            if (at > 0 && list[at - 1] == "-") at--;
            if ((op == "resume" || op == "fork") && at > 0) at--;
            list.InsertRange(at, extra);
            return list.ToArray();
        }

        // codex exec reports session totals in turn.completed; the job shows this turn only.
        public override AgentStreamParser CreateParser(AgentProfile agent, JobRequest request)
        {
            UsageRecord baseline = null;
            if (request.conversation != null && request.conversation.operation == "resume" && !String.IsNullOrEmpty(request.conversation.sessionId))
                baseline = CodexSessionTotals(agent.rateLimitSessionsDir, request.conversation.sessionId);
            return new CodexStreamParser(baseline);
        }

        // Codex writes rate_limits into its session logs for every turn, including turns
        // run outside CO (Codex app, CLI). The newest log gives the current state.
        public override AgentLimits ReadOfflineLimits(AgentProfile agent)
        {
            string dir = agent.rateLimitSessionsDir;
            if (String.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return null;
            FileInfo newest = new DirectoryInfo(dir)
                .EnumerateFiles("*.jsonl", SearchOption.AllDirectories)
                .Where(delegate(FileInfo f) { return f.LastWriteTimeUtc > DateTime.UtcNow.AddDays(-8); })
                .OrderByDescending(delegate(FileInfo f) { return f.LastWriteTimeUtc; })
                .FirstOrDefault();
            if (newest == null) return null;
            return ReadCodexLimits(newest.FullName);
        }

        internal static UsageRecord CodexSessionTotals(string sessionsDir, string sessionId)
        {
            try
            {
                if (String.IsNullOrEmpty(sessionsDir) || !Directory.Exists(sessionsDir) ||
                    !Regex.IsMatch(sessionId, @"\A[0-9a-fA-F-]{8,64}\z"))
                    return null;
                string file = Directory.GetFiles(sessionsDir, "*" + sessionId + ".jsonl", SearchOption.AllDirectories)
                    .OrderByDescending(delegate(string f) { return File.GetLastWriteTimeUtc(f); }).FirstOrDefault();
                if (file == null)
                    return null;
                string last = null;
                using (FileStream fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (StreamReader r = new StreamReader(fs, Encoding.UTF8))
                {
                    string line;
                    while ((line = r.ReadLine()) != null)
                        if (line.IndexOf("\"total_token_usage\"", StringComparison.Ordinal) >= 0)
                            last = line;
                }
                if (last == null)
                    return null;
                Dictionary<string, object> o = JsonUtil.DeserializeObject(last) as Dictionary<string, object>;
                Dictionary<string, object> payload = o == null ? null : o["payload"] as Dictionary<string, object>;
                Dictionary<string, object> info = payload == null ? null : payload["info"] as Dictionary<string, object>;
                Dictionary<string, object> t = info == null ? null : info["total_token_usage"] as Dictionary<string, object>;
                if (t == null)
                    return null;
                UsageRecord u = new UsageRecord();
                u.inputTokens = Convert.ToInt64(t.ContainsKey("input_tokens") ? t["input_tokens"] : 0);
                u.cachedInputTokens = Convert.ToInt64(t.ContainsKey("cached_input_tokens") ? t["cached_input_tokens"] : 0);
                u.outputTokens = Convert.ToInt64(t.ContainsKey("output_tokens") ? t["output_tokens"] : 0);
                u.reasoningOutputTokens = Convert.ToInt64(t.ContainsKey("reasoning_output_tokens") ? t["reasoning_output_tokens"] : 0);
                return u;
            }
            catch (Exception)
            {
                return null;
            }
        }

        internal static AgentLimits ReadCodexLimits(string path)
        {
            string tail;
            using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                long start = Math.Max(0, fs.Length - 512 * 1024);
                fs.Seek(start, SeekOrigin.Begin);
                using (StreamReader r = new StreamReader(fs, new UTF8Encoding(false)))
                    tail = r.ReadToEnd();
            }

            string[] lines = tail.Split('\n');
            for (int i = lines.Length - 1; i >= 0; i--)
            {
                string line = lines[i];
                if (line.IndexOf("\"rate_limits\"", StringComparison.Ordinal) < 0)
                    continue;

                Dictionary<string, object> obj;
                try
                {
                    obj = JsonUtil.DeserializeObject(line) as Dictionary<string, object>;
                }
                catch
                {
                    continue;
                }

                if (obj == null)
                    continue;

                object payloadObj;
                Dictionary<string, object> payload = obj.TryGetValue("payload", out payloadObj) ? payloadObj as Dictionary<string, object> : obj;
                object rlObj;
                Dictionary<string, object> rl = payload != null && payload.TryGetValue("rate_limits", out rlObj) ? rlObj as Dictionary<string, object> : null;
                if (rl == null)
                    continue;

                AgentLimits limits = new AgentLimits();
                limits.source = "codex-session-log";
                object ts;
                limits.observedUtc = obj.TryGetValue("timestamp", out ts) && ts != null ? Convert.ToString(ts, CultureInfo.InvariantCulture) : DateTime.UtcNow.ToString("o");
                object plan;
                limits.plan = rl.TryGetValue("plan_type", out plan) && plan != null ? Convert.ToString(plan, CultureInfo.InvariantCulture) : null;
                object reached;
                limits.status = rl.TryGetValue("rate_limit_reached_type", out reached) && reached != null ? "limited" : "allowed";
                limits.windows = new List<LimitWindow>();

                foreach (string key in new string[] { "primary", "secondary" })
                {
                    object wObj;
                    Dictionary<string, object> w = rl.TryGetValue(key, out wObj) ? wObj as Dictionary<string, object> : null;
                    if (w == null)
                        continue;
                    limits.windows.Add(LimitWindow.Create(key, Num(w, "used_percent"), (long)Num(w, "resets_at"), (int)Num(w, "window_minutes")));
                }

                return limits.windows.Count > 0 ? limits : null;
            }

            return null;
        }

        private static double Num(Dictionary<string, object> obj, string key)
        {
            object v;
            double d;
            if (obj.TryGetValue(key, out v) && v != null &&
                Double.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                return d;
            return 0;
        }
    }

    // Antigravity CLI (agy 1.4): one NDJSON user line on stdin, stream-json out, conversation id as the session.
    // No per-run MCP switch: --settings rejects mcpServers and agy mcp add writes the user's global config, so the
    // tool library and CO Desktop devices are not offered to it (AddDeviceArguments stays unsupported).
    internal sealed class AgyAgentRuntime : AgentRuntime
    {
        public override string Protocol
        {
            get { return "agy-stream-json"; }
        }

        protected override bool DefaultModelFillsModelArguments
        {
            get { return true; }
        }

        protected override bool DefaultEffortFillsEffortArguments
        {
            get { return true; }
        }

        // The default effort must be one the selected model accepts (flash has no xhigh): else its highest effort.
        protected override string DefaultEffort(AgentProfile agent, string model)
        {
            CatalogModel m = agent.models == null ? null : agent.models.FirstOrDefault(delegate(CatalogModel x) { return x.id == model; });
            if (m == null || m.efforts == null || m.efforts.Length == 0 || Array.IndexOf(m.efforts, agent.defaultEffort) >= 0) return agent.defaultEffort;
            return m.efforts[m.efforts.Length - 1];
        }

        public override byte[] PromptInput(string prompt)
        {
            Dictionary<string, object> message = new Dictionary<string, object>();
            message["role"] = "user";
            message["content"] = prompt ?? "";
            Dictionary<string, object> line = new Dictionary<string, object>();
            line["event"] = "user";
            line["message"] = message;
            return new UTF8Encoding(false).GetBytes(JsonUtil.Serialize(line) + "\n");
        }

        public override AgentStreamParser CreateParser(AgentProfile agent, JobRequest request)
        {
            return new AgyStreamParser();
        }

        // agy cannot make a folder read-only; every added folder is writable for it.
        protected override List<string> ContextFolderArguments(List<ResolvedContext> contexts)
        {
            List<string> args = new List<string>();
            foreach (ResolvedContext rc in contexts)
            {
                args.Add("--add-dir");
                args.Add(rc.fullPath);
            }
            return args;
        }

        // Non-interactive agy cannot answer a permission prompt, so a job runs with --dangerously-skip-permissions.
        // agy has no read-only mode that works for a job: --mode plan ends in an implementation plan that waits for an
        // approval nobody can give, and --sandbox blocks only the shell (its file tool still writes; probed on agy 1.4.2).
        // So read-only, no shell and isolated are refused; web=false cannot be enforced (CO Web says so).
        protected override List<string> PermissionArguments(PermissionsRequest p, List<string> cloudDenied, bool owner)
        {
            if (p != null && p.files == "isolated")
                throw new InvalidOperationException("permissions.files=isolated is supported only by Claude.");
            if (p != null && p.files == "read")
                throw new InvalidOperationException("Gemini cannot run read-only: agy has no read-only mode. Use Claude or Codex for read-only chats.");
            if (p != null && p.shell.HasValue && !p.shell.Value)
                throw new InvalidOperationException("Gemini cannot run without a shell: agy has no switch for it. Use Claude or Codex.");
            return new List<string> { "--dangerously-skip-permissions" };
        }

        // A household member's job would get an unrestricted shell on the owner's PC without the read-guard hooks and the
        // credential-store deny that Claude jobs of members get.
        protected override List<string> SubagentArguments(AgentProfile agent, string model, bool member)
        {
            if (member)
                throw new InvalidOperationException("Gemini (agy) does not run jobs of household members.");
            return new List<string>();
        }

        protected override string[] BuildContinueArguments(string operation, string[] baseArguments, string[] resumeExtra, List<string> selection, string sessionId)
        {
            if (operation != "resume")
                throw new InvalidOperationException("Antigravity supports only conversation resume, not " + operation + ".");
            List<string> args = new List<string>(InsertBeforeStdinMarker(baseArguments, selection));
            args.AddRange(resumeExtra);
            args.Add("--conversation");
            args.Add(sessionId);
            return args.ToArray();
        }
    }
}
