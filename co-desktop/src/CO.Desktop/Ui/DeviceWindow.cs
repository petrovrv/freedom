// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;

namespace CO.Desktop.Ui;

// F17a.4 (SPEC §3.6c п. 10h, 8.3): the native window "Doctor and device" from the tray menu replaces the side panel of the
// main window. Doctor, Device and Subscriptions work here without a sign-in, a pairing, the site or Bridge (the window
// belongs to CO Desktop, not to a page). The other tabs of the former panel are in Settings of CO Web; for one release
// they stay here behind "Old panel" of the tray menu. Closing only hides the window (the tabs keep their state).
public sealed class DeviceWindow : Window
{
    public static readonly string[] OldTabs = { "Folders", "Connectors", "Browser", "Permissions", "Activity", "Owner" };

    private readonly TabControl _tabs;
    private readonly DesktopSettings _settings;
    private bool _closing;
    private bool _oldPanel;   // the setting, or on for this session only when a page asked for a tab of the old panel

    public DeviceWindow(TabControl tabs, DesktopSettings settings)
    {
        _tabs = tabs;
        _settings = settings;
        _oldPanel = settings.OldPanel;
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
            e.Cancel = true;   // the tabs live on; the window is shown again from the tray
            Hide();
        };
    }

    /// <summary>Shown by the main window when it closes for good.</summary>
    public void CloseForGood()
    {
        _closing = true;
        Close();
    }

    public bool OldPanel
    {
        get => _oldPanel;
        set
        {
            if (value == _oldPanel) return;   // the tray menu syncs its check box from here
            _oldPanel = value;
            _settings.OldPanel = value;
            try { _settings.Save(); } catch { /* ignore persistence errors */ }
            ApplyOldPanel();
        }
    }

    /// <summary>The tabs of the old panel are visible only while "Old panel" is on.</summary>
    public void ApplyOldPanel()
    {
        foreach (TabItem t in _tabs.Items)
            if (Array.IndexOf(OldTabs, t.Header as string) >= 0)
                t.Visibility = _oldPanel ? Visibility.Visible : Visibility.Collapsed;
        if (_tabs.SelectedItem is TabItem { Visibility: Visibility.Collapsed } || _tabs.SelectedItem == null)
            _tabs.SelectedItem = _tabs.Items.OfType<TabItem>().FirstOrDefault(t => t.Visibility == Visibility.Visible);
    }

    /// <summary>Shows the window on a tab (by its header); a tab of the old panel switches the old panel on.</summary>
    public void ShowTab(string? tab, bool fromWeb = false)
    {
        if (tab != null && Array.IndexOf(OldTabs, tab) >= 0 && !_oldPanel)
        {
            if (fromWeb) _oldPanel = true;   // this session only: a page must not change desktop.json
            else OldPanel = true;
        }
        ApplyOldPanel();
        var item = _tabs.Items.OfType<TabItem>().FirstOrDefault(t => string.Equals(t.Header as string, tab, StringComparison.OrdinalIgnoreCase)
            && t.Visibility == Visibility.Visible);
        if (item != null) _tabs.SelectedItem = item;
        if (!IsVisible) Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        if (!IsActive) Activate();
    }
}
