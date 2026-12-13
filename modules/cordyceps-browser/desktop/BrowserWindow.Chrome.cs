// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
namespace CO.Module.Web;

public sealed partial class BrowserWindow {
    Button backButton=null!, forwardButton=null!, pauseButton=null!;
    Border cardPanel=null!;
    void BuildChrome() {
        Title="Cordyceps";FontFamily=new FontFamily("Segoe UI");FontSize=14;
        Resources["ChromeBg"]=Brush("#e8eaed");Resources["ChromePanel"]=Brush("#ffffff");
        Resources["ChromeField"]=Brush("#f1f3f4");Resources["ChromeFg"]=Brush("#202124");
        Resources["ChromeLine"]=Brush("#dadce0");Resources["ChromeAccent"]=Brush("#185abc");
        SetResourceReference(BackgroundProperty,"ChromePanel");SetResourceReference(ForegroundProperty,"ChromeFg");
        var resources=(ResourceDictionary)XamlReader.Parse("""
        <ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">
          <Style TargetType="Button">
            <Setter Property="Background" Value="Transparent"/><Setter Property="Foreground" Value="{DynamicResource ChromeFg}"/>
            <Setter Property="Padding" Value="10,7"/><Setter Property="Margin" Value="2"/><Setter Property="MinHeight" Value="32"/>
            <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
              <Border x:Name="b" Background="{TemplateBinding Background}" CornerRadius="16" Padding="{TemplateBinding Padding}"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border>
              <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="{DynamicResource ChromeField}"/></Trigger><Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="{DynamicResource ChromeAccent}"/><Setter TargetName="b" Property="BorderThickness" Value="2"/></Trigger><Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.35"/></Trigger></ControlTemplate.Triggers>
            </ControlTemplate></Setter.Value></Setter>
          </Style>
          <Style TargetType="TabItem"><Setter Property="Foreground" Value="{DynamicResource ChromeFg}"/><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="TabItem">
            <Border x:Name="b" Background="Transparent" CornerRadius="12,12,0,0" Padding="12,3" Margin="3,5,0,0"><ContentPresenter ContentSource="Header"/></Border>
            <ControlTemplate.Triggers><Trigger Property="IsSelected" Value="True"><Setter TargetName="b" Property="Background" Value="{DynamicResource ChromePanel}"/></Trigger><Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="{DynamicResource ChromeAccent}"/><Setter TargetName="b" Property="BorderThickness" Value="1"/></Trigger></ControlTemplate.Triggers>
          </ControlTemplate></Setter.Value></Setter></Style>
          <Style TargetType="TabControl"><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="TabControl">
            <Grid KeyboardNavigation.TabNavigation="Local"><Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/></Grid.RowDefinitions>
              <Border Background="{DynamicResource ChromeBg}"><DockPanel LastChildFill="False" Margin="8,0"><TabPanel DockPanel.Dock="Left" IsItemsHost="True"/><ContentPresenter DockPanel.Dock="Left" x:Name="PART_NewTab" VerticalAlignment="Center"/></DockPanel></Border>
              <ContentPresenter Grid.Row="1" Content="{TemplateBinding Tag}"/>
              <ContentPresenter Grid.Row="2" x:Name="PART_SelectedContentHost" ContentSource="SelectedContent"/>
            </Grid>
          </ControlTemplate></Setter.Value></Setter></Style>
        </ResourceDictionary>
        """);
        Resources.MergedDictionaries.Add(resources);
        var root=new DockPanel();Content=root;
        status.Margin=new Thickness(12,3,12,3);status.FontSize=12;
        DockPanel.SetDock(status,Dock.Bottom);root.Children.Add(status);
        var side=new DockPanel{Margin=new Thickness(12)};
        var sideHead=new StackPanel();sideHead.Children.Add(new TextBlock{Text="Визитки страниц",FontWeight=FontWeights.SemiBold,Margin=new Thickness(4,8,4,12)});
        sideHead.Children.Add(ActionButton("Сохранить визитку",()=>Save(false)));
        sideHead.Children.Add(ActionButton("Получить текст",()=>Save(true)));
        sideHead.Children.Add(ActionButton("Копировать адрес",CopyCard));
        sideHead.Children.Add(ActionButton("Использовано в чате",UseCard));
        DockPanel.SetDock(sideHead,Dock.Top);side.Children.Add(sideHead);side.Children.Add(cards);
        cards.BorderThickness=new Thickness(0);cards.SetResourceReference(BackgroundProperty,"ChromePanel");cards.SetResourceReference(ForegroundProperty,"ChromeFg");
        cardPanel=new Border{Child=side,Width=280,Visibility=Visibility.Collapsed,BorderThickness=new Thickness(1,0,0,0)};
        cardPanel.SetResourceReference(Border.BorderBrushProperty,"ChromeLine");DockPanel.SetDock(cardPanel,Dock.Right);root.Children.Add(cardPanel);
        var nav=new DockPanel{Margin=new Thickness(8,6,8,8)};
        var left=new StackPanel{Orientation=Orientation.Horizontal};DockPanel.SetDock(left,Dock.Left);nav.Children.Add(left);
        backButton=ActionButton("←",()=>{if(Current?.View.CoreWebView2 is {CanGoBack:true} c)c.GoBack();},"Назад (Alt+←)");left.Children.Add(backButton);
        forwardButton=ActionButton("→",()=>{if(Current?.View.CoreWebView2 is {CanGoForward:true} c)c.GoForward();},"Вперёд (Alt+→)");left.Children.Add(forwardButton);
        left.Children.Add(ActionButton("↻",()=>Current?.View.CoreWebView2?.Reload(),"Обновить (Ctrl+R)"));
        var right=new StackPanel{Orientation=Orientation.Horizontal};DockPanel.SetDock(right,Dock.Right);nav.Children.Add(right);
        // extension buttons first (like Chrome's toolbar), then the icon-only buttons of the browser itself
        right.Children.Add(extensionBar);
        right.Children.Add(IconButton("🛎",()=>{if(OpenConcierge is {} open)open();else status.Text="Concierge доступен в главном окне CO.";},"Concierge — настройки, оформление, расширения и помощь"));
        right.Children.Add(IconButton("🗂",()=>cardPanel.Visibility=cardPanel.Visibility==Visibility.Visible?Visibility.Collapsed:Visibility.Visible,"Визитки страниц"));
        pauseButton=ActionButton("Ⅱ",()=>{TakeRemoteAway();foreach(var w in Family)w.controlEpoch++;agentPaused=!agentPaused;if(!agentPaused)foreach(var w in Family)w.ResumeInteractive();status.Text=agentPaused?"Агент приостановлен.":"Управление агентом разрешено.";},"Забрать управление");right.Children.Add(pauseButton);
        var menu=new ContextMenu();
        void Item(string text,Action action){var item=new MenuItem{Header=text};item.Click+=(_,_)=>action();menu.Items.Add(item);}
        Item("Новое окно (Ctrl+N)",NewWindow);Item("Новое окно рядом (пол-экрана каждому)",()=>SideBySide(null));
        var merge=new MenuItem{Header="Собрать все окна в одно"};merge.Click+=(_,_)=>MergeAll();menu.Items.Add(merge);menu.Opened+=(_,_)=>merge.IsEnabled=Family.Count>1;
        Item("Новая приватная вкладка (Ctrl+Shift+N)",()=>_=NewTab(true));
        Item("Запарковать / снять с парковки",TogglePark);Item("Расширения…",ShowExtensions);
        Item("Сохранить визитку",()=>Save(false));Item("Получить текст",()=>Save(true));Item("Закрыть вкладку",CloseTab);
        Item("Новый приватный контекст",NewPrivateContext);
        var cookieAi=new MenuItem{Header="Cookies: ИИ оставляет только необходимые",IsCheckable=true};cookieAi.Click+=(_,_)=>{CookieAiOn=cookieAi.IsChecked;status.Text=cookieAi.IsChecked?"ИИ закрывает баннеры cookies, оставляя только необходимые.":"ИИ для cookies выключен; Consent-O-Matic работает как раньше.";};menu.Items.Add(cookieAi);
        menu.Opened+=(_,_)=>cookieAi.IsChecked=CookieAiOn;
        Item("Cookies: забыть решение для этого сайта",ForgetCookieChoice);
        var fill=new MenuItem{Header="Пароли и автозаполнение форм",IsCheckable=true,ToolTip="Chromium предлагает сохранить пароль после входа и подставляет сохранённые логины и данные форм (кроме приватных вкладок)"};
        fill.Click+=(_,_)=>{AutofillOn=fill.IsChecked;status.Text=fill.IsChecked?"Пароли и автозаполнение включены: после входа Cordyceps предложит сохранить пароль.":"Пароли больше не сохраняются; уже сохранённые Chromium ещё может подставлять — удалить их: ⋮ → «Пароли: удалить сохранённые».";};
        menu.Items.Add(fill);menu.Opened+=(_,_)=>fill.IsChecked=AutofillOn;
        Item("Пароли: удалить сохранённые…",ForgetPasswords);
        var polishAi=new MenuItem{Header="✨ AI polish у полей ввода (Ctrl+Shift+Space)",IsCheckable=true,ToolTip="Кнопка ✨ у поля: исправить ошибки, пригладить текст, перевести, если в переписке ждут другого языка"};
        polishAi.Click+=(_,_)=>{PolishOn=polishAi.IsChecked;status.Text=polishAi.IsChecked?"AI polish включён: кнопка ✨ у полей ввода, Ctrl+Shift+Space, пункт в контекстном меню.":"AI polish выключен; в уже открытых страницах кнопка пропадёт при первом нажатии или после обновления.";};
        menu.Items.Add(polishAi);menu.Opened+=(_,_)=>polishAi.IsChecked=PolishOn;
        var mailCodes=new MenuItem{Header="✉ Коды из почты у полей кода",IsCheckable=true,ToolTip="У поля одноразового кода: код из свежего письма этого сайта (почта на домашнем сервере); банки, itsme и госсайты — никогда"};
        mailCodes.Click+=(_,_)=>{MailCodeOn=mailCodes.IsChecked;status.Text=mailCodes.IsChecked?"Коды из почты включены: у поля кода появится ✉ с кодом из свежего письма этого сайта.":"Коды из почты выключены.";};
        menu.Items.Add(mailCodes);menu.Opened+=(_,_)=>mailCodes.IsChecked=MailCodeOn;
        var agents=new MenuItem{Header="Агенты: работают в моём профиле",IsCheckable=true,ToolTip="Агенты ваших задач (LinkedIn, WhatsApp, 2dehands …) открывают здесь вкладки 🤖 с вашими входами"};
        agents.Click+=(_,_)=>{try{AgentAccess=agents.IsChecked;status.Text=agents.IsChecked?"Агенты работают во вкладках 🤖 этого профиля, с вашими входами.":"Агенты больше не открывают вкладки в вашем профиле; порт отладки закроется после перезапуска браузера.";}catch{status.Text="Настройка доступа агентов не сохранена.";}};
        menu.Items.Add(agents);menu.Opened+=(_,_)=>agents.IsChecked=AgentAccess;
        Item("Удалённый доступ: включить / остановить",()=>ToggleRemote());
        var more=ActionButton("⋮",()=>menu.IsOpen=true,"Меню браузера");more.ContextMenu=menu;menu.PlacementTarget=more;right.Children.Add(more);
        address.MinWidth=100;address.BorderThickness=new Thickness(0);address.Padding=new Thickness(10,6,10,6);address.VerticalContentAlignment=VerticalAlignment.Center;
        address.Background=Brushes.Transparent;address.SetResourceReference(ForegroundProperty,"ChromeFg");
        address.ToolTip="Поиск Google или адрес сайта (Ctrl+L)";System.Windows.Automation.AutomationProperties.SetName(address,"Поиск Google или адрес сайта");
        var field=new Border{CornerRadius=new CornerRadius(20),Margin=new Thickness(8,0,8,0),Child=address};field.SetResourceReference(BackgroundProperty,"ChromeField");nav.Children.Add(field);
        tabs.Tag=nav;root.Children.Add(tabs);UpdateNavigation();
        // "+" sits right after the last tab, inside the tab strip.
        var plus=ActionButton("+",()=>_=NewTab(),"Новая вкладка (Ctrl+T)");plus.Padding=new Thickness(9,2,9,2);plus.MinHeight=26;plus.Margin=new Thickness(4,5,0,0);
        tabs.Loaded+=(_,_)=>{if(tabs.Template?.FindName("PART_NewTab",tabs) is ContentPresenter host && host.Content is null)host.Content=plus;};
        PreviewKeyDown+=(_,e)=>{if((Keyboard.Modifiers&~ModifierKeys.Shift)==ModifierKeys.Control){if(Keyboard.Modifiers.HasFlag(ModifierKeys.Shift)&&e.Key!=Key.N)return;switch(e.Key){case Key.L:address.Focus();address.SelectAll();break;case Key.T:_=NewTab();break;case Key.N when Keyboard.IsKeyDown(Key.LeftShift)||Keyboard.IsKeyDown(Key.RightShift):_=NewTab(true);break;case Key.N:NewWindow();break;case Key.W:CloseTab();break;case Key.R:Current?.View.CoreWebView2?.Reload();break;default:return;}e.Handled=true;}};
    }
    static SolidColorBrush Brush(string color)=>new((Color)ColorConverter.ConvertFromString(color));
    Button ActionButton(string text,Action action,string? hint=null){var b=new Button{Content=text,ToolTip=hint??text};System.Windows.Automation.AutomationProperties.SetName(b,hint??text);b.Click+=(_,_)=>action();return b;}
    Button IconButton(string glyph,Action action,string hint){var b=ActionButton(glyph,action,hint);b.Padding=new Thickness(8,5,8,5);b.MinWidth=32;b.FontFamily=new FontFamily("Segoe UI Emoji");return b;}
    void UpdateAgentButton(){if(pauseButton is null)return;pauseButton.Content=agentPaused?"▷":"Ⅱ";pauseButton.ToolTip=agentPaused?"Разрешить агенту":"Забрать управление";System.Windows.Automation.AutomationProperties.SetName(pauseButton,(string)pauseButton.ToolTip);}
    // After a click on a tab the keys go to its page (Chrome does the same), not to the tab header: a focused header
    // takes ←/→ for itself and cycles through the tabs until the user clicks into the page.
    void FocusPage(){if(closed||Current is not {} p)return;string url;try{url=p.View.CoreWebView2?.Source??"";}catch{url="";}if(url is "" or "about:blank"){address.Focus();address.SelectAll();}else p.View.Focus();}
    void UpdateNavigation(){try{backButton.IsEnabled=Current?.View.CoreWebView2?.CanGoBack==true;forwardButton.IsEnabled=Current?.View.CoreWebView2?.CanGoForward==true;}catch{backButton.IsEnabled=forwardButton.IsEnabled=false;}}
    void SetTabHeader(TabItem tab,string title){
        var page=(Page)tab.Tag;page.Title=string.IsNullOrWhiteSpace(title)?"Новая вкладка":title;
        var row=new StackPanel{Orientation=Orientation.Horizontal,ToolTip=(page.Private?"Приватная вкладка: ":page.Parked?"Запаркована: ":page.AgentOpened?"Вкладка агента: ":"")+page.Title};
        // a parked page shows its site icon, else the first letter of its site in a badge
        UIElement icon=page.Icon is not null?new Image{Source=page.Icon,Width=16,Height=16,VerticalAlignment=VerticalAlignment.Center}
            :page.Parked?LetterBadge(page.ParkedUrl)
            :new TextBlock{Text=page.Private?"🕶":page.AgentOpened?"🤖":"",VerticalAlignment=VerticalAlignment.Center,FontFamily=new FontFamily("Segoe UI Emoji")};
        if(page.Parked){((FrameworkElement)icon).Margin=new Thickness(2,4,2,4);row.Children.Add(icon);}
        else {
            // an agent's tab keeps 🤖 next to its site icon
            if(page.AgentOpened && page.Icon is not null)row.Children.Add(new TextBlock{Text="🤖",FontFamily=new FontFamily("Segoe UI Emoji"),Margin=new Thickness(0,0,4,0),VerticalAlignment=VerticalAlignment.Center});
            if(page.Icon is not null||page.Private||page.AgentOpened){((FrameworkElement)icon).Margin=new Thickness(0,0,6,0);row.Children.Add(icon);}
            row.Children.Add(new TextBlock{Text=page.Title,MaxWidth=180,MinWidth=80,TextTrimming=TextTrimming.CharacterEllipsis,VerticalAlignment=VerticalAlignment.Center});
            var close=ActionButton("×",()=>CloseTab(tab),"Закрыть вкладку");close.Padding=new Thickness(5,0,5,0);row.Children.Add(close);
        }
        var menu=new ContextMenu();
        var park=new MenuItem{Header=page.Parked?"Снять с парковки":"Запарковать",IsEnabled=page.Parked||!page.Private};park.Click+=(_,_)=>TogglePark(tab);menu.Items.Add(park);
        var shut=new MenuItem{Header="Закрыть вкладку",IsEnabled=!page.Parked};shut.Click+=(_,_)=>CloseTab(tab);menu.Items.Add(shut);
        menu.Items.Add(new Separator());
        var alone=new MenuItem{Header="В новое окно"};alone.Click+=(_,_)=>{if(tabs.Items.Count<2)status.Text="Это единственная вкладка окна.";else Detach(tab,Bounds(32));};menu.Items.Add(alone);
        var beside=new MenuItem{Header="Рядом: в новое окно на пол-экрана"};beside.Click+=(_,_)=>SideBySide(tab);menu.Items.Add(beside);
        var merge=new MenuItem{Header="Собрать все окна в одно"};merge.Click+=(_,_)=>MergeAll();menu.Items.Add(merge);
        menu.Opened+=(_,_)=>{var movable=Movable(page);alone.IsEnabled=beside.IsEnabled=movable && tabs.Items.Count>1;merge.IsEnabled=Family.Count>1;};
        row.ContextMenu=menu;tab.Header=row;HookDrag(row,tab);
    }
    FrameworkElement LetterBadge(string? url){
        var host=url is not null && Uri.TryCreate(url,UriKind.Absolute,out var u)?System.Text.RegularExpressions.Regex.Replace(u.Host,@"^www\.",""):"";
        var badge=new Border{Width=16,Height=16,CornerRadius=new CornerRadius(8),VerticalAlignment=VerticalAlignment.Center,
            Child=new TextBlock{Text=host.Length>0?host[..1].ToUpperInvariant():"•",Foreground=Brushes.White,FontSize=10,FontWeight=FontWeights.Bold,HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center}};
        badge.SetResourceReference(Border.BackgroundProperty,"ChromeAccent");return badge;
    }
    void CloseTab(TabItem t){
        if(!tabs.Items.Contains(t))return;
        if(((Page)t.Tag).Parked){status.Text="Вкладка запаркована: снимите её с парковки (правый щелчок), чтобы закрыть.";return;}
        ((Page)t.Tag).View.Dispose();tabs.Items.Remove(t);Emptied();
    }
    // Throws away the private context (private and agent tabs); personal and parked tabs stay.
    void NewPrivateContext(){
        foreach(var t in tabs.Items.Cast<TabItem>().Where(t=>((Page)t.Tag).Private).ToList()){((Page)t.Tag).View.Dispose();tabs.Items.Remove(t);}
        controlEpoch++;ResetInteractive();agentPages.Clear();scope=Guid.NewGuid().ToString("N");_=NewTab(true);
    }
    public void ApplyTheme(JsonElement theme) {
        if(theme.ValueKind!=JsonValueKind.Object)return;
        this.theme=theme.Clone();
        foreach(var (token,resource) in new[]{("--panel-2","ChromeBg"),("--panel","ChromePanel"),("--bg","ChromeField"),("--fg","ChromeFg"),("--line","ChromeLine"),("--accent","ChromeAccent")})
            if(theme.TryGetProperty(token,out var v)&&v.ValueKind==JsonValueKind.String&&v.GetString() is string hex&&Regex.IsMatch(hex,"^#[0-9a-fA-F]{6}$"))Resources[resource]=Brush(hex);
    }
}
