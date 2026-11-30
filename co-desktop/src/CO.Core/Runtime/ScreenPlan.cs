// SPDX-License-Identifier: AGPL-3.0-or-later
namespace CO.Core.Runtime;

// F17a.5 (SPEC §3.6c п. 8.5): which monitor the full-screen mode takes and where a window goes on it. Pure (pixels or
// DIP, the caller keeps one unit), so it is tested without a screen.
public sealed record MonitorBox(string Name, double Left, double Top, double Width, double Height, bool Primary);

public static class ScreenPlan
{
    /// <summary>The monitor of the mode: the wanted one (the saved name, or the one the window is on); when it is gone
    /// (unplugged) the primary one, else the first. Null only without monitors.</summary>
    public static MonitorBox? Choose(IReadOnlyList<MonitorBox> all, string? wanted)
    {
        if (all.Count == 0) return null;
        if (!string.IsNullOrEmpty(wanted) && all.FirstOrDefault(m => string.Equals(m.Name, wanted, StringComparison.OrdinalIgnoreCase)) is { } m)
            return m;
        return all.FirstOrDefault(x => x.Primary) ?? all[0];
    }

    /// <summary>The monitor that holds most of a window (its rectangle); the primary one when it is off every monitor.</summary>
    public static MonitorBox? Holding(IReadOnlyList<MonitorBox> all, double left, double top, double width, double height)
    {
        MonitorBox? best = null;
        double bestArea = 0;
        foreach (var m in all)
        {
            double w = Math.Min(left + width, m.Left + m.Width) - Math.Max(left, m.Left);
            double h = Math.Min(top + height, m.Top + m.Height) - Math.Max(top, m.Top);
            if (w > 0 && h > 0 && w * h > bestArea) { best = m; bestArea = w * h; }
        }
        return best ?? Choose(all, null);
    }

    /// <summary>A window rectangle on an area: kept when it is mostly there (at least 100 wide and 40 high inside, title
    /// bar reachable), otherwise the same size (cut to the area) in its middle.</summary>
    public static (double Left, double Top, double Width, double Height) PlaceOn(
        double left, double top, double width, double height, double aLeft, double aTop, double aWidth, double aHeight)
    {
        double w = Math.Min(Math.Max(width, 400), aWidth), h = Math.Min(Math.Max(height, 300), aHeight);
        bool inside = width <= aWidth && height <= aHeight && left + 100 <= aLeft + aWidth && left + width - 100 >= aLeft && top >= aTop - 10 && top + 40 <= aTop + aHeight;
        if (inside) return (left, top, width, height);
        return (aLeft + (aWidth - w) / 2, aTop + (aHeight - h) / 2, w, h);
    }

    /// <summary>Key of the remembered position of a window: one place per monitor while the full-screen mode is on, so
    /// a window moved onto the screen of the mode does not lose its place in the windowed mode.</summary>
    public static string PositionKey(string page, bool fullScreen, string? monitor) =>
        fullScreen && !string.IsNullOrEmpty(monitor) ? page + "@" + monitor : page;
}
