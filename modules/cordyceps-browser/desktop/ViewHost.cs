// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Reflection;
using System.Windows;
using Microsoft.Web.WebView2.Wpf;
namespace CO.Module.Web;

// The WPF WebView2 control remembers the window it was started in: it shuts its page down when that window closes and
// closes that whole window when the page calls window.close(). A Cordyceps tab moves between windows and a page's
// window.close() closes only its tab, so both are taken over here (private members of Microsoft.Web.WebView2.Wpf
// 1.0.4191: WebView2.m_webview2Base, WebView2Base._parentWindow, ParentWindow_Closed, CoreWebView2_WindowCloseRequested).
// If a future version renames them, Rehome/OwnClose report false and the old behaviour stays.
static class ViewHost {
    const BindingFlags Any=BindingFlags.NonPublic|BindingFlags.Instance;
    static object? Base(WebView2 view)=>typeof(WebView2).GetField("m_webview2Base",Any)?.GetValue(view);
    // The page now belongs to <to>: it stops when <to> closes, not when the window it came from closes.
    public static bool Rehome(WebView2 view,Window to) {
        try {
            if(Base(view) is not {} b || b.GetType().GetField("_parentWindow",Any) is not {} field || b.GetType().GetMethod("ParentWindow_Closed",Any) is not {} closed)return false;
            var handler=(EventHandler)Delegate.CreateDelegate(typeof(EventHandler),b,closed);
            if(field.GetValue(b) is Window old)old.Closed-=handler;
            field.SetValue(b,to);to.Closed+=handler;
            return true;
        } catch {return false;}
    }
    // The control no longer closes its window on window.close(); the browser's own handler closes the tab.
    public static bool OwnClose(WebView2 view) {
        try {
            if(Base(view) is not {} b || view.CoreWebView2 is not {} c || b.GetType().GetMethod("CoreWebView2_WindowCloseRequested",Any) is not {} m)return false;
            c.WindowCloseRequested-=(EventHandler<object>)Delegate.CreateDelegate(typeof(EventHandler<object>),b,m);
            return true;
        } catch {return false;}
    }
}
