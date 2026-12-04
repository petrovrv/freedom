// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using CO.Core.Browser;
using CO.Core.Tools;
namespace CO.Module.Web;
public sealed partial class BrowserWindow {
 long? operationEpoch;
 void RequireAllowed(string url){var reason=AgentWebGuard.CheckDocumentUrl(url,blockedSites());if(reason is not null)throw new ToolException("blocked_url",reason);}
 AgentWebSettingsStore? interactiveSettings;
 public async Task<ToolOutput> RunInteractiveAsync(string name,JsonElement args,ToolEnv env,CancellationToken ct) {
   var epoch=controlEpoch;await agentGate.WaitAsync(ct);
   try {
     ct.ThrowIfCancellationRequested();if(closed||agentPaused||epoch!=controlEpoch)throw new ToolException("paused_by_user","Control changed.");operationEpoch=epoch;
     var captured=await Dispatcher.InvokeAsync(()=>{
       if(!agentPages.TryGetValue("web:"+env.TabOwner,out var page)||!page.Ready||page.View.CoreWebView2 is null)throw new ToolException("no_page","Use web_open first.");
       RequireAllowed(page.View.CoreWebView2.Source);return (Page:page,Generation:page.Generation,Source:page.View.CoreWebView2.Source);
     });
     var tool=await Dispatcher.InvokeAsync(()=>{var t=InteractiveTool(name);using var lease=interactivePages!.Current(env.TabOwner);return t;});
     var result=await tool.ExecuteAsync(args,env,ct);
     return await Dispatcher.InvokeAsync(()=>{
       ct.ThrowIfCancellationRequested();
       if(closed||agentPaused||epoch!=controlEpoch)throw new ToolException("paused_by_user","Control changed.");
       if(!agentPages.TryGetValue("web:"+env.TabOwner,out var p)||!p.Ready||p.View.CoreWebView2 is not {} core)throw new ToolException("page_changed","Page changed.");
       if(name=="browser_snapshot" && (!ReferenceEquals(p,captured.Page)||p.Generation!=captured.Generation||core.Source!=captured.Source))throw new ToolException("page_changed","Page changed during snapshot; read again.");
       var source=core.Source;RequireAllowed(source);var text=result.Content.Replace(captured.Source,new Uri(captured.Source).GetLeftPart(UriPartial.Authority),StringComparison.Ordinal).Replace(source,new Uri(source).GetLeftPart(UriPartial.Authority),StringComparison.Ordinal);
       if(text.Length>60000)text=text[..60000];
       var card=store.Save(source,name=="browser_snapshot"?text:null,scope);Refresh();
       return new ToolOutput{Content=text+"\nCard: "+store.Address(card)+(name=="browser_snapshot"?"\nVersion: "+store.LatestRead(store.Address(card)):""),Untrusted=true};
     });
   } finally {operationEpoch=null;agentGate.Release();}
 }
 readonly Dictionary<string,AgentPage> policyPages=new();readonly List<EmbeddedCdp> adapters=new();
 void ResetInteractive(){interactivePages?.Dispose();interactivePages=null;interactiveTools=null;policyPages.Clear();foreach(var adapter in adapters)adapter.Detach();adapters.Clear();}
 void ResumeInteractive(){foreach(var page in policyPages.Values)page.ResumeFromUser();}
 RunTabs<AgentPage>? interactivePages;
 Dictionary<string,IDeviceTool>? interactiveTools;
 public IDeviceTool InteractiveTool(string name) {
   interactiveSettings??=new AgentWebSettingsStore(Path.Combine(profile,"agent-policy.json"));
   var settings=interactiveSettings;
   settings.Save(new AgentWebSettings{Block=blockedSites().ToList(),Journal=false,ConfirmForms=true});
   if(interactiveTools is null) {
     interactivePages=new RunTabs<AgentPage>("web",key=>{var page=new AgentPage(new EmbeddedTab(this,key),settings,Path.Combine(profile,"journal"));policyPages[key]=page;return page;},(_,page,ct)=>page.CloseAsync(ct));
     interactiveTools=AgentBrowserTools.All(interactivePages,blockedSites,confirmClicks,()=>true).ToDictionary(t=>t.Descriptor.Name);
   }
   return interactiveTools[name];
 }
 sealed class EmbeddedTab(BrowserWindow window,string key):IAgentTab {
   public string Key=>key; readonly SemaphoreSlim gate=new(1,1); EmbeddedCdp? session;Page? bound;
   public async Task<T> WithSessionAsync<T>(Func<CdpSession,Task<T>> action,CancellationToken ct) {
     var epoch=window.operationEpoch??window.controlEpoch;await gate.WaitAsync(ct);
     try {
       return await (await window.Dispatcher.InvokeAsync(async()=>{
         void Check(){ct.ThrowIfCancellationRequested();if(window.agentPages.TryGetValue(key,out var current) && current.View.CoreWebView2 is {} live)window.RequireAllowed(live.Source);if(window.closed||window.agentPaused||window.controlEpoch!=epoch)throw new ToolException("paused_by_user","Control changed.");}
         Check();
         if(!window.agentPages.TryGetValue(key,out var p)||!window.tabs.Items.Cast<TabItem>().Any(t=>ReferenceEquals(t.Tag,p))||p.View.CoreWebView2 is null)throw new ToolException("no_page","Use web_open in this chat first.");
         if(!ReferenceEquals(bound,p)){session?.Detach();session=new EmbeddedCdp(p.View.CoreWebView2,window,Check);window.adapters.Add(session);bound=p;}
         session!.Check=Check;
         var result=await action(session);Check();return result;
       }));
     } finally {gate.Release();}
   }
   public Task CloseAsync(CancellationToken ct)=>Task.CompletedTask;
   public Task GuardPopupsInSessionAsync(Action<string> onBlocked,Func<string,bool> ownsFrame,CancellationToken ct,Action<bool>? onOpened=null)=>Task.CompletedTask; // native NewWindowRequested already refuses popups
 }
 sealed class EmbeddedCdp:CdpSession {
   readonly CoreWebView2 core;readonly BrowserWindow window;public Action Check;
   readonly List<(CoreWebView2DevToolsProtocolEventReceiver Receiver,EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> Handler)> subscriptions=new();
   public void Detach(){foreach(var (receiver,handler) in subscriptions){try{receiver.DevToolsProtocolEventReceived-=handler;}catch{}}subscriptions.Clear();_ = DisposeAsync();}
   public EmbeddedCdp(CoreWebView2 core,BrowserWindow window,Action check) {
     this.core=core;this.window=window;Check=check;
     foreach(var name in new[]{"Fetch.requestPaused","Runtime.bindingCalled","Page.javascriptDialogOpening","Page.frameRequestedNavigation","Page.frameStartedLoading","Page.frameScheduledNavigation","Network.responseReceived","Page.frameAttached","Page.frameDetached","Page.frameNavigated"}) {
       var method=name;var receiver=core.GetDevToolsProtocolEventReceiver(method);
       EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> handler=(_,e)=>{
         using var doc=JsonDocument.Parse(e.ParameterObjectAsJson);
         if(method=="Runtime.bindingCalled" && doc.RootElement.TryGetProperty("name",out var binding) && binding.GetString()=="coAgentCtl" && doc.RootElement.TryGetProperty("payload",out var payload)) {
           if(payload.GetString()=="pause"){window.controlEpoch++;window.agentPaused=true;window.UpdateAgentButton();}
           else if(payload.GetString()=="resume"){window.controlEpoch++;window.agentPaused=false;window.UpdateAgentButton();}
         }
         ReceiveEvent(method,doc.RootElement.Clone());
       };
       receiver.DevToolsProtocolEventReceived+=handler;subscriptions.Add((receiver,handler));
     }
   }
   public override async Task<JsonElement> SendAsync(string method,object? parameters,CancellationToken ct,int timeoutMs=60000) {
     return await (await window.Dispatcher.InvokeAsync(async()=>{
       // Fetch cleanup must run even after takeover or cancellation, otherwise the browser request hangs.
       var cleanup=method is "Fetch.continueRequest" or "Fetch.failRequest" or "Runtime.releaseObject" or "Page.handleJavaScriptDialog";
       if(!cleanup)Check();ct.ThrowIfCancellationRequested();
       var raw=await core.CallDevToolsProtocolMethodAsync(method,JsonSerializer.Serialize(parameters??new{})).WaitAsync(TimeSpan.FromMilliseconds(timeoutMs),ct);
       if(!cleanup)Check();using var doc=JsonDocument.Parse(raw);return doc.RootElement.Clone();
     }));
   }
 }
}
