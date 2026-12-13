// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using CO.Desktop.Ui;

internal static class Program
{
    [STAThread] static void Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        int checks = 0;
        void Check(bool ok, string description) { if (!ok) throw new Exception(description); checks++; }
        // Move only these synthetic windows outside the desktop; no services, sign-ins or user profile are loaded.
        void HideFromDesktop(Window w)
        {
            w.ShowActivated = false; w.ShowInTaskbar = false; w.WindowStartupLocation = WindowStartupLocation.Manual;
            w.Left = -10000; w.Top = -10000;
        }
        var tabs = new TabControl();
        foreach (var name in new[] { "Doctor", "Device", "Subscriptions" }) tabs.Items.Add(new TabItem { Header = name });
        var device = new DeviceWindow(tabs);
        HideFromDesktop(device);
        try
        {
            var pages = new[] { "Folders", "Connectors", "Browser", "Permissions", "Activity", "Owner" };
            foreach (var name in pages) device.AddSettingsPage(name, new TextBox { Text = name + " unsaved" });
            foreach (Window w in app.Windows) HideFromDesktop(w);
            foreach (var name in pages)
            {
                Check(device.ShowTab(name.ToLowerInvariant()), name + " route");
                var window = app.Windows.Cast<Window>().Single(w => w.Title.EndsWith("— " + name));
                Check(window.IsVisible && !device.IsVisible, name + " opens independently");
                var input = (TextBox)window.Content; input.Text += " edit";
                window.Close();
                Check(!window.IsVisible, name + " closes without discarding input");
                Check(device.ShowTab(name) && ReferenceEquals(window.Content, input) && input.Text.EndsWith(" edit"), name + " reopen");
                window.Hide();
            }
            Check(tabs.Items.Count == 3, "settings pages must not become device tabs");
            Check(!device.ShowTab("unknown") && !device.IsVisible, "invalid route must fail without opening default");
            foreach (var name in new[] { "Doctor", "Device", "Subscriptions" })
            {
                Check(device.ShowTab(name) && ((TabItem)tabs.SelectedItem).Header.Equals(name), name + " native route");
                device.Hide();
            }
            Check(device.ShowTab(null), "default native route"); device.Close();
            Check(!device.IsVisible && device.ShowTab("Device"), "native window reopens after close");
            var member = new DeviceWindow(new TabControl()); HideFromDesktop(member);
            bool ownerRole = false; int ownerControls = 0;
            member.AddDeferredSettingsPage("Owner", () => { ownerControls++; return new TextBox(); }, () => ownerRole);
            Check(!member.ShowTab("Owner") && ownerControls == 0, "member cannot create or open owner controls");
            // Same process/window: first sign-in grants the role after construction.
            ownerRole = true;
            Check(member.ShowTab("Owner") && ownerControls == 1, "first owner sign-in enables the page without restart");
            var ownerWindow = app.Windows.Cast<Window>().Last(w => w.Title.EndsWith("— Owner"));
            HideFromDesktop(ownerWindow);
            Check(member.ShowTab("Owner") && ownerControls == 1, "owner page is reused");
            ownerRole = false; member.RefreshSettingsAccess();
            Check(!ownerWindow.IsVisible && !member.ShowTab("Owner"), "role loss hides and denies owner page");
            ownerRole = true;
            Check(member.ShowTab("Owner") && ownerControls == 1, "owner page returns after role restoration");
            member.CloseForGood();
        }
        finally { device.CloseForGood(); }
        Check(app.Windows.Count == 0, "shutdown closes every settings window");
        Console.WriteLine($"PASS {checks} native settings checks");
        app.Shutdown();
    }
}

// Only the app icon is substituted: this test runs the actual routing/window code without starting CO Desktop.
namespace CO.Desktop { public static class AppIcon { public static ImageSource? Window() => null; } }
