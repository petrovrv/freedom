// SPDX-License-Identifier: AGPL-3.0-or-later
// Test harness for the AgentRuntime split (Bridge 1.4.0): the frozen 1.3.5 code (Legacy135.cs) and the new
// runtimes must produce the same snapshots for real agent streams and the same command lines. No CLI is started.
// Build and run: tests\run-tests.cmd
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using AiWorkbenchBridge;

namespace AiWorkbenchBridge.Tests
{
    internal static partial class AgentRuntimeTests
    {
        // group name -> { compared, mismatches }
        static readonly Dictionary<string, int[]> Groups = new Dictionary<string, int[]>();
        static readonly List<string> Failures = new List<string>();
        static int ExpectedMatch, ExpectedMismatch, ParserFiles;

        static string Cut(string s, int max)
        {
            if (s == null) return "<null>";
            return s.Length <= max ? s : s.Substring(0, max) + "...";
        }

        static void Check(string group, string caseName, string legacy, string fresh)
        {
            int[] c;
            if (!Groups.TryGetValue(group, out c)) { c = new int[2]; Groups[group] = c; }
            c[0]++;
            if (string.Equals(legacy, fresh, StringComparison.Ordinal)) return;
            c[1]++;
            Failures.Add("[" + group + "] " + caseName + "\n  legacy: " + Cut(legacy, 400) + "\n  new:    " + Cut(fresh, 400));
        }

        static int Usage()
        {
            Console.WriteLine("usage: AgentRuntimeTests [--samples <dir>]... [--config <path>]...");
            return 2;
        }

        static int Main(string[] argv)
        {
            if (argv.Length == 1 && argv[0] == "--fake-claude")
                return FakeClaude(); // vNEXT: WarmTests start this exe as a stream-json Claude
            // v1.25.1: argument checks must not depend on this PC's Codex config; aiwb-tools configured by default
            string codexConfig = Path.Combine(Path.GetTempPath(), "aiwb-codex-tests-" + Guid.NewGuid().ToString("N") + ".toml");
            File.WriteAllText(codexConfig, "[mcp_servers.aiwb-tools]\ncommand = \"python\"\n");
            CodexAgentRuntime.ConfigFileOverride = codexConfig;
            List<string> samples = new List<string>();
            List<string> configs = new List<string>();
            for (int i = 0; i < argv.Length; i++)
            {
                string a = argv[i];
                if ((a == "--samples" || a == "--config") && i + 1 < argv.Length)
                {
                    if (a == "--samples") samples.Add(argv[++i]); else configs.Add(argv[++i]);
                }
                else return Usage();
            }

            // v1.8.0: the legacy comparison runs without read-guard hooks; TestReadGuard checks them on their own.
            Environment.SetEnvironmentVariable("AIWB_READ_GUARD", "off");
            TestBridgePerformance();
            TestWarmSessions();
            TestRegistry();
            TestParsers(samples);
            TestArguments(configs);
            TestAgy(samples, configs);
            TestReadGuard();
            TestJobRole();
            TestAgentDesktop();
            TestSupervisor(configs);
            TestRelay();
            TestFsWriteBody();
            TestPcTools();
            TestUploadNames();
            TestBrowserSettings();
            TestModules();
            TestGateway(); // last: it leaves the neutral gateway set

            foreach (KeyValuePair<string, int[]> g in Groups)
                Console.WriteLine(g.Key + ": compared " + g.Value[0] + ", mismatches " + g.Value[1]);
            Console.WriteLine("parser sample files: " + ParserFiles);
            Console.WriteLine("expected (informational): " + ExpectedMatch + " match, " + ExpectedMismatch + " mismatch");
            foreach (string f in Failures.Take(40)) Console.WriteLine(f);
            if (Failures.Count > 40) Console.WriteLine("... " + (Failures.Count - 40) + " more");

            bool fail = Groups.Values.Any(v => v[1] > 0);
            Console.WriteLine(fail ? "RESULT: FAIL" : "RESULT: PASS");
            return fail ? 1 : 0;
        }

        // v1.10.0: db.php browser_settings -> device call "browser" and AIWB_BROWSER_* (clamped, defaults on junk)
        static void TestBrowserSettings()
        {
            var ser = new System.Web.Script.Serialization.JavaScriptSerializer();
            Func<string, string> wire = json => ser.Serialize(BridgeApplicationContext.BrowserSettings.From(
                json == null ? null : ser.Deserialize<Dictionary<string, object>>(json)).ToWire());
            Check("browser", "missing", "{\"tabs\":0,\"idleMin\":120,\"formIdleMin\":360,\"captchaKeep\":true}", wire(null));
            Check("browser", "sam", "{\"tabs\":1,\"idleMin\":120,\"formIdleMin\":360,\"captchaKeep\":true}", wire("{\"tabs\":1}"));
            Check("browser", "clamp", "{\"tabs\":20,\"idleMin\":5,\"formIdleMin\":2880,\"captchaKeep\":false}",
                wire("{\"tabs\":99,\"idleMin\":1,\"formIdleMin\":99999,\"captchaKeep\":false}"));
            Check("browser", "form not below idle", "{\"tabs\":0,\"idleMin\":600,\"formIdleMin\":600,\"captchaKeep\":true}",
                wire("{\"idleMin\":600,\"formIdleMin\":60}"));
            Check("browser", "junk", "{\"tabs\":0,\"idleMin\":120,\"formIdleMin\":360,\"captchaKeep\":true}",
                wire("{\"tabs\":\"5\",\"idleMin\":null,\"captchaKeep\":\"no\"}"));
        }

        static bool Emit(string json)
        {
            int code;
            return GuardHookClient.Emit(System.Text.Encoding.UTF8.GetBytes(json), out code);
        }

        static void TestReadGuard()
        {
            string script = Path.Combine(Path.GetTempPath(), "aiwb-test-read-guard.py");
            File.WriteAllText(script, "# test stub");
            try
            {
                Check("read-guard", "off: no script", "True", (ReadGuard.ScriptPath == null).ToString());
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", script);
                Check("read-guard", "env path", Path.GetFullPath(script), ReadGuard.ScriptPath ?? "<null>");
                string settings = File.ReadAllText(SubagentHookFiles.Ensure(null, true));
                Check("read-guard", "claude settings post", "True", settings.Contains("PostToolUse").ToString());
                Check("read-guard", "claude settings pre", "True", settings.Contains("hook claude-pre").ToString());
                Check("read-guard", "claude settings failure", "True", settings.Contains("PostToolUseFailure").ToString());
                Check("read-guard", "claude pre covers Read", "True", settings.Contains("WebFetch|Read|Write|Edit|MultiEdit|NotebookEdit|mcp__.*\",\"hooks\":[{\"type\":\"command\",\"command\":\"python").ToString());
                Check("read-guard", "claude settings without context has no SubagentStart", "False", settings.Contains("SubagentStart").ToString());
                string both = File.ReadAllText(SubagentHookFiles.Ensure("policy text", true));
                Check("read-guard", "claude settings with context", "True", (both.Contains("SubagentStart") && both.Contains("PostToolUse")).ToString());
                Check("read-guard", "codex runtime HasReadGuardHooks (no Codex hooks)", "False", AgentRuntime.Get("codex-jsonl").HasReadGuardHooks.ToString());
                Check("read-guard", "raw runtime HasReadGuardHooks", "False", AgentRuntime.Get("raw").HasReadGuardHooks.ToString());
                ReadGuard.RunAsActive = true;
                Check("read-guard", "runAs: off", "True", (ReadGuard.ScriptPath == null).ToString());
                ReadGuard.RunAsActive = false;
                // vNEXT: hook server running = the settings command is the fast client; the key follows the info file
                string plainPath = SubagentHookFiles.Ensure(null, true);
                GuardServer.ClientExeOverride = @"C:\Program Files\B\BridgeAgent.exe";
                GuardServer.InfoPath = @"C:\L\AIWorkbenchBridge\guard\server-1.json";
                GuardServer.PythonPath = @"C:\P y\python.exe";
                try
                {
                    // the hook client exists on Windows only; elsewhere the Python command stays
                    if (GuardServer.Supported)
                    {
                    string fastPath = SubagentHookFiles.Ensure(null, true);
                    string fast = File.ReadAllText(fastPath);
                    Check("read-guard", "fast: other settings file", "True", (fastPath != plainPath).ToString());
                    Check("read-guard", "fast: pre via client", "True", fast.Contains("BridgeAgent.exe\\\" --guard-hook claude-pre --info \\\"C:/L/AIWorkbenchBridge/guard/server-1.json\\\" --script \\\"").ToString());
                    Check("read-guard", "fast: fallback python by full path", "True", fast.Contains("\\\" --python \\\"C:/P y/python.exe\\\"").ToString());
                    Check("read-guard", "fast: post and fail via client", "True", (fast.Contains("--guard-hook claude-post ") && fast.Contains("--guard-hook claude-fail ")).ToString());
                    Check("read-guard", "fast: slashes, no python, no secret", "True", (fast.Contains("C:/Program Files/B/BridgeAgent.exe") && !fast.Contains("\"python \\\"") && !fast.Contains("secret")).ToString());
                    string memberFast = File.ReadAllText(SubagentHookFiles.Ensure(null, true, true));
                    Check("read-guard", "fast: member keeps Grep|Glob", "True", memberFast.Contains("NotebookEdit|Grep|Glob|mcp__.*").ToString());
                    }
                }
                finally
                {
                    GuardServer.InfoPath = null;
                    GuardServer.PythonPath = null;
                    GuardServer.ClientExeOverride = null;
                }
                Check("read-guard", "no server: back to python", "True", File.ReadAllText(SubagentHookFiles.Ensure(null, true)).Contains("python \\\"").ToString());
                Check("read-guard", "client: quote", "\"a\\\\b\\\"c\\u0001\"", GuardHookClient.Quote("a\\b\"c\u0001"));
                Dictionary<string, string> flat = GuardHookClient.ParseFlat("{\"stdout\": \"x\\\"y\\n\\u00e9 \\u0422\", \"stderr\": \"\", \"exitCode\": 2}");
                Check("read-guard", "client: parse answer", "x\"y\n\u00e9 \u0422|2", flat == null ? "<null>" : flat["stdout"] + "|" + flat["exitCode"]);
                Check("read-guard", "client: error answer is not usable", "False", Emit("{\"error\": \"serve: x\", \"protocol\": 1}").ToString());
                Check("read-guard", "client: broken answer is not usable", "False", Emit("{\"stdout\": \"unterminated").ToString());
                Check("read-guard", "client: answer without protocol is not usable", "False", Emit("{\"stdout\": \"\", \"stderr\": \"\", \"exitCode\": 0}").ToString());
                Check("read-guard", "client: answer of another protocol is not usable", "False", Emit("{\"stdout\": \"\", \"stderr\": \"\", \"exitCode\": 0, \"protocol\": 2}").ToString());
                Check("read-guard", "client: good answer", "True", Emit("{\"stdout\": \"\", \"stderr\": \"\", \"exitCode\": 0, \"protocol\": 1, \"version\": \"ab\"}").ToString());
                // no server: no wait for the pipe, the old command is asked for (here without a script: exit 1 at once)
                System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
                Check("read-guard", "client: missing info file falls back", "1", GuardHookClient.Run("claude-pre", Path.Combine(Path.GetTempPath(), "aiwb-no-such-info.json"), null, new byte[0]).ToString());
                Check("read-guard", "client: missing info file does not wait", "True", (sw.ElapsedMilliseconds < 1500).ToString());
                if (GuardServer.Supported)
                {
                    TestGuardServerChecks();
                    TestGuardServerLive();
                }
            }
            finally
            {
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", "off");
                try { File.Delete(script); } catch (IOException) { }
            }
        }

        // vNEXT: the client talks only to the process named in the info file (pid + creation time) and only then sends
        // the secret; the info folder is for this user and SYSTEM only; a code change of read-guard changes the stamp.
        static void TestGuardServerChecks()
        {
            string dir = Path.Combine(Path.GetTempPath(), "aiwb-guard-test-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                GuardServer.PrivateDirectory(dir);
                System.Security.AccessControl.AuthorizationRuleCollection rules = new DirectoryInfo(dir).GetAccessControl()
                    .GetAccessRules(true, true, typeof(System.Security.Principal.SecurityIdentifier));
                System.Security.AccessControl.DirectorySecurity sec = new DirectoryInfo(dir).GetAccessControl();
                List<string> sids = new List<string>();
                foreach (System.Security.AccessControl.FileSystemAccessRule r in rules)
                    sids.Add(r.IdentityReference.Value);
                Check("read-guard", "server: info folder for this user and SYSTEM only", "True",
                    (sec.AreAccessRulesProtected && sids.Count == 2 && sids.Contains("S-1-5-18") &&
                     sids.Contains(System.Security.Principal.WindowsIdentity.GetCurrent().User.Value)).ToString());

                uint me = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
                long created = GuardHookClient.CreationTime(me);
                long parent = GuardHookClient.ParentPid(me);
                // the fake server below is this process: its "Bridge" is this process's parent, as in the info file name
                string info = Path.Combine(dir, "server-" + parent + ".json");
                string py = Path.Combine(dir, "read-guard.py");
                File.WriteAllText(py, "# a");
                File.WriteAllText(Path.Combine(dir, "read_guard.py"), "# b");
                string ver = GuardHookClient.CodeVersion(py);
                string ok = "{\"stdout\":\"\",\"stderr\":\"\",\"exitCode\":3,\"protocol\":1,\"version\":\"" + ver + "\"}";
                string pipe = "aiwb-rg-test-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                GuardServer.WriteInfo(info, pipe, me, created, "s3cr3t-value", py);
                Dictionary<string, string> read = GuardHookClient.ReadInfo(info);
                Check("read-guard", "server: info file round trip", pipe + "|" + me + "|s3cr3t-value|" + Path.GetFullPath(py) + "|" + parent,
                    read == null ? "<null>" : read["pipe"] + "|" + read["pid"] + "|" + read["secret"] + "|" + read["script"] + "|" + read["owner"]);
                Check("read-guard", "server: creation time and parent known", "True", (created != 0 && parent > 0).ToString());

                // a pipe held by a process other than the recorded one (here: right pid, wrong creation time) gets nothing
                GuardServer.WriteInfo(info, pipe, me, created + 1, "s3cr3t-value", py);
                string got;
                Check("read-guard", "client: foreign pipe server -> python fallback", "python|False", WithFakeServer(pipe, ok, info, py, out got));
                Check("read-guard", "client: foreign pipe server never sees the secret", "False", got.Contains("s3cr3t").ToString());
                // the recorded process: the answer is used and the request carries the secret and upper-case names
                GuardServer.WriteInfo(info, pipe, me, created, "s3cr3t-value", py);
                Environment.SetEnvironmentVariable("aiwb_case_probe", "1");
                Check("read-guard", "client: recorded pipe server is used", "served|3", WithFakeServer(pipe, ok, info, py, out got));
                Environment.SetEnvironmentVariable("aiwb_case_probe", null);
                Check("read-guard", "client: request carries the secret", "True", got.Contains("\"secret\":\"s3cr3t-value\"").ToString());
                Check("read-guard", "client: lower-case aiwb_* passed upper case", "True", got.Contains("\"AIWB_CASE_PROBE\":\"1\"").ToString());
                // not trusted: no protocol, rules other than the hook's file, another copy of read-guard, not Bridge's child
                Check("read-guard", "client: answer without protocol -> python", "python|True",
                    WithFakeServer(pipe, "{\"stdout\":\"\",\"stderr\":\"\",\"exitCode\":3}", info, py, out got));
                Check("read-guard", "client: server of older rules (version) -> python", "python|True",
                    WithFakeServer(pipe, ok.Replace(ver, ver + "0"), info, py, out got));
                string other = Path.Combine(dir, "other-read-guard.py");
                File.WriteAllText(other, "# other");
                Check("read-guard", "client: server of another copy (--script) -> python, nothing sent", "python|True",
                    WithFakeServer(pipe, ok, info, other, out got).Split('|')[0] + "|" + (got == ""));
                string mine = Path.Combine(dir, "server-" + me + ".json");
                GuardServer.WriteInfo(mine, pipe, me, created, "s3cr3t-value", py);
                Check("read-guard", "client: server not started by the info file's Bridge -> python", "python|False",
                    WithFakeServer(pipe, ok, mine, py, out got));
                Check("read-guard", "client: ... and it never sees the secret", "False", got.Contains("s3cr3t").ToString());
                // too large for the server: straight to python, no pipe
                Check("read-guard", "client: input over the limit -> python", "python|True",
                    WithFakeServer(pipe, ok, info, py, out got, new byte[GuardHookClient.MaxInputBytes + 1]).Split('|')[0] + "|" + (got == ""));

                string stamp = GuardServer.CodeStamp(py);
                File.AppendAllText(Path.Combine(dir, "read_guard.py"), "# c");
                Check("read-guard", "server: changed rules change the code stamp", "True", (stamp != GuardServer.CodeStamp(py)).ToString());

                // info files of Bridges that are gone are removed at start; the own one stays
                System.Diagnostics.Process gone = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe", "/c exit") { UseShellExecute = false, CreateNoWindow = true });
                gone.WaitForExit();
                string stale = Path.Combine(dir, "server-" + gone.Id + ".json");
                File.WriteAllText(stale, "{}");
                GuardServer.CleanStaleInfo(dir);
                Check("read-guard", "server: stale info files removed, own kept", "False|True", File.Exists(stale) + "|" + File.Exists(mine));

                // python is found by full path on PATH, never in the current folder or by a relative PATH entry
                string cwdDir = Path.Combine(dir, "cwd");
                string binDir = Path.Combine(dir, "bin");
                Directory.CreateDirectory(cwdDir);
                Directory.CreateDirectory(binDir);
                File.WriteAllText(Path.Combine(cwdDir, "python.exe"), "");
                File.WriteAllText(Path.Combine(binDir, "python.exe"), "");
                string oldPath = Environment.GetEnvironmentVariable("PATH");
                string oldCwd = Directory.GetCurrentDirectory();
                try
                {
                    Directory.SetCurrentDirectory(cwdDir);
                    Environment.SetEnvironmentVariable("PATH", ".;cwd;" + Path.GetPathRoot(dir).Substring(0, 2) + "cwd;\"" + binDir + "\"");
                    Check("read-guard", "client: python from PATH by full path, not the current folder", Path.Combine(binDir, "python.exe"),
                        GuardHookClient.FindPython() ?? "<null>");
                    Environment.SetEnvironmentVariable("PATH", ".");
                    Check("read-guard", "client: no python on PATH -> none (no current folder)", "<null>", GuardHookClient.FindPython() ?? "<null>");
                }
                finally
                {
                    Environment.SetEnvironmentVariable("PATH", oldPath);
                    Directory.SetCurrentDirectory(oldCwd);
                }
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch (Exception) { }
            }
        }

        // vNEXT: Bridge's own server with a copy of read-guard (needs python and the library copy of the tool; skipped
        // without them): started -> info file -> hooks served; a changed read_guard.py -> new server on a new pipe; stopped
        // -> info file gone and hooks back to python.
        static void TestGuardServerLive()
        {
            if (!File.Exists(ReadGuard.DefaultScript))
            {
                Console.WriteLine("read-guard live server test skipped: no " + ReadGuard.DefaultScript);
                return;
            }
            string dir = Path.Combine(Path.GetTempPath(), "aiwb-guard-live-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            string oldGuard = Environment.GetEnvironmentVariable("AIWB_READ_GUARD");
            try
            {
                Directory.CreateDirectory(dir);
                string src = Path.GetDirectoryName(ReadGuard.DefaultScript);
                string py = Path.Combine(dir, "read-guard.py");
                File.Copy(ReadGuard.DefaultScript, py);
                File.Copy(Path.Combine(src, "read_guard.py"), Path.Combine(dir, "read_guard.py"));
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", py);
                GuardServer.LocalRootOverride = dir;
                GuardServer.Start("test");
                string info = GuardServer.InfoPath;
                string pipe1 = WaitPipe(null);
                byte[] payload = System.Text.Encoding.UTF8.GetBytes("{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"git status\"}}");
                Check("read-guard", "live: server started, info file written", "True", (pipe1 != null && File.Exists(info)).ToString());
                // without a script the python fallback would exit 1: 0 = answered by the server
                Check("read-guard", "live: hook answered by the server", "0|True", GuardHookClient.Run("claude-pre", info, py, payload) + "|" + GuardHookClient.LastServed);
                File.AppendAllText(Path.Combine(dir, "read_guard.py"), "\n# changed\n");
                GuardServer.Supervise("test");
                string pipe2 = WaitPipe(pipe1);
                Check("read-guard", "live: changed rules -> new server, new pipe", "True", (pipe2 != null && pipe2 != pipe1).ToString());
                Check("read-guard", "live: hook answered by the new server", "0|True", GuardHookClient.Run("claude-pre", info, py, payload) + "|" + GuardHookClient.LastServed);
                GuardServer.Stop();
                Check("read-guard", "live: stopped -> info file gone, python again", "False|1",
                    File.Exists(info) + "|" + GuardHookClient.Run("claude-pre", info, null, payload));
            }
            finally
            {
                GuardServer.Stop();
                GuardServer.LocalRootOverride = null;
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", oldGuard);
                try { Directory.Delete(dir, true); } catch (Exception) { }
            }
        }

        static string WaitPipe(string other)
        {
            for (int i = 0; i < 300; i++)
            {
                string pipe = GuardServer.PipeName;
                if (pipe != null && pipe != other)
                    return pipe;
                System.Threading.Thread.Sleep(100);
            }
            return null;
        }

        // A pipe server in this process answering one request with `answer`; `got` = what it received.
        // "served|<exit code>" when the client used the answer, else "python|<the secret reached the server>".
        static string WithFakeServer(string pipe, string answer, string info, string script, out string got, byte[] input = null)
        {
            string received = "";
            using (System.IO.Pipes.NamedPipeServerStream server = new System.IO.Pipes.NamedPipeServerStream(pipe,
                System.IO.Pipes.PipeDirection.InOut, 1, System.IO.Pipes.PipeTransmissionMode.Message, System.IO.Pipes.PipeOptions.Asynchronous))
            {
                System.Threading.Thread t = new System.Threading.Thread(delegate()
                {
                    try
                    {
                        server.WaitForConnection();
                        MemoryStream ms = new MemoryStream();
                        byte[] buf = new byte[65536];
                        do
                        {
                            int n = server.Read(buf, 0, buf.Length);
                            if (n <= 0)
                                break;
                            ms.Write(buf, 0, n);
                        } while (!server.IsMessageComplete);
                        received = System.Text.Encoding.UTF8.GetString(ms.ToArray());
                        if (ms.Length > 0)
                        {
                            byte[] a = System.Text.Encoding.UTF8.GetBytes(answer);
                            server.Write(a, 0, a.Length);
                            server.Flush();
                            server.WaitForPipeDrain();
                        }
                    }
                    catch (Exception)
                    {
                    }
                });
                t.IsBackground = true;
                t.Start();
                int code = GuardHookClient.Run("claude-pre", info, script, input ?? System.Text.Encoding.UTF8.GetBytes("{}"));
                bool served = GuardHookClient.LastServed;
                t.Join(served ? 3000 : 500);
                got = received;
                return served ? "served|" + code : "python|" + got.Contains("s3cr3t");
            }
        }

        // v1.18.0: own keyring per person - a household member's job gets role member and the refusing keyring backend
        // v1.26.0: agent CLIs on the hidden desktop - the wrap, the exit code and the environment of the started process
        static void TestAgentDesktop()
        {
            const string g = "agent-desktop";
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                return;
            const string self = @"C:\b\BridgeAgent.exe";
            System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo(@"C:\x\claude.exe", "-p \"a b\"");
            psi.UseShellExecute = false;
            Check(g, "visible", "False", AgentDesktop.Wrap(psi, "visible", self, null).ToString());
            Check(g, "wrapped", "True", AgentDesktop.Wrap(psi, null, self, null).ToString());
            Check(g, "file", self + "|--agent-desktop-run", psi.FileName + "|" + psi.Arguments);
            Check(g, "env", @"C:\x\claude.exe|-p ""a b""|AIWB-Agents", psi.EnvironmentVariables["AIWB_DESK_EXE"] + "|" +
                psi.EnvironmentVariables["AIWB_DESK_ARGS"] + "|" + psi.EnvironmentVariables["AIWB_AGENT_DESKTOP"]);
            System.Diagnostics.ProcessStartInfo other = new System.Diagnostics.ProcessStartInfo("claude.exe");
            other.UseShellExecute = false;
            other.UserName = "cli";
            Check(g, "runAs not wrapped", "False", AgentDesktop.Wrap(other, null, self, null).ToString());
            Check(g, "bare name from PATH", Path.Combine(Environment.SystemDirectory, "cmd.exe").ToLowerInvariant(),
                (AgentDesktop.FullPath("cmd.exe") ?? "(null)").ToLowerInvariant());
            Check(g, "bare name without extension", Path.Combine(Environment.SystemDirectory, "cmd.exe").ToLowerInvariant(),
                (AgentDesktop.FullPath("cmd") ?? "(null)").ToLowerInvariant());
            Check(g, "relative path refused", "(null)", AgentDesktop.FullPath(@"sub\x.exe") ?? "(null)");
            Check(g, "missing name", "(null)", AgentDesktop.FullPath("no-such-agent-cli-xyz.exe") ?? "(null)");
            Check(g, "not a run", "False", AgentDesktop.TryRun(new[] { "BridgeAgent.exe", "--config", "x" }).ToString());
            Check(g, "exit code", "7", AgentDesktop.Run("cmd.exe", "/d /c exit 7", "AIWB-Agents-Test").ToString());
            string f = Path.Combine(Path.GetTempPath(), "aiwb-desk-" + Guid.NewGuid().ToString("N") + ".txt");
            try
            {
                Environment.SetEnvironmentVariable("AIWB_DESK_TEST", "seen");
                AgentDesktop.Run("cmd.exe", "/d /c \"echo %AIWB_DESK_TEST%>\"" + f + "\"\"", "AIWB-Agents-Test");
                Check(g, "environment passes", "seen", File.Exists(f) ? File.ReadAllText(f).Trim() : "(no file)");
            }
            finally { Environment.SetEnvironmentVariable("AIWB_DESK_TEST", null); File.Delete(f); }
            string desk = AgentDesktop.OpenDesktop("AIWB-Agents-Test") ?? "(null)";
            Check(g, "desktop name", @"\AIWB-Agents-Test", desk.Substring(Math.Max(0, desk.IndexOf('\\'))));
        }

        static void TestJobRole()
        {
            // v1.20.0: voice turns start without MCP servers; device servers named on the command line stay
            {
                string empty = Path.Combine(Path.GetTempPath(), "aiwb-lean-test.json");
                AgentRuntime cl = AgentRuntime.Get("claude-stream-json");
                string[] lean = cl.AddLeanArguments(new string[] { "-p", "--verbose", "-" }, empty);
                Check("lean", "claude", "-p --verbose --mcp-config " + empty + " --strict-mcp-config --verbose -", String.Join(" ", lean));
                Check("lean", "claude empty config", "{\"mcpServers\":{}}", File.ReadAllText(empty));
                Check("lean", "claude with devices", "-p --mcp-config d.json --mcp-config " + empty + " --strict-mcp-config --verbose -",
                    String.Join(" ", cl.AddLeanArguments(new string[] { "-p", "--mcp-config", "d.json", "-" }, empty)));
                Check("lean", "claude twice", String.Join(" ", lean), String.Join(" ", cl.AddLeanArguments(lean, empty)));
                Check("lean", "codex unchanged", "exec -", String.Join(" ", AgentRuntime.Get("codex-jsonl").AddLeanArguments(new string[] { "exec", "-" }, empty)));
                File.Delete(empty);
            }
            // v1.27.0: write job of the configured owner = no sandbox, no approvals, no --approve-for-me; any other write job keeps
            // the reviewed sandbox; default effort passed
            {
                AgentProfile codex = new AgentProfile { outputProtocol = "codex-jsonl", arguments = new string[] { "exec", "--approve-for-me", "-" },
                    effortArguments = new string[] { "-c", "model_reasoning_effort={value}" }, defaultEffort = "medium" };
                AgentRuntime rt = AgentRuntime.Get("codex-jsonl");
                string savedOwner = Modules.OwnerEnv;
                string savedExplicit = JobRole.ExplicitOwnerEnv;
                string savedConfig = CodexAgentRuntime.ConfigFileOverride;
                try
                {
                    CodexAgentRuntime.ConfigFileOverride = Path.Combine(Path.GetTempPath(), "aiwb-no-codex-config.toml");
                    Modules.OwnerEnv = "anna";
                    JobRole.ExplicitOwnerEnv = "anna";
                    Func<string, string, string> line = delegate(string env, string files) {
                        return String.Join(" ", rt.BuildArguments(codex, null, new JobRequest { environmentId = env, permissions = new PermissionsRequest { files = files } }, null)); };
                    string owner = line("anna", "write");
                    Check("codex-parity", "owner write: never", "True", owner.Contains("approval_policy=\"never\"").ToString());
                    Check("codex-parity", "owner write: full access", "True", owner.Contains("sandbox_mode=\"danger-full-access\"").ToString());
                    Check("codex-parity", "owner write: no reviewer", "False", owner.Contains("approvals_reviewer").ToString());
                    Check("codex-parity", "owner write: no --approve-for-me", "False", owner.Contains("--approve-for-me").ToString());
                    string resumed = String.Join(" ", rt.BuildArguments(codex, null, new JobRequest { environmentId = "anna",
                        permissions = new PermissionsRequest { files = "write" }, conversation = new ConversationRequest { operation = "resume", sessionId = "S1" } }, null));
                    Check("codex-parity", "owner resume: full access", "True", (resumed.Contains("danger-full-access") && !resumed.Contains("--approve-for-me")).ToString());
                    ModeProfile withExtra = new ModeProfile { arguments = new string[] { "exec", "--approve-for-me", "-" }, resumeExtraArguments = new string[] { "--approve-for-me" } };
                    string resumedMode = String.Join(" ", rt.BuildArguments(codex, withExtra, new JobRequest { environmentId = "anna",
                        permissions = new PermissionsRequest { files = "write" }, conversation = new ConversationRequest { operation = "resume", sessionId = "S1" } }, null));
                    Check("codex-parity", "owner resume: extras filtered", "False", resumedMode.Contains("--approve-for-me").ToString());
                    string memberResumed = String.Join(" ", rt.BuildArguments(codex, withExtra, new JobRequest { environmentId = "kid",
                        permissions = new PermissionsRequest { files = "write" }, conversation = new ConversationRequest { operation = "resume", sessionId = "S1" } }, null));
                    Check("codex-parity", "member resume: extras kept", "True", memberResumed.Contains("--approve-for-me").ToString());
                    string noEnv = line(null, "write");
                    Check("codex-parity", "no environment: sandbox", "True", (noEnv.Contains("workspace-write") && noEnv.Contains("--approve-for-me")).ToString());
                    JobRole.ExplicitOwnerEnv = "";
                    Check("codex-parity", "guessed owner: sandbox", "True", line("anna", "write").Contains("workspace-write").ToString());
                    JobRole.ExplicitOwnerEnv = "anna";
                    string member = line("kid", "write");
                    Check("codex-parity", "member write: reviewer", "True", member.Contains("approvals_reviewer=\"auto_review\"").ToString());
                    Check("codex-parity", "member write: sandbox", "True", member.Contains("sandbox_mode=\"workspace-write\"").ToString());
                    Check("codex-parity", "owner read: read-only", "True", line("anna", "read").Contains("sandbox_mode=\"read-only\"").ToString());
                    Check("codex-parity", "default effort", "True", owner.Contains("-c model_reasoning_effort=medium").ToString());
                    string chosen = String.Join(" ", rt.BuildArguments(codex, null, new JobRequest { effort = "high" }, null));
                    Check("codex-parity", "chosen effort wins", "True", (chosen.Contains("model_reasoning_effort=high") && !chosen.Contains("=medium")).ToString());
                }
                finally
                {
                    Modules.OwnerEnv = savedOwner;
                    JobRole.ExplicitOwnerEnv = savedExplicit;
                    CodexAgentRuntime.ConfigFileOverride = savedConfig;
                }
            }
            // v1.27.0: module rules and context folders go before the last "Current request:", attachments after it
            {
                System.Reflection.MethodInfo build = typeof(BridgeApplicationContext).GetMethod("BuildAgentPrompt",
                    System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
                Func<JobRequest, string> prompt = delegate(JobRequest r) { return ((string)build.Invoke(null, new object[] { r })).Replace("\r", ""); };
                string preamble = "[Ctx]\n\nCurrent request:\ndo it";
                string withRules = prompt(new JobRequest { instruction = preamble, moduleContext = "RULE", requestChars = 5 });
                Check("prompt-order", "rules before request", "[Ctx]\n\nRules of the workbench modules enabled for you:\nRULE\n\nCurrent request:\ndo it\n", withRules);
                string quoted = "see:\nCurrent request:\nx";
                string q = prompt(new JobRequest { instruction = "note\n\n" + preamble.Replace("do it", quoted), moduleContext = "R", requestChars = quoted.Length });
                Check("prompt-order", "quoted marker in the request", "note\n\n[Ctx]\n\nRules of the workbench modules enabled for you:\nR\n\nCurrent request:\n" + quoted + "\n", q);
                Check("prompt-order", "no requestChars = rules at the end", "True", prompt(new JobRequest { instruction = preamble, moduleContext = "R" }).EndsWith("do it\n\nRules of the workbench modules enabled for you:\nR\n").ToString());
                Check("prompt-order", "requestChars not at a marker = rules at the end", "True", prompt(new JobRequest { instruction = preamble, moduleContext = "R", requestChars = 3 }).EndsWith("\nR\n").ToString());
                Check("prompt-order", "no marker = rules at the end", "plain\n\nRules of the workbench modules enabled for you:\nR\n",
                    prompt(new JobRequest { instruction = "plain", moduleContext = "R" }));
                Check("prompt-order", "no rules = unchanged", preamble, prompt(new JobRequest { instruction = preamble }));
            }
            // v1.25.1: the aiwb-tools keys only when that server is in the Codex config ("invalid transport" otherwise)
            {
                string cfg = Path.Combine(Path.GetTempPath(), "aiwb-codex-config-" + Guid.NewGuid().ToString("N") + ".toml");
                AgentProfile codex = new AgentProfile { outputProtocol = "codex-jsonl", arguments = new string[] { "exec", "--json", "-" } };
                AgentRuntime rt = AgentRuntime.Get("codex-jsonl");
                Func<PermissionsRequest, string> line = delegate(PermissionsRequest p) {
                    return String.Join(" ", rt.BuildArguments(codex, null, new JobRequest { permissions = p }, null)); };
                string savedConfig = CodexAgentRuntime.ConfigFileOverride;
                try
                {
                    File.WriteAllText(cfg, "model = \"x\"\n[mcp_servers.aiwb-tools]\ncommand = \"python\"\n");
                    CodexAgentRuntime.ConfigFileOverride = cfg;
                    Check("codex-mcp-env", "env_vars present", "True", line(null).Contains("mcp_servers.aiwb-tools.env_vars=").ToString());
                    Check("codex-mcp-env", "read-only approval kept", "True", line(new PermissionsRequest { files = "read" }).Contains("mcp_servers.aiwb-tools.default_tools_approval_mode").ToString());
                    File.WriteAllText(cfg, "[mcp_servers.other]\ncommand = \"x\"\n# [mcp_servers.aiwb-tools]\n");
                    Check("codex-mcp-env", "no server = no key", "exec --json -", line(null));
                    Check("codex-mcp-env", "no server read-only", "False", line(new PermissionsRequest { files = "read" }).Contains("aiwb-tools").ToString());
                    CodexAgentRuntime.ConfigFileOverride = cfg + ".missing";
                    Check("codex-mcp-env", "missing config", "exec --json -", line(null));
                    // TOML forms: spaces and quotes in headers, dotted and inline keys, strings and comments that only look like one
                    Func<string, string> toml = delegate(string t) { return CodexAgentRuntime.TomlDefinesTable(t, "mcp_servers", "aiwb-tools").ToString(); };
                    Check("codex-mcp-env", "toml plain", "True", toml("[mcp_servers.aiwb-tools]\ncommand = 'x'\n"));
                    Check("codex-mcp-env", "toml spaced quoted", "True", toml("[ mcp_servers . \"aiwb-tools\" ] # c\n"));
                    Check("codex-mcp-env", "toml all quoted", "True", toml("[\"mcp_servers\".'aiwb-tools']\n"));
                    Check("codex-mcp-env", "toml subtable", "True", toml("[mcp_servers.aiwb-tools.env]\nA = '1'\n"));
                    Check("codex-mcp-env", "toml dotted root key", "True", toml("mcp_servers.aiwb-tools.command = 'x'\n"));
                    Check("codex-mcp-env", "toml key of [mcp_servers]", "True", toml("[mcp_servers]\naiwb-tools = { command = 'x' }\n"));
                    Check("codex-mcp-env", "toml CRLF", "True", toml("a = 1\r\n[mcp_servers.aiwb-tools]\r\ncommand = 'x'\r\n"));
                    Check("codex-mcp-env", "toml comment", "False", toml("# [mcp_servers.aiwb-tools]\n"));
                    Check("codex-mcp-env", "toml other server", "False", toml("[mcp_servers.aiwb-tools2]\n[mcp_servers.other]\naiwb = 1\n"));
                    Check("codex-mcp-env", "toml multiline basic", "False", toml("note = \"\"\"\n[mcp_servers.aiwb-tools]\n\"\"\"\n"));
                    Check("codex-mcp-env", "toml multiline literal", "False", toml("note = '''\n[mcp_servers.aiwb-tools]\n'''\n[x]\n"));
                    Check("codex-mcp-env", "toml escaped quote in multiline", "False", toml("n = \"\"\"a\\\"\"\"\n[mcp_servers.aiwb-tools]\n\"\"\"\n"));
                    Check("codex-mcp-env", "toml multiline array", "False", toml("a = [\n  \"[mcp_servers.aiwb-tools]\", # x\n  [1],\n]\n"));
                    Check("codex-mcp-env", "toml after multiline", "True", toml("n = '''\nx\n'''\n[mcp_servers.aiwb-tools]\n"));
                    Check("codex-mcp-env", "toml other table key", "False", toml("[profiles.x]\nmcp_servers.aiwb-tools = 1\n"));
                    Check("codex-mcp-env", "toml root inline table", "True", toml("mcp_servers = { other = { command = 'x', args = ['a', '}'] }, aiwb-tools = { command = 'python' } }\n"));
                    Check("codex-mcp-env", "toml inline triple-quoted", "True", toml("mcp_servers = { other = { command = '''it's-python''', a = \"\"\"x\"y\"\"\" }, aiwb-tools = { command = 'python' } }\n"));
                    Check("codex-mcp-env", "toml inline without it", "False", toml("mcp_servers = { other = { command = \"aiwb-tools\" } }\n"));
                    Check("codex-mcp-env", "toml unicode escape in key", "True", toml("[mcp_servers.\"aiwb\\u002Dtools\"]\n"));
                    Check("codex-mcp-env", "toml bad escape", "False", toml("[mcp_servers.\"aiwb\\u00ZZtools\"]\n"));
                    // CODEX_HOME decides where the config is read
                    CodexAgentRuntime.ConfigFileOverride = null;
                    string oldHome = Environment.GetEnvironmentVariable("CODEX_HOME");
                    string home = Path.Combine(Path.GetTempPath(), "aiwb-codex-home-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(home);
                    try
                    {
                        Environment.SetEnvironmentVariable("CODEX_HOME", home);
                        Check("codex-mcp-env", "CODEX_HOME without config", "False", CodexAgentRuntime.ConfiguresAiwbTools().ToString());
                        File.WriteAllText(Path.Combine(home, "config.toml"), "[mcp_servers.\"aiwb-tools\"]\n");
                        Check("codex-mcp-env", "CODEX_HOME config", "True", CodexAgentRuntime.ConfiguresAiwbTools().ToString());
                    }
                    finally
                    {
                        Environment.SetEnvironmentVariable("CODEX_HOME", oldHome);
                        Directory.Delete(home, true);
                    }
                }
                finally
                {
                    CodexAgentRuntime.ConfigFileOverride = savedConfig;
                    File.Delete(cfg);
                }
            }
            // v1.21.0: isolated = no file tools (WhatsApp jobs); "none" keeps meaning "no restriction"
            Check("files", "isolated", "isolated", BridgeApplicationContext.NormalizeFilesPermission(" Isolated "));
            Check("files", "none unchanged", "null", BridgeApplicationContext.NormalizeFilesPermission("none") ?? "null");
            Check("files", "read", "read", BridgeApplicationContext.NormalizeFilesPermission("ro"));
            Check("job-role", "owner's env", "owner", JobRole.Of("anna", "anna"));
            Check("job-role", "member's env", "member", JobRole.Of("kid", "anna"));
            Check("job-role", "no env = owner's own job", "owner", JobRole.Of("", "anna"));
            Check("job-role", "owner unknown = owner", "owner", JobRole.Of("kid", ""));
            string saved = Environment.GetEnvironmentVariable("AIWB_SECRET_DIR");
            try
            {
                Environment.SetEnvironmentVariable("AIWB_SECRET_DIR", @"C:\lib\secret-prompt");
                var owner = new System.Diagnostics.ProcessStartInfo("x");
                owner.EnvironmentVariables.Remove("PYTHON_KEYRING_BACKEND");
                owner.EnvironmentVariables["PYTHONPATH"] = @"C:\old";
                JobRole.Apply(owner, "anna", "anna");
                Check("job-role", "owner: AIWB_JOB_ROLE", "owner", owner.EnvironmentVariables["AIWB_JOB_ROLE"]);
                Check("job-role", "owner: AIWB_JOB_ENV", "anna", owner.EnvironmentVariables["AIWB_JOB_ENV"]);
                Check("job-role", "owner: keyring as before", "False", owner.EnvironmentVariables.ContainsKey("PYTHON_KEYRING_BACKEND").ToString());
                Check("job-role", "owner: PYTHONPATH untouched", @"C:\old", owner.EnvironmentVariables["PYTHONPATH"]);
                var member = new System.Diagnostics.ProcessStartInfo("x");
                member.EnvironmentVariables["PYTHONPATH"] = @"C:\old";
                JobRole.Apply(member, "kid", "anna");
                Check("job-role", "member: AIWB_JOB_ROLE", "member", member.EnvironmentVariables["AIWB_JOB_ROLE"]);
                Check("job-role", "member: AIWB_JOB_ENV", "kid", member.EnvironmentVariables["AIWB_JOB_ENV"]);
                Check("job-role", "member: refusing keyring backend", JobRole.RefusingBackend, member.EnvironmentVariables["PYTHON_KEYRING_BACKEND"]);
                Check("job-role", "member: aiwb_secret and member_site first on PYTHONPATH",
                    @"C:\lib\secret-prompt" + Path.PathSeparator + Path.Combine(@"C:\lib\secret-prompt", "member_site") + Path.PathSeparator + @"C:\old",
                    member.EnvironmentVariables["PYTHONPATH"]);
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", Path.Combine(Path.GetTempPath(), "aiwb-test-read-guard-role.py"));
                File.WriteAllText(Path.Combine(Path.GetTempPath(), "aiwb-test-read-guard-role.py"), "# test stub");
                string ownerSettings = File.ReadAllText(SubagentHookFiles.Ensure(null, true, false));
                string memberSettings = File.ReadAllText(SubagentHookFiles.Ensure(null, true, true));
                Check("job-role", "owner: PreToolUse as in 1.17 (no Grep/Glob)", "False", ownerSettings.Contains("Grep|Glob").ToString());
                Check("job-role", "member: PreToolUse covers Grep/Glob", "True", memberSettings.Contains("NotebookEdit|Grep|Glob|mcp__.*").ToString());
            }
            finally
            {
                Environment.SetEnvironmentVariable("AIWB_SECRET_DIR", saved);
                Environment.SetEnvironmentVariable("AIWB_READ_GUARD", "off");
                try { File.Delete(Path.Combine(Path.GetTempPath(), "aiwb-test-read-guard-role.py")); } catch (IOException) { }
            }
        }

        static void TestRegistry()
        {
            string[] known;
            try { known = AgentRuntime.KnownProtocols() ?? new string[0]; }
            catch (Exception ex) { known = new string[0]; Check("registry", "KnownProtocols()", "ok", "throws " + ex.GetType().Name); }

            foreach (string p in new[] { "raw", "claude-stream-json", "codex-jsonl", "agy-stream-json" })
                Check("registry", "KnownProtocols contains " + p, "True", known.Contains(p).ToString());

            string proto;
            try
            {
                var rt = AgentRuntime.Get(null);
                proto = rt == null ? "<null runtime>" : rt.Protocol;
            }
            catch (Exception ex) { proto = "throws " + ex.GetType().Name; }
            Check("registry", "Get(null).Protocol", "raw", proto);

            string isKnown;
            try { isKnown = AgentRuntime.IsKnown("nope").ToString(); }
            catch (Exception ex) { isKnown = "throws " + ex.GetType().Name; }
            Check("registry", "IsKnown(\"nope\")", "False", isKnown);

            string thrown;
            try { AgentRuntime.Get("nope"); thrown = "no throw"; }
            catch (InvalidOperationException) { thrown = "throws"; }
            catch (Exception ex) { thrown = "throws " + ex.GetType().Name; }
            Check("registry", "Get(\"nope\") throws InvalidOperationException", "throws", thrown);
        }
    }
}
