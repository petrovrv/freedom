// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CO.Core.Modules;

// K10b (SPEC §3.6a, EXT1.md "Device ops: who is calling"): the verified person of the CO Web session a device op came from.
// A device op reaches the host as window.coDesktop.moduleOp(module, op, args, caller) from the CO Web window of the app. The
// page of a module (an iframe) cannot name itself: CO Web adds `caller.token`, the Google access token of ITS sign-in, outside
// the op's args. The host does not believe a name: it asks Google who owns that token (tokeninfo: email, verified), maps the
// email to an environment with the members of install.json and takes the role from there. Someone who only holds the console
// of the window can send nothing but his own token, so he is seen as himself, never as the owner of the PC.

/// <summary>The person behind a device op: environment of install.json, Google account, role (owner, member).</summary>
public sealed record CallerIdentity(string Env, string Email, string Role)
{
    public bool IsOwner => Role == "owner";
}

public sealed class CallerVerifier
{
    /// <summary>The Google answer for an access token: the account and whether it is verified; null when the token is not valid.</summary>
    public delegate Task<(string Email, bool Verified, int ExpiresIn)?> TokenLookup(string token, CancellationToken ct);

    /// <summary>One verifier for the process (the Mac app builds a loader per call): the cache and the HttpClient are shared.</summary>
    public static CallerVerifier Default { get; } = new();

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private readonly TokenLookup _lookup;
    private readonly Func<IReadOnlyDictionary<string, string>> _members;
    private readonly Func<string> _ownerEnv;
    private readonly ConcurrentDictionary<string, (CallerIdentity? Id, DateTime Until)> _cache = new(StringComparer.Ordinal);
    private readonly Func<DateTime> _now;

    public CallerVerifier(TokenLookup? lookup = null, Func<IReadOnlyDictionary<string, string>>? members = null,
        Func<string>? ownerEnv = null, Func<DateTime>? now = null)
    {
        _lookup = lookup ?? GoogleLookup;
        _members = members ?? (() => InstallDefaults.Members);
        _ownerEnv = ownerEnv ?? (() => InstallDefaults.OwnerEnv);
        _now = now ?? (() => DateTime.UtcNow);
    }

    /// <summary>Access tokens are opaque strings of this alphabet; anything else is not even sent to Google.</summary>
    public static bool PlausibleToken(string? t) =>
        t is { Length: >= 20 and <= 4096 } && t.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '~' or '-' or '+' or '/' or '=');

    /// <summary>The verified person of the token; null when there is no token, it is not valid, not verified or its account is
    /// no member of this installation (such a caller is never the owner).</summary>
    public async Task<CallerIdentity?> VerifyAsync(string? token, CancellationToken ct)
    {
        if (!PlausibleToken(token)) return null;
        string key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token!)));
        if (_cache.TryGetValue(key, out var hit) && hit.Until > _now()) return hit.Id;
        CallerIdentity? id = null;
        int ttl = 30;   // a refused or unknown token is asked again soon
        try
        {
            var r = await _lookup(token!, ct);
            if (r is { Verified: true } v && v.Email.Length > 0)
            {
                string email = v.Email.ToLowerInvariant();
                string env = _members().FirstOrDefault(kv => string.Equals(kv.Value, email, StringComparison.OrdinalIgnoreCase)).Key ?? "";
                if (env.Length > 0)
                {
                    string owner = _ownerEnv();
                    id = new CallerIdentity(env, email, owner.Length > 0 && env == owner ? "owner" : "member");
                    ttl = Math.Clamp(v.ExpiresIn - 60, 30, 600);
                }
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException)
        {
            if (ct.IsCancellationRequested) throw;
            return null;   // Google not reachable: no identity, the op of an owner-only module is refused (not cached)
        }
        if (_cache.Count > 256) _cache.Clear();
        _cache[key] = (id, _now().AddSeconds(ttl));
        return id;
    }

    private static async Task<(string Email, bool Verified, int ExpiresIn)?> GoogleLookup(string token, CancellationToken ct)
    {
        using var resp = await Http.GetAsync("https://oauth2.googleapis.com/tokeninfo?access_token=" + Uri.EscapeDataString(token), ct);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var root = doc.RootElement;
        string email = root.TryGetProperty("email", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
        bool verified = root.TryGetProperty("email_verified", out var v) && (v.ValueKind == JsonValueKind.True || (v.ValueKind == JsonValueKind.String && v.GetString() == "true"));
        int exp = root.TryGetProperty("expires_in", out var x) && int.TryParse(x.ValueKind == JsonValueKind.String ? x.GetString() : x.ToString(), out int n) ? n : 0;
        return (email, verified, exp);
    }
}
