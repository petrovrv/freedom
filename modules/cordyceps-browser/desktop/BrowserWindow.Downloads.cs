// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using Microsoft.Web.WebView2.Core;
namespace CO.Module.Web;

public sealed partial class BrowserWindow
{
    // The person's tabs (personal and private) save files the Chromium way: "Сохранить изображение как…", a site's own
    // download button (WhatsApp, Gmail attachments) and links go to the Downloads folder with the download flyout of
    // WebView2. Tabs an agent opened or drives never download.
    void OnDownload(Page page,CoreWebView2DownloadStartingEventArgs e) {
        if(closed || page.AgentOpened || agentPages.Values.Contains(page)){e.Cancel=true;status.Text="Вкладка агента не скачивает файлы.";return;}
        var download=e.DownloadOperation;var name=Path.GetFileName(e.ResultFilePath);
        status.Text="Скачивается: "+name;
        download.StateChanged+=(_,_)=>Dispatcher.BeginInvoke(()=>{
            if(closed)return;
            var file=Path.GetFileName(download.ResultFilePath);
            status.Text=download.State switch {
                CoreWebView2DownloadState.Completed=>"Сохранено: "+download.ResultFilePath,
                CoreWebView2DownloadState.Interrupted=>download.InterruptReason==CoreWebView2DownloadInterruptReason.UserCanceled?"Скачивание отменено: "+file:"Не удалось скачать "+file+" ("+download.InterruptReason+").",
                _=>status.Text
            };
        });
    }
}
