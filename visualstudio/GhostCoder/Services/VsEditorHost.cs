using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Editor;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.TextManager.Interop;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Session;

namespace GhostCoder.Services
{
    /// <summary>
    /// Editor access for <see cref="GhostSession"/>. All offsets are ITextBuffer offsets (CRLF = 2 chars),
    /// the same coordinate system as the buffer change events the adornment forwards to the session.
    /// DTE EditPoint is deliberately not used: it counts a line break as one character.
    /// </summary>
    public class VsEditorHost : IGhostEditorHost
    {
        private readonly AsyncPackage _package;
        private readonly IVsEditorAdaptersFactoryService _adapters;

        /// <summary>Raised when ghost decorations must be redrawn in every open view.</summary>
        public static event Action? DecorationsInvalidated;

        public VsEditorHost(AsyncPackage package, IVsEditorAdaptersFactoryService adapters)
        {
            _package = package ?? throw new ArgumentNullException(nameof(package));
            _adapters = adapters ?? throw new ArgumentNullException(nameof(adapters));
        }

        public Task<bool> FileExistsAsync(string filePath)
        {
            return Task.FromResult(File.Exists(filePath));
        }

        public async Task<string?> GetDocumentTextAsync(string filePath)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            ITextBuffer? buffer = FindBuffer(filePath);
            if (buffer != null)
            {
                return buffer.CurrentSnapshot.GetText();
            }

            return File.Exists(filePath) ? File.ReadAllText(filePath) : null;
        }

        public async Task OpenFileAsync(string filePath, int? viewColumn = null)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            if (!File.Exists(filePath)) return;
            try
            {
                VsShellUtilities.OpenDocument(_package, filePath, Guid.Empty, out _, out _, out IVsWindowFrame frame);
                frame?.Show();
            }
            catch (Exception ex)
            {
                await ShowMessageAsync($"Error opening file: {ex.Message}", "error");
            }
        }

        public async Task SetSelectionAsync(string filePath, int offset, int length)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            IWpfTextView? view = FindView(filePath);
            if (view == null) return;

            SnapshotSpan span = ClampSpan(view.TextSnapshot, offset, length);
            view.Selection.Select(span, false);
            view.Caret.MoveTo(span.End);
        }

        public async Task RevealRangeAsync(string filePath, int offset, int length)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            IWpfTextView? view = FindView(filePath);
            if (view == null) return;

            view.ViewScroller.EnsureSpanVisible(ClampSpan(view.TextSnapshot, offset, length));
        }

        public async Task InsertTextAsync(string filePath, int offset, string text)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            ITextBuffer? buffer = FindBuffer(filePath);
            if (buffer != null)
            {
                await ApplyEditAsync(buffer, offset, 0, text);
                return;
            }

            try
            {
                if (File.Exists(filePath))
                {
                    string content = File.ReadAllText(filePath);
                    int safeOffset = Math.Max(0, Math.Min(offset, content.Length));
                    File.WriteAllText(filePath, content.Substring(0, safeOffset) + text + content.Substring(safeOffset));
                }
            }
            catch (Exception ex)
            {
                await ShowMessageAsync($"Error inserting text: {ex.Message}", "error");
            }
        }

        public async Task DeleteTextAsync(string filePath, int offset, int length)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            ITextBuffer? buffer = FindBuffer(filePath);
            if (buffer != null)
            {
                await ApplyEditAsync(buffer, offset, length, string.Empty);
            }
        }

        public async Task ReplaceTextAsync(string filePath, int offset, int length, string text)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            ITextBuffer? buffer = FindBuffer(filePath);
            if (buffer != null)
            {
                await ApplyEditAsync(buffer, offset, length, text);
            }
        }

        public async Task ShowMessageAsync(string message, string level = "info")
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            // Info messages go to the status bar: a modal box on every step would interrupt typing.
            if (level != "error" && level != "warning")
            {
                await SetStatusBarMessageAsync(message);
                return;
            }

            VsShellUtilities.ShowMessageBox(
                _package,
                message,
                "Ghost Coder",
                level == "error" ? OLEMSGICON.OLEMSGICON_CRITICAL : OLEMSGICON.OLEMSGICON_WARNING,
                OLEMSGBUTTON.OLEMSGBUTTON_OK,
                OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_FIRST);
        }

        public async Task SetStatusBarMessageAsync(string message, int timeoutMs = 3000)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            if (await _package.GetServiceAsync(typeof(SVsStatusbar)) is IVsStatusbar statusbar)
            {
                statusbar.SetText(message);
            }
        }

        public void RefreshDecorations()
        {
            DecorationsInvalidated?.Invoke();
        }

        public async Task SaveDocumentAsync(string filePath)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (GhostCoderPackage.Instance != null && !GhostCoderPackage.Instance.SaveAfterEveryLine) return;
            // Through Visual Studio's own document: ITextDocument.Save() writes behind its back, and it then asks whether to
            // reload the file "changed outside" (and lose what was typed since).
            if (!(new RunningDocumentTable(_package).FindDocument(filePath) is IVsPersistDocData data)) return;
            if (ErrorHandler.Failed(data.IsDocDataDirty(out int dirty)) || dirty == 0) return;
            // Silent: no dialogs. Typing doesn't stop when it fails: the file stays unsaved, as its tab shows.
            data.SaveDocData(VSSAVEFLAGS.VSSAVE_SilentSave, out _, out _);
        }

        private async Task ApplyEditAsync(ITextBuffer buffer, int offset, int length, string text)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();

            ITextSnapshot snapshot = buffer.CurrentSnapshot;
            int start = Math.Max(0, Math.Min(offset, snapshot.Length));
            int len = Math.Max(0, Math.Min(length, snapshot.Length - start));

            bool failed;
            using (ITextEdit edit = buffer.CreateEdit())
            {
                // Replace returns false for read-only regions.
                failed = !edit.Replace(start, len, text) || edit.HasFailedChanges;
                if (!failed)
                {
                    edit.Apply();
                }
            }

            if (failed)
            {
                await ShowMessageAsync("Ghost Coder: the document could not be edited (is it read-only?).", "error");
            }
        }

        /// <summary>Makes a file of ours (the practice file) exist and be empty, also when it is still open from last time.</summary>
        public async Task EmptyFileAsync(string filePath)
        {
            await _package.JoinableTaskFactory.SwitchToMainThreadAsync();
            Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
            ITextBuffer? buffer = FindBuffer(filePath);
            if (buffer != null) await ApplyEditAsync(buffer, 0, buffer.CurrentSnapshot.Length, string.Empty);
            else File.WriteAllText(filePath, string.Empty);
        }

        /// <summary>
        /// The text of the files open in the editor other than <paramref name="exceptPath"/>, for a plan request. A file
        /// bigger than the whole budget is skipped without reading it (LlmClient.PickOtherFiles picks the rest).
        /// </summary>
        public List<(string Path, string Text)> OtherOpenDocuments(string exceptPath)
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            var result = new List<(string Path, string Text)>();
            foreach (var info in new RunningDocumentTable(_package))
            {
                string path = info.Moniker;
                try
                {
                    if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path)
                        || string.Equals(Path.GetFullPath(path), Path.GetFullPath(exceptPath), StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                }
                catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException)
                {
                    continue; // not a file path
                }
                if (!(info.DocData is IVsTextBuffer vsBuffer)) continue;
                var snapshot = _adapters.GetDocumentBuffer(vsBuffer)?.CurrentSnapshot;
                if (snapshot == null || snapshot.Length > LlmClient.OtherFilesBudget) continue;
                result.Add((path, snapshot.GetText()));
            }
            return result;
        }

        private ITextBuffer? FindBuffer(string filePath)
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            var rdt = new RunningDocumentTable(_package);
            if (rdt.FindDocument(filePath) is IVsTextBuffer vsBuffer)
            {
                return _adapters.GetDocumentBuffer(vsBuffer);
            }
            return null;
        }

        private IWpfTextView? FindView(string filePath)
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            if (!VsShellUtilities.IsDocumentOpen(_package, filePath, Guid.Empty, out _, out _, out IVsWindowFrame? frame) || frame == null)
            {
                return null;
            }

            IVsTextView? vsView = VsShellUtilities.GetTextView(frame);
            return vsView != null ? _adapters.GetWpfTextView(vsView) : null;
        }

        private static SnapshotSpan ClampSpan(ITextSnapshot snapshot, int offset, int length)
        {
            int start = Math.Max(0, Math.Min(offset, snapshot.Length));
            int end = Math.Max(start, Math.Min(start + Math.Max(0, length), snapshot.Length));
            return new SnapshotSpan(snapshot, start, end - start);
        }
    }
}
