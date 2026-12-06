using System;
using System.Windows.Media;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;

namespace GhostCoder.UI
{
    /// <summary>
    /// Reads Visual Studio 2026's active theme palette from <see cref="VSColorTheme"/> and projects it
    /// into both WPF window chrome colors (background + Windows 11 DWM border) and CSS variables for
    /// the shared panel's IDE-native ("auto") theme.
    /// </summary>
    internal sealed class VsThemePalette
    {
        public bool IsLight { get; }
        public Color Background { get; }
        public int BorderColorRef { get; } // Win32 COLORREF (0x00BBGGRR)
        public JObject PanelTheme { get; }

        private VsThemePalette(bool isLight, Color background, int borderColorRef, JObject panelTheme)
        {
            IsLight = isLight;
            Background = background;
            BorderColorRef = borderColorRef;
            PanelTheme = panelTheme;
        }

        public static VsThemePalette Current()
        {
            var bg = ReadColor(EnvironmentColors.ToolWindowBackgroundColorKey, Color.FromRgb(0x1F, 0x1F, 0x1F));
            var text = ReadColor(EnvironmentColors.ToolWindowTextColorKey, Color.FromRgb(0xD6, 0xD6, 0xD6));
            var border = ReadColor(EnvironmentColors.ToolWindowBorderColorKey, Color.FromRgb(0x38, 0x38, 0x38));
            var input = ReadColor(EnvironmentColors.ComboBoxBackgroundColorKey, Blend(bg, text, 0.05));
            // Use a crisp, high-contrast Fluent cobalt blue unless VS provides an equally vivid accent.
            var accent = ReadColor(EnvironmentColors.ControlLinkTextColorKey, Color.FromRgb(0x3B, 0x82, 0xF6));

            double lum = 0.299 * bg.R + 0.587 * bg.G + 0.114 * bg.B;
            bool isLight = lum > 140;

            int satSpread = Math.Max(accent.R, Math.Max(accent.G, accent.B)) - Math.Min(accent.R, Math.Min(accent.G, accent.B));
            if (satSpread < 65)
            {
                accent = isLight ? Color.FromRgb(0x25, 0x63, 0xEB) : Color.FromRgb(0x3B, 0x82, 0xF6);
            }

            // Keep surface hierarchy crisp and legible across all VS 2026 Fluent themes (Dark, Light, Cool Slate, Midnight...).
            var card = Blend(bg, text, isLight ? 0.035 : 0.045);
            var cardOn = Blend(bg, accent, isLight ? 0.14 : 0.20);
            var muted = Blend(text, bg, 0.34);
            var dim = Blend(text, bg, 0.54);
            var bright = isLight ? Blend(text, Colors.Black, 0.25) : Blend(text, Colors.White, 0.25);
            var accentHover = isLight ? Blend(accent, Colors.Black, 0.12) : Blend(accent, Colors.White, 0.14);
            double accentLum = 0.299 * accent.R + 0.587 * accent.G + 0.114 * accent.B;
            var onAccent = accentLum > 160 ? Color.FromRgb(0x11, 0x11, 0x14) : Colors.White;

            // Ensure DWM border is subtle yet distinct against the editor canvas.
            var frameBorder = SameColor(border, bg) ? Blend(bg, text, 0.18) : border;
            int colorRef = (frameBorder.B << 16) | (frameBorder.G << 8) | frameBorder.R;

            var json = new JObject
            {
                ["light"] = isLight,
                ["bg"] = ToHex(bg),
                ["card"] = ToHex(card),
                ["cardOn"] = ToHex(cardOn),
                ["input"] = SameColor(input, bg) ? ToHex(Blend(bg, isLight ? Colors.White : Colors.Black, 0.22)) : ToHex(input),
                ["line"] = isLight ? "rgba(0, 0, 0, 0.09)" : "rgba(255, 255, 255, 0.08)",
                ["edge"] = isLight ? "rgba(0, 0, 0, 0.16)" : "rgba(255, 255, 255, 0.15)",
                ["track"] = isLight ? "rgba(0, 0, 0, 0.10)" : "rgba(255, 255, 255, 0.11)",
                ["text"] = ToHex(text),
                ["muted"] = ToHex(muted),
                ["dim"] = ToHex(dim),
                ["bright"] = ToHex(bright),
                ["accent"] = ToHex(accent),
                ["accentHover"] = ToHex(accentHover),
                ["onAccent"] = ToHex(onAccent),
                ["focus"] = ToHex(accent)
            };

            return new VsThemePalette(isLight, bg, colorRef, json);
        }

        private static Color ReadColor(ThemeResourceKey key, Color fallback)
        {
            try
            {
                System.Drawing.Color c = VSColorTheme.GetThemedColor(key);
                if (c.A == 0 && c.R == 0 && c.G == 0 && c.B == 0) return fallback;
                return Color.FromRgb(c.R, c.G, c.B);
            }
            catch
            {
                return fallback;
            }
        }

        private static Color Blend(Color from, Color to, double amount)
        {
            byte Mix(byte a, byte b) => (byte)Math.Max(0, Math.Min(255, Math.Round(a + (b - a) * amount)));
            return Color.FromRgb(Mix(from.R, to.R), Mix(from.G, to.G), Mix(from.B, to.B));
        }

        private static bool SameColor(Color a, Color b) => a.R == b.R && a.G == b.G && a.B == b.B;

        private static string ToHex(Color c) => $"#{c.R:x2}{c.G:x2}{c.B:x2}";
    }
}
