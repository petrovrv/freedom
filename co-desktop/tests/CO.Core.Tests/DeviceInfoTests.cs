// SPDX-License-Identifier: AGPL-3.0-or-later
using CO.Core.Files;
using CO.Core.Policy;
using CO.Core.Runtime;
using CO.Core.Subscriptions;
using Xunit;

namespace CO.Core.Tests;

// F17a.4: what Settings of CO Web shows about this computer; no paths, grant values or tokens.
public class DeviceInfoTests
{
    [Fact]
    public void Builds_a_read_only_summary_without_paths_or_grant_values()
    {
        var folder = new ConnectedFolder { Id = "docs", Path = @"C:\Secret\Docs", Rights = Rights.Read | Rights.Create };
        folder.Rules.Add(new FolderRule { Path = "sub", Rights = Rights.Read });
        var grants = new[]
        {
            new Grant { Class = RiskClass.W, Kind = ScopeKind.Folder, Value = @"C:\Secret\Docs\x.txt", Duration = GrantDuration.Task },
            new Grant { Class = RiskClass.W, Kind = ScopeKind.Folder, Value = "other", Duration = GrantDuration.Task },
        };
        var subs = new[] { new CliStatus { Id = "claude", Installed = true, LoggedIn = true, Plan = "max", Version = "2.1" } };
        var o = DeviceInfo.Build(new DeviceInfoInput("Home PC", "home", "dev-1", "0.17.0", true, true, "a@b.c", true, false, false,
            "up to date", new[] { folder }, grants, subs, "Warn", "1 warning", true, false));
        string json = o.ToJsonString();
        Assert.DoesNotContain("Secret", json);
        Assert.DoesNotContain("other", json);
        Assert.Equal("docs", (string?)o["folders"]![0]!["id"]);
        Assert.Equal(1, (int?)o["folders"]![0]!["rules"]);
        Assert.Equal(2, (int?)o["grants"]![RiskClass.W.ToString()]);
        Assert.Equal("max", (string?)o["subscriptions"]![0]!["plan"]);
        Assert.Equal("Warn", (string?)o["doctor"]!["level"]);
        Assert.Equal("0.17.0", (string?)o["version"]);
    }

    [Fact]
    public void Doctor_is_null_on_a_computer_without_Bridge()
    {
        var o = DeviceInfo.Build(new DeviceInfoInput("PC", "pc", "d", "0.17.0", false, false, "", false, false, false, "not checked",
            Array.Empty<ConnectedFolder>(), Array.Empty<Grant>(), Array.Empty<CliStatus>(), null, null, false, true));
        Assert.Null(o["doctor"]);
        Assert.False((bool)o["paired"]!);
        Assert.True((bool)o["oldPanel"]!);
        Assert.Empty(o["folders"]!.AsArray());
    }
}
