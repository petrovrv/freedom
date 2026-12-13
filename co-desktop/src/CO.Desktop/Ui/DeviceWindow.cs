// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;

namespace CO.Desktop.Ui;

// Doctor, Device and Subscriptions work without sign-in, pairing, the site or Bridge.
// Other computer settings open directly in their own windows, from Settings or the offline Device page.
public sealed class DeviceWindow : Window
{
    private readonly TabControl _tabs;
    private readonly Dictionary<string, Window> _settingsPages = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, (Func<UIElement> Create, Func<bool> Allowed)> _deferredPages = new(StringComparer.OrdinalIgnoreCase);
    private bool _closing;

    public DeviceWindow(TabControl tabs)
    {
        _tabs = tabs;
        Title = "CO Desktop — Doctor and device";
        Width = 520;
        Height = 720;
        MinWidth = 380;
        MinHeight = 320;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Icon = AppIcon.Window();
        Content = tabs;
        Closing += (_, e) =>
        {
            if (_closing) return;
            e.Cancel = true;
            Hide();
        };
    }

    public void AddSettingsPage(string name, UIElement content)
    {
        var window = new Window
        {
            Title = "CO Desktop — " + name, Width = 620, Height = 720, MinWidth = 380, MinHeight = 320,
            WindowStartupLocation = WindowStartupLocation.CenterScreen, Icon = AppIcon.Window(), Content = content,
        };
        window.Closing += (_, e) =>
        {
            if (_closing) return;
            e.Cancel = true;
            window.Hide(); // preserve form input and the controls used by live refresh callbacks
        };
        _settingsPages.Add(name, window);
    }

    // A first sign-in can change the role after this window was built. Evaluate access on every open,
    // create privileged controls only after access is granted, and keep operation-level guards as well.
    public void AddDeferredSettingsPage(string name, Func<UIElement> create, Func<bool> allowed) =>
        _deferredPages.Add(name, (create, allowed));

    public void RefreshSettingsAccess()
    {
        foreach (var (name, entry) in _deferredPages)
            if (!entry.Allowed() && _settingsPages.TryGetValue(name, out var window)) window.Hide();
    }

    public void CloseForGood()
    {
        _closing = true;
        foreach (var window in _settingsPages.Values) window.Close();
        Close();
    }

    // Keep the established Web->native names; unknown or unavailable pages do not open an unrelated window.
    public bool ShowTab(string? tab)
    {
        if (tab != null && _deferredPages.TryGetValue(tab, out var entry))
        {
            if (!entry.Allowed()) { RefreshSettingsAccess(); return false; }
            if (!_settingsPages.ContainsKey(tab)) AddSettingsPage(tab, entry.Create());
        }
        if (tab != null && _settingsPages.TryGetValue(tab, out var page)) { Present(page); return true; }
        var item = _tabs.Items.OfType<TabItem>().FirstOrDefault(t =>
            string.Equals(t.Header as string, tab, StringComparison.OrdinalIgnoreCase));
        if (tab != null && item == null) return false;
        if (item != null) _tabs.SelectedItem = item;
        Present(this);
        return true;
    }

    private static void Present(Window window)
    {
        if (!window.IsVisible) window.Show();
        if (window.WindowState == WindowState.Minimized) window.WindowState = WindowState.Normal;
        if (window.ShowActivated && !window.IsActive) window.Activate();
    }
}
