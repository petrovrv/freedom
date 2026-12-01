// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
namespace CO.Module.Web;

public sealed class BrowserWindow : Window
{
    readonly PageStore store; readonly string profile;
    readonly TabControl tabs=new(); readonly TextBox address=new(){MinWidth=220};
    readonly TextBlock status=new(){TextWrapping=TextWrapping.Wrap,Margin=new(8)};
    readonly ListBox cards=new(){MinWidth=220,MaxWidth=340};
    bool closed;
    sealed class Page { public required WebView2 View; public long Generation; public ulong NavigationId; public bool Ready; }
    Page? Current=>(tabs.SelectedItem as TabItem)?.Tag as Page;
    public BrowserWindow(PageStore store,string profile) {
        this.store=store;this.profile=profile;Title="Cordyceps Browser — preview";Width=1200;Height=800;MinWidth=720;MinHeight=450;
        var root=new DockPanel();Content=root;
        var bar=new DockPanel{Margin=new(6)};DockPanel.SetDock(bar,Dock.Top);root.Children.Add(bar);
        void Button(string text,Action action){var b=new Button{Content=text,Margin=new(3),Padding=new(8,5,8,5)};b.Click+=(_,_)=>action();bar.Children.Add(b);}
        Button("←",()=>{if(Current?.View.CoreWebView2 is {CanGoBack:true} c)c.GoBack();});
        Button("→",()=>{if(Current?.View.CoreWebView2 is {CanGoForward:true} c)c.GoForward();});
        Button("↻",()=>Current?.View.CoreWebView2?.Reload());
        Button("+",()=>_ = NewTab());Button("Закрыть вкладку",CloseTab);
        Button("Визитка",()=>Save(false));Button("Прочитать текст",()=>Save(true));
        address.KeyDown+=(_,e)=>{if(e.Key==Key.Enter)Navigate(address.Text);};bar.Children.Add(address);
        DockPanel.SetDock(status,Dock.Bottom);root.Children.Add(status);
        DockPanel.SetDock(cards,Dock.Right);root.Children.Add(cards);root.Children.Add(tabs);
        cards.MouseDoubleClick+=(_,_)=>{try {if(cards.SelectedItem is ListBoxItem {Tag:PageCard c} && store.Locator(c) is string url)Navigate(url);}catch{status.Text="Адрес визитки недоступен.";}};
        tabs.SelectionChanged+=(_,_)=>{address.Text=Current?.View.Source?.AbsoluteUri??"";};
        Closed+=(_,_)=>{closed=true;foreach(TabItem t in tabs.Items)((Page)t.Tag).View.Dispose();};
        Loaded+=async(_,_)=>{Refresh();await NewTab();};
    }
    public async Task NewTab() {
        if(closed)return;
        var view=new WebView2{CreationProperties=new CoreWebView2CreationProperties{UserDataFolder=profile,IsInPrivateModeEnabled=true}};var page=new Page{View=view};var tab=new TabItem{Header="Новая вкладка",Content=view,Tag=page};tabs.Items.Add(tab);tabs.SelectedItem=tab;
        try {
            
            if(closed || !tabs.Items.Contains(tab))return;
            await view.EnsureCoreWebView2Async();
            if(closed || !tabs.Items.Contains(tab))return;
            var c=view.CoreWebView2;
            c.Settings.IsWebMessageEnabled=false;c.Settings.AreHostObjectsAllowed=false;
            c.Settings.IsPasswordAutosaveEnabled=false;c.Settings.IsGeneralAutofillEnabled=false;
            c.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
            c.DownloadStarting+=(_,e)=>{e.Cancel=true;status.Text="Загрузки пока не подключены.";};
            c.NewWindowRequested+=(_,e)=>{e.Handled=true;status.Text="Сайт запросил новое окно. Откройте нужный адрес в новой вкладке вручную.";};
            c.NavigationStarting+=(_,e)=>{page.Generation++;page.NavigationId=e.NavigationId;page.Ready=false;if(!PageStore.Allowed(e.Uri))e.Cancel=true;};
            c.NavigationCompleted+=(_,e)=>{if(e.NavigationId!=page.NavigationId)return;page.Ready=e.IsSuccess;if(Current==page)address.Text=c.Source;status.Text=e.IsSuccess?"Страница открыта. Визитка сохраняется только по нажатию.":"Не удалось загрузить страницу.";};
            c.DocumentTitleChanged+=(_,_)=>tab.Header=c.DocumentTitle.Length>30?c.DocumentTitle[..30]+"…":c.DocumentTitle;
            c.SourceChanged+=(_,_)=>{page.Generation++;if(Current==page)address.Text=c.Source;};
            status.Text="Введите адрес сайта. Внешние сайты не имеют доступа к функциям CO.";
        } catch { status.Text="Не удалось запустить Chromium/WebView2."; }
    }
    void Navigate(string url) {
        if(!url.Contains("://"))url="https://"+url;
        if(!PageStore.Allowed(url)){status.Text="Допустим только адрес HTTP/HTTPS без логина и пароля.";return;}
        if(Current?.View.CoreWebView2 is not {} c){status.Text="Браузер ещё запускается.";return;}
        c.Navigate(url);
    }
    void CloseTab(){if(tabs.SelectedItem is TabItem t){((Page)t.Tag).View.Dispose();tabs.Items.Remove(t);if(tabs.Items.Count==0)_=NewTab();}}
    async void Save(bool read) {
        var p=Current;if(p?.View.CoreWebView2 is not {} c || !p.Ready){status.Text="Сначала дождитесь загрузки страницы.";return;}
        var generation=p.Generation;var url=c.Source;
        try {
            string? text=null;
            if(read) {
                var json=await c.ExecuteScriptAsync("JSON.stringify({url:location.href,text:(document.body?.innerText||'').slice(0,60000)})");
                using var value=JsonDocument.Parse(JsonSerializer.Deserialize<string>(json)??"{}");
                if(value.RootElement.GetProperty("url").GetString()!=url)throw new InvalidOperationException();
                text=value.RootElement.GetProperty("text").GetString();
            }
            if(closed || Current!=p || generation!=p.Generation || c.Source!=url || !p.Ready){status.Text="Страница изменилась; повторите сохранение.";return;}
            var card=store.Save(url,text);Refresh();status.Text=store.Address(card)+(read?" — извлечён видимый текст (до 60 000 символов); сохранён только отпечаток.":" — визитка сохранена.");
        } catch {status.Text="Визитка не сохранена. Проверьте доступ к локальному хранилищу и повторите.";}
    }
    void Refresh() {
        cards.Items.Clear();
        try {
        foreach(var c in store.List().Reverse()) {
            var url=store.Locator(c);var host=url is not null && Uri.TryCreate(url,UriKind.Absolute,out var u)?u.Host:"Адрес недоступен";
            cards.Items.Add(new ListBoxItem{Content=host+" · "+c.Id[..6]+" · v"+c.Versions.Length,ToolTip=store.Address(c),Tag=c});
        }
        } catch {status.Text="Визитки недоступны: проверьте локальное хранилище. Браузером можно пользоваться.";}
    }
}
