// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

// Browser extensions of the personal profile. WebView2 loads only unpacked folders: an extension from the Chrome Web
// Store is downloaded as CRX, unpacked into <profile>/extensions/<store id> and added to the "main" profile. Private
// and agent tabs never get extensions. There is no automatic update; popups open from the toolbar (BrowserWindow.Toolbar).
public sealed partial class BrowserWindow {
    const string PersonalProfile="main";
    static readonly Dictionary<string,Task<CoreWebView2Environment>> environments=new(StringComparer.OrdinalIgnoreCase);
    static readonly HttpClient http=new(){Timeout=TimeSpan.FromMinutes(2),MaxResponseContentBufferSize=100_000_000};
    readonly HashSet<string> extensionIds=new(StringComparer.Ordinal);
    string ExtensionsDir=>Path.Combine(profile,"extensions");
    string ExtensionIndex=>Path.Combine(ExtensionsDir,"index.json");

    // One environment per user data folder: every WebView2 of the folder must use the same environment options.
    Task<CoreWebView2Environment> BrowserEnvironment() {
        lock(environments) {
            if(!environments.TryGetValue(profile,out var task) || task.IsFaulted || task.IsCanceled)
                environments[profile]=task=CoreWebView2Environment.CreateAsync(null,profile,new CoreWebView2EnvironmentOptions{AreBrowserExtensionsEnabled=true,
                    // DevTools port on 127.0.0.1 for the person's own agents (BrowserWindow.AgentBridge); a change applies at the next engine start.
                    // With the port Chromium sets navigator.webdriver in every page and Cloudflare then refuses even the person's
                    // click; AutomationControlled off keeps it false (as in the CO browser's Edge).
                    AdditionalBrowserArguments=AgentAccess?"--remote-debugging-port=0 --disable-blink-features=AutomationControlled":null});
            return task;
        }
    }
    bool ExtensionUrl(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var u) && u.Scheme=="chrome-extension" && extensionIds.Contains(u.Host);
    public static string? StoreId(string text){var m=Regex.Match(text.Trim(),@"(?<![a-p])([a-p]{32})(?![a-p])");return m.Success?m.Groups[1].Value:null;}
    // a window with only private tabs reaches the profile through the other windows
    CoreWebView2Profile? PersonalCoreProfile()=>Family.SelectMany(w=>w.tabs.Items.Cast<TabItem>()).Select(t=>(Page)t.Tag).FirstOrDefault(p=>!p.Private && p.View.CoreWebView2 is not null)?.View.CoreWebView2.Profile;

    async Task RefreshExtensions(CoreWebView2Profile core) {
        try {var list=await core.GetBrowserExtensionsAsync();extensionIds.Clear();foreach(var e in list)extensionIds.Add(e.Id);}
        catch {status.Text="Список расширений недоступен.";}
    }
    Dictionary<string,string> ReadIndex(){try{return JsonSerializer.Deserialize<Dictionary<string,string>>(File.ReadAllText(ExtensionIndex))??new();}catch{return new();}}
    void WriteIndex(Dictionary<string,string> index){Directory.CreateDirectory(ExtensionsDir);var tmp=ExtensionIndex+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(index));File.Move(tmp,ExtensionIndex,true);}

    // The zip part of a CRX2/CRX3 file (or of a plain zip).
    public static int CrxZipOffset(byte[] b) {
        if(b.Length>4 && b[0]=='P' && b[1]=='K')return 0;
        if(b.Length<16 || b[0]!='C' || b[1]!='r' || b[2]!='2' || b[3]!='4')throw new InvalidDataException("магазин не отдал пакет для этой версии Chromium (расширение снято или устарело, например Manifest V2).");
        var version=BitConverter.ToUInt32(b,4);
        long offset=version switch {3=>12L+BitConverter.ToUInt32(b,8),2=>16L+BitConverter.ToUInt32(b,8)+BitConverter.ToUInt32(b,12),_=>throw new InvalidDataException("Unknown CRX version.")};
        if(offset>=b.Length-4 || b[offset]!='P' || b[offset+1]!='K')throw new InvalidDataException("Broken CRX file.");
        return (int)offset;
    }
    // Unpacks an extension archive into a fresh folder; .NET refuses entries that would leave the folder.
    public static void UnpackExtension(byte[] crx,string folder) {
        var offset=CrxZipOffset(crx);
        using var zip=new ZipArchive(new MemoryStream(crx,offset,crx.Length-offset),ZipArchiveMode.Read);
        if(zip.Entries.Count>20000 || zip.Entries.Sum(e=>e.Length)>500_000_000)throw new InvalidDataException("Extension too large.");
        zip.ExtractToDirectory(folder);
        var metadata=Path.Combine(folder,"_metadata");if(Directory.Exists(metadata))Directory.Delete(metadata,true); // reserved for the store's signatures
        if(!File.Exists(Path.Combine(folder,"manifest.json")))throw new InvalidDataException("No manifest.json in the extension.");
    }
    async Task<string> InstallFromStore(CoreWebView2Profile core,string storeId) {
        var major=(await BrowserEnvironment()).BrowserVersionString.Split('.')[0];
        var url=$"https://clients2.google.com/service/update2/crx?response=redirect&prodversion={major}.0.0.0&acceptformat=crx2,crx3&x=id%3D{storeId}%26uc";
        var bytes=await http.GetByteArrayAsync(url);
        return await InstallFolder(core,storeId,folder=>UnpackExtension(bytes,folder));
    }
    // A new extension is added from <extensions>/<name>. An installed one is updated in place without uninstalling, so its
    // storage (sign-ins, settings) stays: its folder is swapped and the same path added again, which reloads it; if the
    // new files do not load, the old folder comes back.
    async Task<string> InstallFolder(CoreWebView2Profile core,string name,Action<string> fill) {
        Directory.CreateDirectory(ExtensionsDir);
        var target=Path.Combine(ExtensionsDir,name);var tag=Guid.NewGuid().ToString("N")[..8];var fresh=target+".new-"+tag;var backup=target+".old-"+tag;
        var updated=false;
        try {
            fill(fresh);
            if(AllSites().Contains(name))GrantAllSites(fresh,true);
            JsonNode.Parse(File.ReadAllText(Path.Combine(fresh,"manifest.json"))); // a broken manifest fails before the working copy is touched
            var index=ReadIndex();
            var existing=(await core.GetBrowserExtensionsAsync()).FirstOrDefault(e=>index.TryGetValue(e.Id,out var f)&&f==name);
            if(existing is null) {
                if(Directory.Exists(target))Directory.Delete(target,true); // a leftover folder of an extension that is not installed
                Directory.Move(fresh,target);
                CoreWebView2BrowserExtension added;
                try{added=await core.AddBrowserExtensionAsync(target);}
                catch{try{Directory.Delete(target,true);}catch{}throw;}
                index=ReadIndex();index[added.Id]=name;WriteIndex(index);
                await RefreshExtensions(core);
                return added.Name;
            }
            var wasEnabled=existing.IsEnabled;var swapped=false;
            try {
                Directory.Move(target,backup);swapped=true;Directory.Move(fresh,target);
                // Adding the same path again reloads the installed extension (same id, data kept).
                var reloaded=await core.AddBrowserExtensionAsync(target);
                if(reloaded.Id!=existing.Id)throw new InvalidOperationException("WebView2 gave the update another id.");
                if(reloaded.IsEnabled!=wasEnabled)await reloaded.EnableAsync(wasEnabled);
                updated=true;
            } catch {
                try {
                    if(swapped){if(Directory.Exists(target))Directory.Delete(target,true);Directory.Move(backup,target);}
                    var back=await core.AddBrowserExtensionAsync(target);
                    await back.EnableAsync(wasEnabled);
                } catch {}
                throw;
            }
            await RefreshExtensions(core);
            return (await core.GetBrowserExtensionsAsync()).FirstOrDefault(e=>e.Id==existing.Id)?.Name??existing.Name;
        } finally {
            if(Directory.Exists(fresh))try{Directory.Delete(fresh,true);}catch{}
            // The old copy goes only after a successful update; after a failed rollback it stays for a manual restore.
            if(updated && Directory.Exists(backup))try{Directory.Delete(backup,true);}catch{}
        }
    }
    // "Все сайты": the person gives an extension a permanent grant of every site (host_permissions <all_urls>). The engine
    // never sees the toolbar click that grants activeTab in Chrome, so for example Authenticator's QR scan needs it. The list
    // of extension folders is <profile>/extensions-allsites.json; the grant is written into the extension's manifest at
    // every install and update and taken out again when switched off.
    const string AllUrls="<all_urls>";
    string AllSitesFile=>Path.Combine(profile,"extensions-allsites.json");
    HashSet<string> AllSites(){try{return new(JsonSerializer.Deserialize<List<string>>(File.ReadAllText(AllSitesFile))??new(),StringComparer.Ordinal);}catch{return new(StringComparer.Ordinal);}}
    public static void GrantAllSites(string folder,bool on) {
        var file=Path.Combine(folder,"manifest.json");
        var m=JsonNode.Parse(File.ReadAllText(file))!.AsObject();
        var key=(m["manifest_version"]?.GetValue<int>()??2)>=3?"host_permissions":"permissions";
        if(m[key] is not JsonArray list){if(!on)return;list=new JsonArray();m[key]=list;}
        var has=list.Any(n=>n is JsonValue v && v.TryGetValue<string>(out var s) && s==AllUrls);
        if(on==has)return;
        if(on)list.Add(AllUrls);else foreach(var n in list.Where(n=>n is JsonValue v && v.TryGetValue<string>(out var s) && s==AllUrls).ToList())list.Remove(n);
        if(list.Count==0)m.Remove(key);
        File.WriteAllText(file,m.ToJsonString());
    }
    // true: the manifest itself (not our grant) already asks for every site.
    static bool OwnAllSites(string folder) {
        try {var m=JsonNode.Parse(File.ReadAllText(Path.Combine(folder,"manifest.json")));
            return new[]{"host_permissions","permissions"}.Any(k=>m?[k] is JsonArray a && a.Any(n=>n is JsonValue v && v.TryGetValue<string>(out var s) && s is AllUrls or "*://*/*"));}
        catch {return false;}
    }
    // Reloads the installed extension from a patched copy of its folder (same id, data kept; see InstallFolder).
    async Task<string> SetAllSites(CoreWebView2Profile core,string name,bool on) {
        var list=AllSites();var folder=Path.Combine(ExtensionsDir,name);
        if(!Directory.Exists(folder))throw new InvalidOperationException("Папка расширения не найдена.");
        if(on)list.Add(name);else list.Remove(name);
        var tmp=AllSitesFile+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(list.OrderBy(x=>x,StringComparer.Ordinal)));File.Move(tmp,AllSitesFile,true);
        try {return await InstallFolder(core,name,to=>{CopyTree(folder,to);GrantAllSites(to,on);});}
        catch {
            // the list follows what is installed
            list=AllSites();if(on)list.Remove(name);else list.Add(name);
            try{File.WriteAllText(AllSitesFile,JsonSerializer.Serialize(list.OrderBy(x=>x,StringComparer.Ordinal)));}catch{}
            throw;
        }
    }
    // A local folder is identified by its full path: the same folder replaces its earlier copy, another folder with the
    // same name is a different extension.
    static string CopyName(string folder) {
        var full=Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar,Path.AltDirectorySeparatorChar);
        var hash=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(full.ToLowerInvariant())))[..12].ToLowerInvariant();
        return "local-"+Regex.Replace(Path.GetFileName(full),"[^A-Za-z0-9._-]","_")+"-"+hash;
    }
    static void CopyTree(string from,string to){Directory.CreateDirectory(to);foreach(var d in Directory.GetDirectories(from,"*",SearchOption.AllDirectories))Directory.CreateDirectory(Path.Combine(to,Path.GetRelativePath(from,d)));foreach(var f in Directory.GetFiles(from,"*",SearchOption.AllDirectories))File.Copy(f,Path.Combine(to,Path.GetRelativePath(from,f)));}

    // <profile>/extensions-pending.json: store ids to install on the next start (prepared for the person by the concierge).
    async Task InstallPendingExtensions() {
        var file=Path.Combine(profile,"extensions-pending.json");
        if(closed || !File.Exists(file) || PersonalCoreProfile() is not {} core)return;
        List<string> pending;try{pending=JsonSerializer.Deserialize<List<string>>(File.ReadAllText(file))??new();}catch{return;}
        var left=new List<string>();var done=new List<string>();var errors=new List<string>();
        foreach(var id in pending.Select(StoreId).OfType<string>().Distinct()) {
            try{done.Add(await InstallFromStore(core,id));}catch(Exception ex){left.Add(id);errors.Add(id[..6]+"…: "+ex.Message);}
        }
        try{if(left.Count==0)File.Delete(file);else File.WriteAllText(file,JsonSerializer.Serialize(left));}catch{errors.Add("список ожидающих расширений не обновлён");}
        status.Text=(done.Count>0?"Установлены расширения: "+string.Join(", ",done)+". ":"")+(errors.Count>0?"Не установлены: "+string.Join("; ",errors):"");
    }

    static (string? Popup,string? Options) ExtensionPages(string folder) {
        try {
            var m=JsonNode.Parse(File.ReadAllText(Path.Combine(folder,"manifest.json")));
            static string? S(JsonNode? n)=>n is JsonValue v && v.TryGetValue<string>(out var s) && s.Length>0 && !s.Contains("..")?s.TrimStart('/'):null;
            return (S(m?["action"]?["default_popup"])??S(m?["browser_action"]?["default_popup"]),S(m?["options_ui"]?["page"])??S(m?["options_page"]));
        } catch {return (null,null);}
    }
    async void ShowExtensions() {
        if(PersonalCoreProfile() is not {} core){status.Text="Откройте обычную (не приватную) вкладку.";return;}
        var dialog=new Window{Title="Расширения",Width=660,Height=520,Owner=this,WindowStartupLocation=WindowStartupLocation.CenterOwner};
        var root=new DockPanel{Margin=new(14)};dialog.Content=root;
        var note=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new(0,0,0,8),Text="Расширения работают только в обычных вкладках, не в приватных и не во вкладках агента. Значки отмеченных «На панели» стоят справа от адресной строки; щелчок открывает окно расширения. Обновление — повторной установкой."};
        DockPanel.SetDock(note,Dock.Top);root.Children.Add(note);
        var message=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new(0,6,0,0)};
        var add=new DockPanel{Margin=new(0,8,0,0)};DockPanel.SetDock(message,Dock.Bottom);root.Children.Add(message);DockPanel.SetDock(add,Dock.Bottom);root.Children.Add(add);
        var list=new StackPanel();root.Children.Add(new ScrollViewer{Content=list,VerticalScrollBarVisibility=ScrollBarVisibility.Auto});
        var input=new TextBox{Padding=new(6,4,6,4),ToolTip="ID или ссылка из Chrome Web Store"};
        var install=new Button{Content="Установить из Chrome Web Store",Margin=new(6,0,0,0)};var local=new Button{Content="Из папки…",Margin=new(6,0,0,0)};
        DockPanel.SetDock(local,Dock.Right);DockPanel.SetDock(install,Dock.Right);add.Children.Add(local);add.Children.Add(install);add.Children.Add(input);
        async Task Reload() {
            list.Children.Clear();var index=ReadIndex();
            // Built-in WebView2 component extensions (PDF viewer and the like) are not shown and cannot be removed here.
            List<CoreWebView2BrowserExtension> items;try{items=(await core.GetBrowserExtensionsAsync()).Where(e=>index.ContainsKey(e.Id)).ToList();}catch{message.Text="Список расширений недоступен.";return;}
            if(items.Count==0)list.Children.Add(new TextBlock{Text="Расширений пока нет.",Margin=new(0,6,0,6)});
            var hidden=HiddenOnBar();_=RefreshToolbar();
            foreach(var e in items) {
                var ext=e;var row=new DockPanel{Margin=new(0,3,0,3)};
                var pages=index.TryGetValue(ext.Id,out var folder)?ExtensionPages(Path.Combine(ExtensionsDir,folder)):(null,null);
                void Btn(string text,bool enabled,Func<Task> act){var b=new Button{Content=text,IsEnabled=enabled,Margin=new(4,0,0,0)};b.Click+=async(_,_)=>{try{await act();}catch(Exception ex){message.Text=ex.Message;}await Reload();};DockPanel.SetDock(b,Dock.Right);row.Children.Add(b);}
                Btn("Удалить",true,async()=>{await ext.RemoveAsync();if(index.Remove(ext.Id,out var f)){WriteIndex(index);try{Directory.Delete(Path.Combine(ExtensionsDir,f),true);}catch{}}await RefreshExtensions(core);message.Text=ext.Name+" удалено.";});
                Btn(ext.IsEnabled?"Выключить":"Включить",true,()=>ext.EnableAsync(!ext.IsEnabled));
                Btn("Настройки",ext.IsEnabled&&pages.Options is not null,()=>NewTab(false,$"chrome-extension://{ext.Id}/{pages.Options}"));
                Btn("Открыть",ext.IsEnabled&&pages.Popup is not null,()=>NewTab(false,$"chrome-extension://{ext.Id}/{pages.Popup}"));
                var onBar=new CheckBox{Content="На панели",IsChecked=!hidden.Contains(ext.Id),IsEnabled=pages.Popup is not null||pages.Options is not null,VerticalAlignment=VerticalAlignment.Center,Margin=new(8,0,0,0)};
                onBar.Click+=async(_,_)=>{SetOnBar(ext.Id,onBar.IsChecked==true);await RefreshToolbar();};
                DockPanel.SetDock(onBar,Dock.Right);row.Children.Add(onBar);
                if(folder is not null) {
                    var own=!AllSites().Contains(folder) && OwnAllSites(Path.Combine(ExtensionsDir,folder));
                    var all=new CheckBox{Content="Все сайты",IsChecked=own||AllSites().Contains(folder),IsEnabled=!own,VerticalAlignment=VerticalAlignment.Center,Margin=new(8,0,0,0),
                        ToolTip=own?"Расширение само просит доступ ко всем сайтам.":"Постоянный доступ расширения ко всем страницам. Нужен, например, сканеру QR в Authenticator: здесь нет разового доступа по щелчку значка, как в Chrome."};
                    all.Click+=async(_,_)=>{try{await SetAllSites(core,folder,all.IsChecked==true);message.Text=ext.Name+(all.IsChecked==true?": доступ ко всем сайтам дан.":": доступ ко всем сайтам снят.");}catch(Exception ex){message.Text="Не получилось: "+ex.Message;}await Reload();};
                    DockPanel.SetDock(all,Dock.Right);row.Children.Add(all);
                }
                row.Children.Add(new TextBlock{Text=ext.Name+(ext.IsEnabled?"":" (выключено)"),VerticalAlignment=VerticalAlignment.Center,TextTrimming=TextTrimming.CharacterEllipsis,ToolTip=ext.Id});
                list.Children.Add(row);
            }
        }
        install.Click+=async(_,_)=>{
            if(StoreId(input.Text) is not {} id){message.Text="Нужен ID из 32 букв a–p или ссылка chromewebstore.google.com/detail/…/<ID>.";return;}
            install.IsEnabled=false;message.Text="Скачиваю и устанавливаю…";
            try{message.Text=await InstallFromStore(core,id)+" установлено.";input.Clear();}catch(Exception ex){message.Text="Не удалось установить: "+ex.Message;}
            finally{install.IsEnabled=true;}
            await Reload();
        };
        local.Click+=async(_,_)=>{
            var pick=new Microsoft.Win32.OpenFolderDialog{Title="Папка распакованного расширения (с manifest.json)"};
            if(pick.ShowDialog(dialog)!=true)return;
            var from=pick.FolderName;if(!File.Exists(Path.Combine(from,"manifest.json"))){message.Text="В папке нет manifest.json.";return;}
            try{message.Text=await InstallFolder(core,CopyName(from),to=>CopyTree(from,to))+" установлено.";}catch(Exception ex){message.Text="Не удалось установить: "+ex.Message;}
            await Reload();
        };
        await Reload();
        dialog.ShowDialog();
    }
}
