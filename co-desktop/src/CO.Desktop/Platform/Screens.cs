// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Runtime.InteropServices;
using CO.Core.Runtime;

namespace CO.Desktop.Platform;

// F17a.5: the monitors of Windows (pixels, with the scale of each) and moving a window by pixels. SetWindowPos is used
// instead of Left/Top/Width/Height in DIP because a window that crosses monitors of different scales is sized by the
// scale of the monitor it was on, not of the one it goes to.
internal static class Screens
{
    public sealed record Monitor(string Name, int Left, int Top, int Width, int Height, int WorkLeft, int WorkTop, int WorkWidth, int WorkHeight,
        bool Primary, double Scale)
    {
        public MonitorBox Box => new(Name, Left, Top, Width, Height, Primary);
    }

    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct MonitorInfoEx
    {
        public int Size;
        public Rect Monitor, Work;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device;
    }

    private delegate bool EnumProc(IntPtr monitor, IntPtr dc, ref Rect r, IntPtr data);

    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, EnumProc proc, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfoEx info);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point p);
    [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
    [DllImport("shcore.dll")] private static extern int GetProcessDpiAwareness(IntPtr process, out int awareness);
    [DllImport("user32.dll")] private static extern uint GetDpiForSystem();

    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }

    private static bool PerMonitorAware =>
        GetProcessDpiAwareness(IntPtr.Zero, out int a) == 0 && a == 2;

    private const uint DefaultToNearest = 2;
    private const uint NoZOrder = 0x0004, NoActivate = 0x0010, FrameChanged = 0x0020;

    public static IReadOnlyList<Monitor> All()
    {
        var list = new List<Monitor>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr h, IntPtr dc, ref Rect r, IntPtr data) =>
        {
            var m = Describe(h);
            if (m != null) list.Add(m);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static Monitor? Of(IntPtr hwnd) => hwnd == IntPtr.Zero ? null : Describe(MonitorFromWindow(hwnd, DefaultToNearest));

    private static Monitor? Describe(IntPtr h)
    {
        var info = new MonitorInfoEx { Size = Marshal.SizeOf<MonitorInfoEx>() };
        if (h == IntPtr.Zero || !GetMonitorInfo(h, ref info)) return null;
        // a process that is not per-monitor aware sees every monitor in the units of the system scale (coordinates and DIP)
        double scale = 1;
        try
        {
            if (PerMonitorAware) { if (GetDpiForMonitor(h, 0, out uint dx, out _) == 0 && dx > 0) scale = dx / 96.0; }
            else if (GetDpiForSystem() is > 0 and var sys) scale = sys / 96.0;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException) { /* old Windows: 100 % */ }
        return new Monitor(info.Device, info.Monitor.Left, info.Monitor.Top, info.Monitor.Right - info.Monitor.Left, info.Monitor.Bottom - info.Monitor.Top,
            info.Work.Left, info.Work.Top, info.Work.Right - info.Work.Left, info.Work.Bottom - info.Work.Top, (info.Flags & 1) != 0, scale);
    }

    /// <summary>Puts the window on a pixel rectangle without activating it and without changing its z-order.</summary>
    public static void Place(IntPtr hwnd, int left, int top, int width, int height) =>
        SetWindowPos(hwnd, IntPtr.Zero, left, top, width, height, NoZOrder | NoActivate | FrameChanged);

    /// <summary>The mouse position in pixels.</summary>
    public static (int X, int Y)? Cursor() => GetCursorPos(out var p) ? (p.X, p.Y) : null;
}
