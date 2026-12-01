// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using CO.Core.Connectors;
using CO.Core.Modules;
using CO.Core.Tools;
namespace CO.Module.Web;
public sealed class WebModule : IConnectorModule
{
    public string Id=>"web";
    ConnectorModuleContext? context;BrowserWindow? window;string? environment;bool active;
    public void Register(ConnectorModuleContext ctx)=>context=ctx;
    public void Start(CancellationToken ct) { }
    public void Activate(bool on){active=on;if(!on)Application.Current?.Dispatcher.Invoke(()=>{window?.Close();window=null;});}
    public Task<JsonNode?>? DeviceOpAsync(string op,JsonElement args,CallerIdentity? caller,CancellationToken ct) {
        if(op is not ("wb_open" or "wb_obj_get" or "wb_obj_links" or "wb_obj_changes"))return null;
        if(caller is not {IsOwner:true} || context is null || !active)throw new ToolException("not_owner","Owner session and enabled module required.");
        if(op=="wb_open")return Open(caller.Env,ct);
        ct.ThrowIfCancellationRequested();
        var store=new PageStore(Path.Combine(context.DataDir,"web",caller.Env),caller.Env,context.Secrets);
        JsonNode answer=op switch {
            "wb_obj_get"=>store.Get(Args.Str(args,"addr")),
            "wb_obj_links"=>store.Links(Args.Str(args,"addr"),checked((int)Args.OptLong(args,"limit",30))),
            _=>store.Changes(Args.OptLong(args,"since",0),checked((int)Args.OptLong(args,"limit",30)))
        };
        return Task.FromResult<JsonNode?>(answer);
    }
    async Task<JsonNode?> Open(string env,CancellationToken ct) {
        await Application.Current.Dispatcher.InvokeAsync(()=>{
            ct.ThrowIfCancellationRequested();
            if(!active)throw new ToolException("module_off","Module disabled.");
            if(window is not null && environment!=env){window.Close();window=null;}
            if(window is null){
                var folder=Path.Combine(context!.DataDir,"web",env);
                window=new BrowserWindow(new PageStore(folder,env,context.Secrets),Path.Combine(folder,"profile"));environment=env;
                window.Closed+=(_,_)=>window=null;
            }
            window.Show();window.Activate();
        });
        return new JsonObject{["opened"]=true};
    }
}
