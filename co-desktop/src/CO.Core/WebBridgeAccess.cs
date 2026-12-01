// SPDX-License-Identifier: AGPL-3.0-or-later
namespace CO.Core;

/// <summary>K11a: which documents of the main WebView may use the administrative bridge of CO Desktop (deviceInfo,
/// openDevice, openBrowser, deviceList, deviceEdit, moduleOp, ...). Only the top-level shell of CO Web of the site's own
/// origin; a direct module page (/agent/module.php?...), any file of the site (.html, .php, ...) and every other origin
/// get none. The decision is a pure function of the addresses.</summary>
public static class WebBridgeAccess
{
    /// <summary>True when <paramref name="url"/> is a document of the CO Web shell at <paramref name="origin"/>
    /// (scheme + host + port, no trailing slash): same origin, a route without a file name, not under /agent/.</summary>
    public static bool IsShellDocument(string? url, string? origin)
    {
        if (string.IsNullOrEmpty(url) || string.IsNullOrEmpty(origin)) return false;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || !Uri.TryCreate(origin, UriKind.Absolute, out var o)) return false;
        if (u.Scheme != o.Scheme || !string.Equals(u.Host, o.Host, StringComparison.OrdinalIgnoreCase) || u.Port != o.Port) return false;
        if (u.UserInfo.Length > 0) return false;
        string path = Uri.UnescapeDataString(u.AbsolutePath).Replace("\\", "/");
        if (path.Contains("..", StringComparison.Ordinal) || path.Contains("//", StringComparison.Ordinal)) return false;
        string lower = path.ToLowerInvariant();
        if (lower == "/agent" || lower.StartsWith("/agent/", StringComparison.Ordinal)) return false;
        // a file of the site (module.php, ui/page.html, a script) is not a route of the shell
        string last = lower.Substring(lower.LastIndexOf('/') + 1);
        if (last.Contains('.')) return false;
        return true;
    }

    /// <summary>A message may use the bridge only when it comes from a shell document AND the top-level document of the
    /// view is a shell document too (a frame of the shell, or a shell-looking address inside another document, gets none).</summary>
    public static bool MayUseAdminBridge(string? messageSource, string? topLevelUrl, string? origin) =>
        IsShellDocument(messageSource, origin) && IsShellDocument(topLevelUrl, origin)
        && string.Equals(Normalize(messageSource), Normalize(topLevelUrl), StringComparison.Ordinal);

    private static string Normalize(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u) ? u.GetLeftPart(UriPartial.Path) : "";
}
