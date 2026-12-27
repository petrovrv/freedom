// SPDX-License-Identifier: AGPL-3.0-or-later
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace AiWorkbenchBridge
{
    /*
     * WARM SESSIONS (vNEXT)
     * =====================
     * Starting claude costs 5-15 s per message. A Claude job of the owner's chat that ends with a successful result keeps
     * its process: stdin stays open and the process waits warm.idleMinutes (config.json, default 10, 0 = off) for the
     * next job of the same chat. That job, when it resumes the same session (the session id of the last result) with the
     * same launch fingerprint (executable, arguments without the prompt and --resume, model, effort, permissions, MCP
     * config, workspace, role, AIWB_* settings), is written into the live process as one more stream-json user line; the
     * output from there to the next result is the job's own (stdout.log, events, result, usage).
     * The process keeps the environment of its first job: tools read the current job's AIWB_* from <session>\aiwb-env.json
     * (AIWB_ENV_FILE); Claude's Bash sources <session>\aiwb-env.sh before each command (through CLAUDE_ENV_FILE, see
     * PrepareStart). Both are rewritten before each prompt. AIWB_GUARD_EVENTS is <session>\guard-events, forwarded into
     * the current job.
     * Cold as before: member jobs, files=isolated, voice/WhatsApp, schedules, subtasks, runAs, fork/branch.
     * 1.30.0: device jobs run warm too. The device MCP proxy takes the current job from AIWB_ENV_FILE at every call
     * (--job is the fallback); the key holds the device config without the job id and the job's denied device tools.
     * A prewarm of a device chat registers a placeholder device job (hello only, no calls) for the proxies' start.
     * Not kept: a failed result, a follow-up delivered, background tasks still running, pause/update. Cancel, timeout,
     * update drain, pause and exit kill the process; the chat continues with --resume as before.
     * Not used: an idle process that spoke after its result, still has a background task or died before the prompt; the
     * job starts cold with --resume of the same session. A failed prompt write is never repeated (unknown outcome).
     * Exit closes the pool: no session starts or is parked after it.
     * A job of the chat that runs cold (voice, WhatsApp, schedule, fork, ...) ends the chat's warm sessions; the
     * transcript <session>.jsonl is stamped (size, time) after Park and a difference at the next attach = dirty. A job
     * with any task_started is not kept.
     * Prewarm: job_wait may name chats ("prewarm": ["CHAT-..."]); Bridge starts the last successful launch of such a chat
     * with --resume and keeps it as an idle warm session (warm.prewarmMinutes, default 5).
     */
    internal sealed class WarmConfig
    {
        public int? idleMinutes { get; set; }
        public int? max { get; set; }
        public int? prewarmMinutes { get; set; }

        public static int Idle(WarmConfig c)
        {
            return c == null || !c.idleMinutes.HasValue ? 10 : Math.Max(0, c.idleMinutes.Value);
        }

        public static int Max(WarmConfig c)
        {
            return c == null || !c.max.HasValue ? 3 : Math.Max(1, c.max.Value);
        }

        public static int Prewarm(WarmConfig c)
        {
            return c == null || !c.prewarmMinutes.HasValue ? 5 : Math.Max(0, c.prewarmMinutes.Value);
        }
    }

    // Where the output of a warm process goes while a job is attached.
    internal sealed class WarmJobSink
    {
        public string JobId;
        public Action<string> Stdout;
        public Action<string> Stderr;
    }

    internal static class WarmRules
    {
        // Per-job variables: they change with every job and live in the env files, not in the fingerprint.
        internal static readonly string[] JobVariables = { "AIWB_JOB_ID", "AIWB_CHAT_ID", "AIWB_GUARD_EVENTS", "AIWB_ENV_FILE" };

        // null = the job may run in a warm session; else why not (the "warm" event).
        public static string Refusal(JobRequest request, string role, bool runAs, bool streamInput, int idleMinutes)
        {
            if (idleMinutes <= 0) return "off";
            if (!streamInput) return "no stream input";
            if (role != "owner") return "member";
            if (runAs) return "runAs";
            if (request == null || String.IsNullOrEmpty(request.chatId)) return "no chat";
            if (request.permissions != null && request.permissions.files == "isolated") return "isolated";
            if (request.IsChannelJob()) return "channel";
            string op = AgentRuntime.ConversationOperation(request);
            if (op != "new" && op != "resume") return op;
            string head = request.instruction ?? "";
            if (head.Length > 600) head = head.Substring(0, 600);
            if (head.StartsWith("[Subtask of chat ", StringComparison.Ordinal)) return "subtask";
            if (head.IndexOf("This is an unattended scheduled run", StringComparison.Ordinal) >= 0) return "schedule";
            return null;
        }

        // AIWB_* variables of a prepared launch (the job's values for the env files).
        public static Dictionary<string, string> JobEnvironment(ProcessStartInfo psi)
        {
            Dictionary<string, string> env = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (string key in psi.EnvironmentVariables.Keys)
            {
                if (key == null || !key.StartsWith("AIWB_", StringComparison.OrdinalIgnoreCase)) continue;
                if (key.StartsWith("AIWB_DESK_", StringComparison.OrdinalIgnoreCase) || key == AgentDesktop.MarkVar) continue;
                env[key] = psi.EnvironmentVariables[key] ?? "";
            }
            return env;
        }

        // Launch fingerprint: equal for two jobs that would start the same process (apart from prompt and --resume).
        public static string Key(string exe, string[] args, string leanPath, string workspace, IDictionary<string, string> env,
            IEnumerable<string> extraEnvKeys, string desktop)
        {
            return Key(exe, args, leanPath, workspace, env, extraEnvKeys, desktop, null, null, null);
        }

        // 1.30.0: devicesPath = the device MCP config of the launch; its text is hashed with the launch's job id replaced,
        // so two jobs with the same devices match. extra = more launch facts (the job's denied device tools).
        public static string Key(string exe, string[] args, string leanPath, string workspace, IDictionary<string, string> env,
            IEnumerable<string> extraEnvKeys, string desktop, string devicesPath, string jobId, string extra)
        {
            StringBuilder sb = new StringBuilder();
            if (!String.IsNullOrEmpty(extra)) sb.Append("extra=").Append(extra).Append('\n');
            sb.Append("exe=").Append(exe ?? "").Append('\n');
            sb.Append("cwd=").Append(workspace ?? "").Append('\n');
            sb.Append("desktop=").Append(desktop ?? "").Append('\n');
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--resume") { i++; continue; }
                if (leanPath != null && args[i] == leanPath)
                {
                    sb.Append("arg=<lean>");
                    try { if (File.Exists(leanPath)) sb.Append(Hash(File.ReadAllText(leanPath, Encoding.UTF8))); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                    sb.Append('\n');
                    continue;
                }
                if (devicesPath != null && args[i] == devicesPath)
                {
                    sb.Append("arg=<devices>");
                    try
                    {
                        string text = File.ReadAllText(devicesPath, Encoding.UTF8);
                        if (!String.IsNullOrEmpty(jobId)) text = text.Replace(JsonUtil.Serialize(jobId), "\"<job>\"");
                        sb.Append(Hash(text));
                    }
                    catch (IOException) { sb.Append("<unreadable>"); }
                    catch (UnauthorizedAccessException) { sb.Append("<unreadable>"); }
                    sb.Append('\n');
                    continue;
                }
                sb.Append("arg=").Append(args[i]).Append('\n');
            }
            HashSet<string> keys = new HashSet<string>(StringComparer.Ordinal);
            if (extraEnvKeys != null) foreach (string k in extraEnvKeys) keys.Add(k);
            foreach (string k in env.Keys)
                if (k.StartsWith("AIWB_", StringComparison.OrdinalIgnoreCase)) keys.Add(k);
            foreach (string k in WarmRules.JobVariables) keys.Remove(k);
            foreach (string k in keys.OrderBy(delegate(string x) { return x; }, StringComparer.Ordinal))
            {
                string v;
                env.TryGetValue(k, out v);
                sb.Append("env=").Append(k).Append('=').Append(v ?? "").Append('\n');
            }
            return Hash(sb.ToString());
        }

        internal static string Hash(string text)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 16; i++) sb.Append(h[i].ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }

        public static string Event(bool warm, string reason, bool prewarmed)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["warm"] = warm;
            if (prewarmed) d["prewarmed"] = true;
            if (!String.IsNullOrEmpty(reason)) d["reason"] = reason;
            return JsonUtil.Serialize(d);
        }
    }

    // stdin of a warm process handed to FollowupSink: its Close only ends the follow-ups, never the process.
    internal sealed class WarmStdin : Stream
    {
        private readonly Stream _inner;
        public WarmStdin(Stream inner) { _inner = inner; }
        public override bool CanRead { get { return false; } }
        public override bool CanSeek { get { return false; } }
        public override bool CanWrite { get { return true; } }
        public override long Length { get { throw new NotSupportedException(); } }
        public override long Position { get { throw new NotSupportedException(); } set { throw new NotSupportedException(); } }
        public override void Flush() { _inner.Flush(); }
        public override int Read(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
        public override long Seek(long offset, SeekOrigin origin) { throw new NotSupportedException(); }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { _inner.Write(buffer, offset, count); }
        protected override void Dispose(bool disposing) { }
    }

    internal sealed class WarmSession : IDisposable
    {
        private static readonly Regex VarName = new Regex(@"\A[A-Za-z_][A-Za-z0-9_]*\z");

        public readonly string ChatId;
        public readonly string Dir;
        public string Key;
        public string SessionId;           // session of the last result (prewarm: the one resumed)
        public bool Prewarm;
        public bool Busy;                  // guarded by WarmPool
        public bool Stale;                 // guarded by WarmPool: a job of the chat ran outside this process, never park it
        public string ProjectsRoot;        // Claude's projects folder (CLAUDE_CONFIG_DIR or ~/.claude) and the workspace:
        public string Workspace;           // where the session transcript <id>.jsonl lives
        public Action Ended;               // 1.30.0: run once by Cleanup (a prewarm's placeholder device job ends)
        public DateTime IdleUntilUtc;
        public DateTime LastUsedUtc = DateTime.UtcNow;
        public double CostBase;            // Claude's total_cost_usd is cumulative per process
        public readonly ManualResetEvent StdoutClosed = new ManualResetEvent(false);
        public readonly ManualResetEvent StderrClosed = new ManualResetEvent(false);

        private readonly object _sinkLock = new object();
        private readonly HashSet<string> _tasks = new HashSet<string>(StringComparer.Ordinal);
        private readonly HashSet<string> _foreground = new HashSet<string>(StringComparer.Ordinal); // running, not backgrounded
        private WarmJobSink _sink;
        private bool _dirty;               // guarded by _sinkLock
        private int _tasksStarted;         // guarded by _sinkLock: task_started lines since the job attached
        private string _stampPath;         // guarded by _sinkLock: the transcript as this process left it (after Park)
        private long _stampLength;
        private DateTime _stampWriteUtc;
        private int _stampGeneration;      // guarded by _sinkLock: a newer attach/park voids a stamp still being taken
        private int _killed;
        private readonly object _lifeLock = new object();
        private bool _disposed;            // guarded by _lifeLock: Start refuses, the process (if any) is killed
        private Process _process;
        private WindowsJobObject _jobObject;
        private bool _assigned;
        private Stream _stdin;

        public WarmSession(string chatId, string dir)
        {
            ChatId = chatId;
            Dir = dir;
            Directory.CreateDirectory(Path.Combine(dir, "guard-events"));
        }

        public string GuardEventsDir { get { return Path.Combine(Dir, "guard-events"); } }
        public string EnvJsonPath { get { return Path.Combine(Dir, "aiwb-env.json"); } }
        public string EnvShPath { get { return Path.Combine(Dir, "aiwb-env.sh"); } }
        public Process Process { get { return _process; } }
        public WindowsJobObject JobObject { get { return _jobObject; } }
        public bool Dirty { get { lock (_sinkLock) { return _dirty; } } }

        public bool Alive
        {
            get
            {
                if (Dirty) return false;
                return Running;
            }
        }

        // The process runs and its stdout is open (a dirty session may still run).
        public bool Running
        {
            get
            {
                if (Interlocked.CompareExchange(ref _killed, 0, 0) != 0 || _process == null) return false;
                try { return !_process.HasExited && !StdoutClosed.WaitOne(0); }
                catch { return false; }
            }
        }

        // Background tasks started in the attached job and not finished yet (system task_started / task_notification).
        public bool BackgroundTasks
        {
            get { lock (_sinkLock) { return _tasks.Count > 0; } }
        }

        // vNEXT: a background task started since the job attached. Such a process is not kept: a task that ended inside the
        // turn may make Claude start one more turn after the result, whose first lines could reach the next job.
        // 1.30.0: foreground tasks (Bash calls, "is_backgrounded": false, ended inside the turn) do not count.
        public bool TasksStarted
        {
            get { lock (_sinkLock) { return _tasksStarted > 0; } }
        }

        public string ClaudeEnvPath { get { return Path.Combine(Dir, "aiwb-env.claude.sh"); } }

        // The variables tools and hooks read instead of the inherited ones. Claude Code 2.1.310 reads CLAUDE_ENV_FILE
        // once and puts its text before every Bash command (checked 23.12): the text sources aiwb-env.sh, so Bash gets
        // the current job's values. Its PowerShell tool only takes export lines of that first read: tools started there
        // read AIWB_ENV_FILE (toolbox/jobenv.py).
        public void PrepareStart(ProcessStartInfo psi)
        {
            psi.EnvironmentVariables["AIWB_GUARD_EVENTS"] = GuardEventsDir;
            psi.EnvironmentVariables["AIWB_ENV_FILE"] = EnvJsonPath;
            string sh = EnvShPath.Replace('\\', '/').Replace("'", "'\\''");
            AtomicFile.WriteText(ClaudeEnvPath, "[ -f '" + sh + "' ] && . '" + sh + "'\n");
            psi.EnvironmentVariables["CLAUDE_ENV_FILE"] = ClaudeEnvPath;
        }

        // Rewritten before each prompt; the process reads them at each tool call.
        public void WriteEnv(IDictionary<string, string> jobEnv)
        {
            SortedDictionary<string, string> vars = new SortedDictionary<string, string>(StringComparer.Ordinal);
            foreach (KeyValuePair<string, string> p in jobEnv)
                if (VarName.IsMatch(p.Key)) vars[p.Key] = p.Value ?? "";
            vars["AIWB_GUARD_EVENTS"] = GuardEventsDir;
            vars["AIWB_ENV_FILE"] = EnvJsonPath;
            Dictionary<string, object> json = new Dictionary<string, object>();
            StringBuilder sh = new StringBuilder();
            foreach (KeyValuePair<string, string> p in vars)
            {
                json[p.Key] = p.Value;
                sh.Append("export ").Append(p.Key).Append("='").Append(p.Value.Replace("'", "'\\''")).Append("'\n");
            }
            AtomicFile.WriteText(EnvJsonPath, JsonUtil.Serialize(json));
            AtomicFile.WriteText(EnvShPath, sh.ToString());
        }

        // 1.30.0: the device MCP config of this process (already next to the session) gives every proxy "--env-file
        // <session>\aiwb-env.json": the proxy then takes the current job from that file at every call and never its --job
        // (BridgeDevices.cs ProxySession), whatever environment the CLI passes to its MCP servers.
        public void BindDeviceConfig(string path)
        {
            if (String.IsNullOrEmpty(path) || !File.Exists(path)) return;
            Dictionary<string, object> cfg = JsonUtil.DeserializeObject(File.ReadAllText(path, Encoding.UTF8)) as Dictionary<string, object>;
            object servers;
            if (cfg == null || !cfg.TryGetValue("mcpServers", out servers) || !(servers is Dictionary<string, object>)) return;
            foreach (object o in ((Dictionary<string, object>)servers).Values)
            {
                Dictionary<string, object> server = o as Dictionary<string, object>;
                object args;
                if (server == null || !server.TryGetValue("args", out args) || !(args is System.Collections.IEnumerable) || args is string) continue;
                List<object> list = new List<object>();
                foreach (object a in (System.Collections.IEnumerable)args) list.Add(a);
                if (list.IndexOf("--mcp-device") < 0 || list.IndexOf("--env-file") >= 0) continue;
                list.Add("--env-file");
                list.Add(EnvJsonPath);
                server["args"] = list.ToArray();
            }
            AtomicFile.WriteText(path, JsonUtil.Serialize(cfg));
        }

        // A file the arguments name inside a job folder is copied next to the session (the job folder goes away).
        public string[] Relocate(string[] args, string path)
        {
            if (String.IsNullOrEmpty(path) || Array.IndexOf(args, path) < 0 || !File.Exists(path)) return args;
            string copy = Path.Combine(Dir, Path.GetFileName(path));
            File.Copy(path, copy, true);
            string[] result = (string[])args.Clone();
            for (int i = 0; i < result.Length; i++)
                if (result[i] == path) result[i] = copy;
            return result;
        }

        // Under _lifeLock with Dispose: a disposed session never starts, a started one is killed by Dispose.
        public void Start(ProcessStartInfo psi)
        {
            lock (_lifeLock)
            {
                if (_disposed) throw new ObjectDisposedException("WarmSession", "Warm session of " + ChatId + " already ended.");
                StartLocked(psi);
            }
        }

        private void StartLocked(ProcessStartInfo psi)
        {
            Process p = new Process();
            p.StartInfo = psi;
            p.EnableRaisingEvents = true;
            p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) { try { StdoutClosed.Set(); } catch (ObjectDisposedException) { } return; }
                OnStdout(e.Data);
            };
            p.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) { try { StderrClosed.Set(); } catch (ObjectDisposedException) { } return; }
                OnStderr(e.Data);
            };
            WindowsJobObject jobObject = new WindowsJobObject();
            try
            {
                if (!p.Start())
                    throw new InvalidOperationException("Process.Start returned false.");
                _process = p;
                try
                {
                    jobObject.Assign(p);
                    _assigned = true;
                }
                catch
                {
                    try { p.Kill(); } catch { }
                    throw;
                }
            }
            catch
            {
                jobObject.Dispose();
                throw;
            }
            _jobObject = jobObject;
            _stdin = p.StandardInput.BaseStream;
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
        }

        // A fresh process: nothing was said before the job.
        public void Attach(WarmJobSink sink)
        {
            lock (_sinkLock)
            {
                _sink = sink;
                _tasksStarted = 0;
                _stampGeneration++;
            }
            LastUsedUtc = DateTime.UtcNow;
        }

        // <projects>/<workspace with every non-alphanumeric as '-'>/<session>.jsonl, else the folder that has it.
        internal static string TranscriptPath(string projectsRoot, string workspace, string sessionId)
        {
            if (String.IsNullOrEmpty(projectsRoot) || String.IsNullOrEmpty(sessionId)
                || !Regex.IsMatch(sessionId, @"\A[A-Za-z0-9-]{1,80}\z")) return null;
            string name = sessionId + ".jsonl";
            try
            {
                if (!String.IsNullOrEmpty(workspace))
                {
                    string direct = Path.Combine(Path.Combine(projectsRoot,
                        Regex.Replace(Path.GetFullPath(workspace), "[^A-Za-z0-9]", "-")), name);
                    if (File.Exists(direct)) return direct;
                }
                if (!Directory.Exists(projectsRoot)) return null;
                foreach (string d in Directory.GetDirectories(projectsRoot))
                {
                    string p = Path.Combine(d, name);
                    if (File.Exists(p)) return p;
                }
            }
            catch (Exception)
            {
            }
            return null;
        }

        // After a kept result: remembers size and time of the session transcript once it stops changing (in the
        // background; the job's answer does not wait). A later difference = someone else continued the session.
        public void StampTranscript(int settleMs, int maxMs)
        {
            string sessionId = SessionId;
            int generation;
            lock (_sinkLock)
            {
                generation = ++_stampGeneration;
                _stampPath = null;
            }
            ThreadPool.QueueUserWorkItem(delegate
            {
                string path = TranscriptPath(ProjectsRoot, Workspace, sessionId);
                if (path == null) return;
                Stopwatch w = Stopwatch.StartNew();
                long len = -1;
                DateTime t = DateTime.MinValue;
                while (w.ElapsedMilliseconds < maxMs)
                {
                    long l2;
                    DateTime t2;
                    if (!Stat(path, out l2, out t2)) return;
                    if (l2 == len && t2 == t) break;
                    len = l2;
                    t = t2;
                    Thread.Sleep(settleMs);
                }
                lock (_sinkLock)
                {
                    if (generation != _stampGeneration) return;
                    _stampPath = path;
                    _stampLength = len;
                    _stampWriteUtc = t;
                }
            });
        }

        // true when the transcript differs from the settled stamp (no stamp yet: false).
        public bool TranscriptChanged
        {
            get { lock (_sinkLock) { return TranscriptChangedLocked(); } }
        }

        public bool Stamped
        {
            get { lock (_sinkLock) { return _stampPath != null; } }
        }

        private bool TranscriptChangedLocked()
        {
            if (_stampPath == null) return false; // not known (yet): nothing to compare
            long len;
            DateTime t;
            return !Stat(_stampPath, out len, out t) || len != _stampLength || t != _stampWriteUtc;
        }

        private static bool Stat(string path, out long length, out DateTime writeUtc)
        {
            length = 0;
            writeUtc = DateTime.MinValue;
            try
            {
                FileInfo fi = new FileInfo(path);
                if (!fi.Exists) return false;
                length = fi.Length;
                writeUtc = fi.LastWriteTimeUtc;
                return true;
            }
            catch (Exception)
            {
                return false;
            }
        }

        // An idle process takes the job only if it said nothing since the last result, has no background task left and
        // still runs; checked under the lock that delivers stdout, so no earlier line reaches the job. null = attached.
        public string TryAttach(WarmJobSink sink)
        {
            lock (_sinkLock)
            {
                if (_dirty) return "dirty";
                if (_tasks.Count > 0) return "background tasks";
                if (!Running) return "exited";
                if (TranscriptChangedLocked())
                {
                    _dirty = true;
                    return "transcript changed";
                }
                _sink = sink;
                _tasksStarted = 0;
                _stampGeneration++;
            }
            LastUsedUtc = DateTime.UtcNow;
            return null;
        }

        // Waits for a line being delivered to the job: nothing of the job's output reaches it after this.
        public void Detach()
        {
            lock (_sinkLock)
            {
                _sink = null;
            }
            LastUsedUtc = DateTime.UtcNow;
        }

        public void WriteLine(byte[] line)
        {
            _stdin.Write(line, 0, line.Length);
            _stdin.Flush();
        }

        public Stream FollowupStdin()
        {
            return new WarmStdin(_stdin);
        }

        // EOF: Claude ends after the current turn (the cold path).
        public void CloseStdin()
        {
            try { if (_stdin != null) _stdin.Close(); } catch { }
        }

        public void Kill(uint exitCode)
        {
            if (Interlocked.Exchange(ref _killed, 1) != 0) return;
            try
            {
                if (_jobObject != null && _assigned) _jobObject.Terminate(exitCode);
                else if (_process != null && !_process.HasExited) _process.Kill();
            }
            catch
            {
            }
        }

        public void Dispose()
        {
            Shutdown();
            Cleanup();
        }

        // Quick part of the end: never starts afterwards, the process (if any) is killed.
        public void Shutdown()
        {
            lock (_lifeLock)
            {
                _disposed = true;
                Kill(9);
            }
        }

        // Slow part (waits for the process, deletes the folder): off the UI thread for idle sessions (WarmPool.End).
        public void Cleanup()
        {
            try { if (_process != null) _process.WaitForExit(2000); } catch { }
            try { if (_jobObject != null) _jobObject.Dispose(); } catch { }
            try { if (_process != null) _process.Dispose(); } catch { }
            // read-guard events nobody forwarded (the writer was full, the session ended idle) are kept, not deleted
            ReadGuard.KeepUnsent(GuardEventsDir);
            Action ended = Interlocked.Exchange(ref Ended, null);
            if (ended != null) { try { ended(); } catch { } }
            try { if (Directory.Exists(Dir)) Directory.Delete(Dir, true); } catch { }
        }

        private void OnStdout(string line)
        {
            lock (_sinkLock)
            {
                if (line.IndexOf("\"task_", StringComparison.Ordinal) >= 0) TrackTask(line);
                if (_sink != null)
                {
                    try { _sink.Stdout(line); } catch { }
                    return;
                }
                // Idle: what the model says now (a late background result) would land in the next job.
                if (IdleOutputMatters(line)) _dirty = true;
            }
        }

        private void OnStderr(string line)
        {
            lock (_sinkLock)
            {
                if (_sink != null)
                {
                    try { _sink.Stderr(line); } catch { }
                }
            }
        }

        private void TrackTask(string line)
        {
            Dictionary<string, object> obj = null;
            try { obj = JsonUtil.DeserializeObject(line) as Dictionary<string, object>; } catch { }
            if (obj == null) return;
            object type, subtype, id;
            if (!obj.TryGetValue("type", out type) || (type as string) != "system") return;
            if (!obj.TryGetValue("subtype", out subtype) || !obj.TryGetValue("task_id", out id) || !(id is string)) return;
            if ((subtype as string) == "task_started")
            {
                _tasks.Add((string)id);
                // Claude Code 2.1 reports every foreground Bash call as a task ("is_backgrounded": false) that ends inside
                // the turn; only a task that may run on after the turn (background, or no such field) keeps the process.
                object bg;
                if (obj.TryGetValue("is_backgrounded", out bg) && bg is bool && !(bool)bg) _foreground.Add((string)id);
                else _tasksStarted++;
            }
            else if ((subtype as string) == "task_updated")
            {
                // a foreground task moved to the background (patch {"is_backgrounded": true}) counts from now on
                object patch, bg;
                Dictionary<string, object> p = obj.TryGetValue("patch", out patch) ? patch as Dictionary<string, object> : null;
                if (p != null && p.TryGetValue("is_backgrounded", out bg) && bg is bool && (bool)bg && _foreground.Remove((string)id))
                    _tasksStarted++;
            }
            else if ((subtype as string) == "task_notification")
            {
                _tasks.Remove((string)id);
                _foreground.Remove((string)id);
            }
        }

        internal static bool IdleOutputMatters(string line)
        {
            Dictionary<string, object> obj = null;
            try { obj = JsonUtil.DeserializeObject(line) as Dictionary<string, object>; } catch { }
            if (obj == null) return false;
            object type;
            if (!obj.TryGetValue("type", out type)) return false;
            string t = type as string;
            return t == "assistant" || t == "user" || t == "result" || t == "stream_event";
        }
    }

    // Live warm processes of this Bridge: busy (a job attached) or idle until IdleUntilUtc.
    internal sealed class WarmPool
    {
        private readonly object _lock = new object();
        private readonly List<WarmSession> _sessions = new List<WarmSession>();
        private readonly Action<string> _log;
        private bool _closed;              // EndAll: Bridge exits, no session is added or kept any more

        public WarmPool(Action<string> log)
        {
            _log = log;
        }

        public int Count
        {
            get { lock (_lock) { return _sessions.Count; } }
        }

        public bool HasChat(string chatId)
        {
            lock (_lock) { return _sessions.Any(delegate(WarmSession s) { return s.ChatId == chatId; }); }
        }

        // The idle session of the chat that continues sessionId with this fingerprint; it is busy afterwards. Other idle
        // sessions of the chat are stale (another session, settings changed) and end.
        public WarmSession Take(string chatId, string key, string sessionId)
        {
            List<WarmSession> stale = new List<WarmSession>();
            WarmSession found = null;
            lock (_lock)
            {
                foreach (WarmSession s in _sessions)
                {
                    if (s.ChatId != chatId || s.Busy) continue;
                    if (found == null && sessionId != null && s.Key == key && s.SessionId == sessionId && s.Alive) found = s;
                    else stale.Add(s);
                }
                foreach (WarmSession s in stale) _sessions.Remove(s);
                if (found != null) found.Busy = true;
            }
            End(stale, "stale");
            return found;
        }

        // false = the pool is closed (Bridge exits): the caller ends the session, it must not start.
        public bool Add(WarmSession s)
        {
            lock (_lock)
            {
                if (_closed) return false;
                s.Busy = true;
                if (!_sessions.Contains(s)) _sessions.Add(s);
                return true;
            }
        }

        // vNEXT: a job of the chat runs outside its warm sessions (voice, WhatsApp, schedule, fork, ...): their
        // history is behind the transcript now. Idle ones end; busy ones are not parked after their job.
        public void EndChat(string chatId, string reason)
        {
            List<WarmSession> end = new List<WarmSession>();
            lock (_lock)
            {
                foreach (WarmSession s in _sessions)
                {
                    if (s.ChatId != chatId) continue;
                    if (s.Busy) s.Stale = true;
                    else end.Add(s);
                }
                foreach (WarmSession s in end) _sessions.Remove(s);
            }
            End(end, reason);
        }

        // After a kept result: idle until now + minutes. Older idle sessions of the chat end; over max the least recently
        // used idle ones end. false = this session could not be kept (it is ended).
        public bool Park(WarmSession s, int minutes, int max, DateTime nowUtc)
        {
            List<WarmSession> end = new List<WarmSession>();
            bool kept = false;
            bool closed;
            lock (_lock)
            {
                closed = _closed;
                if (closed || s.Stale)
                {
                    // vNEXT: Bridge exits (EndAll ran): never back into the pool
                    _sessions.Remove(s);
                    end.Add(s);
                }
                else
                {
                    if (!_sessions.Contains(s)) _sessions.Add(s);
                    s.Busy = false;
                    s.IdleUntilUtc = nowUtc.AddMinutes(minutes);
                    foreach (WarmSession o in _sessions)
                        if (o != s && o.ChatId == s.ChatId && !o.Busy) end.Add(o);
                    foreach (WarmSession o in end) _sessions.Remove(o);
                    while (_sessions.Count > Math.Max(1, max))
                    {
                        WarmSession oldest = null;
                        foreach (WarmSession o in _sessions)
                            if (!o.Busy && o != s && (oldest == null || o.LastUsedUtc < oldest.LastUsedUtc)) oldest = o;
                        if (oldest == null) oldest = s;
                        _sessions.Remove(oldest);
                        end.Add(oldest);
                        if (oldest == s) break;
                    }
                    kept = minutes > 0 && _sessions.Contains(s);
                    if (!kept)
                    {
                        _sessions.Remove(s);
                        if (!end.Contains(s)) end.Add(s);
                    }
                }
            }
            End(end, closed ? "exit" : s.Stale ? "stale" : "limit");
            return kept;
        }

        public void Remove(WarmSession s)
        {
            lock (_lock) { _sessions.Remove(s); }
            End(new List<WarmSession> { s }, null);
        }

        // Ends idle sessions that expired, died or spoke while idle.
        public void Tick(DateTime nowUtc)
        {
            List<WarmSession> end = new List<WarmSession>();
            lock (_lock)
            {
                foreach (WarmSession s in _sessions)
                    if (!s.Busy && (nowUtc >= s.IdleUntilUtc || !s.Alive)) end.Add(s);
                foreach (WarmSession s in end) _sessions.Remove(s);
            }
            End(end, "idle");
        }

        // Pause, update drain, exit: idle sessions end now; busy ones end with their job (not kept).
        public void EndIdle(string reason)
        {
            List<WarmSession> end = new List<WarmSession>();
            lock (_lock)
            {
                foreach (WarmSession s in _sessions)
                    if (!s.Busy) end.Add(s);
                foreach (WarmSession s in end) _sessions.Remove(s);
            }
            End(end, reason);
        }

        // Bridge exits: everything ends and the pool stays closed (a prewarm or job still starting cannot add).
        public void EndAll(string reason)
        {
            List<WarmSession> end;
            lock (_lock)
            {
                _closed = true;
                end = new List<WarmSession>(_sessions);
                _sessions.Clear();
            }
            End(end, reason, true);
        }

        private void End(List<WarmSession> sessions, string reason)
        {
            End(sessions, reason, false);
        }

        // The process is killed at once; waiting for it and deleting its folder go to the thread pool (Tick and pause run
        // on the UI timer), except at exit.
        private void End(List<WarmSession> sessions, string reason, bool wait)
        {
            foreach (WarmSession s in sessions)
            {
                if (reason != null && _log != null)
                    _log("Warm session of " + s.ChatId + " ended (" + reason + ").");
                s.Shutdown();
                WarmSession gone = s;
                if (wait) gone.Cleanup();
                else ThreadPool.QueueUserWorkItem(delegate { gone.Cleanup(); });
            }
        }
    }

    // What a successful warm-capable job leaves for a later prewarm of its chat.
    internal sealed class WarmRecipe
    {
        public JobRequest Request;
        public AgentProfile Agent;
        public ModeProfile Mode;
        public string Workspace;
        public Dictionary<string, string> Environment;
        public string SessionId;
        public DateTime Utc;
    }

    // A job's decision in RunAgent: attach to Session (Fresh = false) or start it (Fresh = true).
    internal sealed class WarmLaunch
    {
        public WarmSession Session;
        public bool Fresh;
        public string LeanPath;
        public string DevicesPath;
        public Dictionary<string, string> JobEnv;
    }

    internal sealed partial class BridgeApplicationContext
    {
        private readonly object _warmInit = new object();
        internal const string WarmPrewarmJobPrefix = "PREWARM-";   // placeholder device job of a prewarm: hello, never a call
        private WarmPool _warmPool;
        private string _warmRoot;
        private readonly ConcurrentDictionary<string, WarmRecipe> _warmRecipes =
            new ConcurrentDictionary<string, WarmRecipe>(StringComparer.Ordinal);
        private static readonly Regex WarmChatId = new Regex(@"\A[A-Za-z0-9_-]{1,80}\z");

        private WarmPool Warm
        {
            get
            {
                lock (_warmInit)
                {
                    if (_warmPool == null)
                    {
                        // Folders of an earlier Bridge process: their processes ended with it (job objects).
                        _warmRoot = Path.Combine(_localStateRoot, "warm");
                        try { if (Directory.Exists(_warmRoot)) Directory.Delete(_warmRoot, true); } catch { }
                        _warmPool = new WarmPool(Log);
                    }
                    return _warmPool;
                }
            }
        }

        private string NewWarmDir()
        {
            WarmPool unused = Warm;
            return Path.Combine(_warmRoot, Guid.NewGuid().ToString("N").Substring(0, 12));
        }

        private bool WarmRunAs
        {
            get { return _config.runAs != null && !String.IsNullOrWhiteSpace(_config.runAs.user); }
        }

        // Called by RunAgent for a Claude job once its launch is prepared (before the command line is fixed).
        private WarmLaunch WarmPrepare(string jobId, JobRequest request, AgentProfile agent, FollowupSink followupSink,
            string[] agentArgs, ProcessStartInfo psi, string localJobDir, string workspace, EventBatchWriter eventWriter)
        {
            string refusal = WarmRules.Refusal(request, JobRole.Of(request.environmentId, Modules.OwnerEnv), WarmRunAs,
                followupSink != null, WarmConfig.Idle(_config.warm));
            if (refusal == null && (_paused || _draining || _exiting)) refusal = "paused";
            if (refusal != null)
            {
                eventWriter.Write("bridge", "warm", WarmRules.Event(false, refusal, false));
                // vNEXT: this cold job continues the chat's session; a warm process of the chat would miss its turn
                WarmPool pool = _warmPool;
                if (refusal != "off" && pool != null && !String.IsNullOrEmpty(request.chatId))
                    pool.EndChat(request.chatId, "cold job: " + refusal);
                return null;
            }
            WarmLaunch launch = new WarmLaunch();
            launch.LeanPath = Path.Combine(localJobDir, "mcp-lean.json");
            launch.JobEnv = WarmRules.JobEnvironment(psi);
            launch.DevicesPath = Path.Combine(localJobDir, "mcp-devices.json"); // warm never runs under runAs
            string key = WarmKey(psi.FileName, agentArgs, launch.LeanPath, workspace, psi, agent, launch.DevicesPath, request);
            string sessionId = AgentRuntime.ConversationOperation(request) == "resume" ? request.conversation.sessionId : null;
            WarmSession s = Warm.Take(request.chatId, key, sessionId);
            if (s != null)
            {
                launch.Session = s; // RunWarm attaches it (or falls back to a cold --resume) and writes the event
                return launch;
            }
            s = new WarmSession(request.chatId, NewWarmDir());
            s.Key = key;
            launch.Session = s;
            launch.Fresh = true;
            eventWriter.Write("bridge", "warm", WarmRules.Event(false, sessionId == null ? "new session" : "cold", false));
            return launch;
        }

        private string WarmKey(string exe, string[] args, string leanPath, string workspace, ProcessStartInfo psi, AgentProfile agent,
            string devicesPath, JobRequest request)
        {
            Dictionary<string, string> env = new Dictionary<string, string>(StringComparer.Ordinal);
            List<string> extra = new List<string> { "MAX_MCP_OUTPUT_TOKENS" };
            if (agent.environment != null) extra.AddRange(agent.environment.Keys);
            foreach (string k in psi.EnvironmentVariables.Keys)
                if (k != null) env[k] = psi.EnvironmentVariables[k];
            string facts = WarmDeviceFacts(request);
            if (facts != null) facts += "|tools=" + WarmDeviceTools(request.devices, request.environmentId);
            return WarmRules.Key(exe, args, leanPath, workspace, env, extra, _config.agentDesktop, devicesPath, request.jobId, facts);
        }

        // 1.30.0: the tool names each device offers now (the proxies listed them once, at the process start): a device that
        // published new tools gives a new key, so the next job starts a process that sees them.
        private string WarmDeviceTools(List<string> devices, string environmentId)
        {
            StringBuilder sb = new StringBuilder();
            foreach (string id in devices.OrderBy(delegate(string x) { return x; }, StringComparer.Ordinal))
            {
                PairedDevice d;
                sb.Append(id).Append(':');
                if (_pairedDevices.TryGetValue(id, out d) && d != null)
                {
                    List<string> names = new List<string>();
                    System.Collections.IEnumerable all = (d.liveTools ?? d.tools) as System.Collections.IEnumerable;
                    try
                    {
                        if (all != null)
                            foreach (object t in all)
                            {
                                Dictionary<string, object> td = t as Dictionary<string, object>;
                                object name;
                                string ignored;
                                // as Hello lists them: tools of a module that is off for the environment are left out
                                if (td != null && td.TryGetValue("name", out name) && name is string &&
                                    Modules.Refusal((string)name, environmentId, false, d.IsWeb, out ignored) == null)
                                    names.Add((string)name);
                            }
                    }
                    catch (InvalidOperationException) { names.Add("<changing>"); } // replaced meanwhile: no match this time
                    names.Sort(StringComparer.Ordinal);
                    sb.Append(WarmRules.Hash(String.Join(",", names.ToArray())));
                }
                sb.Append(';');
            }
            return sb.ToString();
        }

        // 1.30.0: what a warm process of device jobs fixed at its start besides the arguments: the device tools it listed
        // (the hello of each proxy leaves out the tools the job denies).
        internal static string WarmDeviceFacts(JobRequest request)
        {
            if (request.devices == null || request.devices.Count == 0) return null;
            List<string> deny = request.deviceToolsDeny == null ? new List<string>() : request.deviceToolsDeny
                .Where(delegate(string x) { return !String.IsNullOrEmpty(x); })
                .Distinct(StringComparer.Ordinal)
                .OrderBy(delegate(string x) { return x; }, StringComparer.Ordinal).ToList();
            return "deny=" + String.Join(",", deny.ToArray());
        }

        // RunAgent's process part for a warm-capable job: starts the session or attaches the job to it, then waits for the
        // job's result (kept: the process stays) or for the process end (as the cold path).
        private AgentRunResult RunWarm(WarmLaunch launch, string jobId, JobRequest request, AgentProfile agent,
            ModeProfile modeProfile, string workspace, ProcessStartInfo psi, string[] agentArgs, FollowupSink followupSink,
            AgentStreamParser inspector, StreamWriter stdoutWriter, StreamWriter stderrWriter, object stdoutLock,
            object stderrLock, int timeoutMinutes, EventBatchWriter eventWriter, AgentRunResult result)
        {
            WarmSession s = launch.Session;
            bool kept = false;
            bool registered = false;
            WarmJobSink sink = new WarmJobSink();
            sink.JobId = jobId;
            sink.Stdout = delegate(string line)
            {
                try
                {
                    lock (stdoutLock) { stdoutWriter.WriteLine(line); }
                    inspector.Observe(line);
                    eventWriter.WriteClaudeOutput(line);
                }
                catch (Exception ex)
                {
                    Log("stdout event dropped for " + jobId + ": " + ex.Message);
                }
            };
            sink.Stderr = delegate(string line)
            {
                try
                {
                    lock (stderrLock) { stderrWriter.WriteLine(line); }
                    eventWriter.Write("agent", "stderr", line);
                }
                catch (Exception ex)
                {
                    Log("stderr event dropped for " + jobId + ": " + ex.Message);
                }
            };
            try
            {
                if (UpdatePauseRequested(jobId))
                    throw new UpdatePausedException();
                if (!launch.Fresh)
                {
                    // vNEXT: attached under the stdout lock; a session that spoke while idle, still has a background task
                    // or died before the prompt gives way to a cold start of the same session (--resume is in agentArgs).
                    string notUsed = s.TryAttach(sink);
                    if (notUsed == null)
                    {
                        s.WriteEnv(launch.JobEnv);
                        if (!s.Running)
                        {
                            s.Detach();
                            notUsed = "exited";
                        }
                    }
                    if (notUsed != null)
                    {
                        Log("Warm session of " + request.chatId + " not used for " + jobId + " (" + notUsed + "); cold start with --resume.");
                        Warm.Remove(s);
                        WarmSession cold = new WarmSession(request.chatId, NewWarmDir());
                        cold.Key = s.Key;
                        s = cold;
                        launch.Session = s;
                        launch.Fresh = true;
                        eventWriter.Write("bridge", "warm", WarmRules.Event(false, notUsed, false));
                    }
                    else
                    {
                        eventWriter.Write("bridge", "warm", WarmRules.Event(true, null, s.Prewarm));
                        Log("Job " + jobId + " runs in the warm session of " + request.chatId + " (session " + s.SessionId + ").");
                        launch.JobEnv = null;
                    }
                }
                if (launch.Fresh)
                {
                    s.WriteEnv(launch.JobEnv);
                    s.ProjectsRoot = ClaudeProjectsRoot(psi);
                    s.Workspace = workspace;
                    Dictionary<string, string> snapshot = WarmEnvSnapshot(psi);
                    string[] args = s.Relocate(s.Relocate(agentArgs, launch.LeanPath), launch.DevicesPath);
                    if (Array.IndexOf(agentArgs, launch.DevicesPath) >= 0)
                        s.BindDeviceConfig(Path.Combine(s.Dir, Path.GetFileName(launch.DevicesPath)));
                    s.PrepareStart(psi);
                    psi.Arguments = CommandLine.Build(args);
                    string agentCommand = psi.FileName + " " + psi.Arguments;
                    bool hiddenDesktop = AgentDesktop.Wrap(psi, _config.agentDesktop,
                        Process.GetCurrentProcess().MainModule.FileName, Log);
                    s.Attach(sink);
                    Log("Starting " + request.agent + " for " + jobId + " (warm-capable)" +
                        (hiddenDesktop ? " on desktop " + AgentDesktop.Name : "") + ": " + agentCommand);
                    if (!Warm.Add(s))
                        throw new InvalidOperationException("Bridge is exiting; " + jobId + " not started.");
                    s.Start(psi);
                    launch.JobEnv = snapshot; // the recipe keeps the full environment of the launch
                }

                if (!_runningJobObjects.TryAdd(jobId, s.JobObject))
                    throw new InvalidOperationException("Could not register Windows Job Object for " + jobId + ".");
                registered = true;
                _followupSinks[jobId] = followupSink;

                // A failed write has an unknown outcome (part of the line may have reached the process): the job fails as on
                // the cold path, the prompt is never written twice.
                try
                {
                    s.WriteLine(FollowupSink.UserLine(BuildAgentPrompt(request)));
                    followupSink.Open(s.FollowupStdin());
                }
                catch (IOException)
                {
                    if (!_cancelRequested.ContainsKey(jobId) && !UpdatePauseRequested(jobId))
                        throw;
                }

                long timeoutMsLong = (long)timeoutMinutes * 60L * 1000L;
                int timeoutMs = timeoutMsLong > Int32.MaxValue ? Int32.MaxValue : (int)timeoutMsLong;
                Process process = s.Process;
                bool exited = false;
                bool closing = false;
                bool resultSeen = false; // the result came and the process may stay; kept only when Park says so
                Stopwatch watch = Stopwatch.StartNew();
                while (!exited && watch.ElapsedMilliseconds < timeoutMs)
                {
                    exited = process.WaitForExit(500);
                    ReadGuard.ForwardEvents(s.GuardEventsDir, eventWriter);
                    if (!closing && inspector.FinalSeen)
                    {
                        // Follow-ups written from now on are "late" (the next message); the stream itself stays open.
                        followupSink.Close();
                        string notKept = WarmNotKept(jobId, inspector, followupSink, s);
                        if (notKept == null)
                        {
                            resultSeen = true;
                            break;
                        }
                        Log("Warm session of " + request.chatId + " not kept after " + jobId + ": " + notKept + ".");
                        s.CloseStdin();
                        closing = true;
                    }
                    if (_cancelRequested.ContainsKey(jobId))
                    {
                        eventWriter.Write("bridge", "cancel_requested", "Cancellation requested; terminating process tree.");
                        s.Kill(4);
                        process.WaitForExit(5000);
                        exited = true;
                        break;
                    }
                    if (UpdatePauseRequested(jobId) && !inspector.FinalSeen)
                    {
                        eventWriter.Write("bridge", "update_pause", "Bridge update: stopping the agent; the job continues after the restart.");
                        result.stoppedForUpdate = true;
                        s.Kill(4);
                        process.WaitForExit(5000);
                        exited = true;
                        break;
                    }
                }

                if (resultSeen)
                {
                    // Every line up to the result went to this job; later ones are the next job's.
                    s.Detach();
                    // final: what the writer cannot take now goes to unsent, never to the next job
                    ReadGuard.ForwardEvents(s.GuardEventsDir, eventWriter, true);
                    result.exitCode = 0;
                    result.outputDrained = true;
                    FinishAgentResult(result, inspector.Snapshot(), agent);
                    WarmCost(result, s);
                    if (!String.IsNullOrEmpty(result.sessionId)) s.SessionId = result.sessionId;
                    s.Prewarm = false;
                    kept = result.error == null && result.structuredSuccess &&
                           Warm.Park(s, WarmConfig.Idle(_config.warm), WarmConfig.Max(_config.warm), DateTime.UtcNow);
                    if (kept)
                    {
                        s.StampTranscript(300, 3000);
                        Log("Warm session of " + request.chatId + " kept after " + jobId + " (session " + s.SessionId + ").");
                    }
                    WarmRemember(request, agent, modeProfile, workspace, launch.JobEnv, result);
                    return result;
                }

                if (!exited)
                {
                    result.timedOut = true;
                    result.error = "Agent exceeded timeout of " + timeoutMinutes + " minutes.";
                    eventWriter.Write("bridge", "timeout", result.error);
                    s.Kill(2);
                    process.WaitForExit(5000);
                }
                else if (s.JobObject != null)
                {
                    s.JobObject.Terminate(0);
                }

                int drainTimeoutMs = Math.Max(1, _config.outputDrainTimeoutSeconds) * 1000;
                Stopwatch drainWatch = Stopwatch.StartNew();
                bool stdoutDrained = s.StdoutClosed.WaitOne(drainTimeoutMs);
                int remainingDrainMs = Math.Max(0, drainTimeoutMs - (int)Math.Min(Int32.MaxValue, drainWatch.ElapsedMilliseconds));
                bool stderrDrained = s.StderrClosed.WaitOne(remainingDrainMs);
                result.outputDrained = stdoutDrained && stderrDrained;
                if (!result.outputDrained)
                {
                    result.error = "Agent output was not drained within " + _config.outputDrainTimeoutSeconds + " seconds.";
                    eventWriter.Write("bridge", "output_drain_timeout", result.error);
                }
                if (!process.HasExited)
                {
                    s.Kill(3);
                    process.WaitForExit(5000);
                }
                s.Detach();
                ReadGuard.ForwardEvents(s.GuardEventsDir, eventWriter, true);
                result.exitCode = process.HasExited && !result.timedOut ? process.ExitCode : -2;
                FinishAgentResult(result, inspector.Snapshot(), agent);
                WarmCost(result, s);
                if (result.error == null && result.structuredSuccess)
                    WarmRemember(request, agent, modeProfile, workspace, launch.JobEnv, result);
                return result;
            }
            finally
            {
                if (!kept)
                {
                    s.Detach();
                    Warm.Remove(s);
                }
                if (registered)
                {
                    WindowsJobObject removed;
                    _runningJobObjects.TryRemove(jobId, out removed);
                }
                FollowupSink removedSink;
                _followupSinks.TryRemove(jobId, out removedSink);
                followupSink.Close();
                RevokeAppGrant(jobId);
            }
        }

        // null = the process may wait for the next message.
        private string WarmNotKept(string jobId, AgentStreamParser inspector, FollowupSink followupSink, WarmSession s)
        {
            if (followupSink.Delivered > 0) return "follow-up";
            if (!inspector.Snapshot().success) return "result failed";
            if (s.BackgroundTasks || s.TasksStarted) return "background tasks";
            if (_paused || _draining || _exiting || UpdatePauseRequested(jobId)) return "paused";
            if (WarmConfig.Idle(_config.warm) <= 0) return "off";
            return null;
        }

        internal static void WarmCost(AgentRunResult result, WarmSession s)
        {
            if (result.usage == null || !result.usage.costUsd.HasValue) return;
            double total = result.usage.costUsd.Value;
            result.usage.costUsd = Math.Max(0, total - s.CostBase);
            s.CostBase = Math.Max(s.CostBase, total);
        }

        // Claude keeps transcripts in <CLAUDE_CONFIG_DIR or ~/.claude>/projects.
        private static string ClaudeProjectsRoot(ProcessStartInfo psi)
        {
            string config = psi.EnvironmentVariables["CLAUDE_CONFIG_DIR"];
            if (String.IsNullOrEmpty(config))
            {
                string profile = psi.EnvironmentVariables[Environment.OSVersion.Platform == PlatformID.Win32NT ? "USERPROFILE" : "HOME"];
                if (String.IsNullOrEmpty(profile)) profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                if (String.IsNullOrEmpty(profile)) return null;
                config = Path.Combine(profile, ".claude");
            }
            return Path.Combine(config, "projects");
        }

        private static Dictionary<string, string> WarmEnvSnapshot(ProcessStartInfo psi)
        {
            Dictionary<string, string> env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (string k in psi.EnvironmentVariables.Keys)
                if (k != null) env[k] = psi.EnvironmentVariables[k];
            return env;
        }

        // The launch of the chat's last successful job, for a prewarm. An attached job keeps the recipe of the start.
        private void WarmRemember(JobRequest request, AgentProfile agent, ModeProfile modeProfile, string workspace,
            Dictionary<string, string> env, AgentRunResult result)
        {
            if (String.IsNullOrEmpty(result.sessionId) || String.IsNullOrEmpty(request.chatId)) return;
            WarmRecipe old;
            _warmRecipes.TryGetValue(request.chatId, out old);
            if (env == null && old == null) return;
            WarmRecipe r = new WarmRecipe();
            r.Request = request;
            r.Agent = agent;
            r.Mode = modeProfile;
            r.Workspace = workspace;
            r.Environment = env ?? old.Environment;
            r.SessionId = result.sessionId;
            r.Utc = DateTime.UtcNow;
            _warmRecipes[request.chatId] = r;
            if (_warmRecipes.Count > 50)
            {
                foreach (KeyValuePair<string, WarmRecipe> p in _warmRecipes.OrderBy(delegate(KeyValuePair<string, WarmRecipe> x) { return x.Value.Utc; }).Take(10).ToList())
                {
                    WarmRecipe gone;
                    _warmRecipes.TryRemove(p.Key, out gone);
                }
            }
        }

        // UI timer, once a second.
        private void WarmTick()
        {
            WarmPool pool = _warmPool;
            if (pool == null) return;
            if (_paused || _draining || _exiting) pool.EndIdle("paused");
            else pool.Tick(DateTime.UtcNow);
        }

        private void WarmEndAll()
        {
            WarmPool pool = _warmPool;
            if (pool != null) pool.EndAll("exit");
        }

        // job_wait {"prewarm": ["CHAT-..."]}: the user opened the chat or started typing.
        private void WarmPrewarmRequested(object value)
        {
            object[] chats = value as object[];
            if (chats == null) return;
            int n = 0;
            foreach (object o in chats)
            {
                string chatId = o as string;
                if (chatId == null || !WarmChatId.IsMatch(chatId) || ++n > 5) continue;
                string id = chatId;
                ThreadPool.QueueUserWorkItem(delegate { WarmPrewarm(id); });
            }
        }

        private void WarmPrewarm(string chatId)
        {
            try
            {
                int minutes = WarmConfig.Prewarm(_config.warm);
                if (minutes <= 0 || WarmConfig.Idle(_config.warm) <= 0 || _paused || _draining || _exiting || WarmRunAs) return;
                WarmRecipe r;
                if (!_warmRecipes.TryGetValue(chatId, out r) || (DateTime.UtcNow - r.Utc).TotalHours > 12) return;
                WarmPool pool = Warm;
                if (pool.HasChat(chatId) || pool.Count >= WarmConfig.Max(_config.warm)) return;

                JobRequest req = r.Request.ShallowCopy();
                req.conversation = new ConversationRequest { operation = "resume", sessionId = r.SessionId };
                AgentRuntime runtime = AgentRuntime.Get(r.Agent.outputProtocol);
                WarmSession s = new WarmSession(chatId, NewWarmDir());
                string lean = null;
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = ResolveExecutable(r.Agent.executable);
                psi.WorkingDirectory = r.Workspace;
                psi.UseShellExecute = false;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.RedirectStandardInput = true;
                psi.CreateNoWindow = true;
                psi.StandardOutputEncoding = new UTF8Encoding(false);
                psi.StandardErrorEncoding = new UTF8Encoding(false);
                psi.EnvironmentVariables.Clear();
                foreach (KeyValuePair<string, string> p in r.Environment) psi.EnvironmentVariables[p.Key] = p.Value;
                psi.EnvironmentVariables["AIWB_JOB_ID"] = "";
                // the arguments in RunAgent's order: stream input, devices, partial messages, lean MCP
                string[] args = runtime.BuildArguments(r.Agent, r.Mode, req, runtime.UsesCloudDeniedTools ? CloudDeniedTools() : null);
                args = FollowupSink.AddStreamInput(args);
                string devices = null;
                // 1.30.0: until the pool holds it, any way out (also an exception) disposes the session: its folder and
                // the placeholder device job end with it
                bool added = false;
                try
                {
                    if (req.devices != null && req.devices.Count > 0)
                    {
                        // 1.30.0: a placeholder device job lets the proxies say hello (list their tools) at the start; it
                        // takes no calls (ExecuteDeviceCall) and ends with the session. A job attached later is the
                        // proxies' job (the env file).
                        req.jobId = WarmPrewarmJobPrefix + Guid.NewGuid().ToString("N").Substring(0, 12);
                        string placeholder = req.jobId;
                        s.Ended = delegate { EndDeviceJob(placeholder); };
                        devices = Path.Combine(s.Dir, "mcp-devices.json");
                        args = AddDeviceArguments(runtime, req, s.Dir, args, psi);
                        if (Array.IndexOf(args, devices) < 0) return;
                    }
                    args = ClaudeAgentRuntime.AddPartialArguments(args);
                    if (ClaudeAgentRuntime.UseLean(req, _config.claudeMcp, false))
                    {
                        // the job's launch had the lean config: a prewarm without it would never match (a wasted process)
                        lean = Path.Combine(s.Dir, "mcp-lean.json");
                        if (!WriteLeanMcp(psi, r.Workspace, lean, "prewarm of " + chatId)) return;
                        args = ClaudeAgentRuntime.AddMcpConfig(args, lean, true);
                    }
                    s.Key = WarmKey(psi.FileName, args, lean, r.Workspace, psi, r.Agent, devices, req);
                    if (devices != null) s.BindDeviceConfig(devices); // after the key: the key never holds the env file
                    s.SessionId = r.SessionId;
                    s.ProjectsRoot = ClaudeProjectsRoot(psi);
                    s.Workspace = r.Workspace;
                    s.Prewarm = true;
                    Dictionary<string, string> env = WarmRules.JobEnvironment(psi);
                    // the proxies' hello at the start; tools and hooks keep an empty AIWB_JOB_ID (no job yet), and the
                    // first job's WriteEnv drops this variable
                    if (devices != null) env["AIWB_DEVICE_JOB"] = req.jobId;
                    s.WriteEnv(env);
                    s.PrepareStart(psi);
                    psi.Arguments = CommandLine.Build(args);
                    AgentDesktop.Wrap(psi, _config.agentDesktop, Process.GetCurrentProcess().MainModule.FileName, Log);
                    if (_paused || _draining || _exiting || pool.HasChat(chatId)) return;
                    added = pool.Add(s);
                    if (!added) return;
                }
                finally
                {
                    if (!added) s.Dispose();
                }
                try
                {
                    s.Start(psi);
                }
                catch
                {
                    pool.Remove(s);
                    throw;
                }
                if (pool.Park(s, minutes, WarmConfig.Max(_config.warm), DateTime.UtcNow))
                {
                    s.StampTranscript(1000, 15000); // a starting process may still touch its transcript
                    Log("Prewarmed Claude for " + chatId + " (session " + r.SessionId + ").");
                }
            }
            catch (Exception ex)
            {
                LogThrottled("warm-prewarm", "Prewarm of " + chatId + " failed: " + ex.Message);
            }
        }
    }
}
