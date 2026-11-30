// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using CO.Core.Runtime;
using CO.Desktop.Platform;

namespace CO.Desktop.Ui;

/// <summary>
/// F17a.5 (SPEC §3.6c п. 8.5): the main window without a frame on a whole monitor — not "topmost", so Alt+Tab, the Win key
/// and Windows notifications work. Nothing here depends on the page or on the AI: F11 and the tray menu call Toggle on
/// the UI thread of CO Desktop, and at the top edge of the monitor a native strip "Exit full screen" appears. The web
/// view is only resized, never reloaded.
/// </summary>
internal sealed class FullScreenMode
{
    private const int WmDisplayChange = 0x007E, WmDpiChanged = 0x02E0;

    private readonly Window _win;
    private readonly DesktopSettings _settings;
    private readonly DispatcherTimer _edge = new() { Interval = TimeSpan.FromMilliseconds(120) };
    // made at the first Enter: the owner window must have a handle (a WPF Owner of a window not shown yet throws)
    private Window? _strip;
    private WindowStyle _style;
    private ResizeMode _resize;
    private WindowState _state;
    private Rect _normal;
    private bool _hooked;
    private string _monitor = "";
    private long _outSince;

    /// <summary>The mode turned on or off (the tray menu and the page follow).</summary>
    public event Action<bool>? Changed;

    public FullScreenMode(Window win, DesktopSettings settings)
    {
        _win = win;
        _settings = settings;
        _edge.Tick += (_, _) => EdgeTick();
    }

    public bool IsOn { get; private set; }

    /// <summary>When the mode was left last (a page asking to enter again right after a leave is ignored for a while).</summary>
    public long LastExitTick { get; private set; }

    /// <summary>Name of the monitor the mode is on ("" when it is off).</summary>
    public string Monitor => IsOn ? _monitor : "";

    /// <summary>Work area (pixels and the scale of its monitor) of the mode's monitor; null when the mode is off.</summary>
    public Screens.Monitor? Area => IsOn ? Screens.All().FirstOrDefault(m => string.Equals(m.Name, _monitor, StringComparison.OrdinalIgnoreCase)) : null;

    public void Toggle()
    {
        if (IsOn) Exit(); else Enter(null);
    }

    /// <summary>Takes the monitor the window is on (or the saved one at the start); a missing one means the primary.</summary>
    public void Enter(string? wanted)
    {
        if (IsOn) { Reapply(); return; }
        var hwnd = new WindowInteropHelper(_win).EnsureHandle();
        var all = Screens.All();
        if (all.Count == 0) return;
        _strip ??= BuildStrip(hwnd);
        wanted ??= Screens.Of(hwnd)?.Name;
        var box = ScreenPlan.Choose(all.Select(m => m.Box).ToList(), wanted);
        if (box == null) return;
        _state = _win.WindowState;
        _normal = _win.WindowState == WindowState.Normal ? new Rect(_win.Left, _win.Top, _win.Width, _win.Height) : _win.RestoreBounds;
        if (_normal.IsEmpty || _normal.Width < 400) _normal = new Rect(_win.Left, _win.Top, Math.Max(_win.Width, 800), Math.Max(_win.Height, 600));
        _style = _win.WindowStyle;
        _resize = _win.ResizeMode;
        IsOn = true;
        _monitor = box.Name;
        if (_win.WindowState != WindowState.Normal) _win.WindowState = WindowState.Normal;
        _win.WindowStyle = WindowStyle.None;
        _win.ResizeMode = ResizeMode.NoResize;
        Hook(hwnd);
        Reapply();
        _settings.FullScreen = true;
        _settings.FullScreenMonitor = _monitor;
        Save();
        _edge.Start();
        Changed?.Invoke(true);
    }

    public void Exit()
    {
        if (!IsOn) return;
        IsOn = false;
        LastExitTick = Environment.TickCount64;
        _edge.Stop();
        HideStrip();
        _win.WindowStyle = _style;
        _win.ResizeMode = _resize;
        // the window goes back to where it was; on a monitor that is gone since, to the middle of the one it is on now
        var all = Screens.All();
        var mon = all.FirstOrDefault(m => m.Name == _monitor) ?? all.FirstOrDefault(m => m.Primary) ?? all.FirstOrDefault();
        var r = _normal;
        if (mon != null)
        {
            double s = mon.Scale;
            var (l, t, w, h) = ScreenPlan.PlaceOn(r.Left, r.Top, r.Width, r.Height, mon.WorkLeft / s, mon.WorkTop / s, mon.WorkWidth / s, mon.WorkHeight / s);
            r = new Rect(l, t, w, h);
        }
        _win.Left = r.Left; _win.Top = r.Top; _win.Width = r.Width; _win.Height = r.Height;
        if (_state == WindowState.Maximized) _win.WindowState = WindowState.Maximized;
        _settings.FullScreen = false;
        Save();
        Changed?.Invoke(false);
    }

    /// <summary>The monitor changed (unplugged, resolution, scale): the mode follows, an unplugged one means the primary.</summary>
    public void Reapply()
    {
        if (!IsOn) return;
        var all = Screens.All();
        var box = ScreenPlan.Choose(all.Select(m => m.Box).ToList(), _monitor);
        if (box == null) return;
        if (!string.Equals(box.Name, _monitor, StringComparison.OrdinalIgnoreCase))
        {
            _monitor = box.Name;
            _settings.FullScreenMonitor = _monitor;
            Save();
        }
        var m = all.First(x => x.Name == box.Name);
        var hwnd = new WindowInteropHelper(_win).Handle;
        Screens.Place(hwnd, m.Left, m.Top, m.Width, m.Height);
        PlaceStrip(m);
    }

    private void Hook(IntPtr hwnd)
    {
        if (_hooked) return;
        _hooked = true;
        HwndSource.FromHwnd(hwnd)?.AddHook((IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) =>
        {
            // after WPF has taken its own size of the new scale, the mode puts the window on the whole monitor again
            if (IsOn && (msg == WmDisplayChange || msg == WmDpiChanged))
                _win.Dispatcher.BeginInvoke(DispatcherPriority.Background, Reapply);
            return IntPtr.Zero;
        });
    }

    private void Save()
    {
        try { _settings.Save(); }
        catch (Exception ex) { Log.Write("full screen: settings: " + ex.Message); }
    }

    // ------------------------------------------------------------------ the strip at the top edge

    private readonly TextBlock _stripText = new() { Text = "⤢ Exit full screen  (F11)", Foreground = Brushes.White, FontSize = 13, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
    private Screens.Monitor? _stripMonitor;

    private Window BuildStrip(IntPtr owner)
    {
        var w = new Window
        {
            WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, ShowInTaskbar = false, ShowActivated = false,
            Background = new SolidColorBrush(Color.FromArgb(235, 32, 33, 36)), Width = 240, Height = 34,
            Content = new Border { Cursor = System.Windows.Input.Cursors.Hand, Background = Brushes.Transparent, Child = _stripText },
        };
        new WindowInteropHelper(w) { Owner = owner };
        w.MouseLeftButtonUp += (_, _) => Exit();
        return w;
    }

    private void PlaceStrip(Screens.Monitor m)
    {
        _stripMonitor = m;
        if (_strip?.IsVisible != true) return;
        MoveStrip(m);
    }

    private void MoveStrip(Screens.Monitor m)
    {
        int w = (int)Math.Round(240 * m.Scale), h = (int)Math.Round(34 * m.Scale);
        var hwnd = new WindowInteropHelper(_strip!).EnsureHandle();
        Screens.Place(hwnd, m.Left + (m.Width - w) / 2, m.Top, w, h);
    }

    private void HideStrip()
    {
        if (_strip?.IsVisible == true) _strip.Hide();
    }

    // the cursor at the top edge of the monitor shows the strip; away from it for a moment hides it again. The timer
    // polls the cursor position, so nothing depends on the page (which may be hung)
    private void EdgeTick()
    {
        if (!IsOn || _strip == null || _stripMonitor == null || Screens.Cursor() is not { } c) return;
        var m = _stripMonitor;
        int w = (int)Math.Round(240 * m.Scale), h = (int)Math.Round(34 * m.Scale);
        int x0 = m.Left + (m.Width - w) / 2;
        bool atEdge = c.X >= x0 && c.X < x0 + w && c.Y >= m.Top && c.Y <= m.Top + 2;
        bool onStrip = _strip.IsVisible && c.X >= x0 - 20 && c.X < x0 + w + 20 && c.Y >= m.Top && c.Y < m.Top + h + 20;
        if (atEdge && !_strip.IsVisible)
        {
            MoveStrip(m);
            _strip.Show();
            MoveStrip(m);
        }
        if (onStrip || atEdge) _outSince = 0;
        else if (_strip.IsVisible)
        {
            if (_outSince == 0) _outSince = Environment.TickCount64;
            else if (Environment.TickCount64 - _outSince > 1200) { _outSince = 0; HideStrip(); }
        }
    }
}
