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
              <Border Background="{DynamicResource ChromeBg}"><TabPanel IsItemsHost="True" Margin="8,0"/></Border>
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
        right.Children.Add(ActionButton("🛎 Concierge",()=>{if(OpenConcierge is {} open)open();else status.Text="Concierge доступен в главном окне CO.";},"Настройки, оформление, плагины и помощь — в диалоге"));
        right.Children.Add(ActionButton("+",()=>_=NewTab(),"Новая вкладка (Ctrl+T)"));
        right.Children.Add(ActionButton("Визитки",()=>cardPanel.Visibility=cardPanel.Visibility==Visibility.Visible?Visibility.Collapsed:Visibility.Visible));
        pauseButton=ActionButton("Ⅱ",()=>{controlEpoch++;agentPaused=!agentPaused;if(!agentPaused)ResumeInteractive();UpdateAgentButton();status.Text=agentPaused?"Агент приостановлен.":"Управление агентом разрешено.";},"Забрать управление");right.Children.Add(pauseButton);
        var menu=new ContextMenu();
        void Item(string text,Action action){var item=new MenuItem{Header=text};item.Click+=(_,_)=>action();menu.Items.Add(item);}
        Item("Сохранить визитку",()=>Save(false));Item("Получить текст",()=>Save(true));Item("Закрыть вкладку",CloseTab);
        Item("Новый приватный контекст",()=>{foreach(TabItem t in tabs.Items)((Page)t.Tag).View.Dispose();tabs.Items.Clear();controlEpoch++;ResetInteractive();agentPages.Clear();scope=Guid.NewGuid().ToString("N");_=NewTab();});
        var more=ActionButton("⋮",()=>menu.IsOpen=true,"Меню браузера");more.ContextMenu=menu;menu.PlacementTarget=more;right.Children.Add(more);
        address.MinWidth=100;address.BorderThickness=new Thickness(0);address.Padding=new Thickness(10,6,10,6);address.VerticalContentAlignment=VerticalAlignment.Center;
        address.Background=Brushes.Transparent;address.SetResourceReference(ForegroundProperty,"ChromeFg");
        address.ToolTip="Поиск Google или адрес сайта (Ctrl+L)";System.Windows.Automation.AutomationProperties.SetName(address,"Поиск Google или адрес сайта");
        var field=new Border{CornerRadius=new CornerRadius(20),Margin=new Thickness(8,0,8,0),Child=address};field.SetResourceReference(BackgroundProperty,"ChromeField");nav.Children.Add(field);
        tabs.Tag=nav;root.Children.Add(tabs);UpdateNavigation();
        PreviewKeyDown+=(_,e)=>{if(Keyboard.Modifiers==ModifierKeys.Control){switch(e.Key){case Key.L:address.Focus();address.SelectAll();break;case Key.T:_=NewTab();break;case Key.W:CloseTab();break;case Key.R:Current?.View.CoreWebView2?.Reload();break;default:return;}e.Handled=true;}};
    }
    static SolidColorBrush Brush(string color)=>new((Color)ColorConverter.ConvertFromString(color));
    Button ActionButton(string text,Action action,string? hint=null){var b=new Button{Content=text,ToolTip=hint??text};System.Windows.Automation.AutomationProperties.SetName(b,hint??text);b.Click+=(_,_)=>action();return b;}
    void UpdateAgentButton(){pauseButton.Content=agentPaused?"▷":"Ⅱ";pauseButton.ToolTip=agentPaused?"Разрешить агенту":"Забрать управление";System.Windows.Automation.AutomationProperties.SetName(pauseButton,(string)pauseButton.ToolTip);}
    void UpdateNavigation(){backButton.IsEnabled=Current?.View.CoreWebView2?.CanGoBack==true;forwardButton.IsEnabled=Current?.View.CoreWebView2?.CanGoForward==true;}
    void SetTabHeader(TabItem tab,string title){
        var row=new StackPanel{Orientation=Orientation.Horizontal};
        row.Children.Add(new TextBlock{Text=title,MaxWidth=180,MinWidth=80,TextTrimming=TextTrimming.CharacterEllipsis,VerticalAlignment=VerticalAlignment.Center,ToolTip=title});
        var close=ActionButton("×",()=>CloseTab(tab),"Закрыть вкладку");close.Padding=new Thickness(5,0,5,0);row.Children.Add(close);tab.Header=row;
    }
    void CloseTab(TabItem t){if(!tabs.Items.Contains(t))return;((Page)t.Tag).View.Dispose();tabs.Items.Remove(t);if(tabs.Items.Count==0)_=NewTab();}
    public void ApplyTheme(JsonElement theme) {
        if(theme.ValueKind!=JsonValueKind.Object)return;
        foreach(var (token,resource) in new[]{("--panel-2","ChromeBg"),("--panel","ChromePanel"),("--bg","ChromeField"),("--fg","ChromeFg"),("--line","ChromeLine"),("--accent","ChromeAccent")})
            if(theme.TryGetProperty(token,out var v)&&v.ValueKind==JsonValueKind.String&&v.GetString() is string hex&&Regex.IsMatch(hex,"^#[0-9a-fA-F]{6}$"))Resources[resource]=Brush(hex);
    }
}
