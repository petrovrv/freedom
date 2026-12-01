// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CO.Core.Modules;

// K10b (SPEC §3.6a, EXT1.md "Device ops: who is calling"): the verified person of the CO Web session a device op came from.
// A device op reaches the host as window.coDesktop.moduleOp(module, op, args, caller) from the CO Web window of the app. The
// page of a module (an iframe) cannot name itself: CO Web adds `caller.token`, the Google access token of ITS sign-in, outside
// the op's args. The host does not believe a name: it asks Google who owns that token (tokeninfo: email, verified, audience,
// expiry), requires the token to have been issued to an OAuth client of THIS installation (a token of the same account made for
// some other application is no proof), maps the email to an environment with the members of install.json and takes the role
// from there. The token must have more than a safety margin of life left, and an identity is never remembered past the token's
// own end.

/// <summary>The person behind a device op: environment of install.json, Google account, role (owner, member).</summary>
public sealed record CallerIdentity(string Env, string Email, string Role)
{
    public bool IsOwner => Role == "owner";
}

/// <summary>The fields of a Google tokeninfo answer the verifier uses. <see cref="Audiences"/> are the client ids the answer names
/// (aud, azp, issued_to, audience); none = the answer does not say who the token was issued to.</summary>
public sealed record TokenInfo(string Email, bool Verified, int ExpiresIn, IReadOnlyList<string> Audiences);

public sealed class CallerVerifier
{
    /// <summary>The Google answer for an access token; null when the token is not valid.</summary>
    public delegate Task<TokenInfo?> TokenLookup(string token, CancellationToken ct);

    /// <summary>A token with this much life or less left is refused, and no identity is cached beyond (expiry - margin).</summary>
    public const int SafetyMarginSeconds = 60;
    public const int MaxCacheSeconds = 600;
    public const int RefusalCacheSeconds = 30;

    private static readonly HashSet<string> AppAudiences = new(StringComparer.Ordinal);

    /// <summary>The app registers the OAuth client id of its own sign-in (the Desktop client) at start-up; the web client id comes
    /// from install.json (google.webClientId). Only tokens issued to one of these count.</summary>
    public static void AllowAudience(string? clientId)
    {
        if (string.IsNullOrWhiteSpace(clientId)) return;
        lock (AppAudiences) AppAudiences.Add(clientId.Trim());
    }

    private static IReadOnlyCollection<string> DefaultAudiences()
    {
        var all = new HashSet<string>(StringComparer.Ordinal);
        lock (AppAudiences) foreach (string a in AppAudiences) all.Add(a);
        if (InstallDefaults.WebClientId.Length > 0) all.Add(InstallDefaults.WebClientId);
        return all;
    }

    // Declared before Default: static initializers run in order, and Default captures SharedHttp.
    private static readonly HttpClient SharedHttp = new() { Timeout = TimeSpan.FromSeconds(10) };

    /// <summary>One verifier for the process (the Mac app builds a loader per call): the cache and the HttpClient are shared.</summary>
    public static CallerVerifier Default { get; } = new();

    private readonly TokenLookup _lookup;
    private readonly Func<IReadOnlyDictionary<string, string>> _members;
    private readonly Func<string> _ownerEnv;
    private readonly Func<IReadOnlyCollection<string>> _audiences;
    private readonly ConcurrentDictionary<string, (CallerIdentity? Id, DateTime Until)> _cache = new(StringComparer.Ordinal);
    private readonly Func<DateTime> _now;

    public CallerVerifier(TokenLookup? lookup = null, Func<IReadOnlyDictionary<string, string>>? members = null,
        Func<string>? ownerEnv = null, Func<DateTime>? now = null, Func<IReadOnlyCollection<string>>? audiences = null, HttpClient? http = null)
    {
        var client = http ?? SharedHttp;
        _lookup = lookup ?? ((token, ct) => GoogleLookup(client, token, ct));
        _members = members ?? (() => InstallDefaults.Members);
        _ownerEnv = ownerEnv ?? (() => InstallDefaults.OwnerEnv);
        _audiences = audiences ?? DefaultAudiences;
        _now = now ?? (() => DateTime.UtcNow);
    }

    /// <summary>Access tokens are opaque strings of this alphabet; anything else is not even sent to Google.</summary>
    public static bool PlausibleToken(string? t) =>
        t is { Length: >= 20 and <= 4096 } && t.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '~' or '-' or '+' or '/' or '=');

    /// <summary>The verified person of the token; null when there is no token, it is not valid, not verified, issued to some other
    /// OAuth client, about to expire, or its account is no member of this installation (such a caller is never the owner).</summary>
    public async Task<CallerIdentity?> VerifyAsync(string? token, CancellationToken ct)
    {
        if (!PlausibleToken(token)) return null;
        string key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token!)));
        if (_cache.TryGetValue(key, out var hit) && hit.Until > _now()) return hit.Id;
        DateTime started = _now();   // the token's remaining life is counted from before Google answered: conservative
        CallerIdentity? id = null;
        int ttl = RefusalCacheSeconds;   // a refused or unknown token is asked again soon
        try
        {
            var r = await _lookup(token!, ct);
            if (r is { Verified: true } v && v.Email.Length > 0 && v.ExpiresIn > SafetyMarginSeconds && AudienceOk(v.Audiences))
            {
                string email = v.Email.ToLowerInvariant();
                string env = _members().FirstOrDefault(kv => string.Equals(kv.Value, email, StringComparison.OrdinalIgnoreCase)).Key ?? "";
                if (env.Length > 0)
                {
                    string owner = _ownerEnv();
                    id = new CallerIdentity(env, email, owner.Length > 0 && env == owner ? "owner" : "member");
                    ttl = Math.Min(MaxCacheSeconds, v.ExpiresIn - SafetyMarginSeconds);   // > 0 here
                }
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or InvalidOperationException)
        {
            if (ct.IsCancellationRequested) throw;
            return null;   // Google not reachable: no identity, the op of an owner-only module is refused (not cached)
        }
        if (_cache.Count > 256) _cache.Clear();
        _cache[key] = (id, started.AddSeconds(ttl));
        return id;
    }

    // every client id the answer names must be one of this installation's, and the answer must name at least one
    private bool AudienceOk(IReadOnlyList<string> named)
    {
        var allowed = _audiences();
        return allowed.Count > 0 && named.Count > 0 && named.All(a => allowed.Contains(a));
    }

    /// <summary>Reads a Google tokeninfo JSON answer. Audience fields: aud and azp (oauth2.googleapis.com/tokeninfo), issued_to and
    /// audience (the older v1 form). A field that is present but empty or not a string makes the answer unusable (no audiences).</summary>
    public static TokenInfo ParseTokenInfo(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object) throw new JsonException("not an object");
        string Str(string name) => root.TryGetProperty(name, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
        bool verified = root.TryGetProperty("email_verified", out var v) && (v.ValueKind == JsonValueKind.True || (v.ValueKind == JsonValueKind.String && v.GetString() == "true"));
        int exp = root.TryGetProperty("expires_in", out var x) && int.TryParse(x.ValueKind == JsonValueKind.String ? x.GetString() : x.ToString(), out int n) ? n : 0;
        var auds = new List<string>();
        foreach (string f in new[] { "aud", "azp", "issued_to", "audience" })
        {
            if (!root.TryGetProperty(f, out var a)) continue;
            string s = a.ValueKind == JsonValueKind.String ? a.GetString() ?? "" : "";
            if (s.Length == 0) return new TokenInfo(Str("email"), verified, exp, Array.Empty<string>());   // present but unusable
            auds.Add(s);
        }
        return new TokenInfo(Str("email"), verified, exp, auds);
    }

    private static async Task<TokenInfo?> GoogleLookup(HttpClient http, string token, CancellationToken ct)
    {
        using var resp = await http.GetAsync("https://oauth2.googleapis.com/tokeninfo?access_token=" + Uri.EscapeDataString(token), ct);
        if (!resp.IsSuccessStatusCode) return null;
        return ParseTokenInfo(await resp.Content.ReadAsStringAsync(ct));
    }
}
