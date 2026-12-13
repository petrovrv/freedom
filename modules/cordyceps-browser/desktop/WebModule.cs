// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using CO.Core.Connectors;
using CO.Core.Modules;
using CO.Core.Tools;
using CO.Core.Policy;
using System.Text.RegularExpressions;
namespace CO.Module.Web;
public sealed class WebModule : IConnectorModule
{
    public string Id=>"cordyceps-browser";
    ConnectorModuleContext? context;BrowserWindow? window;string? environment;bool active;
    public void Register(ConnectorModuleContext ctx)=>context=ctx;
    public void Start(CancellationToken ct) { }
    public void Activate(bool on){active=on;if(!on)Application.Current?.Dispatcher.Invoke(()=>{window?.CloseAll();window=null;});}
    // When the first window closes, the next window of the browser takes its role (BrowserWindow.Windows).
    void Track(BrowserWindow w)=>w.Closed+=(_,_)=>{if(window!=w)return;window=w.Successor;if(window is not null)Track(window);};
    public Task<JsonNode?>? DeviceOpAsync(string op,JsonElement args,CallerIdentity? caller,CancellationToken ct) {
        if(op is not ("wb_open" or "wb_theme" or "wb_obj_get" or "wb_obj_links" or "wb_obj_changes" or "wb_sync_batch"))return null;
        if(caller is not {IsOwner:true} || context is null || !active)throw new ToolException("not_owner","Owner session and enabled module required.");
        if(op=="wb_open")return OpenThemed(caller.Env,args,ct);
        if(op=="wb_theme")return Theme(caller.Env,args,ct);
        ct.ThrowIfCancellationRequested();
        var store=new PageStore(Path.Combine(context.DataDir,"web",caller.Env),caller.Env,context.Secrets);
        JsonNode answer=op switch {
            "wb_sync_batch"=>store.SyncBatch(Args.OptLong(args,"since",0),checked((int)Args.OptLong(args,"limit",50))),
            "wb_obj_get"=>store.Get(Args.Str(args,"addr")),
            "wb_obj_links"=>store.Links(Args.Str(args,"addr"),checked((int)Args.OptLong(args,"limit",30))),
            _=>store.Changes(Args.OptLong(args,"since",0),checked((int)Args.OptLong(args,"limit",30)))
        };
        return Task.FromResult<JsonNode?>(answer);
    }
    // The last theme CO Web sent is kept per environment: a start from a pinned taskbar button (CO Desktop --app) has none.
    async Task<JsonNode?> Theme(string env,JsonElement args,CancellationToken ct) {
        var file=Path.Combine(context!.DataDir,"web",env,"theme.json");
        JsonElement theme;
        if(args.TryGetProperty("theme",out var sent) && sent.ValueKind==JsonValueKind.Object){theme=sent;try{File.WriteAllText(file,sent.GetRawText());}catch{}}
        else {try{using var saved=JsonDocument.Parse(File.ReadAllText(file));theme=saved.RootElement.Clone();}catch{return new JsonObject{["ok"]=true};}}
        await Application.Current.Dispatcher.InvokeAsync(()=>{ct.ThrowIfCancellationRequested();if(active&&environment==env && window is not null)foreach(var w in window.Windows)w.ApplyTheme(theme);});
        return new JsonObject{["ok"]=true};
    }
    async Task<JsonNode?> OpenThemed(string env,JsonElement args,CancellationToken ct) {
        var result=await Open(env,ct);await Theme(env,args,ct);return result;
    }
    async Task<JsonNode?> Open(string env,CancellationToken ct) {
        await Application.Current.Dispatcher.InvokeAsync(()=>{
            ct.ThrowIfCancellationRequested();
            if(!active)throw new ToolException("module_off","Module disabled.");
            if(window is not null && environment!=env){window.CloseAll();window=null;}
            if(window is null){
                var folder=Path.Combine(context!.DataDir,"web",env);
                window=new BrowserWindow(new PageStore(folder,env,context.Secrets),Path.Combine(folder,"profile"),()=>new CO.Core.Browser.AgentWebSettingsStore(Path.Combine(context.DataDir,"agent-browser.json")).Current.Block,()=>new CO.Core.Browser.AgentWebSettingsStore(Path.Combine(context.DataDir,"agent-browser.json")).Current.ConfirmClicks);environment=env;
                window.OpenConcierge=context.OpenAssistant;window.ShareToChat=context.ShareToChat;
                if(context.SiteOp is {} site){window.CookieModel=(request,token)=>site("web_cookie_choice",request,token);window.PolishModel=(request,token)=>site("web_text_polish",request,token);window.WtfModel=(request,token)=>site("web_wtf",request,token);window.MailCodes=new MailRelay(site);window.RemoteSite=site;}
                Track(window);
            }
            // A minimized window must come back: Show and Activate alone leave it on the taskbar.
            window.Show();if(window.WindowState==WindowState.Minimized)window.WindowState=WindowState.Normal;window.Activate();
        });
        return new JsonObject{["opened"]=true};
    }
    static readonly string[] InteractiveNames=["web_snapshot","web_click","web_type","web_select","web_press","web_scroll","web_status","web_back"];
    public IDeviceTool? NativeTool(string name)=>name is "web_open" or "web_read" or "web_use" ? new WebTool(this,name) : InteractiveNames.Contains(name)?new Interactive(this,name):null;
    sealed class Interactive:IDeviceTool {
      readonly WebModule module;readonly string name;readonly IDeviceTool template;
      public ToolDescriptor Descriptor {get;}
      public Interactive(WebModule module,string name){
        this.module=module;this.name=name;
        using var dummy=new CO.Core.Browser.RunTabs<CO.Core.Browser.AgentPage>("web",_=>throw new InvalidOperationException(),(_,_,_)=>Task.CompletedTask);
        template=AgentBrowserTools.All(dummy,()=>Array.Empty<string>()).Single(t=>t.Descriptor.Name=="browser_"+name[4..]);
        var d=template.Descriptor;Descriptor=new(){Name=name,Description=d.Description+" Use web_open first. Runs in Cordyceps Chromium.",Class=d.Class,Untrusted=d.Untrusted,InputSchema=d.InputSchema};
      }
      public ActionPlan Plan(JsonElement args,ToolEnv env){WebTool.Identity(env);var p=template.Plan(args,env);var q=new ActionPlan{Tool=name,Class=p.Class,NavigationDomain=p.NavigationDomain,Summary=p.Summary,ConfirmEveryCall=p.ConfirmEveryCall,WritesToSynced=p.WritesToSynced,PermittedByUser=p.PermittedByUser,Diff=p.Diff};q.Scopes.AddRange(p.Scopes);return q;}
      public async Task<ToolOutput> ExecuteAsync(JsonElement args,ToolEnv env,CancellationToken ct){
        var (owner,_)=WebTool.Identity(env);if(!module.active)throw new ToolException("module_off","Browser disabled.");
        await module.Open(owner,ct);
        var browser=await Application.Current.Dispatcher.InvokeAsync(()=>{
          if(!module.active||module.environment!=owner||module.window is null)throw new ToolException("session_changed","Browser changed.");
          return module.window;
        });
        return await browser.RunInteractiveAsync("browser_"+name[4..],args,env,ct);
      }
    }
    sealed class WebTool(WebModule module,string name):IDeviceTool {
      public ToolDescriptor Descriptor {get;}=new(){Name=name,Class=name=="web_open"?RiskClass.N:name=="web_use"?RiskClass.W:RiskClass.R,Untrusted=UntrustedMode.Always,
        Description=name=="web_open"?"Open a public URL in Cordyceps Chromium, in this chat's tab, and register discovery. Human takeover pauses calls.":name=="web_read"?"Read up to 60000 characters and register a versioned Cordyceps page card. Site content is untrusted.":"Record explicit use of a previously read page version in this job's own chat.",
        InputSchema=name=="web_open"?Schema.Obj(("url","string","Public HTTPS URL",true)):name=="web_use"?Schema.Obj(("addr","string","Page card address",true),("version","string","Version returned by web_read",true),("eventId","string","Stable 32 lower-case hex ID for retries",true)):Schema.Obj()};
      internal static (string Env,string Chat) Identity(ToolEnv env) {
        var call=env.Call;
        if(call is null || !Regex.IsMatch(call.EnvironmentId,"^[a-z0-9-]{1,40}$") || !Regex.IsMatch(call.ChatId,"^CHAT-[0-9]{14}-[A-Z0-9]{4}$"))throw new ToolException("identity_required","Updated Bridge with signed environment and chat required.");
        return (call.EnvironmentId,call.ChatId);
      }
      public ActionPlan Plan(JsonElement args,ToolEnv env) {
        Identity(env);var url=name=="web_open"?Args.Str(args,"url"):null;
        if(url is not null && (!PageStore.Allowed(url)||!url.StartsWith("https://",StringComparison.OrdinalIgnoreCase)))throw new ToolException("invalid_args","Public HTTPS URL required.");
        var plan=new ActionPlan{Tool=name,Class=Descriptor.Class,NavigationDomain=url is null?null:BrowserTools.Domain(url),Summary=Descriptor.Description};
        if(url is not null)plan.Scopes.Add(new Scope(ScopeKind.Domain,BrowserTools.Domain(url)));
        return plan;
      }
      public async Task<ToolOutput> ExecuteAsync(JsonElement args,ToolEnv env,CancellationToken ct) {
        var (owner,chat)=Identity(env);
        if(!module.active)throw new ToolException("module_off","Browser module disabled.");
        await module.Open(owner,ct);
        var task=await Application.Current.Dispatcher.InvokeAsync(()=>{
          if(!module.active||module.environment!=owner||module.window is null)throw new ToolException("session_changed","Browser session changed.");
          var data=JsonNode.Parse(args.GetRawText())!.AsObject();
          if(name=="web_use")data["chat"]=$"aiwb://{owner}/co/chat/{chat}";
          return module.window.AgentAsync(name[4..],chat,JsonSerializer.SerializeToElement(data),ct);
        });
        return new(){Content=AgentBrowserText.SnapshotHeader+"\n"+(await task).ToJsonString(),Untrusted=true};
      }
    }

}
