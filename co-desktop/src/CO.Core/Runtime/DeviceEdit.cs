// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using System.Text.Json.Nodes;
using CO.Core.Connectors;
using CO.Core.Files;
using CO.Core.Policy;

namespace CO.Core.Runtime;

/// <summary>What the device asks a person before it widens something (the native window of CO Desktop in practice).</summary>
public delegate bool ConfirmWiden(string text);

/// <summary>
/// F17a.5 / F17a.4 tail (SPEC §3.6c п. 10h): Folders, Permissions and Connectors of this computer edited from Settings of
/// CO Web through the bridge window.coDesktop (deviceList / deviceEdit). Pure over the registries, so it is tested
/// without a window. The rule of the bridge: narrowing (taking a box away, removing a folder or a grant) goes straight
/// through; everything that gives agents more (a ticked box, a trusted project folder) needs a yes in a native window of
/// the device, which a page cannot click; a new folder is chosen in the native folder dialog, so no path comes from
/// the page. Nothing here returns a full path or a grant that is not shown to its owner anyway.
/// </summary>
public sealed class DeviceEdit
{
    public const int MaxValueLength = 160;

    private readonly FolderRegistry _folders;
    private readonly GrantStore _grants;
    private readonly ConnectorRegistry _connectors;
    private readonly string _systemFolderId;
    private readonly ConfirmWiden _confirm;
    private readonly Func<string?> _pickFolder;

    public DeviceEdit(FolderRegistry folders, GrantStore grants, ConnectorRegistry connectors, string systemFolderId,
        ConfirmWiden confirm, Func<string?> pickFolder)
    {
        _folders = folders; _grants = grants; _connectors = connectors; _systemFolderId = systemFolderId;
        _confirm = confirm; _pickFolder = pickFolder;
    }

    // ------------------------------------------------------------------ read

    public JsonNode List(string what) => what switch
    {
        "folders" => Folders(),
        "grants" => Grants(),
        "connectors" => Connectors(),
        _ => throw new InvalidOperationException("unknown_list"),
    };

    private static JsonArray RightsArray(Rights r)
    {
        var a = new JsonArray();
        foreach (var c in RightsText.Columns) if (r.HasFlag(c)) a.Add(RightsText.Label(c).ToLowerInvariant());
        return a;
    }

    private JsonArray Folders()
    {
        var a = new JsonArray();
        foreach (var f in _folders.All)
        {
            var rules = new JsonArray();
            foreach (var r in f.Rules.OrderBy(x => x.Path, StringComparer.OrdinalIgnoreCase))
                rules.Add(new JsonObject { ["path"] = r.Path, ["rights"] = RightsArray(r.Rights), ["same"] = f.InheritedAt(r.Path) == r.Rights });
            a.Add(new JsonObject
            {
                ["id"] = f.Id, ["place"] = f.IsRemote ? "linked folder" : PlaceNames.Tail(f.Path), ["rights"] = RightsArray(f.Granted),
                ["project"] = f.Project, ["synced"] = f.Synced, ["remote"] = f.IsRemote, ["system"] = f.Id == _systemFolderId, ["rules"] = rules,
            });
        }
        return a;
    }

    private JsonArray Grants()
    {
        var a = new JsonArray();
        foreach (var g in _grants.All)
            a.Add(new JsonObject
            {
                ["id"] = g.Id, ["class"] = g.Class.ToString(), ["kind"] = g.Kind.ToString(), ["duration"] = g.Duration.ToString(),
                ["task"] = g.TaskId != null, ["value"] = Shown(g.Kind, g.Value),
            });
        return a;
    }

    private static readonly System.Text.RegularExpressions.Regex Secretish = new(
        @"(?i)((token|secret|passw(or)?d|pwd|api[-_]?key|key|auth\w*|bearer)\s*[=:]\s*|bearer\s+)(bearer\s+)?\S+|[A-Za-z0-9+/_-]{32,}={0,2}|(?<=://)[^/\s:@]+:[^/\s@]+(?=@)",
        System.Text.RegularExpressions.RegexOptions.Compiled);

    /// <summary>A grant value for the page. The value of an App grant is a command line: only the name of the program is
    /// shown (the file name, quotes respected, no directory); the arguments and
    /// their number never leave the device, whatever they look like. Other values (folders, domains, mail folders)
    /// have what looks like a secret hidden (token=..., Bearer ..., a long base64 or hex string, the password of a URL)
    /// and are cut to <see cref="MaxValueLength"/>. The page revokes by the opaque id of the grant, never by the value.</summary>
    public static string Shown(ScopeKind kind, string value)
    {
        if (kind == ScopeKind.App) return Program(value);
        string v = Secretish.Replace(value, m => m.Groups[1].Success ? m.Groups[1].Value + "•••" : "•••");
        return v.Length > MaxValueLength ? v[..MaxValueLength] + "…" : v;
    }

    private static readonly string[] ProgramExts = { ".exe", ".com", ".bat", ".cmd", ".ps1" };

    /// <summary>The file name of the program of a command line, and nothing else: no argument, no directory, no count.
    /// The program is (1) a quoted first token; (2) the whole line when it has no flag (" -", " /") and is an existing
    /// file; (3) the longest prefix without a flag that ends in .exe/.com/.bat/.cmd/.ps1 and is followed by a space or the
    /// end (an unquoted path with spaces); (4) the first token. The result is always cut from the front of the line up
    /// to the end of that program.</summary>
    public static string Program(string command)
    {
        string c = command.Trim();
        if (c.Length == 0) return "";
        string token;
        if (c[0] == '"' || c[0] == '\'')
        {
            int close = c.IndexOf(c[0], 1);
            // an unclosed quote: only up to the first white space, the rest may be anything
            token = close > 0 ? c[1..close] : FirstToken(c[1..]);
        }
        else if (!HasFlag(c) && SafeExists(c)) token = c;
        else token = PathPrefix(c) ?? FirstToken(c);
        return FileName(token);
    }

    private static bool HasFlag(string c) => c.Contains(" -") || c.Contains(" /");

    private static bool SafeExists(string c)
    {
        try { return File.Exists(c); }
        catch (Exception) { return false; }
    }

    // the longest prefix that ends in a program extension before a space or the end and has no flag in it
    private static string? PathPrefix(string c)
    {
        string? best = null;
        foreach (string e in ProgramExts)
        {
            int from = 0;
            while (from < c.Length)
            {
                int at = c.IndexOf(e, from, StringComparison.OrdinalIgnoreCase);
                if (at < 0) break;
                int end = at + e.Length;
                from = at + 1;
                if (end < c.Length && !char.IsWhiteSpace(c[end])) continue;
                string prefix = c[..end];
                if (HasFlag(prefix)) continue;
                if (best == null || prefix.Length > best.Length) best = prefix;
            }
        }
        return best;
    }

    private static string FirstToken(string c)
    {
        int i = 0;
        while (i < c.Length && !char.IsWhiteSpace(c[i])) i++;
        return c[..i];
    }

    private static string FileName(string token)
    {
        int cut = token.LastIndexOfAny(new[] { '\\', '/' });
        string f = cut >= 0 ? token[(cut + 1)..] : token;
        return f.Length > 80 ? f[..80] : f;
    }

    private JsonArray Connectors()
    {
        var a = new JsonArray();
        foreach (var c in _connectors.All)
        {
            var st = c.Status;
            var folderIds = new JsonArray();
            foreach (var f in c.LinkedFolders) folderIds.Add(f.Id);
            a.Add(new JsonObject
            {
                ["id"] = c.Id, ["name"] = c.RowTitle, ["note"] = c.RowNote, ["planned"] = c.Planned,
                ["supported"] = RightsArray(c.Supported), ["rights"] = RightsArray(c.Rights), ["folders"] = folderIds,
                ["status"] = c.Planned ? "planned" : c.Supported != Rights.None && !c.Rights.HasFlag(Rights.Read) ? "off"
                    : st.Health switch { ConnectorHealth.Ready => "ready", ConnectorHealth.SignInNeeded => "sign-in", ConnectorHealth.Unavailable => "error", _ => "unchecked" },
            });
        }
        return a;
    }

    // ------------------------------------------------------------------ write

    /// <summary>Applies one edit. Ops: folder_rights {id, rule?, rights}, folder_project {id, on}, folder_remove {id, rule?},
    /// folder_rename {id, name}, folder_add {} (native folder dialog), grant_revoke {id}, connector_rights {id, rights}.
    /// A refused widening throws "declined".</summary>
    public JsonObject Apply(string op, JsonElement args)
    {
        switch (op)
        {
            case "folder_rights":
            {
                var f = Folder(Str(args, "id"));
                string? rule = Str(args, "rule") is { Length: > 0 } rp ? rp : null;
                var now = rule == null ? f.Granted : (f.Rules.FirstOrDefault(r => r.Path.Equals(rule, StringComparison.OrdinalIgnoreCase))?.Rights
                    ?? throw new InvalidOperationException("no_rule"));
                var want = ParseRights(args, "rights");
                Widen(now, want, $"Give agents {RightsText.List(want & ~now)} on the folder '{f.Id}' ({Place(f)})" + (rule != null ? $" (subfolder {rule})" : "") + "?");
                _folders.SetRights(f.Id, rule, want);
                break;
            }
            case "folder_project":
            {
                var f = Folder(Str(args, "id"));
                bool on = Bool(args, "on");
                if (on && !f.Project && !_confirm($"Trust the content of the folder '{f.Id}' ({Place(f)}) as a project folder (agents treat its files as trusted)?"))
                    throw new InvalidOperationException("declined");
                _folders.SetProject(f.Id, on);
                break;
            }
            case "folder_remove":
            {
                var f = Folder(Str(args, "id"));
                if (Str(args, "rule") is { Length: > 0 } rule)
                {
                    // the subfolder falls back to the rights of the row above: when that gives more, it is a widening
                    var r = f.Rules.FirstOrDefault(x => x.Path.Equals(rule, StringComparison.OrdinalIgnoreCase)) ?? throw new InvalidOperationException("no_rule");
                    var back = f.InheritedAt(r.Path);
                    Widen(r.Rights, back, $"Removing the row '{rule}' of the folder '{f.Id}' ({Place(f)}) gives agents {RightsText.List(back & ~r.Rights)} on it (the rights of the row above). Remove it?");
                    _folders.RemoveRule(f.Id, rule);
                }
                else _folders.Remove(f.Id);
                break;
            }
            case "folder_rename":
                if (Str(args, "id") == _systemFolderId) throw new InvalidOperationException("system_folder");
                _folders.Rename(Folder(Str(args, "id")).Id, Str(args, "name").Trim().ToLowerInvariant());
                break;
            case "folder_add":
            {
                // the person picks the folder in the native dialog; a new row starts with Read only
                string? path = _pickFolder();
                if (string.IsNullOrEmpty(path)) return new JsonObject { ["added"] = null };
                var f = _folders.Add(path, _folders.MakeId(Str(args, "name"), path), Rights.Read, project: false);
                return new JsonObject { ["added"] = f.Id };
            }
            case "grant_revoke":
                if (!_grants.Revoke(Str(args, "id"))) throw new InvalidOperationException("no_grant");
                break;
            case "connector_rights":
            {
                var c = _connectors.Find(Str(args, "id")) ?? throw new InvalidOperationException("no_connector");
                if (c.Planned) throw new InvalidOperationException("planned");
                var want = ParseRights(args, "rights") & c.Supported;
                Widen(c.Rights, want, $"Give agents {RightsText.List(want & ~c.Rights)} on «{c.RowTitle}»?");
                c.Rights = want;
                break;
            }
            default: throw new InvalidOperationException("unknown_op");
        }
        return new JsonObject { ["ok"] = true };
    }

    private static string Place(ConnectedFolder f) => f.IsRemote ? "linked folder" : PlaceNames.Tail(f.Path);

    private void Widen(Rights now, Rights want, string question)
    {
        if ((want & ~now) == Rights.None) return;   // only boxes taken away, or the same
        if (!_confirm(question)) throw new InvalidOperationException("declined");
    }

    private ConnectedFolder Folder(string id)
    {
        if (id == _systemFolderId) throw new InvalidOperationException("system_folder");   // CO's own folder for large results
        return _folders.Find(id) ?? throw new InvalidOperationException("no_folder");
    }

    public static Rights ParseRights(JsonElement args, string name)
    {
        var r = Rights.None;
        if (args.ValueKind != JsonValueKind.Object || !args.TryGetProperty(name, out var v) || v.ValueKind != JsonValueKind.Array)
            throw new InvalidOperationException("bad_rights");
        foreach (var item in v.EnumerateArray())
            r |= (item.ValueKind == JsonValueKind.String ? item.GetString() : null)?.ToLowerInvariant() switch
            {
                "read" => Rights.Read, "create" => Rights.Create, "edit" => Rights.Edit, "delete" => Rights.Delete,
                _ => throw new InvalidOperationException("bad_rights"),
            };
        return r;
    }

    private static string Str(JsonElement a, string name) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    private static bool Bool(JsonElement a, string name) =>
        a.ValueKind == JsonValueKind.Object && a.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
}

/// <summary>At most N edits in a time window, so a script on the page cannot keep the confirmation window on the screen.</summary>
public sealed class EditLimiter
{
    private readonly Queue<long> _ticks = new();
    private readonly int _max;
    private readonly long _windowMs;

    public EditLimiter(int max = 20, long windowMs = 10_000) { _max = max; _windowMs = windowMs; }

    public bool Allow(long nowMs)
    {
        while (_ticks.Count > 0 && nowMs - _ticks.Peek() >= _windowMs) _ticks.Dequeue();
        if (_ticks.Count >= _max) return false;
        _ticks.Enqueue(nowMs);
        return true;
    }
}
