// SPDX-License-Identifier: AGPL-3.0-or-later
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using CO.Module.Web;
using CO.Core.Auth;
internal static class ChromeShot {
 public static void Run(string path) {
  var app=new Application();var folder=Path.Combine(Path.GetTempPath(),"skin-preview-"+Guid.NewGuid());
  var window=new BrowserWindow(new PageStore(folder,"preview",new MemorySecretStore()),Path.Combine(folder,"profile")){Left=-20000,Top=-20000,ShowInTaskbar=false,ShowActivated=false};
  window.Loaded+=async(_,_)=>{try {await Task.Delay(1500);window.UpdateLayout();var bitmap=new RenderTargetBitmap((int)window.ActualWidth,(int)window.ActualHeight,96,96,PixelFormats.Pbgra32);bitmap.Render(window);var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(bitmap));using var file=File.Create(path);encoder.Save(file);}finally{window.Close();app.Shutdown();}};
  app.Run(window);
 }
}
