// SPDX-License-Identifier: AGPL-3.0-or-later
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

namespace AiWorkbenchBridge.Tests
{
    internal static partial class AgentRuntimeTests
    {
        // A stream-json Claude: one init + assistant + result per user line; the result names the job of AIWB_ENV_FILE.
        // "BACKGROUND" starts a task that never ends; "IDLE-TALK" speaks once more after its result.
        static int FakeClaude()
        {
            double cost = 0;
            int turn = 0;
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                Dictionary<string, object> obj = JsonUtil.DeserializeObject(line) as Dictionary<string, object>;
                if (obj == null) continue;
                Dictionary<string, object> message = obj["message"] as Dictionary<string, object>;
                string text = message == null ? "" : Convert.ToString(message["content"]);
                turn++;
                cost += 0.5;
                string fileJob = "";
                string envFile = Environment.GetEnvironmentVariable("AIWB_ENV_FILE");
                if (!String.IsNullOrEmpty(envFile) && File.Exists(envFile))
                {
                    Dictionary<string, object> env = JsonUtil.DeserializeObject(File.ReadAllText(envFile)) as Dictionary<string, object>;
                    if (env != null && env.ContainsKey("AIWB_JOB_ID")) fileJob = Convert.ToString(env["AIWB_JOB_ID"]);
                }
                Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "init" }, { "session_id", "fake-session" }, { "model", "fake-model" } });
                if (text.Contains("BACKGROUND"))
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_started" }, { "task_id", "t" + turn }, { "is_backgrounded", true } });
                if (text.Contains("OLDCLI"))   // a CLI without the field: counts as background
                {
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_started" }, { "task_id", "o" + turn } });
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_notification" }, { "task_id", "o" + turn }, { "status", "completed" } });
                }
                if (text.Contains("MOVED"))    // a foreground Bash call sent to the background, ended inside the turn
                {
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_started" }, { "task_id", "m" + turn }, { "is_backgrounded", false } });
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_updated" }, { "task_id", "m" + turn },
                        { "patch", new Dictionary<string, object> { { "is_backgrounded", true } } } });
                    Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_notification" }, { "task_id", "m" + turn }, { "status", "completed" } });
                }
                Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_started" }, { "task_id", "fg" + turn }, { "is_backgrounded", false } });
                Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_updated" }, { "task_id", "fg" + turn },
                    { "patch", new Dictionary<string, object> { { "status", "completed" } } } });
                Emit(new Dictionary<string, object> { { "type", "system" }, { "subtype", "task_notification" }, { "task_id", "fg" + turn }, { "status", "completed" } });
                string answer = "echo:" + text + "|env=" + fileJob + "|inherited=" + Environment.GetEnvironmentVariable("AIWB_JOB_ID") + "|turn=" + turn;
                Emit(new Dictionary<string, object> { { "type", "assistant" }, { "message", new Dictionary<string, object> {
                    { "id", "m" + turn }, { "content", new object[] { new Dictionary<string, object> { { "type", "text" }, { "text", answer } } } } } } });
                Emit(new Dictionary<string, object> { { "type", "result" }, { "subtype", "success" }, { "is_error", false },
                    { "session_id", "fake-session" }, { "result", answer }, { "total_cost_usd", cost }, { "num_turns", 1 },
                    { "usage", new Dictionary<string, object> { { "input_tokens", 10 }, { "output_tokens", 5 } } } });
                if (text.Contains("IDLE-TALK"))
                {
                    Thread.Sleep(300);
                    Emit(new Dictionary<string, object> { { "type", "assistant" }, { "message", new Dictionary<string, object> { { "id", "late" }, { "content", new object[0] } } } });
                }
            }
            return 0;
        }

        static void Emit(Dictionary<string, object> obj)
        {
            Console.Out.WriteLine(JsonUtil.Serialize(obj));
            Console.Out.Flush();
        }

        sealed class TestSink
        {
            public readonly List<string> Lines = new List<string>();
            public readonly ClaudeStreamParser Parser = new ClaudeStreamParser();
            public WarmJobSink Sink(string jobId)
            {
                WarmJobSink s = new WarmJobSink();
                s.JobId = jobId;
                s.Stdout = delegate(string line) { lock (Lines) Lines.Add(line); Parser.Observe(line); };
                s.Stderr = delegate(string line) { };
                return s;
            }
            public bool WaitResult(int ms)
            {
                Stopwatch w = Stopwatch.StartNew();
                while (w.ElapsedMilliseconds < ms) { if (Parser.FinalSeen) return true; Thread.Sleep(20); }
                return Parser.FinalSeen;
            }
        }

        static void TestWarmSessions()
        {
            const string g = "warm";
            // config defaults
            Check(g, "idle default", "10", WarmConfig.Idle(null).ToString());
            Check(g, "max default", "3", WarmConfig.Max(new WarmConfig()).ToString());
            Check(g, "prewarm default", "5", WarmConfig.Prewarm(null).ToString());
            Check(g, "idle 0 = off", "off", WarmRules.Refusal(new JobRequest { chatId = "C" }, "owner", false, true, 0));

            // who may run warm
            Func<JobRequest, string> refusal = r => WarmRules.Refusal(r, "owner", false, true, 10) ?? "ok";
            Check(g, "owner chat", "ok", refusal(new JobRequest { chatId = "C", instruction = "[AI Workbench environment]\nhello" }));
            Check(g, "resume", "ok", refusal(new JobRequest { chatId = "C", conversation = new ConversationRequest { operation = "resume", sessionId = "s" } }));
            Check(g, "member", "member", WarmRules.Refusal(new JobRequest { chatId = "C" }, "member", false, true, 10));
            Check(g, "runAs", "runAs", WarmRules.Refusal(new JobRequest { chatId = "C" }, "owner", true, true, 10));
            Check(g, "no stream input", "no stream input", WarmRules.Refusal(new JobRequest { chatId = "C" }, "owner", false, false, 10));
            Check(g, "no chat", "no chat", refusal(new JobRequest()));
            Check(g, "devices run warm", "ok", refusal(new JobRequest { chatId = "C", devices = new List<string> { "d" } }));
            Check(g, "isolated", "isolated", refusal(new JobRequest { chatId = "C", permissions = new PermissionsRequest { files = "isolated" } }));
            Check(g, "voice", "channel", refusal(new JobRequest { chatId = "C", voice = new VoiceRequest() }));
            Check(g, "whatsapp", "channel", refusal(new JobRequest { chatId = "C", whatsapp = new WhatsappRequest() }));
            Check(g, "fork", "fork", refusal(new JobRequest { chatId = "C", conversation = new ConversationRequest { operation = "fork", sessionId = "s" } }));
            Check(g, "subtask", "subtask", refusal(new JobRequest { chatId = "C", instruction = "[Subtask of chat \"x\" (C0) on resource y: work]\n\nq" }));
            Check(g, "schedule", "schedule", refusal(new JobRequest { chatId = "C", instruction = "[AI Workbench environment]\nYou work inside AI Workbench (CO). This is an unattended scheduled run: nobody" }));

            // fingerprint: prompt, --resume, the lean file's place and per-job variables do not count
            string dir = Path.Combine(Path.GetTempPath(), "bridge-warm-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try
            {
                string lean1 = Path.Combine(dir, "job1-lean.json");
                string lean2 = Path.Combine(dir, "job2-lean.json");
                File.WriteAllText(lean1, "{\"mcpServers\":{}}");
                File.WriteAllText(lean2, "{\"mcpServers\":{}}");
                Dictionary<string, string> env1 = new Dictionary<string, string> { { "AIWB_JOB_ID", "J1" }, { "AIWB_CHAT_ID", "C" }, { "AIWB_BROWSER_TABS", "0" }, { "PATH", "a" } };
                Dictionary<string, string> env2 = new Dictionary<string, string> { { "AIWB_JOB_ID", "J2" }, { "AIWB_CHAT_ID", "C" }, { "AIWB_BROWSER_TABS", "0" }, { "PATH", "b" } };
                string[] argsNew = { "-p", "--model", "opus", "--input-format", "stream-json", "--mcp-config", lean1, "--strict-mcp-config" };
                string[] argsResume = { "-p", "--model", "opus", "--resume", "S1", "--input-format", "stream-json", "--mcp-config", lean2, "--strict-mcp-config" };
                string k1 = WarmRules.Key("claude", argsNew, lean1, "W", env1, null, null);
                Check(g, "key new = resume", k1, WarmRules.Key("claude", argsResume, lean2, "W", env2, null, null));
                Check(g, "key model", "False", (k1 == WarmRules.Key("claude", new[] { "-p", "--model", "sonnet", "--input-format", "stream-json", "--mcp-config", lean1, "--strict-mcp-config" }, lean1, "W", env1, null, null)).ToString());
                Check(g, "key workspace", "False", (k1 == WarmRules.Key("claude", argsNew, lean1, "W2", env1, null, null)).ToString());
                env2["AIWB_BROWSER_TABS"] = "2";
                Check(g, "key AIWB setting", "False", (k1 == WarmRules.Key("claude", argsResume, lean2, "W", env2, null, null)).ToString());
                File.WriteAllText(lean2, "{\"mcpServers\":{\"x\":{}}}");
                env2["AIWB_BROWSER_TABS"] = "0";
                Check(g, "key lean content", "False", (k1 == WarmRules.Key("claude", argsResume, lean2, "W", env2, null, null)).ToString());
                Check(g, "key agent env", "False", (k1 == WarmRules.Key("claude", argsNew, lean1, "W", env1, new[] { "PATH" }, null)).ToString());

                // 1.30.0: device config of each job (its own path and job id) gives one key; other devices or denied tools do not
                Func<string, string, string> devCfg = delegate(string job, string dev)
                {
                    string p = Path.Combine(dir, job + "-devices.json");
                    File.WriteAllText(p, "{\"mcpServers\":{\"dev_" + dev + "\":{\"type\":\"stdio\",\"command\":\"B.exe\",\"args\":[\"--mcp-device\",\"" + dev +
                        "\",\"--job\"," + JsonUtil.Serialize(job) + ",\"--pipe\",\"P\"]}}}");
                    return p;
                };
                string d1 = devCfg("JOB-1", "shuttle"), d2 = devCfg("JOB-2", "shuttle"), d3 = devCfg("PREWARM-abc", "shuttle"), d4 = devCfg("JOB-4", "other");
                Func<string, string, string, string> devKey = delegate(string path, string job, string facts)
                {
                    return WarmRules.Key("claude", new[] { "-p", "--mcp-config", path, "--verbose" }, null, "W", env1, null, null, path, job, facts);
                };
                string dk1 = devKey(d1, "JOB-1", "deny=");
                Check(g, "key devices other job", dk1, devKey(d2, "JOB-2", "deny="));
                Check(g, "key devices prewarm", dk1, devKey(d3, "PREWARM-abc", "deny="));
                Check(g, "key devices other device", "False", (dk1 == devKey(d4, "JOB-4", "deny=")).ToString());
                Check(g, "key devices denied tools", "False", (dk1 == devKey(d2, "JOB-2", "deny=fs_write")).ToString());
                Check(g, "device facts sorted", "deny=a,b", BridgeApplicationContext.WarmDeviceFacts(new JobRequest { devices = new List<string> { "d" }, deviceToolsDeny = new List<string> { "b", "a", "b", "" } }));
                Check(g, "device facts no devices", "null", BridgeApplicationContext.WarmDeviceFacts(new JobRequest()) ?? "null");

                // the device proxy reads the current job from the env file; anything odd = its --job
                string envFile = Path.Combine(dir, "env.json");
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"JOB-20261227-X\"}");
                Check(g, "proxy job from env file", "JOB-20261227-X", ProxySession.JobIdFromEnvFile(envFile) ?? "null");
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"\"}");
                Check(g, "proxy empty job", "null", ProxySession.JobIdFromEnvFile(envFile) ?? "null");
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"a b\"}");
                Check(g, "proxy bad job", "null", ProxySession.JobIdFromEnvFile(envFile) ?? "null");
                File.WriteAllText(envFile, "not json");
                Check(g, "proxy broken file", "null", ProxySession.JobIdFromEnvFile(envFile) ?? "null");
                Check(g, "proxy no file", "null", ProxySession.JobIdFromEnvFile(Path.Combine(dir, "none.json")) ?? "null");
                Check(g, "proxy no variable", "null", ProxySession.JobIdFromEnvFile(null) ?? "null");
                // with an env file the proxy never falls back to its --job (the session's first job)
                Check(g, "resolve cold = --job", "JOB-A", ProxySession.ResolveJobId(null, "JOB-A"));
                Check(g, "resolve broken file = no job", ProxySession.NoJob, ProxySession.ResolveJobId(envFile, "JOB-A"));
                Check(g, "resolve missing file = no job", ProxySession.NoJob, ProxySession.ResolveJobId(Path.Combine(dir, "none.json"), "JOB-A"));
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"\"}");
                Check(g, "resolve empty job = no job", ProxySession.NoJob, ProxySession.ResolveJobId(envFile, "JOB-A"));
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"JOB-B\"}");
                Check(g, "resolve file job", "JOB-B", ProxySession.ResolveJobId(envFile, "JOB-A"));
                File.WriteAllText(envFile, "{\"AIWB_JOB_ID\":\"\",\"AIWB_DEVICE_JOB\":\"PREWARM-1\"}");
                Check(g, "resolve prewarm placeholder", "PREWARM-1", ProxySession.ResolveJobId(envFile, "JOB-A"));

                // the session's copy of the device config names the env file for every proxy, once
                WarmSession bind = new WarmSession("C", Path.Combine(dir, "bind"));
                string bound = Path.Combine(bind.Dir, "mcp-devices.json");
                File.Copy(d1, bound);
                bind.BindDeviceConfig(bound);
                bind.BindDeviceConfig(bound);
                string boundText = File.ReadAllText(bound);
                Check(g, "bind adds env file", "True", boundText.Contains(JsonUtil.Serialize("--env-file") + "," + JsonUtil.Serialize(bind.EnvJsonPath)).ToString());
                Check(g, "bind once", "1", (boundText.Split(new[] { "--env-file" }, StringSplitOptions.None).Length - 1).ToString());
                Check(g, "bind keeps job", "True", boundText.Contains("JOB-1").ToString());
                bind.Dispose();

                // Cleanup runs the end action once (the prewarm placeholder device job)
                int endedCount = 0;
                WarmSession ends = new WarmSession("C", Path.Combine(dir, "ends"));
                ends.Ended = delegate { endedCount++; };
                ends.Dispose();
                ends.Cleanup();
                Check(g, "ended once", "1", endedCount.ToString());

                // env files of the current job
                WarmSession files = new WarmSession("C", Path.Combine(dir, "files"));
                files.WriteEnv(new Dictionary<string, string> { { "AIWB_JOB_ID", "JOB-2" }, { "AIWB_NOTE", "it's" }, { "bad name", "x" } });
                string sh = File.ReadAllText(files.EnvShPath);
                Check(g, "sh export", "True", sh.Contains("export AIWB_JOB_ID='JOB-2'\n").ToString());
                Check(g, "sh quote", "True", sh.Contains("export AIWB_NOTE='it'\\''s'\n").ToString());
                Check(g, "sh no bad name", "False", sh.Contains("bad name").ToString());
                Dictionary<string, object> json = (Dictionary<string, object>)JsonUtil.DeserializeObject(File.ReadAllText(files.EnvJsonPath));
                Check(g, "json job", "JOB-2", (string)json["AIWB_JOB_ID"]);
                Check(g, "json guard dir", files.GuardEventsDir, (string)json["AIWB_GUARD_EVENTS"]);
                string[] relocated = files.Relocate(argsNew, lean1);
                Check(g, "lean relocated", Path.Combine(files.Dir, "job1-lean.json"), relocated[6]);
                files.Dispose();
                Check(g, "dir removed", "False", Directory.Exists(files.Dir).ToString());

                // cost: Claude reports the process total
                AgentRunResult cr = new AgentRunResult { usage = new UsageRecord { costUsd = 1.5 } };
                WarmSession costSession = new WarmSession("C", Path.Combine(dir, "cost"));
                costSession.CostBase = 1.0;
                BridgeApplicationContext.WarmCost(cr, costSession);
                Check(g, "cost delta", "0.5", cr.usage.costUsd.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                Check(g, "cost base", "1.5", costSession.CostBase.ToString(System.Globalization.CultureInfo.InvariantCulture));
                costSession.Dispose();

                TestWarmProcess(g, dir);
            }
            finally
            {
                try { Directory.Delete(dir, true); } catch { }
            }
        }

        static ProcessStartInfo FakeStart(string jobId)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Process.GetCurrentProcess().MainModule.FileName;
            psi.Arguments = "--fake-claude";
            psi.UseShellExecute = false;
            psi.RedirectStandardInput = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.CreateNoWindow = true;
            psi.StandardOutputEncoding = new UTF8Encoding(false);
            psi.StandardErrorEncoding = new UTF8Encoding(false);
            psi.EnvironmentVariables["AIWB_JOB_ID"] = jobId;
            return psi;
        }

        // The second job of a chat runs in the process of the first: its own output, its own AIWB_* through the env file.
        static void TestWarmProcess(string g, string dir)
        {
            List<string> log = new List<string>();
            WarmPool pool = new WarmPool(delegate(string m) { lock (log) log.Add(m); });
            WarmSession s = new WarmSession("CHAT-A", Path.Combine(dir, "s1"));
            s.Key = "K";
            TestSink job1 = new TestSink();
            ProcessStartInfo psi = FakeStart("JOB-1");
            s.WriteEnv(new Dictionary<string, string> { { "AIWB_JOB_ID", "JOB-1" } });
            s.PrepareStart(psi);
            Check(g, "start env file", s.EnvJsonPath, psi.EnvironmentVariables["AIWB_ENV_FILE"]);
            Check(g, "start claude env file", s.ClaudeEnvPath, psi.EnvironmentVariables["CLAUDE_ENV_FILE"]);
            Check(g, "claude env file sources the job file", "True",
                File.ReadAllText(s.ClaudeEnvPath).Contains(". '" + s.EnvShPath.Replace('\\', '/') + "'").ToString());
            s.Attach(job1.Sink("JOB-1"));
            s.Start(psi);
            pool.Add(s);
            s.WriteLine(FollowupSink.UserLine("first"));
            Check(g, "job 1 result", "True", job1.WaitResult(15000).ToString());
            Check(g, "job 1 answer", "echo:first|env=JOB-1|inherited=JOB-1|turn=1", job1.Parser.Snapshot().finalResponse);
            Check(g, "foreground task finished", "False", s.BackgroundTasks.ToString());
            s.Detach();
            s.SessionId = job1.Parser.Snapshot().sessionId;
            Check(g, "parked", "True", pool.Park(s, 10, 3, DateTime.UtcNow).ToString());
            Check(g, "alive while idle", "True", s.Alive.ToString());

            Check(g, "other session not taken", "null", pool.Take("CHAT-A", "K", "other") == null ? "null" : "taken");
            // Take of another session id ended the idle one as stale: start again for the attach test.
            Check(g, "stale ended", "False", s.Alive.ToString());

            s = new WarmSession("CHAT-A", Path.Combine(dir, "s2"));
            s.Key = "K";
            job1 = new TestSink();
            psi = FakeStart("JOB-1");
            s.WriteEnv(new Dictionary<string, string> { { "AIWB_JOB_ID", "JOB-1" } });
            s.PrepareStart(psi);
            s.Attach(job1.Sink("JOB-1"));
            s.Start(psi);
            pool.Add(s);
            s.WriteLine(FollowupSink.UserLine("first"));
            job1.WaitResult(15000);
            s.Detach();
            s.SessionId = "fake-session";
            pool.Park(s, 10, 3, DateTime.UtcNow);
            int job1Lines = job1.Lines.Count;

            Check(g, "wrong key not taken", "null", pool.Take("CHAT-B", "K", "fake-session") == null ? "null" : "taken");
            WarmSession taken = pool.Take("CHAT-A", "K", "fake-session");
            Check(g, "taken", "True", (taken == s).ToString());
            Check(g, "busy not taken twice", "null", pool.Take("CHAT-A", "K", "fake-session") == null ? "null" : "taken");
            Check(g, "busy kept by Take", "True", s.Alive.ToString());

            TestSink job2 = new TestSink();
            Check(g, "clean idle attaches", "null", s.TryAttach(job2.Sink("JOB-2")) ?? "null");
            s.WriteEnv(new Dictionary<string, string> { { "AIWB_JOB_ID", "JOB-2" } });
            FollowupSink followups = new FollowupSink(job2.Parser, null);
            s.WriteLine(FollowupSink.UserLine("second"));
            followups.Open(s.FollowupStdin());
            Check(g, "job 2 result", "True", job2.WaitResult(15000).ToString());
            Check(g, "job 2 answer", "echo:second|env=JOB-2|inherited=JOB-1|turn=2", job2.Parser.Snapshot().finalResponse);
            Check(g, "job 2 model", "fake-model", job2.Parser.Snapshot().modelReported);
            Check(g, "job 1 got nothing of job 2", job1Lines.ToString(), job1.Lines.Count.ToString());
            followups.Close();
            Check(g, "follow-up close keeps stdin", "True", s.Alive.ToString());
            Check(g, "no follow-up delivered", "0", followups.Delivered.ToString());
            Check(g, "foreground Bash task does not count", "False", s.TasksStarted.ToString());

            // a foreground task moved to the background, and a task without the field, keep the process from parking
            foreach (string kind in new[] { "MOVED", "OLDCLI" })
            {
                TestSink jobT = new TestSink();
                s.Detach();
                Check(g, kind + " attaches", "null", s.TryAttach(jobT.Sink("JOB-" + kind)) ?? "null");
                s.WriteLine(FollowupSink.UserLine(kind));
                jobT.WaitResult(15000);
                Check(g, kind + " counts as background", "True", s.TasksStarted.ToString());
                Check(g, kind + " task finished", "False", s.BackgroundTasks.ToString());
            }

            // a background task still running: the job ends, the process is not kept
            TestSink job3 = new TestSink();
            s.Detach();
            Check(g, "job 3 attaches", "null", s.TryAttach(job3.Sink("JOB-3")) ?? "null");
            s.WriteLine(FollowupSink.UserLine("BACKGROUND please"));
            job3.WaitResult(15000);
            Check(g, "background task seen", "True", s.BackgroundTasks.ToString());
            Check(g, "background task counts", "True", s.TasksStarted.ToString());

            s.Detach();
            Check(g, "unfinished task refuses attach", "background tasks", s.TryAttach(new TestSink().Sink("JOB-X")) ?? "null");
            Check(g, "refused attach keeps tasks", "True", s.BackgroundTasks.ToString());

            // a session that speaks while idle is not reused
            TestSink job4 = new TestSink();
            s.Attach(job4.Sink("JOB-4"));
            s.WriteLine(FollowupSink.UserLine("IDLE-TALK"));
            job4.WaitResult(15000);
            Check(g, "attach keeps tasks", "True", s.BackgroundTasks.ToString());
            s.Detach();
            Thread.Sleep(1500);
            Check(g, "idle talk = dirty", "True", s.Dirty.ToString());
            Check(g, "dirty not alive", "False", s.Alive.ToString());
            Check(g, "dirty refuses attach", "dirty", s.TryAttach(new TestSink().Sink("JOB-Y")) ?? "null");
            pool.Park(s, 10, 3, DateTime.UtcNow);
            int pid = s.Process.Id;
            pool.Tick(DateTime.UtcNow);
            Check(g, "tick ends dirty", "0", pool.Count.ToString());
            bool gone;
            try { using (Process p = Process.GetProcessById(pid)) gone = p.WaitForExit(5000); }
            catch (ArgumentException) { gone = true; }
            Check(g, "process ended", "True", gone.ToString());

            // EOF ends a warm process like the cold path
            WarmSession eof = new WarmSession("CHAT-E", Path.Combine(dir, "s3"));
            eof.Start(FakeStart("JOB-E"));
            eof.CloseStdin();
            Check(g, "EOF exits", "True", eof.Process.WaitForExit(15000).ToString());
            Check(g, "EOF stdout closed", "True", eof.StdoutClosed.WaitOne(5000).ToString());
            eof.Dispose();

            // a process that died while idle is not attached (the job starts cold with --resume)
            WarmSession dead = new WarmSession("CHAT-D", Path.Combine(dir, "dead"));
            dead.Start(FakeStart("JOB-D"));
            dead.Kill(9);
            dead.Process.WaitForExit(5000);
            Check(g, "dead refuses attach", "exited", dead.TryAttach(new TestSink().Sink("JOB-D2")) ?? "null");
            dead.Dispose();

            // a disposed session never starts; a closed pool takes nothing back
            WarmSession late = new WarmSession("CHAT-L", Path.Combine(dir, "late"));
            late.Dispose();
            string started;
            try { late.Start(FakeStart("JOB-L")); started = "started"; }
            catch (ObjectDisposedException) { started = "refused"; }
            Check(g, "start after dispose", "refused", started);
            Check(g, "no process after dispose", "True", (late.Process == null).ToString());
            WarmPool closed = new WarmPool(null);
            closed.EndAll("exit");
            WarmSession after = new WarmSession("CHAT-L", Path.Combine(dir, "after"));
            Check(g, "closed pool refuses add", "False", closed.Add(after).ToString());
            after.Start(FakeStart("JOB-L2"));
            Check(g, "closed pool refuses park", "False", closed.Park(after, 10, 3, DateTime.UtcNow).ToString());
            Check(g, "refused park ends session", "False", after.Alive.ToString());
            Check(g, "closed pool empty", "0", closed.Count.ToString());

            // limits: least recently used idle sessions end first; idle expiry
            WarmPool small = new WarmPool(null);
            WarmSession a = new WarmSession("CHAT-1", Path.Combine(dir, "a"));
            WarmSession b = new WarmSession("CHAT-2", Path.Combine(dir, "b"));
            WarmSession c = new WarmSession("CHAT-3", Path.Combine(dir, "c"));
            a.Start(FakeStart("A"));
            b.Start(FakeStart("B"));
            c.Start(FakeStart("C"));
            DateTime now = DateTime.UtcNow;
            a.LastUsedUtc = now.AddMinutes(-3);
            b.LastUsedUtc = now.AddMinutes(-2);
            small.Add(a);
            small.Add(b);
            small.Add(c);
            Check(g, "park a", "True", small.Park(a, 10, 3, now).ToString());
            Check(g, "park b over max", "True", small.Park(b, 10, 2, now).ToString());
            Check(g, "over max: oldest idle ends", "False", a.Alive.ToString());
            Check(g, "count", "2", small.Count.ToString());
            WarmSession d = new WarmSession("CHAT-4", Path.Combine(dir, "d"));
            small.Add(d);
            Check(g, "no idle to end: not kept", "False", small.Park(d, 10, 1, now).ToString());
            Check(g, "b ended for max 1", "False", b.Alive.ToString());
            Check(g, "chat known", "True", small.HasChat("CHAT-3").ToString());
            WarmSession e = new WarmSession("CHAT-5", Path.Combine(dir, "e"));
            e.Start(FakeStart("E"));
            small.Add(e);
            small.Park(e, 10, 3, now);
            small.Tick(now.AddMinutes(9));
            Check(g, "idle within time", "True", e.Alive.ToString());
            small.Tick(now.AddMinutes(11));
            Check(g, "expired idle ends", "False", e.Alive.ToString());
            Check(g, "busy survives tick", "True", c.Alive.ToString());
            small.EndIdle("paused");
            Check(g, "busy survives pause", "True", c.Alive.ToString());
            small.EndAll("exit");
            Check(g, "exit ends all", "False", c.Alive.ToString());
            Check(g, "pool empty", "0", small.Count.ToString());
            pool.EndAll("exit");

            TestWarmChatAndTranscript(g, dir);
        }

        static WarmSession Parked(WarmPool pool, string chat, string dir, string name)
        {
            WarmSession w = new WarmSession(chat, Path.Combine(dir, name));
            w.Key = "K";
            w.SessionId = "sess-1";
            pool.Add(w);
            w.Start(FakeStart("JOB-" + name));
            pool.Park(w, 10, 5, DateTime.UtcNow);
            return w;
        }

        static bool WaitFor(Func<bool> cond, int ms)
        {
            Stopwatch w = Stopwatch.StartNew();
            while (w.ElapsedMilliseconds < ms) { if (cond()) return true; Thread.Sleep(20); }
            return cond();
        }

        // vNEXT: a cold job of the chat ends its warm sessions; a transcript continued elsewhere makes a session dirty;
        // guard events of an ended session are kept.
        static void TestWarmChatAndTranscript(string g, string dir)
        {
            WarmPool pool = new WarmPool(null);
            WarmSession idle = Parked(pool, "CHAT-X", dir, "x1");
            WarmSession other = Parked(pool, "CHAT-Y", dir, "y1");
            WarmSession busy = new WarmSession("CHAT-X", Path.Combine(dir, "x2"));
            pool.Add(busy);
            busy.Start(FakeStart("JOB-x2"));
            pool.EndChat("CHAT-X", "cold job: voice");
            Check(g, "cold job ends idle of the chat", "False", idle.Alive.ToString());
            Check(g, "other chat stays", "True", other.Alive.ToString());
            Check(g, "busy of the chat not parked", "False", pool.Park(busy, 10, 5, DateTime.UtcNow).ToString());
            Check(g, "busy ended after its job", "False", busy.Alive.ToString());

            // transcript stamp
            string projects = Path.Combine(dir, "projects");
            string ws = Path.Combine(dir, "work space");
            string tdir = Path.Combine(projects, System.Text.RegularExpressions.Regex.Replace(Path.GetFullPath(ws), "[^A-Za-z0-9]", "-"));
            Directory.CreateDirectory(tdir);
            string transcript = Path.Combine(tdir, "sess-1.jsonl");
            File.WriteAllText(transcript, "{}\n");
            Check(g, "transcript path", transcript, WarmSession.TranscriptPath(projects, ws, "sess-1") ?? "null");
            Check(g, "transcript path by search", transcript, WarmSession.TranscriptPath(projects, Path.Combine(dir, "elsewhere"), "sess-1") ?? "null");
            Check(g, "transcript bad id", "null", WarmSession.TranscriptPath(projects, ws, "..\\x") ?? "null");

            WarmSession t = new WarmSession("CHAT-T", Path.Combine(dir, "t1"));
            t.Key = "K";
            t.SessionId = "sess-1";
            t.ProjectsRoot = projects;
            t.Workspace = ws;
            pool.Add(t);
            t.Start(FakeStart("JOB-t1"));
            pool.Park(t, 10, 5, DateTime.UtcNow);
            t.StampTranscript(50, 2000);
            Check(g, "stamp taken", "True", WaitFor(delegate { return t.Stamped; }, 5000).ToString());
            Check(g, "unchanged transcript attaches", "null", t.TryAttach(new TestSink().Sink("JOB-t2")) ?? "null");
            t.Detach();
            t.StampTranscript(50, 2000);
            WaitFor(delegate { return t.Stamped; }, 5000);
            File.AppendAllText(transcript, "{\"type\":\"user\"}\n");
            Check(g, "continued transcript refuses attach", "transcript changed", t.TryAttach(new TestSink().Sink("JOB-t3")) ?? "null");
            Check(g, "continued transcript = dirty", "True", t.Dirty.ToString());

            // read-guard events left in an ended session go to unsent
            WarmSession ge = new WarmSession("CHAT-G", Path.Combine(dir, "gsess"));
            File.WriteAllText(Path.Combine(ge.GuardEventsDir, "e1.json"), "{}");
            ge.Dispose();
            string unsent = Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AIWorkbenchGuard"), "unsent");
            string kept = Path.Combine(unsent, "gsess-e1.json");
            Check(g, "guard events kept", "True", File.Exists(kept).ToString());
            try { File.Delete(kept); } catch { }
            pool.EndAll("exit");
        }
    }
}
