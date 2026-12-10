// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Web.WebView2.Wpf;
namespace CO.Module.Web;

// The tab strip. The WPF WebView2 control re-raises the page's non-character keys (arrows, Home, End, F-keys, keys with
// Ctrl/Alt) as WPF key events, and they bubble up to this TabControl. TabControl turns Home and End into "first tab" and
// "last tab", so Home/End (also Fn+←/→ on laptops, Ctrl+Home/End) in a text field of the page switched tabs and never
// reached the page. Keys from a page only keep Ctrl+Tab / Ctrl+Shift+Tab here, like Chrome.
sealed class BrowserTabs : TabControl {
    // the window's implicit TabControl style keeps applying to this subclass
    public BrowserTabs()=>SetResourceReference(StyleProperty,typeof(TabControl));
    protected override void OnKeyDown(KeyEventArgs e) {
        if(e.OriginalSource is WebView2 && e.Key!=Key.Tab)return;
        base.OnKeyDown(e);
    }
    // A click that landed on a tab header, not on its × or another button inside it.
    public static bool OnTabHeader(object? source) {
        for(var d=source as DependencyObject;d is not null;d=d is Visual?VisualTreeHelper.GetParent(d):LogicalTreeHelper.GetParent(d)) {
            if(d is ButtonBase)return false;
            if(d is TabItem)return true;
            if(d is TabControl)return false;
        }
        return false;
    }
}
