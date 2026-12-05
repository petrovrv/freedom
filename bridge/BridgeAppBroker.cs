// SPDX-License-Identifier: AGPL-3.0-or-later
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace AiWorkbenchBridge
{
    /*
     * APP BROKER (v1.25.0)
     * ====================
     * app_list / app_action / obj_* of the aiwb-tools MCP server (toolbox apps.py) are db.php host ops: they need
     * the host key (Credential Manager aiwb/co-push) and the job id; the server takes environment, chat and rights
     * from the job's row. A household member's job may not read the owner's keyring (JobRole, v1.18.0), so its
     * app tools had no way to the server. Bridge now passes such a job two values:
     *
     *   AIWB_APP_PIPE    name of this local pipe (only this Windows user / runAs user, no network clients)
     *   AIWB_JOB_NONCE   random value made for this one job run, forgotten when the agent process ends
     *
     * apps.py sends one JSON line {jobId, nonce, op, params}; Bridge checks that jobId is a running job of this host
     * with that nonce and op is an app op, sets jobId itself and calls db.php with its own key. The member process
     * never sees the key and can act only as its own job (the server applies that job's environment and rights).
     * Same Windows account: a barrier like the rest of JobRole, not isolation.
     *
     * C# 5 / .NET Framework 4: no string interpolation, no ?. operator.
     */
    internal sealed partial class BridgeApplicationContext
    {
        // db.php host ops apps.py uses; anything else is refused before it reaches the site
        private static readonly HashSet<string> AppBrokerOps = new HashSet<string>(StringComparer.Ordinal)
        {
            "app_list", "app_action", "app_action_status",
            "app_relay_status", "app_relay_call", "app_relay_propose", "app_relay_result",
            "obj_job_get", "obj_job_search", "obj_job_about", "catalog_job_list"
        };

        private const int AppBrokerMaxLine = 2 * 1024 * 1024;
        private const int AppBrokerTimeoutMs = 45000;

        private readonly ConcurrentDictionary<string, string> _appGrants =
            new ConcurrentDictionary<string, string>(StringComparer.Ordinal);
        private Thread _appPipeThread;

        internal string AppPipeName { get { return "AIWorkbench.Bridge.Apps." + _config.hostId; } }

        // Called for a member job before its agent starts; the grant lives until RevokeAppGrant in RunAgent's finally.
        private void GrantAppBroker(System.Diagnostics.ProcessStartInfo psi, string jobId)
        {
            if (String.IsNullOrEmpty(jobId) || _config.dbQueue == null || String.IsNullOrEmpty(_config.dbQueue.url))
                return;
            EnsureAppPipe();
            byte[] raw = new byte[32];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create())
                rng.GetBytes(raw);
            string nonce = Convert.ToBase64String(raw).TrimEnd('=').Replace('+', '-').Replace('/', '_');
            _appGrants[jobId] = nonce;
            psi.EnvironmentVariables["AIWB_APP_PIPE"] = AppPipeName;
            psi.EnvironmentVariables["AIWB_JOB_NONCE"] = nonce;
        }

        private void RevokeAppGrant(string jobId)
        {
            string ignored;
            if (!String.IsNullOrEmpty(jobId))
                _appGrants.TryRemove(jobId, out ignored);
        }

        private void EnsureAppPipe()
        {
            lock (_appGrants)
            {
                if (_appPipeThread != null)
                    return;
                _appPipeThread = StartThread("app-pipe", AppPipeLoop);
            }
        }

        private void AppPipeLoop()
        {
            while (!_exiting)
            {
                NamedPipeServerStream server = null;
                try
                {
#if NET8_0_OR_GREATER
                    server = OperatingSystem.IsWindows()
                        ? NamedPipeServerStreamAcl.Create(AppPipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                            PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, BuildPipeSecurity())
                        : new NamedPipeServerStream(AppPipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly, 65536, 65536);
#else
                    server = new NamedPipeServerStream(AppPipeName, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, BuildPipeSecurity());
#endif
                    server.WaitForConnection();
                    NamedPipeServerStream connected = server;
                    server = null;
                    Thread t = new Thread(delegate() { ServeAppBroker(connected); });
                    t.IsBackground = true;
                    t.Name = "app-pipe-conn";
                    t.Start();
                }
                catch (Exception ex)
                {
                    Log("App pipe: " + ex.Message);
                    if (server != null)
                        server.Dispose();
                    Thread.Sleep(1000);
                }
            }
        }

        private void ServeAppBroker(NamedPipeServerStream pipe)
        {
            // own thread: nothing may escape and end the Bridge process
            StreamReader reader = null;
            StreamWriter writer = null;
            try
            {
                reader = new StreamReader(pipe, new UTF8Encoding(false));
                writer = new StreamWriter(pipe, new UTF8Encoding(false));
                writer.AutoFlush = true;
                string line = ReadBoundedLine(reader, AppBrokerMaxLine);
                if (line == null)
                    return;
                writer.WriteLine(JsonUtil.Serialize(HandleAppBroker(line)));
            }
            catch (IOException)
            {
                // client gone
            }
            catch (Exception ex)
            {
                Log("App broker session: " + ex.Message);
            }
            finally
            {
                try { if (writer != null) writer.Dispose(); } catch (Exception) { }
                try { if (reader != null) reader.Dispose(); } catch (Exception) { }
                try { pipe.Dispose(); } catch (Exception) { }
            }
        }

        private static string ReadBoundedLine(StreamReader reader, int max)
        {
            StringBuilder sb = new StringBuilder();
            int c;
            while ((c = reader.Read()) >= 0)
            {
                if (c == '\n')
                    return sb.ToString().TrimEnd('\r');
                if (sb.Length >= max)
                    throw new InvalidDataException("request too long");
                sb.Append((char)c);
            }
            return sb.Length == 0 ? null : sb.ToString();
        }

        internal Dictionary<string, object> HandleAppBroker(string line)
        {
            Dictionary<string, object> msg = null;
            try { msg = JsonUtil.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { }
            if (msg == null)
                return AppBrokerFail(400, "bad request");
            string jobId = msg.ContainsKey("jobId") ? msg["jobId"] as string : null;
            string nonce = msg.ContainsKey("nonce") ? msg["nonce"] as string : null;
            string op = msg.ContainsKey("op") ? msg["op"] as string : null;
            Dictionary<string, object> args = msg.ContainsKey("params") ? msg["params"] as Dictionary<string, object> : null;
            string expected;
            if (String.IsNullOrEmpty(jobId) || String.IsNullOrEmpty(nonce) || !_appGrants.TryGetValue(jobId, out expected) ||
                !FixedTimeEquals(expected, nonce))
                return AppBrokerFail(403, "not a running job of this host");
            if (op == null || !AppBrokerOps.Contains(op))
                return AppBrokerFail(400, "not an app operation");
            if (args == null)
                args = new Dictionary<string, object>();
            Dictionary<string, object> body = new Dictionary<string, object>(args);
            body.Remove("op");
            body["jobId"] = jobId;   // the verified job, never a value of the caller's params
            try
            {
                Dictionary<string, object> res = DbqCall(op, body, true, AppBrokerTimeoutMs);
                Dictionary<string, object> r = new Dictionary<string, object>();
                r["status"] = 200;
                r["body"] = res;
                return r;
            }
            catch (InvalidOperationException ex)
            {
                // DbqCall: "HTTP <code> <text>" for an answer of the site, anything else = no answer
                string m = ex.Message ?? "";
                int code;
                if (m.StartsWith("HTTP ", StringComparison.Ordinal) && m.Length >= 8 && Int32.TryParse(m.Substring(5, 3), out code))
                    return AppBrokerFail(code, m.Length > 9 ? m.Substring(9) : "");
                Log("App broker " + op + " for " + jobId + ": " + m);
                return AppBrokerFail(502, "site call failed");
            }
            catch (Exception ex)
            {
                Log("App broker " + op + " for " + jobId + ": " + ex.Message);
                return AppBrokerFail(502, "site not reachable");
            }
        }

        private static Dictionary<string, object> AppBrokerFail(int status, string error)
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["status"] = status;
            r["error"] = error;
            return r;
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            byte[] x = Encoding.UTF8.GetBytes(a ?? "");
            byte[] y = Encoding.UTF8.GetBytes(b ?? "");
            int diff = x.Length ^ y.Length;
            for (int i = 0; i < x.Length && i < y.Length; i++)
                diff |= x[i] ^ y[i];
            return diff == 0;
        }
    }
}
