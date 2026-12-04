// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using CO.Core.Auth;
using CO.Module.Web;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
// --ui-check <folder> <store id>...: a throwaway profile with real store extensions - the toolbar icons, each popup in its
// window (size, screenshot), a parked page's site icon, then a killed browser process and the tabs that come back.
// Screenshots go to <folder> through PrintWindow, so the window may stay off screen.
internal static class UiCheck {
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd,IntPtr hdc,uint flags);
    static void Shot(Window w,string file) {
        var hwnd=new WindowInteropHelper(w).Handle;var dpi=VisualTreeHelperDpi(w);
        int width=(int)(w.ActualWidth*dpi),height=(int)(w.ActualHeight*dpi);if(width<2||height<2)return;
        var screen=GetDC(IntPtr.Zero);var dc=CreateCompatibleDC(screen);var bmp=CreateCompatibleBitmap(screen,width,height);var old=SelectObject(dc,bmp);
        try {
            PrintWindow(hwnd,dc,2);
            var source=Imaging.CreateBitmapSourceFromHBitmap(bmp,IntPtr.Zero,Int32Rect.Empty,System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions());
            var encoder=new System.Windows.Media.Imaging.PngBitmapEncoder();encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(source));
            using var f=File.Create(file);encoder.Save(f);
        } finally {SelectObject(dc,old);DeleteObject(bmp);DeleteDC(dc);ReleaseDC(IntPtr.Zero,screen);}
    }
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);[DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h,IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);[DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc,int w,int h);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr o);[DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);[DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    static double VisualTreeHelperDpi(Window w)=>PresentationSource.FromVisual(w)?.CompositionTarget?.TransformToDevice.M11??1;
    static T Field<T>(object o,string name)=>(T)o.GetType().GetField(name,BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.Instance)!.GetValue(o)!;
    static object? Call(object o,string name,params object?[] args)=>o.GetType().GetMethods(BindingFlags.NonPublic|BindingFlags.Instance).First(m=>m.Name==name&&m.GetParameters().Length==args.Length).Invoke(o,args);
    public static void Run(string folder,string[] ids) {
        Directory.CreateDirectory(folder);
        var root=Path.Combine(Path.GetTempPath(),"cordyceps-ui-"+Guid.NewGuid());
        var app=new Application();var window=new BrowserWindow(new PageStore(Path.Combine(root,"store"),"synthetic",new MemorySecretStore()),Path.Combine(root,"profile")){ShowInTaskbar=false,Left=-20000,Top=-20000,Width=1200,Height=800,ShowActivated=false};
        var lines=new List<string>();void Log(string s){lines.Add(s);File.WriteAllLines(Path.Combine(folder,"report.txt"),lines);}
        window.Loaded+=async(_,_)=>{
            try {
                var tabs=Field<TabControl>(window,"tabs");
                for(int i=0;i<200 && !(tabs.Items.Count>0 && ((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2 is not null);i++)await Task.Delay(100);
                var core=((WebView2)((TabItem)tabs.Items[0]).Content).CoreWebView2;
                foreach(var id in ids) {
                    try {Log("install "+id+" "+await (Task<string>)Call(window,"InstallFromStore",core.Profile,id)!);}
                    catch(Exception e){Log("FAIL "+id+" "+(e.InnerException??e).Message);}
                }
                await (Task)Call(window,"RefreshToolbar")!;
                var bar=Field<StackPanel>(window,"extensionBar");
                Log("toolbar buttons: "+bar.Children.Count+" "+string.Join(", ",bar.Children.OfType<Button>().Select(b=>b.ToolTip+(b.Content is Image?" [icon]":" [letter]"))));
                // a site with a favicon, parked
                core.Navigate("https://en.wikipedia.org/wiki/Cordyceps");await Task.Delay(6000);
                Call(window,"TogglePark",(TabItem)tabs.Items[0]);await Task.Delay(500);
                Log("first tab icon: "+(Field<object>(((TabItem)tabs.Items[0]).Tag,"Icon")!=null));
                Log("parked icons: "+(Directory.Exists(Path.Combine(root,"profile","parked-icons"))?Directory.GetFiles(Path.Combine(root,"profile","parked-icons")).Length:0));
                await Task.Delay(800);
                Shot(window,Path.Combine(folder,"window.png"));
                int n=0;
                foreach(var b in bar.Children.OfType<Button>().ToList()) {
                    b.RaiseEvent(new RoutedEventArgs(System.Windows.Controls.Primitives.ButtonBase.ClickEvent));
                    await Task.Delay(4000);
                    var popup=Field<Window?>(window,"extensionPopup");
                    if(popup is null){Log("popup "+b.ToolTip+": none");continue;}
                    Log($"popup {b.ToolTip}: {popup.Width:0}x{popup.Height:0} at {popup.Left:0},{popup.Top:0}");
                    try {
                        var pc=((WebView2)((Border)popup.Content).Child).CoreWebView2;
                        var probe="(async()=>{const r={tabs:typeof chrome.tabs,query:typeof chrome.tabs?.query,capture:typeof chrome.tabs?.captureVisibleTab,scripting:typeof chrome.scripting?.executeScript};try{const t=await chrome.tabs.query({active:true,lastFocusedWindow:true});r.active=t.map(x=>x.url);}catch(e){r.err=String(e);}try{r.shot=(await chrome.tabs.captureVisibleTab(undefined,{format:'png'})).length;}catch(e){r.shotErr=String(e);}return JSON.stringify(r);})()";
                        var res=await pc.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{expression=probe,awaitPromise=true,returnByValue=true}));
                        Log("  api: "+res);
                    } catch(Exception e){Log("  api probe failed: "+e.Message);}
                    Shot(popup,Path.Combine(folder,$"popup{++n}.png"));popup.Close();await Task.Delay(300);
                }
                // the engine dies: tabs come back
                var before=tabs.Items.Count;var pid=core.BrowserProcessId;
                System.Diagnostics.Process.GetProcessById((int)pid).Kill();
                await Task.Delay(8000);
                var after=tabs.Items.Cast<TabItem>().Select(t=>((WebView2)t.Content).CoreWebView2?.Source??"(none)").ToList();
                Log($"crash: tabs {before} -> {after.Count}: {string.Join(" | ",after)}; status: {Field<TextBlock>(window,"status").Text}");
                Shot(window,Path.Combine(folder,"after-crash.png"));
            } catch(Exception e){Log("ERROR "+e);}
            finally {window.Close();app.Shutdown();}
        };
        app.Run(window);
    }
}
