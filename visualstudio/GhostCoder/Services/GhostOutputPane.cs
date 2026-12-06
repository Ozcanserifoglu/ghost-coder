using System;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;

namespace GhostCoder.Services
{
    /// <summary>
    /// Dedicated "Ghost Coder" pane under Visual Studio's View -> Output window (parity with VS Code's
    /// OutputChannel). Shows MCP traffic, plan validation rejections, replay/git diagnostics, and session events.
    /// </summary>
    internal static class GhostOutputPane
    {
        private static readonly Guid PaneGuid = new Guid("7d5c62a4-4f8b-4e11-9d2a-8b9a3c4e21f0");
        private static IVsOutputWindowPane? _pane;

        /// <summary>Safe to call from any thread; appends a timestamped line to the Ghost Coder output pane.</summary>
        public static void WriteLine(string message)
        {
            if (string.IsNullOrEmpty(message)) return;
            string stamped = $"[{DateTime.Now:HH:mm:ss}] {message}{Environment.NewLine}";
            var package = GhostCoderPackage.Instance;
            if (package == null) return;

            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                WriteOnUiThread(stamped);
            }).FileAndForget("GhostCoder/OutputPane");
        }

        private static void WriteOnUiThread(string text)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            try
            {
                var pane = EnsurePane();
                pane?.OutputStringThreadSafe(text);
            }
            catch
            {
                // Output window unavailable during shutdown; never crash the IDE.
            }
        }

        private static IVsOutputWindowPane? EnsurePane()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_pane != null) return _pane;

            if (Package.GetGlobalService(typeof(SVsOutputWindow)) is not IVsOutputWindow outputWindow)
            {
                return null;
            }

            Guid guid = PaneGuid;
            outputWindow.CreatePane(ref guid, "Ghost Coder", 1, 1);
            outputWindow.GetPane(ref guid, out _pane);
            return _pane;
        }
    }
}
