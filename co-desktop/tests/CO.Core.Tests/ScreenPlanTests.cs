// SPDX-License-Identifier: AGPL-3.0-or-later
using CO.Core.Runtime;
using Xunit;

namespace CO.Core.Tests;

// F17a.5: monitor choice and window placement of the full-screen mode.
public class ScreenPlanTests
{
    private static readonly MonitorBox Main = new(@"\\.\DISPLAY1", 0, 0, 1920, 1080, true);
    private static readonly MonitorBox Side = new(@"\\.\DISPLAY2", 1920, 0, 1280, 1024, false);
    private static readonly MonitorBox[] Both = { Side, Main };

    [Fact]
    public void Wanted_monitor_is_kept_and_a_missing_one_falls_back_to_the_primary()
    {
        Assert.Equal(Side, ScreenPlan.Choose(Both, @"\\.\display2"));
        Assert.Equal(Main, ScreenPlan.Choose(new[] { Main }, @"\\.\DISPLAY2"));   // unplugged
        Assert.Equal(Main, ScreenPlan.Choose(Both, null));
        Assert.Null(ScreenPlan.Choose(Array.Empty<MonitorBox>(), null));
    }

    [Fact]
    public void Window_belongs_to_the_monitor_that_holds_most_of_it()
    {
        Assert.Equal(Side, ScreenPlan.Holding(Both, 1800, 100, 1000, 600));   // 120 px on main, 880 on the side one
        Assert.Equal(Main, ScreenPlan.Holding(Both, 100, 100, 800, 600));
        Assert.Equal(Main, ScreenPlan.Holding(Both, 9000, 9000, 800, 600));   // off every monitor: primary
    }

    [Fact]
    public void A_remembered_window_stays_on_its_monitor_or_is_centred_on_the_new_one()
    {
        // inside the work area of the side monitor: unchanged
        Assert.Equal((2000.0, 100.0, 800.0, 600.0), ScreenPlan.PlaceOn(2000, 100, 800, 600, 1920, 0, 1280, 1024));
        // remembered on the main monitor, the mode is on the side one: same size in the middle of the side one
        var p = ScreenPlan.PlaceOn(100, 100, 800, 600, 1920, 0, 1280, 1024);
        Assert.Equal((1920 + 240.0, 212.0, 800.0, 600.0), p);
        // bigger than the area: cut to it
        var big = ScreenPlan.PlaceOn(0, 0, 3000, 2000, 1920, 0, 1280, 1024);
        Assert.Equal((1280.0, 1024.0), (big.Width, big.Height));
    }

    [Fact]
    public void Position_key_is_per_monitor_only_in_the_full_screen_mode()
    {
        Assert.Equal("mail/inbox", ScreenPlan.PositionKey("mail/inbox", false, @"\\.\DISPLAY2"));
        Assert.Equal(@"mail/inbox@\\.\DISPLAY2", ScreenPlan.PositionKey("mail/inbox", true, @"\\.\DISPLAY2"));
        Assert.Equal("mail/inbox", ScreenPlan.PositionKey("mail/inbox", true, null));
    }
}
