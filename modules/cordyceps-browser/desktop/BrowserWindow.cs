// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
namespace CO.Module.Web;

public sealed partial class BrowserWindow : Window
{
    public Action? OpenConcierge { get; set; }
    readonly PageStore store; readonly string profile; readonly Func<IReadOnlyList<string>> blockedSites; readonly Func<bool> confirmClicks;
    readonly TabControl tabs=new(); readonly TextBox address=new(){MinWidth=220};
    readonly TextBlock status=new(){TextWrapping=TextWrapping.Wrap,Margin=new(8)};
    readonly ListBox cards=new(){MinWidth=220,MaxWidth=340};
    bool closed; bool agentPaused; long controlEpoch; readonly Dictionary<string,Page> agentPages=new(); string scope=Guid.NewGuid().ToString("N");
    sealed class Page { public required WebView2 View; public long Generation; public ulong NavigationId; public bool Ready; }
    Page? Current=>(tabs.SelectedItem as TabItem)?.Tag as Page;
    public BrowserWindow(PageStore store,string profile,Func<IReadOnlyList<string>>? blockedSites=null,Func<bool>? confirmClicks=null) {
        this.blockedSites=blockedSites??(()=>Array.Empty<string>());this.confirmClicks=confirmClicks??(()=>false);
        this.store=store;this.profile=profile;Title="Cordyceps Browser — preview";Width=1200;Height=800;MinWidth=720;MinHeight=450;
        BuildChrome();
        address.KeyDown+=(_,e)=>{if(e.Key==Key.Enter)Navigate(address.Text);};
        cards.MouseDoubleClick+=(_,_)=>{try {if(cards.SelectedItem is ListBoxItem {Tag:PageCard c} && store.Locator(c) is string url)Navigate(url);}catch{status.Text="Адрес визитки недоступен.";}};
        tabs.SelectionChanged+=(_,_)=>{address.Text=Current?.View.Source?.AbsoluteUri??"";UpdateNavigation();};
        Closed+=(_,_)=>{controlEpoch++;closed=true;ResetInteractive();foreach(TabItem t in tabs.Items)((Page)t.Tag).View.Dispose();};
        Loaded+=async(_,_)=>{Refresh();await NewTab();};
    }
    public async Task<WebView2?> NewTab() {
        if(closed)return null;
        var view=new WebView2{CreationProperties=new CoreWebView2CreationProperties{UserDataFolder=profile,ProfileName="context-"+scope,IsInPrivateModeEnabled=true}};var page=new Page{View=view};var tab=new TabItem{Header="Новая вкладка",Content=view,Tag=page};SetTabHeader(tab,"Новая вкладка");tabs.Items.Add(tab);tabs.SelectedItem=tab;
        try {

            if(closed || !tabs.Items.Contains(tab))return null;
            await view.EnsureCoreWebView2Async();
            if(closed || !tabs.Items.Contains(tab))return null;
            var c=view.CoreWebView2;
            c.Settings.IsWebMessageEnabled=false;c.Settings.AreHostObjectsAllowed=false;
            c.Settings.IsPasswordAutosaveEnabled=false;c.Settings.IsGeneralAutofillEnabled=false;
            c.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
            c.DownloadStarting+=(_,e)=>{e.Cancel=true;status.Text="Загрузки пока не подключены.";};
            c.NewWindowRequested+=(_,e)=>{e.Handled=true;status.Text="Сайт запросил новое окно. Откройте нужный адрес в новой вкладке вручную.";};
            c.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
            c.WebResourceRequested+=async(_,e)=>{
                if(!agentPages.Values.Contains(page))return;
                using var pending=e.GetDeferral();
                try {
                    var uri=e.Request.Uri;
                    if(uri.StartsWith("data:")||uri.StartsWith("blob:"))return;
                    var denied=CO.Core.Browser.AgentWebGuard.CheckSubresourceUrl(uri,this.blockedSites()) ?? await CO.Core.Browser.AgentWebGuard.CheckResolvedAsync(uri,this.blockedSites(),CancellationToken.None);
                    if(denied is not null)e.Response=c.Environment.CreateWebResourceResponse(null,403,"Blocked","");
                } catch {try{e.Response=c.Environment.CreateWebResourceResponse(null,403,"Blocked","");}catch{}}
            };
            c.NavigationStarting+=(_,e)=>{page.Generation++;page.NavigationId=e.NavigationId;page.Ready=false;if(!PageStore.Allowed(e.Uri) || (agentPages.Values.Contains(page) && CO.Core.Browser.AgentWebGuard.CheckDocumentUrl(e.Uri,this.blockedSites()) is not null))e.Cancel=true;};
            c.NavigationCompleted+=(_,e)=>{if(e.NavigationId!=page.NavigationId)return;page.Ready=e.IsSuccess;if(Current==page)address.Text=c.Source;status.Text=e.IsSuccess?"Страница открыта. Визитка сохраняется только по нажатию.":"Не удалось загрузить страницу.";};
            c.DocumentTitleChanged+=(_,_)=>SetTabHeader(tab,c.DocumentTitle);
            c.HistoryChanged+=(_,_)=>{if(Current==page)UpdateNavigation();};
            c.SourceChanged+=(_,_)=>{page.Generation++;if(Current==page)address.Text=c.Source;};
            status.Text="Введите запрос Google или адрес сайта.";
            address.Focus();
        } catch { status.Text="Не удалось запустить Chromium/WebView2."; return null; }
        return view;
    }
    void Navigate(string url) {
        var target=AddressInput.Resolve(url);
        if(target is null){status.Text="Введите запрос Google или адрес HTTP/HTTPS без логина и пароля.";return;}
        url=target;
        if(!PageStore.Allowed(url)){status.Text="Допустим только адрес HTTP/HTTPS без логина и пароля.";return;}
        if(Current?.View.CoreWebView2 is not {} c){status.Text="Браузер ещё запускается.";return;}
        c.Navigate(url);
    }
    void CloseTab(){if(tabs.SelectedItem is TabItem t)CloseTab(t);}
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
            if(text is not null) {
                var viewer=new Window{Title="Полученный текст — до 60 000 символов",Width=760,Height=560,Owner=this,
                    Content=new TextBox{Text=text,IsReadOnly=true,TextWrapping=TextWrapping.Wrap,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,Margin=new(12)}};
                if(WindowState==WindowState.Minimized){viewer.WindowState=WindowState.Minimized;viewer.ShowInTaskbar=false;viewer.ShowActivated=false;}
                viewer.Show();
            }
            var card=store.Save(url,text,scope);Refresh();status.Text=store.Address(card)+(read?" — извлечён видимый текст (до 60 000 символов); сохранён только отпечаток.":" — визитка сохранена.");
        } catch {status.Text="Не удалось зарегистрировать визитку. Если окно текста уже открыто, полученный текст остаётся доступен.";}
    }
    void CopyCard(){
        if(cards.SelectedItem is not ListBoxItem {Tag:PageCard card}){status.Text="Выберите визитку справа.";return;}
        try{Clipboard.SetText(store.Address(card));status.Text="Адрес визитки скопирован.";}catch{status.Text="Буфер обмена недоступен.";}
    }
    void UseCard(){
        if(cards.SelectedItem is not ListBoxItem {Tag:PageCard card} || card.Versions.Length==0){status.Text="Выберите визитку с полученным текстом.";return;}
        string? version;
        try{version=store.LatestRead(store.Address(card));}catch{status.Text="Визитка недоступна.";return;}
        if(version is null){status.Text="Для старой визитки сначала получите текст заново.";return;}
        var dialog=new Window{Title="Использование страницы",Width=580,Height=240,Owner=this,WindowStartupLocation=WindowStartupLocation.CenterOwner};
        var panel=new StackPanel{Margin=new(16)};dialog.Content=panel;
        panel.Children.Add(new TextBlock{Text="Укажите полный aiwb:// адрес чата. Связь останется предложенной до проверки доступа к чату.",TextWrapping=TextWrapping.Wrap});
        var target=new TextBox{Margin=new(0,12,0,12)};panel.Children.Add(target);
        var message=new TextBlock{TextWrapping=TextWrapping.Wrap};
        var button=new Button{Content="Отметить использование",Padding=new(8)};panel.Children.Add(button);panel.Children.Add(message);
        // The target refers to the latest captured version of this selected card, not the current browser tab.
        var eventId=Guid.NewGuid().ToString("N");
        button.Click+=(_,_)=>{try{store.Use(store.Address(card),version,target.Text.Trim(),eventId);status.Text="Использование записано; связь с чатом предложена.";dialog.Close();}
            catch{message.Text="Нужен корректный адрес чата своего окружения; проверьте доступность хранилища.";}};
        dialog.ShowDialog();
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
