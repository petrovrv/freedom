// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using System.Text.Json.Nodes;
using CO.Core.Tools;
using CO.Core.Browser;
namespace CO.Module.Web;
public sealed partial class BrowserWindow {
 readonly SemaphoreSlim agentGate=new(1,1);
 public async Task<JsonObject> AgentAsync(string operation,string chat,JsonElement args,CancellationToken ct) {
   chat="web:chat-"+chat;
   var epoch=controlEpoch;
   void Check(){ct.ThrowIfCancellationRequested();if(operation!="open" && agentPages.TryGetValue(chat,out var current) && current.View.CoreWebView2 is {} live)RequireAllowed(live.Source);if(policyPages.TryGetValue(chat,out var policy))policy.RequireNotPaused();if(closed||agentPaused||epoch!=controlEpoch)throw new ToolException("paused_by_user","Control changed; start a new operation.");}
   Check();await agentGate.WaitAsync(ct);
   try {
     Check();if(closed||agentPaused)throw new ToolException("paused_by_user","User took over; resume in the browser window.");
     if(!agentPages.TryGetValue(chat,out var p) || !tabs.Items.Cast<System.Windows.Controls.TabItem>().Any(t=>ReferenceEquals(t.Tag,p))) {
       if(operation!="open")throw new ToolException("no_page","Open a page in this chat first.");
       var view=await NewTab();Check();
       p=tabs.Items.Cast<System.Windows.Controls.TabItem>().Select(t=>(Page)t.Tag).FirstOrDefault(candidate=>ReferenceEquals(candidate.View,view));
       if(p is null)throw new ToolException("browser_unavailable","Browser tab closed or did not start.");agentPages[chat]=p;
     }
     bool Alive()=>!closed && tabs.Items.Cast<System.Windows.Controls.TabItem>().Any(t=>ReferenceEquals(t.Tag,p));
     if(p.View.CoreWebView2 is not {} c)throw new ToolException("browser_unavailable","Browser did not start.");
     if(operation=="open") {
       var url=Args.Str(args,"url");
       var blocked=AgentWebGuard.CheckDocumentUrl(url,blockedSites()) ?? await AgentWebGuard.CheckResolvedAsync(url,blockedSites(),ct);
       Check();if(blocked is not null)throw new ToolException("blocked_url",blocked);
       if(!Alive()||agentPaused)throw new ToolException("paused_by_user","User took over or closed the tab.");
       var loaded=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
       ulong? navigation=null;
       void starting(object? sender,Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs e){if(navigation is null)navigation=e.NavigationId;else if(e.NavigationId!=navigation)loaded.TrySetException(new ToolException("page_changed","Another navigation started."));}
       void done(object? sender,Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs e){if(e.NavigationId==navigation)loaded.TrySetResult(e.IsSuccess);}
       c.NavigationStarting+=starting;c.NavigationCompleted+=done;
       try {c.Navigate(url);if(!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(45),ct))throw new ToolException("navigation_failed","Navigation failed.");}
       finally {c.NavigationStarting-=starting;c.NavigationCompleted-=done;}
     }
     Check();if(!Alive()||agentPaused||!p.Ready)throw new ToolException("page_changed","Page not ready; retry.");
     var generation=p.Generation;var source=c.Source;RequireAllowed(source);
     if(operation=="use") {
       var addr=Args.Str(args,"addr");var version=Args.Str(args,"version");
       Check();var link=store.Use(addr,version,Args.Str(args,"chat"),Args.Str(args,"eventId"));
       return new(){["link"]=JsonSerializer.SerializeToNode(link)};
     }
     string? text=null;
     if(operation=="read") {
       var json=await c.ExecuteScriptAsync("JSON.stringify({url:location.href,text:(document.body?.innerText||'').slice(0,60000)})");
       Check();using var value=JsonDocument.Parse(JsonSerializer.Deserialize<string>(json)??"{}");
       if(value.RootElement.GetProperty("url").GetString()!=source)throw new ToolException("page_changed","Page changed.");
       text=value.RootElement.GetProperty("text").GetString();
     }
     if(!Alive()||agentPaused||generation!=p.Generation||source!=c.Source||!p.Ready)throw new ToolException("page_changed","Page changed; retry.");
     Check();var card=store.Save(source,text,scope);Refresh();
     return new(){["addr"]=store.Address(card),["version"]=text is null?null:store.LatestRead(store.Address(card)),["text"]=text,["origin"]=new Uri(source).GetLeftPart(UriPartial.Authority)};
   } finally {agentGate.Release();}
 }
}
