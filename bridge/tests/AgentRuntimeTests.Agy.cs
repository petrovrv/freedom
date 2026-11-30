// SPDX-License-Identifier: AGPL-3.0-or-later
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using AiWorkbenchBridge;

namespace AiWorkbenchBridge.Tests
{
    // Bridge 1.22.0: Antigravity CLI (agy) runtime. It is newer than the frozen 1.3.5 code, so it has no legacy
    // comparison: the parser is checked against the real streams in samples\agy-*.jsonl, the command line against
    // expected strings.
    internal static partial class AgentRuntimeTests
    {
        static AgentInspectionSnapshot AgySnapshot(List<string> dirs, string file)
        {
            foreach (string dir in dirs)
            {
                string path = Path.Combine(dir, file);
                if (!File.Exists(path)) continue;
                AgentStreamParser parser = AgentRuntime.Get("agy-stream-json").CreateParser(new AgentProfile(), new JobRequest());
                foreach (string line in File.ReadAllLines(path, Encoding.UTF8)) parser.Observe(line);
                return parser.Snapshot();
            }
            return null;
        }

        static string AgyArgs(AgentProfile agent, JobRequest req)
        {
            return Run(delegate { return AgentRuntime.Get(agent.outputProtocol).BuildArguments(agent, null, req, null); }).Replace("\u001f", " ");
        }

        static string Tokens(UsageRecord u)
        {
            return u.inputTokens + "/" + u.cachedInputTokens + "/" + u.outputTokens + "/" + u.reasoningOutputTokens;
        }

        static void TestAgy(List<string> samples, List<string> configs)
        {
            AgentInspectionSnapshot s = AgySnapshot(samples, "agy-success.jsonl");
            if (s == null) { Check("agy", "samples present", "agy-success.jsonl", "<missing>"); return; }
            Check("agy", "success: finalSeen", "True", s.finalSeen.ToString());
            Check("agy", "success: success", "True", s.success.ToString());
            Check("agy", "success: sessionId", "32b292b1-8979-4322-b823-ead2dbd081d0", s.sessionId);
            Check("agy", "success: finalResponse", "pong", s.finalResponse);
            Check("agy", "success: model", "gemini-3.8-flash", s.modelReported);
            Check("agy", "success: tokens", "9057/0/1/0", Tokens(s.usage));
            Check("agy", "success: turns", "1", s.usage.numTurns.ToString());

            s = AgySnapshot(samples, "agy-tools.jsonl");
            Check("agy", "tools: success", "True", s.success.ToString());
            Check("agy", "tools: finalResponse", "done", s.finalResponse);
            Check("agy", "tools: usage is the sum of the steps", "12054/7797/93/46", Tokens(s.usage));

            // result.usage of a resumed turn is cumulative (11304 = 9057 of the first turn + 2247); the job counts its own turn
            s = AgySnapshot(samples, "agy-resume.jsonl");
            Check("agy", "resume: success", "True", s.success.ToString());
            Check("agy", "resume: same conversation", "32b292b1-8979-4322-b823-ead2dbd081d0", s.sessionId);
            Check("agy", "resume: finalResponse", "again", s.finalResponse);
            Check("agy", "resume: tokens of this turn only", "2247/7016/1/0", Tokens(s.usage));
            Check("agy", "resume: turns of this job only", "1", s.usage.numTurns.ToString());

            s = AgySnapshot(samples, "agy-error.jsonl");
            Check("agy", "error: finalSeen", "True", s.finalSeen.ToString());
            Check("agy", "error: not success", "False", s.success.ToString());
            Check("agy", "error: raw text kept for the server", "True", (s.failureMessage ?? "").StartsWith("invalid model selection").ToString());
            Check("agy", "error: cause reaches agentErrorMessages", "True", (s.errorMessages.Count == 1 && s.errorMessages[0].StartsWith("invalid model selection")).ToString());
            Check("agy", "error: no session", "None", String.IsNullOrEmpty(s.sessionId) ? "None" : s.sessionId);

            // an error_message step before a successful result does not fail the job
            s = AgySnapshot(samples, "agy-retry.jsonl");
            Check("agy", "retry: success", "True", s.success.ToString());
            Check("agy", "retry: error steps counted", "1", s.errorEventCount.ToString());
            Check("agy", "retry: error text recorded", "True", (s.errorMessages.Count == 1 && s.errorMessages[0].Contains("retrying")).ToString());
            Check("agy", "retry: no failureMessage", "True", String.IsNullOrEmpty(s.failureMessage).ToString());

            // plain "error:" line + result without text, and text_delta fallback
            AgentStreamParser p = AgentRuntime.Get("agy-stream-json").CreateParser(new AgentProfile(), new JobRequest());
            p.Observe("error: quota exhausted (RESOURCE_EXHAUSTED)");
            p.Observe("{\"event\":\"result\",\"result\":{\"conversation_id\":\"c1\",\"status\":\"ERROR\",\"response\":\"\"}}");
            Check("agy", "error line used when result has no error", "quota exhausted (RESOURCE_EXHAUSTED)", p.Snapshot().failureMessage);
            Check("agy", "error line also an agent error message", "quota exhausted (RESOURCE_EXHAUSTED)", String.Join("|", p.Snapshot().errorMessages));
            // no result line (killed, timed out): the collected text is the partial answer
            p = AgentRuntime.Get("agy-stream-json").CreateParser(new AgentProfile(), new JobRequest());
            p.Observe("{\"event\":\"step_update\",\"step_update\":{\"step_type\":\"agent_response\",\"state\":\"ACTIVE\",\"text_delta\":\"par\"}}");
            p.Observe("{\"event\":\"step_update\",\"step_update\":{\"step_type\":\"agent_response\",\"state\":\"ACTIVE\",\"text_delta\":\"tial\"}}");
            Check("agy", "partial answer without a result line", "partial|False", p.Snapshot().finalResponse + "|" + p.Snapshot().finalSeen);
            p = AgentRuntime.Get("agy-stream-json").CreateParser(new AgentProfile(), new JobRequest());
            p.Observe("{\"event\":\"step_update\",\"step_update\":{\"step_type\":\"agent_response\",\"state\":\"DONE\",\"text_delta\":\"ab\"}}");
            p.Observe("{\"event\":\"step_update\",\"step_update\":{\"step_type\":\"agent_response\",\"state\":\"DONE\",\"text_delta\":\"cd\"}}");
            p.Observe("{\"event\":\"result\",\"result\":{\"conversation_id\":\"c1\",\"status\":\"SUCCESS\"}}");
            Check("agy", "text_delta fallback", "abcd", p.Snapshot().finalResponse);
            p = AgentRuntime.Get("agy-stream-json").CreateParser(new AgentProfile(), new JobRequest());
            p.Observe("not json at all");
            p.Observe("{\"event\":\"result\",\"result\":{\"conversation_id\":\"c1\",\"status\":\"CANCELLED\",\"response\":\"x\"}}");
            Check("agy", "only SUCCESS is success", "False", p.Snapshot().success.ToString());

            // stdin: one NDJSON user line
            string line = Encoding.UTF8.GetString(AgentRuntime.Get("agy-stream-json").PromptInput("say \"hi\"\nplease"));
            Check("agy", "stdin line", "{\"event\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"say \\\"hi\\\"\\nplease\"}}\n", line);
            Check("agy", "stdin of the others is plain text", "hi\n", Encoding.UTF8.GetString(AgentRuntime.Get("codex-jsonl").PromptInput("hi")));

            if (configs.Count == 0) return;
            BridgeConfig cfg = JsonUtil.Deserialize<BridgeConfig>(File.ReadAllText(configs[0], Encoding.UTF8));
            AgentProfile agent = cfg.agents["gemini"];
            Check("agy", "config protocol", "agy-stream-json", agent.outputProtocol);
            Func<string[], string> hasGemini = delegate(string[] a) { return (Array.IndexOf(a, "gemini") >= 0).ToString(); };
            Check("agy", "example: owner env and its project allow gemini, members do not", "True/True/False/False",
                hasGemini(cfg.chatProjectEnvironments["anna"].allowedAgents) + "/" + hasGemini(cfg.projects["bridge-test"].allowedAgents) + "/"
                + hasGemini(cfg.chatProjectEnvironments["boris"].allowedAgents) + "/" + hasGemini(cfg.chatProjectEnvironments["vera"].allowedAgents));
            string baseLine = "-p= --input-format stream-json --output-format stream-json --disable-slash-commands";
            JobRequest req = new JobRequest();
            Check("agy", "args: new, defaults fill model and effort", baseLine + " --dangerously-skip-permissions --model gemini-4-hydrogen --effort high", AgyArgs(agent, req));
            req.model = "gemini-3.8-flash"; req.effort = "low";
            Check("agy", "args: model and effort", baseLine + " --dangerously-skip-permissions --model gemini-3.8-flash --effort low", AgyArgs(agent, req));
            req.conversation = new ConversationRequest { operation = "resume", sessionId = "32b292b1-8979-4322-b823-ead2dbd081d0" };
            Check("agy", "args: resume", baseLine + " --dangerously-skip-permissions --model gemini-3.8-flash --effort low --conversation 32b292b1-8979-4322-b823-ead2dbd081d0", AgyArgs(agent, req));
            req.conversation = new ConversationRequest { operation = "fork", sessionId = "x" };
            Check("agy", "args: fork refused", "True", AgyArgs(agent, req).StartsWith("EXC:").ToString());
            req.conversation = null;
            req.resolvedContexts = new List<ResolvedContext>
            {
                new ResolvedContext { fullPath = @"D:\Drive\A", write = false },
                new ResolvedContext { fullPath = @"C:\Work\B", write = true }
            };
            Check("agy", "args: add-dir", baseLine + @" --add-dir D:\Drive\A --add-dir C:\Work\B --dangerously-skip-permissions --model gemini-3.8-flash --effort low", AgyArgs(agent, req));
            req.resolvedContexts = null;
            req.permissions = new PermissionsRequest { files = "read" };
            Check("agy", "args: read-only refused", "True", AgyArgs(agent, req).StartsWith("EXC:").ToString());
            req.permissions = new PermissionsRequest { files = "write", shell = false };
            Check("agy", "args: no shell refused", "True", AgyArgs(agent, req).StartsWith("EXC:").ToString());
            req.permissions = new PermissionsRequest { files = "write", shell = true, web = false };
            Check("agy", "args: web off is not enforced", baseLine + " --dangerously-skip-permissions --model gemini-3.8-flash --effort low", AgyArgs(agent, req));
            req.permissions = new PermissionsRequest { files = "isolated" };
            Check("agy", "args: isolated refused", "True", AgyArgs(agent, req).StartsWith("EXC:").ToString());
            req.permissions = null;
            // default effort follows the model: flash has no xhigh
            AgentProfile xh = JsonUtil.Deserialize<AgentProfile>(JsonUtil.Serialize(agent));
            xh.defaultEffort = "xhigh";
            req.model = null; req.effort = null;
            Check("agy", "args: default effort xhigh on hydrogen", baseLine + " --dangerously-skip-permissions --model gemini-4-hydrogen --effort xhigh", AgyArgs(xh, req));
            req.model = "gemini-3.8-flash";
            Check("agy", "args: default effort xhigh falls back on flash", baseLine + " --dangerously-skip-permissions --model gemini-3.8-flash --effort high", AgyArgs(xh, req));
            // household member's job is refused
            string savedOwner = Modules.OwnerEnv;
            Modules.OwnerEnv = "anna";
            req.environmentId = "kid";
            Check("agy", "args: member job refused", "True", AgyArgs(agent, req).StartsWith("EXC:").ToString());
            req.environmentId = "anna";
            Check("agy", "args: owner job runs", "True", (!AgyArgs(agent, req).StartsWith("EXC:")).ToString());
            Modules.OwnerEnv = savedOwner;
            DeviceLaunch launch = DeviceVariants(Path.Combine(Path.GetTempPath(), "aiwb-agy-mcp.json"), "new")[0];
            Check("agy", "devices unsupported", "True", Run(delegate { return AgentRuntime.Get("agy-stream-json").AddDeviceArguments(new string[0], launch); }).StartsWith("EXC:InvalidOperationException").ToString());
            Check("agy", "no limits source", "True", (AgentRuntime.Get("agy-stream-json").ReadOfflineLimits(agent) == null).ToString());
        }
    }
}
