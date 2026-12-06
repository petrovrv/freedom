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

/// <summary>K11a gate: whether the CURRENT top-level document of the main view is the CO Web shell. The right is given
/// only by a completed, successful cross-document navigation that started (and, after redirects, ended) at a shell address;
/// a same-document change of the address (history.pushState/replaceState, a fragment) can only take it away, so a module
/// page opened directly cannot make itself the shell by rewriting its URL. Not thread-safe: the UI thread only.</summary>
public sealed class ShellCapability
{
    private readonly string _origin;
    private ulong _pendingId;
    private bool _pendingShell;
    private bool _beforeStart;

    public ShellCapability(string origin) => _origin = origin;

    public bool Value { get; private set; }
    public string Origin => _origin;

    /// <summary>NavigationStarting (also each redirect of the same navigation): the right is dropped at once.</summary>
    public void Starting(ulong navigationId, string? uri)
    {
        if (_pendingId != navigationId) _beforeStart = Value;
        _pendingId = navigationId;
        _pendingShell = WebBridgeAccess.IsShellDocument(uri, _origin);
        Value = false;
    }

    /// <summary>The host cancelled the navigation: the old document stays, so does its right (never more than it had).</summary>
    public void Cancelled(ulong navigationId)
    {
        if (navigationId != _pendingId) return;
        Value = _beforeStart;
        _pendingId = 0;
        _pendingShell = false;
    }

    /// <summary>NavigationCompleted: only the navigation the host saw start can give the right.</summary>
    public void Completed(ulong navigationId, bool success, string? source)
    {
        if (navigationId != 0 && navigationId == _pendingId)
        {
            Value = success && _pendingShell && WebBridgeAccess.IsShellDocument(source, _origin);
            _pendingId = 0;
            _pendingShell = false;
        }
        else if (!WebBridgeAccess.IsShellDocument(source, _origin)) Value = false;   // e.g. a fragment navigation
    }

    /// <summary>SourceChanged: a new address may take the right away, never give it.</summary>
    public void SourceChanged(string? source)
    {
        if (!WebBridgeAccess.IsShellDocument(source, _origin)) Value = false;
    }
}
