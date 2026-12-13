// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Windows;
using CO.Module.Web;
using CO.Desktop.Platform;
internal static class Program {
    [STAThread] static void Main(string[] args) {
        if(args.Length==2 && args[0]=="--smoke"){Smoke.Run(args[1]);return;}
        if(args.Length>2 && args[0]=="--ext-check"){ExtCheck.Run(args[1],args[2..]);return;}
        if(args.Length>2 && args[0]=="--cookie-scan"){CookieScan.Run(args[1],args[2..]);return;}
        if(args.Length>=4 && args[0]=="--scan-check"){ScanCheck.Run(args[1],args[2],args[3],args.Length>4?args[4]:null);return;}
        if(args.Length==2 && args[0]=="--icon"){File.WriteAllBytes(args[1],CordycepsIcon.Ico(16,24,32,48,256));return;}
        if(args.Length>=2 && args[0]=="--ui-check"){UiCheck.Run(args[1],args[2..]);return;}
        if(args.Length==2 && args[0]=="--polish-shot"){PolishShot.Run(args[1]);return;}
        if(args.Length==2 && args[0]=="--wtf-shot"){WtfShot.Run(args[1]);return;}
        if(args.Length==2 && args[0]=="--windows-check"){WindowsCheck.Run(args[1]);return;}
        if(args.Length==2 && args[0]=="--mail-check"){MailCheck.Run(args[1]);return;}
        if(args.Length==2 && args[0]=="--chrome-shot") { ChromeShot.Run(args[1]);return; }
        if(args.Length==2 && args[0]=="--remote-check"){RemoteCheck.Run(args[1]);return;}
        if(args.Length==4 && args[0]=="--remote-relay-check"){RemoteRelayCheck.Run(args[1],args[2],args[3]);return;}
        if(args.Length==4 && args[0]=="--remote-site-check"){RemoteRelayCheck.Run(args[1],args[2],args[3],live:true);return;}
        if(args.Length==2 && args[0]=="--remote-cancel-check"){RemoteCancellationCheck.Run(args[1]);return;}
        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CordycepsBrowserPreview");
        var app=new Application();
        var window=new BrowserWindow(new PageStore(root,"preview",new CredentialManagerStore()),Path.Combine(root,"profile"));
        // --minimized: a test window that stays out of the way (agent bridge tests drive it over its pipe)
        if(args.Length==1 && args[0]=="--minimized"){window.WindowState=WindowState.Minimized;window.ShowInTaskbar=false;window.ShowActivated=false;}
        app.Run(window);
    }
}
