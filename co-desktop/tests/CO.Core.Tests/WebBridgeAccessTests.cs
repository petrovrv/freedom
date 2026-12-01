// SPDX-License-Identifier: AGPL-3.0-or-later
using Xunit;

namespace CO.Core.Tests;

public class WebBridgeAccessTests
{
    private const string O = "https://co.example.org";

    [Theory]
    [InlineData("https://co.example.org/", true)]
    [InlineData("https://co.example.org", true)]
    [InlineData("https://co.example.org/e/env-a/p/x/c/y?z=1#h", true)]
    [InlineData("https://co.example.org/e/env-a/m/concierge-mail/mail", true)]
    [InlineData("https://co.example.org/x/concierge-mail/mail?window=1", true)]
    [InlineData("https://co.example.org/agent/module.php?m=a&f=ui/page.html", false)]
    [InlineData("https://co.example.org/agent/", false)]
    [InlineData("https://co.example.org/AGENT/module.php", false)]
    [InlineData("https://co.example.org/%61gent/module.php", false)]
    [InlineData("https://co.example.org/x/mod/page.html", false)]
    [InlineData("https://co.example.org/index.php", false)]
    [InlineData("https://co.example.org/assets/app.js", false)]
    [InlineData("https://co.example.org/a/../agent/x", false)]
    [InlineData("https://co.example.org//agent/x", false)]
    [InlineData("https://evil.example.org/", false)]
    [InlineData("http://co.example.org/", false)]
    [InlineData("https://co.example.org:8443/", false)]
    [InlineData("https://user@co.example.org/", false)]
    [InlineData("about:blank", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void ShellDocumentMatrix(string? url, bool expected) => Assert.Equal(expected, WebBridgeAccess.IsShellDocument(url, O));

    [Fact]
    public void EmptyOriginRefuses() => Assert.False(WebBridgeAccess.IsShellDocument("https://co.example.org/", ""));

    [Theory]
    // shell / direct module HTML / frame inside the shell / foreign origin
    [InlineData("https://co.example.org/e/a", "https://co.example.org/e/a", true)]
    [InlineData("https://co.example.org/agent/module.php?m=a&f=ui/p.html", "https://co.example.org/agent/module.php?m=a&f=ui/p.html", false)]
    [InlineData("https://co.example.org/agent/module.php?m=a&f=ui/p.html", "https://co.example.org/e/a", false)]
    [InlineData("https://co.example.org/e/a", "https://co.example.org/agent/module.php?m=a", false)]
    [InlineData("https://co.example.org/e/a/other", "https://co.example.org/e/a", false)]
    [InlineData("https://evil.example.org/e/a", "https://evil.example.org/e/a", false)]
    [InlineData("https://co.example.org/e/a", "https://evil.example.org/e/a", false)]
    public void MessageNeedsShellSourceAndShellTop(string source, string top, bool expected) =>
        Assert.Equal(expected, WebBridgeAccess.MayUseAdminBridge(source, top, O));
}

// K11a gate: the right of the top-level document is bound to a completed navigation, not to its current address.
public class ShellCapabilityTests
{
    private const string O = "https://co.example.org";
    private const string Module = "https://co.example.org/agent/module.php?m=x&p=y";

    private static ShellCapability Shell()
    {
        var s = new ShellCapability(O);
        s.Starting(1, O + "/");
        s.SourceChanged(O + "/");
        s.Completed(1, true, O + "/");
        return s;
    }

    [Fact]
    public void TheShellLoadedByANavigationHasTheRight() => Assert.True(Shell().Value);

    [Fact]
    public void ARouteChangeOfTheShellKeepsIt()
    {
        var s = Shell();
        s.SourceChanged(O + "/e/env-a/p/x/c/y");
        Assert.True(s.Value);
    }

    [Fact]
    public void AModulePageThatRewritesItsUrlToTheShellGetsNothing()
    {
        var s = Shell();
        s.Starting(2, Module);
        s.SourceChanged(Module);
        s.Completed(2, true, Module);
        Assert.False(s.Value);
        s.SourceChanged(O + "/");                   // history.replaceState(null, "", "/")
        Assert.False(s.Value);
        s.Completed(0, true, O + "/#x");            // a fragment navigation afterwards (no NavigationStarting)
        Assert.False(s.Value);
        s.Completed(2, true, O + "/");              // a repeated completion of the old navigation id
        Assert.False(s.Value);
    }

    [Fact]
    public void ARedirectFromTheShellToAModuleGetsNothing()
    {
        var s = Shell();
        s.Starting(3, O + "/");
        s.Starting(3, Module);                      // redirect: same navigation, last address counts
        s.Completed(3, true, Module);
        Assert.False(s.Value);
    }

    [Fact]
    public void ANavigationToTheShellThatEndsElsewhereGetsNothing()
    {
        var s = new ShellCapability(O);
        s.Starting(4, O + "/");
        s.Completed(4, true, Module);
        Assert.False(s.Value);
        s.Starting(5, O + "/");
        s.Completed(5, false, O + "/");             // failed navigation (error page)
        Assert.False(s.Value);
    }

    [Fact]
    public void ACancelledNavigationKeepsTheOldRightAndNeverRaisesIt()
    {
        var s = Shell();
        s.Starting(6, "https://elsewhere.example.org/");
        Assert.False(s.Value);
        s.Cancelled(6);
        Assert.True(s.Value);

        var m = new ShellCapability(O);
        m.Starting(7, Module);
        m.Completed(7, true, Module);
        m.SourceChanged(O + "/");                   // rewritten address, then a cancelled link
        m.Starting(8, "https://elsewhere.example.org/");
        m.Cancelled(8);
        Assert.False(m.Value);
    }

    [Fact]
    public void LeavingTheShellDropsTheRightAtOnce()
    {
        var s = Shell();
        s.Starting(9, O + "/");
        Assert.False(s.Value);                      // until the new shell document completes
        s.Completed(9, true, O + "/");
        Assert.True(s.Value);
    }
}
