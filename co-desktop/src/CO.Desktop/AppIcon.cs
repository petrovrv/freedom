// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace CO.Desktop;

// co.ico is embedded twice: as the Win32 application icon (Explorer, taskbar) and as a resource for WPF and the tray.
public static class AppIcon
{
    private static Stream Open() =>
        typeof(AppIcon).Assembly.GetManifestResourceStream("CO.Desktop.co.ico")
        ?? throw new InvalidOperationException("Embedded icon missing.");

    public static System.Drawing.Icon Tray()
    {
        using var s = Open();
        return new System.Drawing.Icon(s, System.Windows.Forms.SystemInformation.SmallIconSize);
    }

    /// <summary>F17a.4: the tray icon with a dot of the Bridge doctor's colour (green ok, orange warn, red fail) in the
    /// lower right corner; null level: the plain icon. The caller keeps the returned icon until the next call.</summary>
    public static System.Drawing.Icon Tray(CO.Core.Doctor.DoctorLevel? level)
    {
        if (level == null) return Tray();
        using var plain = Tray();
        using var bmp = plain.ToBitmap();
        using (var g = System.Drawing.Graphics.FromImage(bmp))
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            var color = level switch
            {
                CO.Core.Doctor.DoctorLevel.Fail => System.Drawing.Color.Firebrick,
                CO.Core.Doctor.DoctorLevel.Warn => System.Drawing.Color.DarkOrange,
                _ => System.Drawing.Color.ForestGreen,
            };
            int d = Math.Max(6, bmp.Width / 2);
            using var brush = new System.Drawing.SolidBrush(color);
            using var pen = new System.Drawing.Pen(System.Drawing.Color.White, Math.Max(1, bmp.Width / 16f));
            var r = new System.Drawing.Rectangle(bmp.Width - d, bmp.Height - d, d - 1, d - 1);
            g.FillEllipse(brush, r);
            g.DrawEllipse(pen, r);
        }
        IntPtr h = bmp.GetHicon();
        try { return (System.Drawing.Icon)System.Drawing.Icon.FromHandle(h).Clone(); }
        finally { DestroyIcon(h); }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr handle);

    public static ImageSource Window()
    {
        using var s = Open();
        var decoder = new IconBitmapDecoder(s, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        return decoder.Frames.OrderByDescending(f => f.PixelWidth).First();
    }
}
