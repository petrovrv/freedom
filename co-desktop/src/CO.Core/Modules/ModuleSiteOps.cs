// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using CO.Core.Transport;

namespace CO.Core.Modules;

// A module's desktop part calls a server op of its module (manifest server.ops.user) on the CO site: db.php signed with
// this device's Google token like modules_list; the server takes the environment from the token, never from the body.
public sealed class ModuleSiteOps
{
    private readonly IAccessTokenSource _tokens;
    private readonly string _site;
    // Own client without redirects: the Google token must reach only the configured db.php.
    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(90) };
    private static readonly Regex OpName = new("^[a-z][a-z0-9_]{2,40}$");

    public ModuleSiteOps(IAccessTokenSource tokens, string siteUrl)
    {
        _tokens = tokens;
        _site = siteUrl.TrimEnd('/');
    }

    public async Task<JsonNode?> CallAsync(string op, JsonObject body, CancellationToken ct)
    {
        if (!OpName.IsMatch(op)) throw new ArgumentException("bad op name");
        if (!_site.StartsWith("https://", StringComparison.Ordinal)) throw new InvalidOperationException("no CO site configured");
        var payload = (JsonObject)body.DeepClone();
        payload["op"] = op;
        using var req = new HttpRequestMessage(HttpMethod.Post, _site + "/agent/db.php")
        {
            Content = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json"),
        };
        req.Headers.Add("X-CO-Auth", "1");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await _tokens.GetAccessTokenAsync(ct));
        using var resp = await Http.SendAsync(req, ct);
        string text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new InvalidOperationException($"{op}: HTTP {(int)resp.StatusCode}");
        return JsonNode.Parse(text);
    }
}
