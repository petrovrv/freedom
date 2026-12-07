// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
namespace CO.Module.Web;

// Agents of the person's own jobs (browser-agent and the tools built on it: LinkedIn, WhatsApp, 2dehands, Doccle …) work in
// the personal profile with its sign-ins, as they did in the CO browser (Edge). The engine opens a DevTools port on
// 127.0.0.1 (Chromium writes it to <profile>/EBWebView/DevToolsActivePort, the same reach the Edge port had), and a named
// pipe that only this Windows user can open creates, lists, shows and closes tabs: CDP cannot create a tab in a WebView2
// profile. <profile>/agent-bridge.json tells the tools where both are. A tab the bridge opened carries 🤖; the bridge closes
// only such tabs, never a tab of the person or a parked one. Private tabs are not listed. ⋮ → «Агенты: работают в моём
// профиле» switches it off (the pipe at once, the port when the engine restarts).
public sealed partial class BrowserWindow {
    const int BridgeVersion=1;
    string AgentAccessFile=>Path.Combine(profile,"agent-access.json");
    string BridgeFile=>Path.Combine(profile,"agent-bridge.json");
    string DevToolsPortFile=>Path.Combine(profile,"EBWebView","DevToolsActivePort");
    public bool AgentAccess {
        get {try{return JsonNode.Parse(File.ReadAllText(AgentAccessFile))?["enabled"]?.GetValue<bool>()!=false;}catch{return true;}}
        // the bridge runs in the primary window; the switch may be used in any window of the profile
        set {Directory.CreateDirectory(profile);File.WriteAllText(AgentAccessFile,new JsonObject{["enabled"]=value}.ToJsonString());foreach(var w in Family){if(!value)w.StopAgentBridge();else if(w.primary)w.StartAgentBridge();}}
    }
    CancellationTokenSource? bridgeStop;
    void StartAgentBridge() {
        if(closed || !primary || bridgeStop is not null || !AgentAccess)return;
        bridgeStop=new();var name="cordyceps-agent-"+Guid.NewGuid().ToString("N");var stop=bridgeStop.Token;
        _=Task.Run(()=>BridgeLoop(name,stop));
        try {
            Directory.CreateDirectory(profile);var tmp=BridgeFile+".tmp";
            File.WriteAllText(tmp,new JsonObject{["version"]=BridgeVersion,["pipe"]=@"\\.\pipe\"+name,["pid"]=Environment.ProcessId,["portFile"]=DevToolsPortFile}.ToJsonString());
            File.Move(tmp,BridgeFile,true);
        } catch {status.Text="Доступ агентов к профилю не записан: инструменты агентов его не найдут.";}
    }
    // only the window that runs the bridge removes its file (a second window closing leaves the bridge alone)
    void StopAgentBridge() {
        if(bridgeStop is null)return;
        bridgeStop.Cancel();bridgeStop=null;
        try{if(File.Exists(BridgeFile))File.Delete(BridgeFile);}catch{}
    }
    async Task BridgeLoop(string name,CancellationToken stop) {
        while(!stop.IsCancellationRequested) {
            NamedPipeServerStream server;
            // CurrentUserOnly: the pipe's ACL admits only this Windows user, and a client of another user is refused
            try {server=new NamedPipeServerStream(name,PipeDirection.InOut,NamedPipeServerStream.MaxAllowedServerInstances,PipeTransmissionMode.Byte,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly);}
            catch {try{await Task.Delay(1000,stop);}catch{}continue;}
            try {await server.WaitForConnectionAsync(stop);}
            catch {server.Dispose();continue;}
            _=Task.Run(()=>Serve(server,stop));
        }
    }
    // One JSON request line, one JSON answer line.
    async Task Serve(NamedPipeServerStream pipe,CancellationToken stop) {
        using var _=pipe;
        JsonObject answer;
        try {
            using var cts=CancellationTokenSource.CreateLinkedTokenSource(stop);cts.CancelAfter(TimeSpan.FromSeconds(60));
            var request=JsonNode.Parse(await ReadLine(pipe,cts.Token))?.AsObject()??throw new InvalidDataException();
            answer=await (await Dispatcher.InvokeAsync(()=>BridgeOp(request))).WaitAsync(cts.Token);
        } catch(BridgeError e){answer=new(){["ok"]=false,["error"]=e.Code,["message"]=e.Message};}
        catch(Exception e){answer=new(){["ok"]=false,["error"]="bad_request",["message"]=e.GetType().Name};}
        try {var bytes=Encoding.UTF8.GetBytes(answer.ToJsonString()+"\n");await pipe.WriteAsync(bytes,stop);await pipe.FlushAsync(stop);} catch {}
    }
    static async Task<string> ReadLine(Stream s,CancellationToken ct) {
        var buffer=new MemoryStream();var chunk=new byte[1024];
        while(true) {
            var n=await s.ReadAsync(chunk,ct);if(n==0)break;
            var nl=Array.IndexOf(chunk,(byte)'\n',0,n);
            buffer.Write(chunk,0,nl<0?n:nl);if(nl>=0)break;
            if(buffer.Length>65536)throw new InvalidDataException();
        }
        return Encoding.UTF8.GetString(buffer.ToArray());
    }
    sealed class BridgeError(string code,string message):Exception(message){public string Code=>code;}
    // the person's tabs of every window of the profile
    IEnumerable<TabItem> PersonalTabs()=>Family.SelectMany(w=>w.tabs.Items.Cast<TabItem>()).Where(t=>((Page)t.Tag) is {Private:false} p && p.View.CoreWebView2 is not null).ToList();
    // Runs on the UI thread.
    async Task<JsonObject> BridgeOp(JsonObject r) {
        if(closed || bridgeStop is null || !AgentAccess)throw new BridgeError("closed","Cordyceps is closed or agent access is switched off.");
        var op=r["op"]?.GetValue<string>();
        switch(op) {
        case "hello":
            return new(){["ok"]=true,["version"]=BridgeVersion};
        case "list": {
            var list=new JsonArray();
            foreach(var t in PersonalTabs()) {
                var p=(Page)t.Tag;string id;
                try{id=await TargetId(p);}catch{continue;}
                if(p.Owner.closed || !p.Owner.tabs.Items.Contains(t) || p.View.CoreWebView2 is not {} c)continue;
                list.Add(new JsonObject{["targetId"]=id,["url"]=c.Source,["title"]=p.Title,["parked"]=p.Parked,["agent"]=p.AgentOpened,["selected"]=ReferenceEquals(p.Owner.tabs.SelectedItem,t)});
            }
            return new(){["ok"]=true,["tabs"]=list,["paused"]=agentPaused};
        }
        case "open": {
            if(agentPaused)throw new BridgeError("paused_by_user","The person took control; ▷ in Cordyceps gives it back.");
            var url=r["url"]?.GetValue<string>();
            if(url is not null && url!="about:blank" && !PageStore.Allowed(url))throw new BridgeError("bad_url","Only http(s) addresses without credentials.");
            // the person's tab stays in front unless the agent asks for its own (a captcha, a takeover: "show")
            var view=await NewTab(false,url is null or "about:blank"?null:url,agent:true,background:r["activate"]?.GetValue<bool>()!=true);
            var tab=tabs.Items.Cast<TabItem>().FirstOrDefault(t=>ReferenceEquals(((Page)t.Tag).View,view));
            if(view?.CoreWebView2 is null || tab is null)throw new BridgeError("start_failed","The tab did not start.");
            return new(){["ok"]=true,["targetId"]=await TargetId((Page)tab.Tag)};
        }
        case "show": case "close": {
            var id=r["targetId"]?.GetValue<string>()??"";
            TabItem? tab=null;
            foreach(var t in PersonalTabs()){try{if(await TargetId((Page)t.Tag)==id){tab=t;break;}}catch{}}
            var page=tab?.Tag as Page;
            if(tab is null || page is null || page.Owner.closed || !page.Owner.tabs.Items.Contains(tab))throw new BridgeError("no_such_tab","No personal tab with this id.");
            var w=page.Owner;
            if(op=="show"){w.tabs.SelectedItem=tab;w.Show();if(w.WindowState==WindowState.Minimized)w.WindowState=WindowState.Normal;w.Activate();return new(){["ok"]=true};}
            if(page.Parked)throw new BridgeError("tab_locked","A parked tab belongs to the person.");
            if(!page.AgentOpened)throw new BridgeError("user_tab","Agents close only tabs an agent opened.");
            w.CloseTab(tab);return new(){["ok"]=true};
        }
        default: throw new BridgeError("unknown_op","Unknown operation.");
        }
    }
    // CDP target id of a tab (the id the DevTools port reports), asked once per view.
    static async Task<string> TargetId(Page p) {
        if(p.TargetId is {} known && ReferenceEquals(p.TargetView,p.View))return known;
        var c=p.View.CoreWebView2??throw new InvalidOperationException();
        var json=await c.CallDevToolsProtocolMethodAsync("Target.getTargetInfo","{}");
        var id=JsonNode.Parse(json)?["targetInfo"]?["targetId"]?.GetValue<string>()??throw new InvalidOperationException();
        p.TargetId=id;p.TargetView=p.View;return id;
    }
}
