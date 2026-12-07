// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
namespace CO.Module.Web;

// Extension buttons next to the address field (0.5.0). Every enabled extension with a popup or options page gets an icon;
// "Убрать с панели" hides it (<profile>/extensions-toolbar.json, a list of hidden ids). A click opens the popup in a small
// window under the button, sized to its content like Chrome (at most 800×600) and closed when it loses focus or the
// extension calls window.close(); a page the popup opens elsewhere goes to a personal tab.
public sealed partial class BrowserWindow {
    readonly StackPanel extensionBar=new(){Orientation=Orientation.Horizontal,VerticalAlignment=VerticalAlignment.Center};
    Window? extensionPopup;
    string ToolbarFile=>Path.Combine(profile,"extensions-toolbar.json");
    HashSet<string> HiddenOnBar(){try{return JsonSerializer.Deserialize<HashSet<string>>(File.ReadAllText(ToolbarFile))??new();}catch{return new();}}
    void SetOnBar(string id,bool on) {
        try {
            var hidden=HiddenOnBar();if(on)hidden.Remove(id);else hidden.Add(id);
            Directory.CreateDirectory(profile);var tmp=ToolbarFile+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(hidden));File.Move(tmp,ToolbarFile,true);
        } catch {status.Text="Панель расширений не сохранена.";}
    }
    // The toolbar icon: action.default_icon (a path or sizes), else the extension's icons; the size nearest 32 px.
    static string? ExtensionIconFile(string folder) {
        try {
            var m=JsonNode.Parse(File.ReadAllText(Path.Combine(folder,"manifest.json")));
            foreach(var node in new[]{m?["action"]?["default_icon"],m?["browser_action"]?["default_icon"],m?["icons"]}) {
                string? rel=null;
                if(node is JsonValue v && v.TryGetValue<string>(out var one))rel=one;
                else if(node is JsonObject sizes)
                    rel=sizes.Select(kv=>(Size:int.TryParse(kv.Key,out var n)?n:0,Path:kv.Value is JsonValue p && p.TryGetValue<string>(out var s)?s:null))
                        .Where(x=>x.Path is not null && x.Size>0).OrderBy(x=>x.Size>=32?x.Size-32:1000+32-x.Size).Select(x=>x.Path).FirstOrDefault();
                if(rel is null || rel.Contains(".."))continue;
                var file=Path.GetFullPath(Path.Combine(folder,rel.TrimStart('/','\\')));
                if(file.StartsWith(Path.GetFullPath(folder),StringComparison.OrdinalIgnoreCase) && File.Exists(file))return file;
            }
        } catch {}
        return null;
    }
    async Task RefreshToolbar() {
        if(closed || PersonalCoreProfile() is not {} core)return;
        List<CoreWebView2BrowserExtension> list;
        try{list=(await core.GetBrowserExtensionsAsync()).ToList();}catch{return;}
        try {RebuildToolbar(list);} catch {status.Text="Панель расширений не обновилась; они доступны в ⋮ → Расширения….";}
    }
    void RebuildToolbar(List<CoreWebView2BrowserExtension> list) {
        var index=ReadIndex();var hidden=HiddenOnBar();
        extensionBar.Children.Clear();
        foreach(var e in list.Where(e=>e.IsEnabled && index.ContainsKey(e.Id) && !hidden.Contains(e.Id))) {
            var folder=Path.Combine(ExtensionsDir,index[e.Id]);var pages=ExtensionPages(folder);
            if(pages.Popup is null && pages.Options is null)continue;
            var id=e.Id;var name=e.Name;var popup=pages.Popup;var options=pages.Options;
            object content=name.Length>0?name[..1].ToUpperInvariant():"?";
            try {if(ExtensionIconFile(folder) is {} file && DecodeIcon(File.ReadAllBytes(file)) is {} image)content=new Image{Source=image,Width=18,Height=18};}
            catch {/* an unreadable icon keeps the letter */}
            var button=new Button{Content=content,ToolTip=name,Padding=new Thickness(7,5,7,5),MinWidth=32};
            System.Windows.Automation.AutomationProperties.SetName(button,name);
            button.Click+=(_,_)=>{if(popup is not null)ShowExtensionPopup(id,popup,button);else _=NewTab(false,$"chrome-extension://{id}/{options}");};
            var menu=new ContextMenu();
            void Item(string text,Action act){var item=new MenuItem{Header=text};item.Click+=(_,_)=>act();menu.Items.Add(item);}
            if(popup is not null)Item("Открыть во вкладке",()=>_=NewTab(false,$"chrome-extension://{id}/{popup}"));
            if(options is not null)Item("Настройки",()=>_=NewTab(false,$"chrome-extension://{id}/{options}"));
            Item("Убрать с панели",()=>{SetOnBar(id,false);_=RefreshToolbar();status.Text=name+" убрано с панели; вернуть — ⋮ → Расширения….";});
            Item("Расширения…",ShowExtensions);
            button.ContextMenu=menu;
            extensionBar.Children.Add(button);
        }
    }
    async void ShowExtensionPopup(string id,string page,FrameworkElement anchor) {
        // a second click on the same icon closes its popup
        if(extensionPopup is {} open){var same=(string)open.Tag==id;open.Close();if(same)return;}
        // the tab the popup is opened from, taken at the click (see the window shim below)
        (string Url,string Title)? origin=null;
        try{if(Current is {Private:false} from && from.View.CoreWebView2 is {} fc && PageStore.Allowed(fc.Source))origin=(fc.Source,fc.DocumentTitle);}catch{}
        var view=new WebView2();
        var frame=new Border{BorderThickness=new Thickness(1),Child=view};frame.SetResourceReference(Border.BorderBrushProperty,"ChromeLine");
        // starts tiny and off screen: the page is measured first, then the window comes under the button
        var w=new Window{Owner=this,WindowStyle=WindowStyle.None,ResizeMode=ResizeMode.NoResize,ShowInTaskbar=false,Width=27,Height=27,
            Left=-32000,Top=-32000,Content=frame,Tag=id,Title="Расширение"};
        var gone=false;
        w.Closed+=(_,_)=>{gone=true;try{view.Dispose();}catch{}if(extensionPopup==w)extensionPopup=null;};
        w.Deactivated+=(_,_)=>{if(!gone)w.Dispatcher.BeginInvoke(()=>{if(!gone)w.Close();});};
        w.KeyDown+=(_,e)=>{if(e.Key==System.Windows.Input.Key.Escape)w.Close();};
        extensionPopup=w;w.Show();
        try {
            var environment=await BrowserEnvironment();if(gone)return;
            var options=environment.CreateCoreWebView2ControllerOptions();options.ProfileName=PersonalProfile;options.IsInPrivateModeEnabled=false;
            await view.EnsureCoreWebView2Async(environment,options);if(gone)return;
            var c=view.CoreWebView2;
            // the password settings belong to the whole personal profile (BrowserWindow.Windows): the popup leaves them alone
            c.Settings.IsWebMessageEnabled=false;c.Settings.AreHostObjectsAllowed=false;
            c.Settings.AreDefaultContextMenusEnabled=true;c.Settings.IsStatusBarEnabled=false;
            c.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
            c.DownloadStarting+=(_,e)=>e.Cancel=true;
            var home=$"chrome-extension://{id}/";
            // the popup stays on its own extension; anything else (a site, the popout of the extension) opens as a tab
            c.NavigationStarting+=(_,e)=>{if(e.Uri.StartsWith(home,StringComparison.Ordinal))return;e.Cancel=true;if(PageStore.Allowed(e.Uri)||ExtensionUrl(e.Uri))_=NewTab(false,e.Uri);w.Close();};
            c.NewWindowRequested+=async(_,e)=>{
                if(!(e.Uri=="about:blank" || PageStore.Allowed(e.Uri) || ExtensionUrl(e.Uri))){e.Handled=true;return;}
                var deferral=e.GetDeferral();
                try {if((await NewTab())?.CoreWebView2 is {} opened)e.NewWindow=opened;else e.Handled=true;}
                catch {e.Handled=true;}
                finally {deferral.Complete();w.Close();}
            };
            c.WindowCloseRequested+=(_,_)=>w.Close();
            c.ProcessFailed+=(_,e)=>{if(e.ProcessFailedKind!=CoreWebView2ProcessFailedKind.FrameRenderProcessExited)w.Close();};
            var loaded=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            c.NavigationCompleted+=(_,e)=>loaded.TrySetResult(e.IsSuccess);
            // Chrome's popup belongs to the window of the tab it was opened from; here every WebView2 is a window of its own, so
            // chrome.windows.getCurrent / tabs.query({currentWindow}) of the popup would name the popup itself (Authenticator's
            // QR scan then finds no page). The popup gets the window of the person's current tab instead, taken at the click
            // (address and title: the extension API knows no id of a WebView2; of two tabs with both equal the first one wins).
            if(origin is {} o)await c.AddScriptToExecuteOnDocumentCreatedAsync(PopupWindowShim(o.Url,o.Title));
            if(gone)return;
            c.Navigate(home+page);
            if(!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(20))){if(!gone){status.Text="Окно расширения не загрузилось.";w.Close();}return;}
            // Chrome sizes a popup to its content (min 25×25, max 800×600); the content may grow while it renders
            // a page without its own width (it fills whatever it gets, e.g. Bitwarden) gets Chrome's usual 380×600
            double width=0,height=0;bool fluid=false;
            for(int i=0;i<25 && !gone;i++) {
                var json=await c.ExecuteScriptAsync("(()=>{const d=document.documentElement,b=document.body;return [Math.max(d.scrollWidth,b?b.scrollWidth:0),Math.max(d.scrollHeight,b?b.scrollHeight:0)]})()");
                if(gone)return;
                using var size=JsonDocument.Parse(json);
                if(i==2 && width<200)fluid=true;
                var nw=fluid?380:Math.Clamp(size.RootElement[0].GetDouble(),120,800);var nh=fluid?600:Math.Clamp(size.RootElement[1].GetDouble(),60,600);
                if(nw>width || nh>height || i==0){width=Math.Max(width,nw);height=Math.Max(height,nh);w.Width=width+2;w.Height=height+2;PlacePopup(w,anchor);}
                await Task.Delay(i<6?80:250);
            }
        } catch(Exception) when (gone) {}
        catch {status.Text="Окно расширения не открылось; откройте его во вкладке (правый щелчок по значку).";if(!gone)w.Close();}
    }
    public static string PopupWindowShim(string fromUrl,string fromTitle="")=>"(()=>{const from="+JsonSerializer.Serialize(fromUrl)+",title="+JsonSerializer.Serialize(fromTitle)+";"+
        "const W=globalThis.chrome&&chrome.windows,T=globalThis.chrome&&chrome.tabs;if(!W||!W.getCurrent||!T||!T.query)return;"+
        "const getCurrent=W.getCurrent.bind(W),query=T.query.bind(T);"+
        "const own=info=>query({}).then(ts=>{const t=ts.find(t=>t.url===from&&t.title===title)||ts.find(t=>t.url===from);return t?W.get(t.windowId,info||{}):getCurrent(info||{});}).catch(()=>getCurrent(info||{}));"+
        "const done=(p,cb)=>{if(cb){p.then(cb,()=>cb(undefined));return undefined;}return p;};"+
        "W.getCurrent=function(...a){const cb=typeof a[a.length-1]==='function'?a.pop():undefined;return done(own(a[0]),cb);};"+
        "T.query=function(q,cb){if(q&&q.currentWindow===true){const r={...q};delete r.currentWindow;return done(own().then(w=>query({...r,windowId:w.id})),cb);}return cb?query(q,cb):query(q);};"+
        "})();";
    // Right edge under the right edge of the button, never left of the browser window.
    void PlacePopup(Window w,FrameworkElement anchor) {
        try {
            if(PresentationSource.FromVisual(anchor) is not {CompositionTarget:{} target})return;
            var bottomRight=target.TransformFromDevice.Transform(anchor.PointToScreen(new Point(anchor.ActualWidth,anchor.ActualHeight)));
            var origin=target.TransformFromDevice.Transform(PointToScreen(new Point(0,0)));
            w.Left=Math.Max(bottomRight.X-w.Width,origin.X);w.Top=bottomRight.Y+4;
        } catch {}
    }
}
