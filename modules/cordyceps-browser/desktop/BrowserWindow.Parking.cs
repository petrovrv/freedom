// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Windows.Controls;
namespace CO.Module.Web;

// Parked pages: personal tabs kept as a small icon at the start of the window, reopened at every start and not closed
// by × or Ctrl+W. The list lives on this device only, in <profile>/parked.json, with the address the page had when parked.
public sealed partial class BrowserWindow {
    public sealed record ParkedPage(string Url,string Title);
    const int MaxParked=20;
    string ParkedFile=>Path.Combine(profile,"parked.json");
    public List<ParkedPage> LoadParked() {
        try {return (JsonSerializer.Deserialize<List<ParkedPage>>(File.ReadAllText(ParkedFile))??new()).Where(p=>p is not null && PageStore.Allowed(p.Url)).Take(MaxParked).ToList();}
        catch {return new();}
    }
    void SaveParked() {
        try {
            var list=Family.SelectMany(w=>w.tabs.Items.Cast<TabItem>()).Select(t=>(Page)t.Tag).Where(p=>p.Parked && p.ParkedUrl is not null).Select(p=>new ParkedPage(p.ParkedUrl!,p.Title)).ToList();
            Directory.CreateDirectory(profile);var tmp=ParkedFile+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(list));File.Move(tmp,ParkedFile,true);
        } catch {status.Text="Список запаркованных страниц не сохранён.";}
    }
    // The site icon of a parked page is kept next to the list, so the icon is there at start before the page loads.
    string ParkedIconFile(string url)=>Path.Combine(profile,"parked-icons",Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(CookieHost(url))))[..16].ToLowerInvariant()+".png");
    System.Windows.Media.ImageSource? LoadParkedIcon(string url){try{var f=ParkedIconFile(url);return File.Exists(f)?DecodeIcon(File.ReadAllBytes(f)):null;}catch{return null;}}
    void SaveParkedIcon(string url,byte[] png){try{var f=ParkedIconFile(url);Directory.CreateDirectory(Path.GetDirectoryName(f)!);File.WriteAllBytes(f+".tmp",png);File.Move(f+".tmp",f,true);}catch{}}
    void TogglePark(TabItem tab) {
        var page=(Page)tab.Tag;
        if(page.Parked){page.Parked=false;page.ParkedUrl=null;status.Text="Страница снята с парковки.";}
        else {
            if(page.Private || agentPages.Values.Contains(page)){status.Text="Парковать можно только обычную вкладку.";return;}
            var url=page.View.CoreWebView2?.Source;
            if(url is null || !PageStore.Allowed(url)){status.Text="Сначала откройте страницу сайта.";return;}
            if(Family.SelectMany(w=>w.tabs.Items.Cast<TabItem>()).Count(t=>((Page)t.Tag).Parked)>=MaxParked){status.Text="Запарковано уже "+MaxParked+" страниц.";return;}
            page.Parked=true;page.ParkedUrl=url;if(page.IconPng is not null)SaveParkedIcon(url,page.IconPng);status.Text="Страница запаркована: она откроется при каждом запуске браузера.";
        }
        SetTabHeader(tab,page.Title);SaveParked();
    }
    void TogglePark(){if(tabs.SelectedItem is TabItem t)TogglePark(t);}
}
