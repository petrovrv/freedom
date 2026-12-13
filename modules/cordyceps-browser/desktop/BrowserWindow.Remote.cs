// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
namespace CO.Module.Web;

public sealed partial class BrowserWindow {
    public Func<string,JsonObject,CancellationToken,Task<JsonNode?>>? RemoteSite {get;set;}
    RemoteHost? remoteHost; BrowserWindow? remoteWindow; bool remoteOnly;Action? remoteRevoke;
    readonly Dictionary<Page,string> remoteIds=new();
    string remoteGeneration="";Page? remotePage;long remoteNavigation=-1; readonly Dictionary<string,DateTime> remoteFrames=new();
    const int RemoteWidth=1100,RemoteHeight=700;
    string RemoteId(Page p){if(!remoteIds.TryGetValue(p,out var id))remoteIds[p]=id=Guid.NewGuid().ToString("N");return id;}
    public void ToggleRemote() {
        if(remoteOnly){remoteRevoke?.Invoke();return;}
        if(remoteHost?.Completion.IsCompleted==true)StopRemote();
        if(remoteHost is not null){StopRemote();status.Text="Удалённый доступ выключен.";return;}
        if(RemoteSite is null){status.Text="Удалённый доступ требует CO Desktop с входом в CO.";return;}
        var w=Spawn(null);w.remoteOnly=true;w.remoteRevoke=StopRemote;w.Title="Cordyceps — удалённое окно";
        w.ShowActivated=false;w.Width=1200;w.Height=850;w.Show();w.WindowState=WindowState.Minimized;
        remoteWindow=w;
        w.Closed+=(_,_)=>StopRemote();
        remoteHost=new RemoteHost(RemoteSite,
            ct=>Dispatcher.InvokeAsync(()=>w.RemoteCapture(ct)).Task.Unwrap(),
            (cmd,ct)=>Dispatcher.InvokeAsync(()=>w.RemoteInput(cmd,ct)).Task.Unwrap(),
            text=>{Dispatcher.BeginInvoke(new Action(()=>{if(!closed)status.Text=text;}));});
    }
    void TakeRemoteAway(){if(remoteOnly)remoteRevoke?.Invoke();else StopRemote();}
    void StopRemote(){var h=remoteHost;remoteHost=null;h?.Dispose();var w=remoteWindow;remoteWindow=null;if(w is not null&&!w.closed)w.Close();}
    // These narrow operations are exposed to the synthetic preview, never as agent tools or a CDP endpoint.
    public async Task<JsonObject> RemoteCapture(CancellationToken ct) {
        ct.ThrowIfCancellationRequested();
        var p=Current;if(closed||p is null||p.AgentOpened||p.View.CoreWebView2 is not {} c)throw new InvalidOperationException("page_unavailable");
        var nav=p.Generation;
        await c.CallDevToolsProtocolMethodAsync("Emulation.setDeviceMetricsOverride",JsonSerializer.Serialize(new{width=RemoteWidth,height=RemoteHeight,deviceScaleFactor=1,mobile=false}));
        var shot=await c.CallDevToolsProtocolMethodAsync("Page.captureScreenshot","{\"format\":\"jpeg\",\"quality\":65,\"captureBeyondViewport\":false}");
        ct.ThrowIfCancellationRequested();
        if(closed||p!=Current||nav!=p.Generation)throw new InvalidOperationException("page_changed");
        if(remotePage!=p||remoteNavigation!=nav){remoteGeneration=Guid.NewGuid().ToString("N");remotePage=p;remoteNavigation=nav;remoteFrames.Clear();}
        var now=DateTime.UtcNow;foreach(var stale in remoteFrames.Where(x=>now-x.Value>TimeSpan.FromSeconds(10)).Select(x=>x.Key).ToList())remoteFrames.Remove(stale);
        while(remoteFrames.Count>=64)remoteFrames.Remove(remoteFrames.Keys.First());
        var frameId=Guid.NewGuid().ToString("N");remoteFrames[frameId]=now;
        using var doc=JsonDocument.Parse(shot);var jpeg=doc.RootElement.GetProperty("data").GetString()!;
        if(jpeg.Length>1400000)throw new InvalidOperationException("frame_too_large");
        var list=new JsonArray();foreach(TabItem tab in tabs.Items.Cast<TabItem>().Take(32)) {
            var page=(Page)tab.Tag;if(page.AgentOpened)continue;
            list.Add(new JsonObject{["id"]=RemoteId(page),["title"]=page.Title[..Math.Min(page.Title.Length,200)],["selected"]=page==p});
        }
        var url=c.Source??"";
        return new JsonObject{["jpeg"]=jpeg,["width"]=RemoteWidth,["height"]=RemoteHeight,["generation"]=remoteGeneration,["frame_id"]=frameId,
            ["url"]=url[..Math.Min(url.Length,2048)],["title"]=p.Title[..Math.Min(p.Title.Length,200)],["tabs"]=list};
    }
    static readonly Dictionary<string,int> RemoteKeys=new(){["Enter"]=13,["Tab"]=9,["Backspace"]=8,["Delete"]=46,["Escape"]=27,["ArrowLeft"]=37,["ArrowUp"]=38,["ArrowRight"]=39,["ArrowDown"]=40,["Home"]=36,["End"]=35,["PageUp"]=33,["PageDown"]=34};
    public async Task RemoteInput(JsonObject command,CancellationToken ct) {
        ct.ThrowIfCancellationRequested();
        var p=Current;
        if(closed||p is null||p.AgentOpened||p!=remotePage||p.Generation!=remoteNavigation||command["generation"]?.GetValue<string>()!=remoteGeneration||!remoteFrames.TryGetValue(command["frame_id"]?.GetValue<string>()??"",out var capturedAt)||DateTime.UtcNow-capturedAt>TimeSpan.FromSeconds(10))throw new InvalidOperationException("stale_frame");
        var c=p.View.CoreWebView2??throw new InvalidOperationException("page_unavailable");
        async Task Cdp(string method,object args){ct.ThrowIfCancellationRequested();if(closed||Current!=p||p.Generation!=remoteNavigation)throw new InvalidOperationException("page_changed");await c.CallDevToolsProtocolMethodAsync(method,JsonSerializer.Serialize(args));}
        string S(string name)=>command[name]?.GetValue<string>()??"";
        double N(string name)=>command[name]?.GetValue<double>()??0;
        bool B(string name)=>command[name]?.GetValue<bool>()==true;
        var type=S("type");
        if(type=="navigate") {var url=S("url");if(url.Length>2048||!Uri.TryCreate(url,UriKind.Absolute,out var uri)||uri.Scheme is not ("http" or "https"))throw new InvalidOperationException("bad_url");Navigate(url);return;}
        if(type=="newtab"){if(tabs.Items.Count>=32)throw new InvalidOperationException("tab_limit");await NewTab();return;}
        if(type is "tab" or "close") {
            var tab=tabs.Items.Cast<TabItem>().FirstOrDefault(t=>RemoteId((Page)t.Tag)==S("id")&&!((Page)t.Tag).AgentOpened)??throw new InvalidOperationException("bad_tab");
            if(type=="tab")tabs.SelectedItem=tab;else CloseTab(tab);return;
        }
        if(type=="back"){if(c.CanGoBack)c.GoBack();return;}
        if(type=="forward"){if(c.CanGoForward)c.GoForward();return;}
        if(type=="reload"){c.Reload();return;}
        if(type=="text"){var text=S("text");if(text.Length>4096)throw new InvalidOperationException("text_limit");await Cdp("Input.insertText",new{text});return;}
        if(type=="key") {
            var key=S("key");int vk;
            if(!RemoteKeys.TryGetValue(key,out vk)){if(key.Length!=1||!char.IsAsciiLetterOrDigit(key[0])||!(B("ctrl")||B("alt")||B("meta")))throw new InvalidOperationException("bad_key");vk=char.ToUpperInvariant(key[0]);}
            var modifiers=(B("alt")?1:0)|(B("ctrl")?2:0)|(B("meta")?4:0)|(B("shift")?8:0);
            await Cdp("Input.dispatchKeyEvent",new{type="keyDown",key,windowsVirtualKeyCode=vk,modifiers});
            // Always release the key, even if a keydown navigated. No held remote modifiers.
            await c.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",JsonSerializer.Serialize(new{type="keyUp",key,windowsVirtualKeyCode=vk,modifiers=0}));return;
        }
        if(type is "click" or "scroll") {
            var x=N("x");var y=N("y");if(!double.IsFinite(x)||!double.IsFinite(y)||x<0||x>=RemoteWidth||y<0||y>=RemoteHeight)throw new InvalidOperationException("bad_point");
            if(type=="scroll") {var dx=N("deltaX");var dy=N("deltaY");if(!double.IsFinite(dx)||!double.IsFinite(dy)||Math.Abs(dx)>2000||Math.Abs(dy)>2000)throw new InvalidOperationException("bad_scroll");await Cdp("Input.dispatchMouseEvent",new{type="mouseWheel",x,y,deltaX=dx,deltaY=dy});}
            else {var button=S("button");if(button is not ("left" or "right"))throw new InvalidOperationException("bad_button");await Cdp("Input.dispatchMouseEvent",new{type="mousePressed",x,y,button,buttons=button=="left"?1:2,clickCount=1});await c.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type="mouseReleased",x,y,button,buttons=0,clickCount=1}));}
            return;
        }
        throw new InvalidOperationException("unknown_input");
    }
}
