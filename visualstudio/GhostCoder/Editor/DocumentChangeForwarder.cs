using System.Linq;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Threading;

namespace GhostCoder.Editor
{
    /// <summary>
    /// Forwards document edits to the session exactly once per buffer, no matter how many
    /// views (split windows, duplicate tabs) show it. Reference-counted by the views.
    /// </summary>
    internal sealed class DocumentChangeForwarder
    {
        private readonly ITextBuffer _buffer;
        private int _refCount;

        private DocumentChangeForwarder(ITextBuffer buffer)
        {
            _buffer = buffer;
        }

        public static DocumentChangeForwarder Acquire(ITextBuffer documentBuffer)
        {
            var forwarder = documentBuffer.Properties.GetOrCreateSingletonProperty(() => new DocumentChangeForwarder(documentBuffer));
            if (forwarder._refCount++ == 0)
            {
                documentBuffer.Changed += forwarder.OnChanged;
            }
            return forwarder;
        }

        public void Release()
        {
            if (--_refCount == 0)
            {
                _buffer.Changed -= OnChanged;
                _buffer.Properties.RemoveProperty(typeof(DocumentChangeForwarder));
            }
        }

        private void OnChanged(object sender, TextContentChangedEventArgs e)
        {
            var session = SessionGate.Session;
            // The session's own edits arrive here synchronously; it ignores them itself, this is just a fast path.
            if (session == null || !SessionGate.IsSessionActive || session.IsApplyingEdit) return;

            if (!_buffer.Properties.TryGetProperty(typeof(ITextDocument), out ITextDocument doc)) return;
            string filePath = doc.FilePath;

            // Changes are in old-snapshot coordinates; applying them back to front keeps each offset valid.
            var changes = e.Changes.OrderByDescending(c => c.OldPosition).ToList();

            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                foreach (var change in changes)
                {
                    await session.OnDocumentChangedAsync(filePath, change.OldPosition, change.OldLength, change.NewText);
                }
            }).FileAndForget("GhostCoder/DocumentChanged");
        }
    }
}
