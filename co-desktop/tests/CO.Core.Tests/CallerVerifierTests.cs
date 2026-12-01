// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Net;
using System.Text;
using CO.Core.Modules;
using Xunit;

namespace CO.Core.Tests;

// K10b review 1: the verifier against the REAL tokeninfo parser and HTTP path (a fake HttpMessageHandler stands in for Google):
// audience of the answer, expiry margin, cache never longer than the token lives.
public class CallerVerifierTests
{
    // Gate K10b: Default must not capture a null HttpClient (static initializers run in declaration order).
    [Fact]
    public void TheDefaultVerifierCapturesARealHttpClient()
    {
        var lookup = typeof(CallerVerifier).GetField("_lookup", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .GetValue(CallerVerifier.Default) as Delegate;
        Assert.NotNull(lookup);
        var target = lookup!.Target!;
        var clients = target.GetType().GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)
            .Where(f => f.FieldType == typeof(HttpClient)).Select(f => f.GetValue(target)).ToList();
        Assert.NotEmpty(clients);
        Assert.All(clients, Assert.NotNull);
    }

    private const string Tok = "tok-0123456789abcdefghij";
    private static readonly Dictionary<string, string> Members = new() { ["owner-env"] = "o@example.org", ["member-env"] = "m@example.org" };

    private sealed class Google : HttpMessageHandler
    {
        public Func<string> Body = () => "";
        public HttpStatusCode Status = HttpStatusCode.OK;
        public int Calls;
        public Action? OnCall;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            OnCall?.Invoke();
            Assert.StartsWith("https://oauth2.googleapis.com/tokeninfo?access_token=", request.RequestUri!.ToString());
            return Task.FromResult(new HttpResponseMessage(Status) { Content = new StringContent(Body(), Encoding.UTF8, "application/json") });
        }
    }

    private static string Answer(string? aud = "web-client", string? azp = null, int? expires = 3000, string email = "o@example.org", string extra = "")
    {
        var f = new List<string> { $"\"email\":\"{email}\"", "\"email_verified\":\"true\"" };
        if (aud != null) f.Add($"\"aud\":\"{aud}\"");
        if (azp != null) f.Add($"\"azp\":\"{azp}\"");
        if (expires != null) f.Add($"\"expires_in\":\"{expires}\"");
        if (extra.Length > 0) f.Add(extra);
        return "{" + string.Join(",", f) + "}";
    }

    private static (CallerVerifier V, Google G, Func<DateTime> Clock, Action<int> Advance) Rig(string[]? allowed = null)
    {
        var g = new Google();
        var now = new DateTime(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);
        var v = new CallerVerifier(http: new HttpClient(g), members: () => Members, ownerEnv: () => "owner-env", now: () => now,
            audiences: () => allowed ?? new[] { "web-client", "desktop-client" });
        return (v, g, () => now, s => now = now.AddSeconds(s));
    }

    // ---- audience / issued_to / azp ----

    [Theory]
    [InlineData("web-client", null, true)]                  // issued to the web client of this installation
    [InlineData("desktop-client", "desktop-client", true)]  // aud and azp both ours (the Desktop client)
    [InlineData("foreign-client", null, false)]             // the owner's token made for some other application
    [InlineData("web-client", "foreign-client", false)]     // aud ours but the authorized party is not
    [InlineData(null, "web-client", true)]                  // only azp, ours
    [InlineData(null, "foreign-client", false)]
    [InlineData(null, null, false)]                         // the answer names nobody
    [InlineData("", null, false)]                           // present but empty
    public async Task AudienceMustBeOneOfThisInstallationsClients(string? aud, string? azp, bool accepted)
    {
        var (v, g, _, _) = Rig();
        g.Body = () => Answer(aud, azp);
        var id = await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(accepted, id is { IsOwner: true });
    }

    [Fact]
    public async Task TheOlderV1FieldsIssuedToAndAudienceAreChecked()
    {
        var (v, g, _, _) = Rig();
        g.Body = () => Answer(null, extra: "\"issued_to\":\"web-client\",\"audience\":\"web-client\"");
        Assert.NotNull(await v.VerifyAsync(Tok, CancellationToken.None));
        var (v2, g2, _, _) = Rig();
        g2.Body = () => Answer(null, extra: "\"issued_to\":\"web-client\",\"audience\":\"foreign-client\"");
        Assert.Null(await v2.VerifyAsync(Tok, CancellationToken.None));
    }

    [Fact]
    public async Task NoConfiguredClientIdMeansNoIdentity()
    {
        var (v, g, _, _) = Rig(allowed: Array.Empty<string>());
        g.Body = () => Answer("web-client");
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));   // fail closed: nothing to compare with
    }

    [Fact]
    public void TheParserReadsAudienceFieldsAndRejectsUnusableOnes()
    {
        Assert.Equal(new[] { "a", "b" }, CallerVerifier.ParseTokenInfo(Answer("a", "b")).Audiences);
        Assert.Empty(CallerVerifier.ParseTokenInfo(Answer(null)).Audiences);
        Assert.Empty(CallerVerifier.ParseTokenInfo(Answer("a", extra: "\"azp\":5")).Audiences);   // a non-string field poisons the answer
        Assert.Equal(300, CallerVerifier.ParseTokenInfo(Answer(expires: null, extra: "\"expires_in\":300")).ExpiresIn);   // a JSON number is fine
        Assert.Equal(0, CallerVerifier.ParseTokenInfo(Answer(expires: null)).ExpiresIn);
        Assert.Throws<System.Text.Json.JsonException>(() => CallerVerifier.ParseTokenInfo("[1]"));
    }

    // ---- expiry ----

    [Theory]
    [InlineData(1)]
    [InlineData(0)]
    [InlineData(60)]       // not more than the margin
    [InlineData(-5)]
    public async Task ATokenAboutToExpireGivesNoIdentity(int expires)
    {
        var (v, g, _, _) = Rig();
        g.Body = () => Answer(expires: expires);
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));
    }

    [Fact]
    public async Task AMissingExpiryGivesNoIdentity()
    {
        var (v, g, _, _) = Rig();
        g.Body = () => Answer(expires: null);
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));
    }

    [Fact]
    public async Task JustOverTheMarginIsRememberedOnlyForTheRest()
    {
        var (v, g, _, adv) = Rig();
        g.Body = () => Answer(expires: 61);
        Assert.NotNull(await v.VerifyAsync(Tok, CancellationToken.None));   // 61 s of life, 1 s of cache
        Assert.Equal(1, g.Calls);
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(1, g.Calls);
        adv(2);                                                             // past the cache: asked again
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(2, g.Calls);
    }

    [Fact]
    public async Task TheCacheNeverOutlivesTheToken()
    {
        var (v, g, _, adv) = Rig();
        g.Body = () => Answer(expires: 100);                                // cache until 100 - 60 = 40 s
        Assert.NotNull(await v.VerifyAsync(Tok, CancellationToken.None));
        adv(39);
        Assert.NotNull(await v.VerifyAsync(Tok, CancellationToken.None));
        Assert.Equal(1, g.Calls);
        adv(2);                                                             // 41 s: cache over, the token has ~59 s left on Google's side
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(2, g.Calls);
        // the token is gone (expired / revoked): Google refuses it, there is no stale identity to fall back on
        g.Status = HttpStatusCode.BadRequest;
        adv(120);
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));
        adv(1);
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));
    }

    [Fact]
    public async Task LifeIsCountedFromBeforeGoogleAnswered()
    {
        var (v, g, _, adv) = Rig();
        g.Body = () => Answer(expires: 100);
        g.OnCall = () => adv(30);                                           // a slow answer: 30 s pass while asking
        Assert.NotNull(await v.VerifyAsync(Tok, CancellationToken.None));   // cache until started + 40 s, i.e. 10 s from now
        g.OnCall = null;
        adv(9);
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(1, g.Calls);
        adv(2);
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(2, g.Calls);
    }

    [Fact]
    public async Task TheLongestCacheIsTenMinutes()
    {
        var (v, g, _, adv) = Rig();
        g.Body = () => Answer(expires: 3599);
        await v.VerifyAsync(Tok, CancellationToken.None);
        adv(599);
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(1, g.Calls);
        adv(2);
        await v.VerifyAsync(Tok, CancellationToken.None);
        Assert.Equal(2, g.Calls);
    }

    [Fact]
    public async Task AnUnknownAccountOrABadStatusGivesNoIdentity()
    {
        var (v, g, _, _) = Rig();
        g.Body = () => Answer(email: "x@elsewhere.net");
        Assert.Null(await v.VerifyAsync(Tok, CancellationToken.None));
        var (v2, g2, _, _) = Rig();
        g2.Status = HttpStatusCode.BadRequest;
        g2.Body = () => "{\"error\":\"invalid_token\"}";
        Assert.Null(await v2.VerifyAsync(Tok, CancellationToken.None));
        var (v3, g3, _, _) = Rig();
        g3.Body = () => "not json";
        Assert.Null(await v3.VerifyAsync(Tok, CancellationToken.None));
    }
}
