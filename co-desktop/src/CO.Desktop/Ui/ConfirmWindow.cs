// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace CO.Desktop.Ui;

/// <summary>
/// The question CO Desktop asks before Settings of CO Web widens what agents may do on this computer (DeviceEdit). Own
/// window instead of a MessageBox because a MessageBox answers to the letter keys (Y / N, and their translations), which
/// a script could type; here "No" is the default (Enter, Esc, the close button), "Yes" has no access key and only
/// becomes active after a second, so a stray key or click cannot give it.
/// </summary>
internal sealed class ConfirmWindow : Window
{
    private readonly Button _yes = new() { Content = "Yes, allow", MinWidth = 110, Margin = new Thickness(8, 0, 0, 0), IsEnabled = false, Focusable = false };

    private ConfirmWindow(Window owner, string question)
    {
        Title = "CO Desktop — confirm";
        Owner = owner;
        SizeToContent = SizeToContent.WidthAndHeight;
        MaxWidth = 520;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;
        ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false;
        var no = new Button { Content = "No", MinWidth = 110, IsDefault = true, IsCancel = true };
        no.Click += (_, _) => { DialogResult = false; };
        _yes.Click += (_, _) => { DialogResult = true; };
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 14, 0, 0) };
        buttons.Children.Add(no);
        buttons.Children.Add(_yes);
        var panel = new StackPanel { Margin = new Thickness(16) };
        panel.Children.Add(new TextBlock { Text = question, TextWrapping = TextWrapping.Wrap });
        panel.Children.Add(new TextBlock { Text = "Asked by Settings of CO Web on this computer.", Foreground = System.Windows.Media.Brushes.Gray, Margin = new Thickness(0, 8, 0, 0) });
        panel.Children.Add(buttons);
        Content = panel;
        Loaded += (_, _) =>
        {
            no.Focus();
            var t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1000) };
            t.Tick += (_, _) => { t.Stop(); _yes.IsEnabled = true; };
            t.Start();
        };
    }

    /// <summary>True only for an explicit click on "Yes, allow".</summary>
    public static bool Ask(Window owner, string question) => new ConfirmWindow(owner, question).ShowDialog() == true;
}
