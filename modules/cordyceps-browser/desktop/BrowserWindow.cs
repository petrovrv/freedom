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
    readonly BrowserTabs tabs=new(); readonly TextBox address=new(){MinWidth=220};
    readonly TextBlock status=new(){TextWrapping=TextWrapping.Wrap,Margin=new(8)};
    readonly ListBox cards=new(){MinWidth=220,MaxWidth=340};
    bool closed; long controlEpoch; readonly Dictionary<string,Page> agentPages=new(); string scope=Guid.NewGuid().ToString("N");
    // Personal tabs share the persistent "main" profile with extensions and sign-ins; private tabs (and every agent tab)
    // live in an InPrivate context that "Новый приватный контекст" throws away.
    sealed class Page { public required WebView2 View; public long Generation; public ulong NavigationId; public bool Ready; public bool Private; public bool Parked; public string? ParkedUrl; public string? LastUrl; public string Title="Новая вкладка"; public System.Windows.Media.ImageSource? Icon; public byte[]? IconPng; public CoreWebView2Environment? Engine; public bool AgentOpened; public string? TargetId; public WebView2? TargetView; public List<int> PolishContexts=new(); public long PolishRuns; public bool PolishSoon; public List<int> MailContexts=new(); public long MailRuns; public CancellationTokenSource? MailLoop; public TabItem Tab=null!; public BrowserWindow Owner=null!; public bool Starting; }
    Page? Current=>(tabs.SelectedItem as TabItem)?.Tag as Page;
    readonly SemaphoreSlim backgroundOpen=new(1,1);
    public BrowserWindow(PageStore store,string profile,Func<IReadOnlyList<string>>? blockedSites=null,Func<bool>? confirmClicks=null) {
        this.blockedSites=blockedSites??(()=>Array.Empty<string>());this.confirmClicks=confirmClicks??(()=>false);
        this.store=store;this.profile=profile;Title="Cordyceps Browser — preview";Width=1200;Height=800;MinWidth=720;MinHeight=450;
        BuildChrome();SetupTaskbar();
        address.KeyDown+=(_,e)=>{if(e.Key==Key.Enter)Navigate(address.Text);};
        cards.MouseDoubleClick+=(_,_)=>{try {if(cards.SelectedItem is ListBoxItem {Tag:PageCard c} && store.Locator(c) is string url)Navigate(url);}catch{status.Text="Адрес визитки недоступен.";}};
        tabs.AddHandler(MouseLeftButtonUpEvent,new MouseButtonEventHandler((_,e)=>{if(BrowserTabs.OnTabHeader(e.OriginalSource))Dispatcher.BeginInvoke(FocusPage,System.Windows.Threading.DispatcherPriority.Input);}));
        tabs.SelectionChanged+=(_,_)=>{WtfClose();try{address.Text=Current?.View.CoreWebView2?.Source??"";}catch{address.Text="";}UpdateNavigation();};
        lock(family)family.Add(this);
        Closing+=(_,_)=>KeepParked();
        Closed+=(_,_)=>{StopRemote();controlEpoch++;closed=true;lock(family)family.Remove(this);StopAgentBridge();ResetInteractive();extensionPopup?.Close();WtfClose();foreach(TabItem t in tabs.Items)((Page)t.Tag).View.Dispose();HandOver();};
        Loaded+=async(_,_)=>{
            try {
                Refresh();
                // a second window (Ctrl+N, a tab dragged out) gets the tab it was made for, or a new one; parked pages, pending
                // extensions and the agents' bridge belong to the first window
                if(!primary){if(adopt is {} tab){adopt=null;await Adopt(tab);}else await NewTab();await RefreshToolbar();return;}
                foreach(var p in LoadParked())await NewTab(false,p.Url,true,p.Title);await NewTab();await InstallPendingExtensions();await RefreshToolbar();StartAgentBridge();
            }
            catch(Exception ex){status.Text="Браузер запущен не полностью: "+ex.Message;}
        };
    }
    public async Task<WebView2?> NewTab(bool isPrivate=false,string? url=null,bool parked=false,string? title=null,bool agent=false,bool background=false) {
        if(closed)return null;
        var page=new Page{View=new WebView2(),Private=isPrivate,Parked=parked&&!isPrivate,ParkedUrl=parked?url:null,AgentOpened=agent&&!isPrivate&&!parked,Owner=this};
        if(page.Parked && url is not null)page.Icon=LoadParkedIcon(url);
        var tab=new TabItem{Content=page.View,Tag=page};page.Tab=tab;SetTabHeader(tab,title??"Новая вкладка");
        // parked pages stay at the start of the strip
        if(page.Parked)tabs.Items.Insert(tabs.Items.Cast<TabItem>().Count(t=>((Page)t.Tag).Parked),tab);else tabs.Items.Add(tab);
        // The engine view starts only while its tab is shown: a background tab is shown for its start, then the tab that was
        // in front comes back unless the person picked another one meanwhile. Background opens go one at a time.
        if(!background){tabs.SelectedItem=tab;return await InitView(tab,page,url)?page.View:null;}
        // A view that did not start in 20 s (its tab was hidden again before the engine took it) is dropped, so the queue
        // never stalls; its late start finds the tab gone and stops.
        if(!await backgroundOpen.WaitAsync(TimeSpan.FromSeconds(60))){DropTab(tab);return null;}
        try {
            var front=tabs.SelectedItem;tabs.SelectedItem=tab;
            var init=InitView(tab,page,url,focusAddress:false);
            var ok=await Task.WhenAny(init,Task.Delay(TimeSpan.FromSeconds(20)))==init && init.Result;
            if(ReferenceEquals(tabs.SelectedItem,tab) && front is not null && tabs.Items.Contains(front))tabs.SelectedItem=front;
            if(!ok){DropTab(tab);return null;}
            return page.View;
        } finally {backgroundOpen.Release();}
    }
    void DropTab(TabItem tab){if(!tabs.Items.Contains(tab))return;try{((Page)tab.Tag).View.Dispose();}catch{}tabs.Items.Remove(tab);Emptied();}
    // Creates the Chromium view of a tab (a new tab, or a tab whose engine was restarted after a crash).
    async Task<bool> InitView(TabItem tab,Page page,string? url,bool focusAddress=true) {
        var view=page.View;var isPrivate=page.Private;
        // a tab whose engine is starting stays in its window (BrowserWindow.Windows)
        page.Starting=true;
        try {
            var environment=await BrowserEnvironment();
            if(closed || !tabs.Items.Contains(tab) || page.View!=view)return false;
            page.Engine=environment;
            var options=environment.CreateCoreWebView2ControllerOptions();
            options.ProfileName=isPrivate?"context-"+scope:PersonalProfile;options.IsInPrivateModeEnabled=isPrivate;
            await view.EnsureCoreWebView2Async(environment,options);
            if(closed || !tabs.Items.Contains(tab) || page.View!=view)return false;
            var c=view.CoreWebView2;
            c.Settings.IsWebMessageEnabled=false;c.Settings.AreHostObjectsAllowed=false;
            // Passwords and form autofill of Chromium in the personal profile (BrowserWindow.Windows). The setting is one for the
            // whole profile, so a personal tab never switches it off on its own. Private tabs remember nothing.
            if(isPrivate){c.Settings.IsPasswordAutosaveEnabled=false;c.Settings.IsGeneralAutofillEnabled=false;}
            else {var fill=AutofillOn;if(c.Settings.IsPasswordAutosaveEnabled!=fill)c.Settings.IsPasswordAutosaveEnabled=fill;if(c.Settings.IsGeneralAutofillEnabled!=fill)c.Settings.IsGeneralAutofillEnabled=fill;}
            if(page.AgentOpened)await c.AddScriptToExecuteOnDocumentCreatedAsync(AgentPasswordGuard);
            if(closed || !tabs.Items.Contains(tab) || page.View!=view)return false;
            c.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
            // A tab may move to another window (BrowserWindow.Windows): its events go to the window it is in now.
            c.DownloadStarting+=(_,e)=>page.Owner.OnDownload(page,e);
            c.NewWindowRequested+=(_,e)=>page.Owner.OnNewWindow(page,c,e);
            c.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
            c.WebResourceRequested+=(_,e)=>page.Owner.OnResource(page,c,e);
            c.ContextMenuRequested+=(_,e)=>{var w=page.Owner;w.OnSelectionMenu(page,c,e);w.OnPolishMenu(page,c,e);};c.FrameCreated+=(_,e)=>page.Owner.PolishFrame(page,e.Frame);
            c.NavigationStarting+=(_,e)=>page.Owner.OnNavigationStarting(page,e);
            c.ProcessFailed+=(_,e)=>page.Owner.OnProcessFailed(page,view,e);
            c.NavigationCompleted+=(_,e)=>page.Owner.OnNavigationCompleted(page,c,e);
            c.DocumentTitleChanged+=(_,_)=>{if(page.Owner.tabs.Items.Contains(page.Tab))page.Owner.SetTabHeader(page.Tab,c.DocumentTitle);};
            c.FaviconChanged+=(_,_)=>page.Owner.OnFavicon(page,c);
            c.HistoryChanged+=(_,_)=>{if(page.Owner.Current==page)page.Owner.UpdateNavigation();};
            c.SourceChanged+=(_,_)=>{page.Generation++;page.LastUrl=c.Source;if(page.Owner.Current==page)page.Owner.address.Text=c.Source;};
            // window.close() of a page (a sign-in popup that is done) closes its tab, not the whole window (ViewHost)
            if(ViewHost.OwnClose(view))c.WindowCloseRequested+=(_,_)=>page.Owner.Dispatcher.BeginInvoke(()=>{var w=page.Owner;if(!w.closed && !page.Parked && w.tabs.Items.Contains(page.Tab))w.CloseTab(page.Tab);});
            if(!isPrivate)await RefreshExtensions(c.Profile);
            if(url is not null && (PageStore.Allowed(url)||(!isPrivate && ExtensionUrl(url))))c.Navigate(url);
            else if(Current==page){status.Text="Введите запрос Google или адрес сайта.";if(focusAddress && IsActive)address.Focus();}
        } catch { status.Text="Не удалось запустить Chromium/WebView2."; return false; }
        finally {if(page.View==view)page.Starting=false;}
        return true;
    }
    async void OnNewWindow(Page page,CoreWebView2 c,CoreWebView2NewWindowRequestedEventArgs e) {
        // ✨ of AI polish signals the window through a window.open of its own address: never a window
        if(PolishSignal(e.Uri) is {} signal){e.Handled=true;if(signal)PolishPull(page,c);return;}
        if(MailSignal(e.Uri) is {} mail){e.Handled=true;if(mail)MailPull(page,c);return;}
        // A personal page (or its extension) opens a new personal tab that keeps the opener, the POST body and the
        // browsing context (sign-in and payment popups); private and agent pages may not open windows.
        if(page.Private || agentPages.Values.Contains(page) || !(e.Uri=="about:blank" || PageStore.Allowed(e.Uri) || ExtensionUrl(e.Uri))) {
            e.Handled=true;status.Text="Сайт запросил новое окно. Откройте нужный адрес в новой вкладке вручную.";return;
        }
        var deferral=e.GetDeferral();
        // a window of an agent's tab opens in the background too
        try {if((await NewTab(agent:page.AgentOpened,background:page.AgentOpened))?.CoreWebView2 is {} opened)e.NewWindow=opened;else e.Handled=true;}
        catch {e.Handled=true;}
        finally {deferral.Complete();}
    }
    async void OnResource(Page page,CoreWebView2 c,CoreWebView2WebResourceRequestedEventArgs e) {
        if(!agentPages.Values.Contains(page))return;
        using var pending=e.GetDeferral();
        try {
            var uri=e.Request.Uri;
            if(uri.StartsWith("data:")||uri.StartsWith("blob:"))return;
            var denied=CO.Core.Browser.AgentWebGuard.CheckSubresourceUrl(uri,this.blockedSites()) ?? await CO.Core.Browser.AgentWebGuard.CheckResolvedAsync(uri,this.blockedSites(),CancellationToken.None);
            if(denied is not null)e.Response=c.Environment.CreateWebResourceResponse(null,403,"Blocked","");
        } catch {try{e.Response=c.Environment.CreateWebResourceResponse(null,403,"Blocked","");}catch{}}
    }
    void OnNavigationStarting(Page page,CoreWebView2NavigationStartingEventArgs e) {
        if(wtfPage==page)WtfClose();page.Generation++;page.PolishContexts.Clear();page.MailContexts.Clear();page.MailLoop?.Cancel();page.NavigationId=e.NavigationId;page.Ready=false;
        if(!(PageStore.Allowed(e.Uri) || (!page.Private && ExtensionUrl(e.Uri))) || (agentPages.Values.Contains(page) && CO.Core.Browser.AgentWebGuard.CheckDocumentUrl(e.Uri,this.blockedSites()) is not null))e.Cancel=true;
    }
    void OnNavigationCompleted(Page page,CoreWebView2 c,CoreWebView2NavigationCompletedEventArgs e) {
        if(e.NavigationId!=page.NavigationId)return;page.Ready=e.IsSuccess;if(Current==page)address.Text=c.Source;
        status.Text=e.IsSuccess?"Страница открыта. Визитка сохраняется только по нажатию.":"Не удалось загрузить страницу.";
        if(e.IsSuccess){CookieCheck(page);PolishInject(page);MailInject(page);}
    }
    async void OnFavicon(Page page,CoreWebView2 c) {
        // The favicon stream of WebView2 is copied first: it does not always report its length.
        try {
            using var stream=await c.GetFaviconAsync(CoreWebView2FaviconImageFormat.Png);
            var png=new MemoryStream();if(stream is not null)await stream.CopyToAsync(png);
            if(png.Length==0 || png.Length>1_000_000){if(!page.Parked){page.Icon=null;page.IconPng=null;}}
            else if(DecodeIcon(png.ToArray()) is {} icon){page.Icon=icon;page.IconPng=png.ToArray();if(page.Parked && page.ParkedUrl is not null)SaveParkedIcon(page.ParkedUrl,page.IconPng);}
        } catch {if(!page.Parked)page.Icon=null;}
        // the tab may have moved to another window meanwhile
        if(page.Owner.tabs.Items.Contains(page.Tab))page.Owner.SetTabHeader(page.Tab,page.Title);
    }
    static System.Windows.Media.ImageSource? DecodeIcon(byte[] png) {
        try {var image=new System.Windows.Media.Imaging.BitmapImage();image.BeginInit();image.CacheOption=System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;image.StreamSource=new MemoryStream(png);image.DecodePixelWidth=32;image.EndInit();image.Freeze();return image;}
        catch {return null;}
    }
    // A crashed page process reloads its tab (a hung one is left to the person). A crashed browser process (it takes every tab and extension with it, e.g.
    // Windows Hello asked from an extension) gets a new engine: personal and parked tabs open again at their last address,
    // private and agent tabs (their InPrivate data died with it, agents' 🤖 tabs lost their client) and extension pages (they may crash it again) are closed.
    readonly List<DateTime> crashes=new();readonly HashSet<CoreWebView2Environment> failedEngines=new();bool recovering;CoreWebView2Environment? recoverAgain;
    void OnProcessFailed(Page page,WebView2 view,CoreWebView2ProcessFailedEventArgs e) {
        if(closed || page.View!=view)return;
        // every tab of the dead engine reports it: one recovery per engine
        if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited){if(page.Engine is {} engine && failedEngines.Add(engine))Dispatcher.BeginInvoke(()=>RecoverBrowser(engine));return;}
        if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited) {
            status.Text="Страница «"+page.Title+"» упала и открыта заново.";
            try{view.CoreWebView2?.Reload();}catch{}
        }
        // a hung page may still come back with unsaved input: the person decides (↻ or Ctrl+R)
        else if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)status.Text="Страница «"+page.Title+"» не отвечает. Подождите или обновите её (Ctrl+R).";
    }
    async void RecoverBrowser(CoreWebView2Environment engine) {
        if(closed)return;
        // the new engine crashing while tabs are being reopened runs one more recovery after this one (the crash count
        // stops a loop); a late report of an engine already replaced is dropped
        if(recovering){recoverAgain=engine;return;}
        recovering=true;recoverAgain=null;
        try {
            crashes.Add(DateTime.UtcNow);crashes.RemoveAll(t=>DateTime.UtcNow-t>TimeSpan.FromMinutes(2));
            controlEpoch++;ResetInteractive();agentPages.Clear();extensionPopup?.Close();scope=Guid.NewGuid().ToString("N");
            // another window of the profile may have started the new engine already
            lock(environments)if(environments.TryGetValue(profile,out var known) && known.IsCompletedSuccessfully && ReferenceEquals(known.Result,engine))environments.Remove(profile);
            var selected=tabs.SelectedItem as TabItem;
            var reopen=new List<(TabItem Tab,Page Page,string? Url)>();
            foreach(var t in tabs.Items.Cast<TabItem>().ToList()) {
                var p=(Page)t.Tag;var url=p.Parked?p.ParkedUrl:p.LastUrl;
                try{p.View.Dispose();}catch{}
                if(p.Private || p.AgentOpened || (!p.Parked && url is not null && !PageStore.Allowed(url))){tabs.Items.Remove(t);continue;}
                p.View=new WebView2();p.Ready=false;p.Generation++;t.Content=p.View;reopen.Add((t,p,url));
            }
            // three crashes in two minutes: the tabs stay empty until the person reopens them, no crash loop
            var again=crashes.Count<3;
            foreach(var (t,p,url) in reopen){tabs.SelectedItem=t;await InitView(t,p,again?url:null);if(closed)return;}
            if(tabs.Items.Count==0){if(!primary){Close();return;}await NewTab();}
            else tabs.SelectedItem=selected is not null && tabs.Items.Contains(selected)?selected:tabs.Items[0];
            await RefreshToolbar();
            status.Text=again?"Движок браузера упал и перезапущен: вкладки открыты заново, приватные и вкладки расширений закрыты.":"Движок браузера падает снова и снова: вкладки оставлены пустыми, откройте нужные сами.";
        } catch {status.Text="Движок браузера упал; закройте окно браузера и откройте его снова.";}
        finally {
            recovering=false;
            if(recoverAgain is {} next && !closed && tabs.Items.Cast<TabItem>().Any(t=>((Page)t.Tag).Engine==next))_=Dispatcher.BeginInvoke(()=>RecoverBrowser(next));
            recoverAgain=null;
        }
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
