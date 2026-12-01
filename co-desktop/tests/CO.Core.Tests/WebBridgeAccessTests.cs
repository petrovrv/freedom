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
