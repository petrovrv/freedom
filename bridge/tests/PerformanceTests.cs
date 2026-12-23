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
        static string Partial(string type, string extra)
        {
            return "{\"type\":\"stream_event\",\"event\":{\"type\":\"" + type + "\"" + extra + "}}";
        }

        static void TestBridgePerformance()
        {
            const string g = "performance";
            string dir = Path.Combine(Path.GetTempPath(), "bridge-performance-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try
            {
                ClaudeMcpConfig defaults = new ClaudeMcpConfig();
                Check(g, "lean default", "True", ClaudeAgentRuntime.UseLean(new JobRequest(), null).ToString());
                Check(g, "full request", "False", ClaudeAgentRuntime.UseLean(new JobRequest { fullTools = true }, defaults).ToString());
                Check(g, "full config", "False", ClaudeAgentRuntime.UseLean(new JobRequest(), new ClaudeMcpConfig { mode = "full" }).ToString());
                Check(g, "isolated", "False", ClaudeAgentRuntime.UseLean(new JobRequest { permissions = new PermissionsRequest { files = "isolated" } }, defaults).ToString());
                string workspace = Path.Combine(dir, "project");
                var server = new Dictionary<string, object> { { "command", "test-command" } };
                var projectServers = new Dictionary<string, object> { { "keep-me", server }, { "drop-me", server } };
                var projects = new Dictionary<string, object> { { workspace, new Dictionary<string, object> { { "mcpServers", projectServers } } } };
                File.WriteAllText(Path.Combine(dir, ".claude.json"), JsonUtil.Serialize(new Dictionary<string, object> {
                    { "mcpServers", new Dictionary<string, object> { { "aiwb-tools", server } } }, { "projects", projects } }));
                string config = Path.Combine(dir, "mcp-lean.json");
                ClaudeAgentRuntime.WriteLeanConfig(dir, workspace, config, defaults);
                string content = File.ReadAllText(config);
                Check(g, "user server", "True", content.Contains("aiwb-tools").ToString());
                Check(g, "project default excluded", "False", content.Contains("keep-me").ToString());
                ClaudeAgentRuntime.WriteLeanConfig(dir, Path.Combine(workspace, "scratch"), config, new ClaudeMcpConfig { keep = new[] { "keep-me" } });
                content = File.ReadAllText(config);
                Check(g, "project kept", "True", content.Contains("keep-me").ToString());
                Check(g, "other project server excluded", "False", content.Contains("drop-me").ToString());
                ClaudeAgentRuntime.WriteLeanConfig(dir, workspace + "-other", config, new ClaudeMcpConfig { keep = new[] { "keep-me" } });
                Check(g, "sibling not project", "False", File.ReadAllText(config).Contains("keep-me").ToString());
                File.WriteAllText(Path.Combine(dir, ".claude.json"), "{}");
                ClaudeAgentRuntime.WriteLeanConfig(dir, workspace, config, defaults);
                Check(g, "read afresh", "{\"mcpServers\":{}}", File.ReadAllText(config));
                File.Delete(Path.Combine(dir, ".claude.json"));
                ClaudeAgentRuntime.WriteLeanConfig(dir, workspace, config, defaults);
                Check(g, "missing profile", "{\"mcpServers\":{}}", File.ReadAllText(config));
                string[] args = ClaudeAgentRuntime.AddMcpConfig(new[] { "-p", "--allowedTools", "Read,mcp__aiwb-tools", "--mcp-config", "device.json", "-" }, config, true);
                Check(g, "stdin terminated", "--verbose -", String.Join(" ", args.Skip(args.Length - 2)));
                Check(g, "both MCP configs", "2", args.Count(a => a == "--mcp-config").ToString());
                Check(g, "homehub allowedTools", "True", args.Contains("Read,mcp__aiwb-tools").ToString());
                args = ClaudeAgentRuntime.AddPartialArguments(args);
                args = ClaudeAgentRuntime.AddPartialArguments(args);
                Check(g, "partial once", "1", args.Count(a => a == "--include-partial-messages").ToString());

                Check(g, "long poll default", "True", new DbQueueConfig().longPoll.ToString());
                Check(g, "wait first failure", "60", BridgeApplicationContext.DbqWaitBackoff(1).ToString());
                Check(g, "wait second failure", "60", BridgeApplicationContext.DbqWaitBackoff(2).ToString());
                Check(g, "wait third failure", "600", BridgeApplicationContext.DbqWaitBackoff(3).ToString());

                List<JobEvent> events = new List<JobEvent>();
                using (EventBatchWriter writer = new EventBatchWriter(Path.Combine(dir, "events"), 60, 65536, 1048576, null))
                {
                    writer.OnBatchWritten = delegate(EventBatch batch) { events.AddRange(batch.events); };
                    writer.WriteClaudeOutput(Partial("message_start", ",\"message\":{\"id\":\"m1\"}"));
                    for (int i = 0; i < 100; i++)
                        writer.WriteClaudeOutput(Partial("content_block_delta", ",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"x\"}"));
                    writer.WriteClaudeOutput(Partial("content_block_delta", ",\"index\":1,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"hidden\"}"));
                    writer.WriteClaudeOutput(Partial("content_block_delta", ",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{}\"}"));
                    writer.WriteClaudeOutput(Partial("content_block_stop", ",\"index\":0"));
                    writer.WriteClaudeOutput("{\"type\":\"assistant\",\"message\":{\"id\":\"m1\",\"content\":[]}}");
                }
                Check(g, "100 tokens coalesced, control suppressed", "2", events.Count.ToString());
                Check(g, "delta envelope", "agent/stdout", events[0].source + "/" + events[0].type);
                var data = (Dictionary<string, object>)JsonUtil.DeserializeObject(events[0].content);
                Check(g, "delta type", "text_delta", (string)data["type"]);
                Check(g, "delta id", "m1", (string)data["msgId"]);
                Check(g, "delta index", "0", Convert.ToString(data["index"]));
                Check(g, "added text", new string('x', 100), (string)data["text"]);
                Check(g, "full assistant follows", "True", events[1].content.Contains("assistant").ToString());

                using (ManualResetEvent flushed = new ManualResetEvent(false))
                using (EventBatchWriter writer = new EventBatchWriter(Path.Combine(dir, "timed"), 60, 65536, 1048576, null))
                {
                    List<long> times = new List<long>();
                    Stopwatch clock = Stopwatch.StartNew();
                    writer.OnBatchWritten = delegate(EventBatch batch) { lock (times) { times.Add(clock.ElapsedMilliseconds); } flushed.Set(); };
                    writer.WriteClaudeOutput(Partial("message_start", ",\"message\":{\"id\":\"timed\"}"));
                    writer.WriteClaudeOutput(Partial("content_block_delta", ",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"a\"}"));
                    Check(g, "lone token flush under 500ms", "True", flushed.WaitOne(500).ToString());
                    for (int i = 0; i < 100; i++)
                    {
                        writer.WriteClaudeOutput(Partial("content_block_delta", ",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"b\"}"));
                        Thread.Sleep(10);
                    }
                    lock (times)
                    {
                        Check(g, "streaming batches observed", "True", (times.Count >= 3).ToString());
                        // Callback times include the batch file write, so single gaps jitter; the 350 ms throttle bounds the rate.
                        long span = times[times.Count - 1] - times[0];
                        List<long> gaps = times.Skip(1).Select((t, i) => t - times[i]).ToList();
                        bool bounded = gaps.All(d => d >= 100) && (times.Count - 1) * 330 <= span + 250;
                        Check(g, "at most 3 per second", "True", bounded ? "True" : String.Join(",", gaps.Select(d => d.ToString()).ToArray()));
                    }
                }

                events.Clear();
                var parser = new ClaudeStreamParser();
                using (EventBatchWriter writer = new EventBatchWriter(Path.Combine(dir, "sample"), 60, 65536, 1048576, null))
                {
                    writer.OnBatchWritten = delegate(EventBatch batch) { events.AddRange(batch.events); };
                    foreach (string line in File.ReadAllLines(Path.Combine("tests", "samples", "claude-partial.jsonl")))
                    { parser.Observe(line); writer.WriteClaudeOutput(line); }
                }
                var snapshot = parser.Snapshot();
                Check(g, "partial final result", "pong", snapshot.finalResponse);
                Check(g, "partial session", "test-session", snapshot.sessionId);
                Check(g, "partial success", "True", snapshot.success.ToString());
                Check(g, "partial usage", "True", (snapshot.usage != null && snapshot.usage.outputTokens > 0).ToString());
                Check(g, "partial limits", "True", (snapshot.limits != null).ToString());
                Check(g, "no raw stream events", "False", events.Any(e => e.content.Contains("stream_event")).ToString());
                parser.NoteFollowup();
                parser.Observe("{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"followup\"}");
                Check(g, "followup retained", "True", parser.Snapshot().finalResponse.Contains("pong").ToString());
                Check(g, "followup appended", "True", parser.Snapshot().finalResponse.Contains("followup").ToString());
            }
            finally { Directory.Delete(dir, true); }
        }
    }
}
