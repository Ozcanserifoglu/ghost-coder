using System;
using System.ComponentModel.Composition;
using Microsoft.VisualStudio.Commanding;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor.Commanding.Commands;
using Microsoft.VisualStudio.Utilities;
using GhostCoder.Core.Models;

namespace GhostCoder.Editor
{
    /// <summary>
    /// Intercepts Tab while a Ghost Coder typing step is active in the focused editor
    /// and accepts the current ghost text chunk (line or word).
    /// Falls through to normal Tab when a selection is active or outside the step's file.
    /// </summary>
    [Export(typeof(ICommandHandler))]
    [ContentType("text")]
    [Name("GhostCoderTabAccept")]
    [Order(Before = "default")]
    internal sealed class GhostTabCommandHandler : ICommandHandler<TabKeyCommandArgs>
    {
        public string DisplayName => "Ghost Coder Tab Accept";

        public CommandState GetCommandState(TabKeyCommandArgs args) => CommandState.Unspecified;

        public bool ExecuteCommand(TabKeyCommandArgs args, CommandExecutionContext executionContext)
        {
            var session = SessionGate.Session;
            var cur = session?.CurrentStepState;
            if (session == null || session.State != SessionState.InProgress || cur == null || cur.Kind != StepKind.Type)
            {
                return false;
            }

            if (!args.TextView.Selection.IsEmpty)
            {
                return false;
            }

            if (!SessionGate.IsCurrentStepFile(SessionGate.GetFilePath(args.TextView)))
            {
                return false;
            }

            var buffer = args.SubjectBuffer;
            var snapshot = buffer.CurrentSnapshot;
            string fullText = snapshot.GetText();

            if (!session.TryComputeAcceptGhost(fullText, out int replaceStart, out int replaceLength, out string insertText, out int caretAfter))
            {
                return false;
            }

            int clampedStart = Math.Min(Math.Max(0, replaceStart), snapshot.Length);
            int clampedLen = Math.Min(Math.Max(0, replaceLength), snapshot.Length - clampedStart);

            // Applying directly to ITextBuffer records a normal undo unit and triggers DocumentChangeForwarder.
            using (var edit = buffer.CreateEdit())
            {
                if (edit.Replace(new Span(clampedStart, clampedLen), insertText)) // false: a read-only region
                {
                    session.NoteAccepted(insertText);
                    edit.Apply();
                }
            }

            var newSnapshot = buffer.CurrentSnapshot;
            int targetCaret = Math.Min(Math.Max(0, caretAfter), newSnapshot.Length);
            var targetPoint = new SnapshotPoint(newSnapshot, targetCaret);
            args.TextView.Caret.MoveTo(targetPoint);
            args.TextView.ViewScroller.EnsureSpanVisible(new SnapshotSpan(targetPoint, 0));
            return true;
        }
    }
}
