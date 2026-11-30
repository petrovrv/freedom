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
    public void A_command_grant_shows_only_the_file_name_of_one_token_or_the_label_command()
    {
        // (command, expected, pieces of the arguments that must never come back)
        var cases = new (string Cmd, string Expected, string[] Args)[]
        {
            ("runner.exe --password hunter2 --script job.ps1", "runner.exe", new[] { "hunter2", "password", "job.ps1", "script", "--" }),
            ("runner.exe hunter2 job.ps1", "runner.exe", new[] { "hunter2", "job.ps1" }),
            ("tool --password shortsecret", "command", new[] { "shortsecret", "password", "tool" }),
            ("tool --password \"a b c\"", "command", new[] { "a b c", "password", "--" }),
            ("tool --password 'a b c' --verbose", "command", new[] { "a b c", "verbose", "--" }),
            ("\"C:\\Program Files\\Tool\\tool.exe\" --key:k9 -u me:pw9", "tool.exe", new[] { "k9", "pw9", "--key", "me:" }),
            ("C:\\Program Files\\x\\a.exe --t s", "command", new[] { "--t", "a.exe" }),
            ("C:\\Program Files\\x\\a.exe --token secretvalue.cmd", "command", new[] { "secretvalue", "token" }),
            ("a.cmd -p x", "a.cmd", new[] { "-p", " x" }),
            ("curl https://me:hunter2@host/x -H 'Authorization: Bearer abc123'", "command", new[] { "hunter2", "abc123", "://", "Bearer", "curl" }),
            ("run.exe --token=s3cr3t", "run.exe", new[] { "s3cr3t", "token" }),
            ("tool --password \"unclosed secret words", "command", new[] { "unclosed", "secret", "words", "password" }),
            ("\"tool\" --x sec1", "tool", new[] { "sec1", "--x" }),
            ("'my tool.exe' --x sec2", "my tool.exe", new[] { "sec2", "--x" }),
            ("\"unclosed path\\tool.exe --pw sec3", "command", new[] { "sec3", "--pw", "tool.exe" }),
            ("/usr/bin/git status", "command", new[] { "status", "git" }),
            ("\"\" --x sec4", "command", new[] { "sec4" }),
            ("tool", "tool", new string[0]),
            ("   ", "command", new string[0]),
        };
        foreach (var (cmd, expected, args) in cases)
        {
            string shown = DeviceEdit.Shown(ScopeKind.App, cmd);
            Assert.Equal(expected, shown);
            foreach (string piece in args) Assert.DoesNotContain(piece, shown);
            // the invariant: the label, or the file name of the first token / the first pair of quotes
            string first = cmd.Trim();
            if (first.Length > 0 && (first[0] == '"' || first[0] == '\'')) { int close = first.IndexOf(first[0], 1); first = close > 1 ? first[1..close] : ""; }
            else first = first.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
            Assert.True(shown == DeviceEdit.CommandLabel || (first.EndsWith(shown) && shown.Length <= first.Length), cmd);
        }
        // an unquoted path with spaces is no program name unless the file exists: nothing of it comes back
        Assert.Equal("command", DeviceEdit.Shown(ScopeKind.App, @"C:\Program Files\My App\app.exe"));
    }

    [Fact]
    public void An_existing_file_is_the_program_even_with_spaces_but_the_same_text_with_a_flag_is_not()
    {
        string script = Path.Combine(_dir, "my job.ps1");
        File.WriteAllText(script, "");
        Assert.Equal("my job.ps1", DeviceEdit.Shown(ScopeKind.App, script));
        Assert.Equal("command", DeviceEdit.Shown(ScopeKind.App, script + " --pass hunter2"));
    }

    [Fact]
    public void Secret_looking_parts_of_other_grant_values_are_hidden()
    {
        Assert.DoesNotContain("abc123", DeviceEdit.Shown(ScopeKind.Folder, "x Authorization: Bearer abc123xyz y"));
        Assert.DoesNotContain("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo", DeviceEdit.Shown(ScopeKind.Domain, "x QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3ODkw y"));
        Assert.DoesNotContain("hunter2", DeviceEdit.Shown(ScopeKind.Domain, "https://me:hunter2@host/r.git"));
        Assert.Equal(@"C:\Users\me\docs\file.txt", DeviceEdit.Shown(ScopeKind.Folder, @"C:\Users\me\docs\file.txt"));
    }

    [Fact]
    public void The_list_gives_the_page_an_opaque_id_and_revoking_by_it_works_for_a_command_grant()
    {
        var g = new Grant { Class = RiskClass.X, Kind = ScopeKind.App, Value = "tool --password \"a b c\"", Duration = GrantDuration.Task, TaskId = "t" };
        _grants.Add(g);
        var row = ((System.Text.Json.Nodes.JsonArray)_edit.List("grants"))[0]!;
        string json = row.ToJsonString();
        Assert.DoesNotContain("password", json);
        Assert.DoesNotContain("a b c", json);
        Assert.Equal("command", (string?)row["value"]);
        _edit.Apply("grant_revoke", J("{\"id\":\"" + (string)row["id"]! + "\"}"));
        Assert.Empty(_grants.All);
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
