using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shell;
using Microsoft.VisualStudio.Shell;

namespace GhostCoder.UI
{
    /// <summary>
    /// The panel's own window: small and borderless with rounded corners (Windows 11), floating over Visual Studio
    /// like a desktop widget instead of a docked tool window. The panel keeps it as tall as its content
    /// ("resizeWindow") and moves it from its header ("dragWindow"); see shared/panel/PROTOCOL.md.
    /// </summary>
    public sealed class GhostCoderWindow : Window
    {
        public const double PanelWidth = 330;
        private const double WidestContent = 720; // the main view and the settings column (panel.js WINDOW_WIDTH)
        private const double SmallestHeight = 80;

        private double _shift; // how far the window moved left to keep the settings column on screen

        public GhostCoderPanel Panel { get; }

        private int _border = 0x00333333; // COLORREF (BGR) of the DWM border: 20% white over the OLED background

        public GhostCoderWindow()
        {
            Title = "Ghost Coder";
            Width = PanelWidth;
            Height = 260;
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Background = new SolidColorBrush(Color.FromRgb(0x00, 0x00, 0x00));
            // No frame or caption, but DWM still draws the system shadow (it needs a sliver of glass frame).
            WindowChrome.SetWindowChrome(this, new WindowChrome
            {
                CaptionHeight = 0,
                ResizeBorderThickness = new Thickness(0),
                GlassFrameThickness = new Thickness(0, 0, 0, 1),
                CornerRadius = new CornerRadius(0),
                UseAeroCaptionButtons = false
            });

            Panel = new GhostCoderPanel(windowMode: true);
            Content = Panel;

            SourceInitialized += (s, e) => StyleFrame();
            LocationChanged += (s, e) =>
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                if (IsVisible) GhostCoderPackage.Instance?.SaveWindowPosition(MainLeft, Top);
            };
            IsVisibleChanged += (s, e) =>
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                if (IsVisible) Panel.Refresh();
            };
            Closed += (s, e) => Panel.Shutdown();
        }

        /// <summary>Where the window opens: where the user left it, or the top right of Visual Studio.</summary>
        public void PlaceInitially(Window? owner, Point? saved)
        {
            if (saved is Point p && IsOnSomeScreen(p))
            {
                Left = p.X;
                Top = p.Y;
                return;
            }
            Rect area = OwnerRect(owner) ?? SystemParameters.WorkArea;
            Left = Math.Max(area.Left, area.Right - PanelWidth - 48);
            Top = area.Top + 96;
        }

        /// <summary>
        /// Where the owner really is, in WPF units. Not owner.Left / ActualWidth: for a maximized window those are
        /// its restore bounds, which put the panel off screen.
        /// </summary>
        private static Rect? OwnerRect(Window? owner)
        {
            if (owner == null) return null;
            IntPtr hwnd = new WindowInteropHelper(owner).Handle;
            var target = PresentationSource.FromVisual(owner)?.CompositionTarget;
            if (hwnd == IntPtr.Zero || target == null || !GetWindowRect(hwnd, out RECT r)) return null;
            Matrix fromDevice = target.TransformFromDevice;
            return new Rect(fromDevice.Transform(new Point(r.Left, r.Top)), fromDevice.Transform(new Point(r.Right, r.Bottom)));
        }

        private static bool IsOnSomeScreen(Point p) =>
            p.X >= SystemParameters.VirtualScreenLeft - 40 && p.Y >= SystemParameters.VirtualScreenTop
            && p.X <= SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - 80
            && p.Y <= SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - 40;

        /// <summary>"resizeWindow": the panel's content height in CSS px (= WPF units at the panel's 100% zoom).</summary>
        public void SetContentHeight(double height)
        {
            if (double.IsNaN(height) || double.IsInfinity(height)) return;
            double max = Math.Max(SmallestHeight, SystemParameters.VirtualScreenHeight - 40);
            Height = Math.Round(Math.Min(max, Math.Max(SmallestHeight, height)));
        }

        /// <summary>
        /// "resizeWindow" width: open settings add a column on the right. The left edge (the main view) stays put and
        /// the window grows to the right; only if that would leave the screen does it move left, just enough, and back
        /// when the column closes.
        /// </summary>
        public void SetContentWidth(double width)
        {
            if (double.IsNaN(width) || double.IsInfinity(width)) return;
            double next = Math.Round(Math.Min(WidestContent, Math.Max(PanelWidth, width)));
            if (Math.Abs(next - Width) < 0.5) return;
            double left = Left + _shift; // where the main view belongs
            _shift = 0;
            if (WorkArea() is Rect area)
                _shift = Math.Max(0, Math.Min(left + next - area.Right, left - area.Left));
            // _shift first: LocationChanged saves Left + _shift, the main view's place.
            Left = left - _shift;
            Width = next;
        }

        /// <summary>The window's position for next time: where the main view is, without the move for the settings.</summary>
        public double MainLeft => Left + _shift;

        /// <summary>The work area (no taskbar) of the monitor the window is on, in WPF units.</summary>
        private Rect? WorkArea()
        {
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            var target = PresentationSource.FromVisual(this)?.CompositionTarget;
            if (hwnd == IntPtr.Zero || target == null) return null;
            var info = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
            if (!GetMonitorInfo(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), ref info)) return null;
            Matrix fromDevice = target.TransformFromDevice;
            RECT r = info.rcWork;
            return new Rect(fromDevice.Transform(new Point(r.Left, r.Top)), fromDevice.Transform(new Point(r.Right, r.Bottom)));
        }

        /// <summary>The window's own colours for a panel theme (the page paints the rest); null or unknown: OLED.</summary>
        public void ApplyTheme(string? theme)
        {
            (Color bg, int border) = theme switch
            {
                "cyberpunk" => (Color.FromRgb(0x0C, 0x0B, 0x16), 0x006B5E0E), // cyan rim
                "light" => (Color.FromRgb(0xF7, 0xF7, 0xF8), 0x00D8D4D4),
                "voltage" => (Color.FromRgb(0x05, 0x0A, 0x1C), 0x009A592B), // blue rim
                "paper" => (Color.FromRgb(0xF4, 0xF1, 0xEA), 0x00C3D2D9),
                "aurora" => (Color.FromRgb(0x04, 0x0D, 0x0D), 0x00555E1B), // teal rim
                "sakura" => (Color.FromRgb(0x12, 0x0A, 0x10), 0x00472A5E), // plum rim
                _ => (Color.FromRgb(0x00, 0x00, 0x00), 0x00333333)
            };
            Background = new SolidColorBrush(bg);
            Panel.SetBackground(bg);
            _border = border;
            StyleFrame();
        }

        /// <summary>
        /// "dragWindow": the header was pressed. The message arrives a moment after the click, so the move only
        /// starts while the button is still down (otherwise the system move loop would follow the mouse until
        /// the next click).
        /// </summary>
        public void BeginDrag()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            int button = GetSystemMetrics(SM_SWAPBUTTON) != 0 ? VK_RBUTTON : VK_LBUTTON;
            if ((GetAsyncKeyState(button) & 0x8000) == 0) return;
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return;
            ReleaseCapture();
            double before = Left;
            // Returns when the system move loop ends. A window the user moved is where they want the main view.
            SendMessage(hwnd, WM_NCLBUTTONDOWN, new IntPtr(HTCAPTION), IntPtr.Zero);
            if (Math.Abs(Left - before) > 0.5)
            {
                _shift = 0;
                GhostCoderPackage.Instance?.SaveWindowPosition(Left, Top);
            }
        }

        /// <summary>Rounded corners and a faint border like a widget card; Windows 10 keeps square ones.</summary>
        private void StyleFrame()
        {
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd == IntPtr.Zero) return; // not shown yet: SourceInitialized styles it
            int round = DWMWCP_ROUND;
            int border = _border;
            // Failing HRESULTs only mean an older Windows: nothing to do.
            _ = DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref round, sizeof(int));
            _ = DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref border, sizeof(int));
        }

        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWA_BORDER_COLOR = 34;
        private const int DWMWCP_ROUND = 2;
        private const int WM_NCLBUTTONDOWN = 0x00A1;
        private const int HTCAPTION = 2;
        private const int VK_LBUTTON = 0x01;
        private const int VK_RBUTTON = 0x02;
        private const int SM_SWAPBUTTON = 23;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int index);

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left, Top, Right, Bottom;
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

        private const int MONITOR_DEFAULTTONEAREST = 2;

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public int dwFlags;
        }

        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr hwnd, int flags);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    }
}
