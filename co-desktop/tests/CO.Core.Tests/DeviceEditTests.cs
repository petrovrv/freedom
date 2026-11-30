// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using CO.Core.Connectors;
using CO.Core.Files;
using CO.Core.Policy;
using CO.Core.Runtime;
using Xunit;

namespace CO.Core.Tests;

// F17a.5 / F17a.4 tail: Folders, Permissions and Connectors edited from Settings of CO Web. Narrowing goes through,
// widening needs a yes of the device, no path comes from the page, the system folder is not touched.
public class DeviceEditTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "co-devedit-" + Guid.NewGuid().ToString("N"));
    private readonly FolderRegistry _folders;
    private readonly GrantStore _grants = new();
    private readonly ConnectorRegistry _connectors = new(null);
    private readonly List<string> _asked = new();
    private bool _yes;
    private string? _picked;
    private readonly DeviceEdit _edit;

    private sealed class Mail : Connector
    {
        public override string Id => "mail";
        public override string Name => "Mail";
        public override string Description => "mail";
        public override Rights Supported => Rights.Read | Rights.Create;
        protected override Task<ConnectorStatus> ProbeAsync(CancellationToken ct) => Task.FromResult(Ready("ok"));
    }

    public DeviceEditTests()
    {
        Directory.CreateDirectory(Path.Combine(_dir, "docs"));
        Directory.CreateDirectory(Path.Combine(_dir, "co-results"));
        _folders = new FolderRegistry(Path.Combine(_dir, "folders.json"));
        _folders.Add(Path.Combine(_dir, "docs"), "docs", Rights.Read, project: false);
        _folders.Add(Path.Combine(_dir, "co-results"), "co-results", Rights.Read, project: false);
        _connectors.Add(new Mail());
        _edit = new DeviceEdit(_folders, _grants, _connectors, "co-results", q => { _asked.Add(q); return _yes; }, () => _picked);
    }

    public void Dispose() { try { Directory.Delete(_dir, true); } catch { /* temp */ } }

    private static JsonElement J(string json) => JsonDocument.Parse(json).RootElement;

    [Fact]
    public void Widening_a_folder_asks_the_device_and_a_no_changes_nothing()
    {
        _yes = false;
        var ex = Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_rights", J("""{"id":"docs","rights":["read","edit"]}""")));
        Assert.Equal("declined", ex.Message);
        Assert.Single(_asked);
        Assert.Equal(Rights.Read, _folders.Find("docs")!.Granted);
        _yes = true;
        _edit.Apply("folder_rights", J("""{"id":"docs","rights":["read","edit"]}"""));
        Assert.Equal(Rights.Read | Rights.Edit, _folders.Find("docs")!.Granted);
    }

    [Fact]
    public void Narrowing_and_removing_need_no_question()
    {
        _yes = true;
        _edit.Apply("folder_rights", J("""{"id":"docs","rights":["read","create"]}"""));
        _asked.Clear();
        _yes = false;
        _edit.Apply("folder_rights", J("""{"id":"docs","rights":["read"]}"""));
        _edit.Apply("folder_remove", J("""{"id":"docs"}"""));
        Assert.Empty(_asked);
        Assert.Null(_folders.Find("docs"));
    }

    [Fact]
    public void Removing_a_narrower_subfolder_row_widens_it_and_asks_with_the_place_of_the_folder()
    {
        string sub = Path.Combine(_dir, "docs", "private");
        Directory.CreateDirectory(sub);
        _folders.Add(sub, "x", Rights.None, project: false);   // a subfolder of a connected folder becomes a rule of it
        var f = _folders.Find("docs")!;
        Assert.Single(f.Rules);
        _yes = false;
        _edit.Apply("folder_rights", J("""{"id":"docs","rule":"private","rights":[]}"""));   // narrowing: no question
        _asked.Clear();
        var ex = Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_remove", J("""{"id":"docs","rule":"private"}""")));
        Assert.Equal("declined", ex.Message);
        Assert.Single(f.Rules);
        Assert.Contains("docs", _asked[0]);
        Assert.DoesNotContain(_dir, _asked[0]);   // the place is the tail of the path, not the whole path
        _yes = true;
        _edit.Apply("folder_remove", J("""{"id":"docs","rule":"private"}"""));
        Assert.Empty(f.Rules);
    }

    [Fact]
    public void The_system_folder_cannot_be_edited_and_is_marked_in_the_list()
    {
        _yes = true;
        foreach (string op in new[] { "folder_rights", "folder_project", "folder_remove", "folder_rename" })
            Assert.Equal("system_folder", Assert.Throws<InvalidOperationException>(
                () => _edit.Apply(op, J("""{"id":"co-results","rights":["read"],"on":true,"name":"x"}"""))).Message);
        var list = (System.Text.Json.Nodes.JsonArray)_edit.List("folders");
        Assert.True((bool)list.First(f => (string?)f!["id"] == "co-results")!["system"]!);
    }

    [Fact]
    public void A_new_folder_comes_from_the_native_dialog_with_Read_only_and_the_list_has_no_full_path()
    {
        string added = Path.Combine(_dir, "more");
        Directory.CreateDirectory(added);
        _picked = null;
        Assert.Null(_edit.Apply("folder_add", J("{}"))["added"]);   // dialog cancelled
        _picked = added;
        string id = (string)_edit.Apply("folder_add", J("""{"name":"more"}"""))["added"]!;
        Assert.Equal(Rights.Read, _folders.Find(id)!.Granted);
        string json = _edit.List("folders").ToJsonString();
        Assert.DoesNotContain(_dir.Replace("\\", "\\\\"), json);
    }

    [Fact]
    public void Project_trust_and_connector_boxes_widen_only_with_a_yes_and_stay_in_what_the_service_supports()
    {
        _yes = false;
        Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_project", J("""{"id":"docs","on":true}""")));
        Assert.False(_folders.Find("docs")!.Project);
        Assert.Throws<InvalidOperationException>(() => _edit.Apply("connector_rights", J("""{"id":"mail","rights":["read"]}""")));
        _yes = true;
        _edit.Apply("connector_rights", J("""{"id":"mail","rights":["read","create","delete"]}"""));   // delete does not apply to Mail
        Assert.Equal(Rights.Read | Rights.Create, _connectors.Find("mail")!.Rights);
        Assert.Equal("unchecked", (string?)_edit.List("connectors")[0]!["status"]);
    }

    [Fact]
    public void Grants_are_listed_with_a_cut_value_and_revoked_by_id_without_a_question()
    {
        var g = new Grant { Class = RiskClass.W, Kind = ScopeKind.Folder, Value = new string('x', 400), Duration = GrantDuration.Permanent };
        _grants.Add(g);
        var row = ((System.Text.Json.Nodes.JsonArray)_edit.List("grants"))[0]!;
        Assert.True(((string)row["value"]!).Length <= DeviceEdit.MaxValueLength + 1);
        _yes = false;
        _edit.Apply("grant_revoke", J("{\"id\":\"" + g.Id + "\"}"));
        Assert.Empty(_grants.All);
        Assert.Equal("no_grant", Assert.Throws<InvalidOperationException>(() => _edit.Apply("grant_revoke", J("{\"id\":\"zz\"}"))).Message);
    }

    [Fact]
    public void Secret_looking_parts_of_a_grant_value_are_hidden()
    {
        Assert.DoesNotContain("abc123", DeviceEdit.Shown("curl -H 'Authorization: Bearer abc123xyz' https://x"));
        Assert.DoesNotContain("s3cr3t", DeviceEdit.Shown("run.exe --token=s3cr3t --flag"));
        Assert.DoesNotContain("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo", DeviceEdit.Shown("x QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3ODkw y"));
        Assert.Equal(@"C:\Users\me\docs\file.txt", DeviceEdit.Shown(@"C:\Users\me\docs\file.txt"));
        Assert.Equal("git.exe status", DeviceEdit.Shown("git.exe status"));
        // flags of a command with a short secret: after a space, '=', ':' or attached (-pX)
        foreach (string cmd in new[] { "tool --password shortsecret", "tool --token=x1", "tool -p shortsecret", "tool --key:k9", "tool -pk9secret", "tool --api-key short1 --verbose", "curl -u me:pw9 https://x" })
        {
            string shown = DeviceEdit.Shown(cmd);
            Assert.DoesNotContain("shortsecret", shown);
            Assert.DoesNotContain("x1", shown.Replace("tool", ""));
            Assert.DoesNotContain("k9", shown);
            Assert.DoesNotContain("short1", shown);
            Assert.DoesNotContain("pw9", shown);
        }
        Assert.Equal("tool --verbose --name abc", DeviceEdit.Shown("tool --verbose --name abc"));
        Assert.Equal("tool --passwordfile f.txt", DeviceEdit.Shown("tool --passwordfile f.txt"));
        Assert.Equal("tool --token=•••", DeviceEdit.Shown("tool --token=x"));
        Assert.DoesNotContain("hunter2", DeviceEdit.Shown("git clone https://me:hunter2@host/r.git"));
    }

    [Fact]
    public void Bad_input_is_refused()
    {
        Assert.Equal("bad_rights", Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_rights", J("""{"id":"docs","rights":["root"]}"""))).Message);
        Assert.Equal("bad_rights", Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_rights", J("""{"id":"docs","rights":"read"}"""))).Message);
        Assert.Equal("no_folder", Assert.Throws<InvalidOperationException>(() => _edit.Apply("folder_remove", J("""{"id":"nope"}"""))).Message);
        Assert.Equal("unknown_op", Assert.Throws<InvalidOperationException>(() => _edit.Apply("format_disk", J("{}"))).Message);
        Assert.Equal("unknown_list", Assert.Throws<InvalidOperationException>(() => _edit.List("secrets")).Message);
    }

    [Fact]
    public void The_limiter_stops_a_script_that_keeps_asking()
    {
        var l = new EditLimiter(3, 1000);
        Assert.True(l.Allow(0)); Assert.True(l.Allow(10)); Assert.True(l.Allow(20));
        Assert.False(l.Allow(30));
        Assert.True(l.Allow(1100));
    }
}
