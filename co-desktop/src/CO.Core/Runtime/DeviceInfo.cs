// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json.Nodes;
using CO.Core.Files;
using CO.Core.Policy;
using CO.Core.Subscriptions;

namespace CO.Core.Runtime;

// F17a.4 (SPEC §3.6c п. 10h): what Settings → System → "This computer" of CO Web shows about this computer (read only;
// the values are changed in the window "Doctor and device" of CO Desktop). No paths, grant values or tokens leave here.
public sealed record DeviceInfoInput(
    string Name, string Short, string DeviceId, string Version, bool Paired, bool SignedIn, string Account,
    bool Owner, bool Managed, bool Trusted, string UpdateStatus,
    IEnumerable<ConnectedFolder> Folders, IEnumerable<Grant> Grants, IEnumerable<CliStatus> Subscriptions,
    string? DoctorLevel, string? DoctorSummary, bool EdgeInstalled, bool OldPanel);

public static class DeviceInfo
{
    public static JsonObject Build(DeviceInfoInput i)
    {
        var folders = new JsonArray();
        foreach (var f in i.Folders)
            folders.Add(new JsonObject
            {
                ["id"] = f.Id, ["rights"] = RightsText.Label(f.Granted), ["rules"] = f.Rules.Count,
                ["synced"] = f.Synced, ["remote"] = f.IsRemote,
            });
        var grants = new JsonObject();
        foreach (var g in i.Grants.GroupBy(g => g.Class.ToString()).OrderBy(g => g.Key, StringComparer.Ordinal))
            grants[g.Key] = g.Count();
        var subs = new JsonArray();
        foreach (var s in i.Subscriptions)
            subs.Add(new JsonObject
            {
                ["id"] = s.Id, ["installed"] = s.Installed, ["loggedIn"] = s.LoggedIn,
                ["plan"] = s.Plan, ["version"] = s.Version,
            });
        return new JsonObject
        {
            ["name"] = i.Name, ["short"] = i.Short, ["deviceId"] = i.DeviceId, ["version"] = i.Version,
            ["paired"] = i.Paired, ["signedIn"] = i.SignedIn, ["account"] = i.Account,
            ["owner"] = i.Owner, ["managed"] = i.Managed, ["trusted"] = i.Trusted,
            ["updates"] = i.UpdateStatus,
            ["folders"] = folders, ["grants"] = grants, ["subscriptions"] = subs,
            ["doctor"] = i.DoctorLevel == null ? null : new JsonObject { ["level"] = i.DoctorLevel, ["summary"] = i.DoctorSummary ?? "" },
            ["browser"] = new JsonObject { ["edge"] = i.EdgeInstalled },
            ["oldPanel"] = i.OldPanel,
        };
    }
}
