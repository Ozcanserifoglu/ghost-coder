using System;
using System.Collections.Generic;
using System.ComponentModel.Composition;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.VisualStudio.Language.Intellisense;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using Microsoft.VisualStudio.Text.Tagging;
using Microsoft.VisualStudio.Threading;
using Microsoft.VisualStudio.Utilities;
using GhostCoder.Core.Models;
using GhostCoder.Core.Session;
using GhostCoder.Services;
using Task = System.Threading.Tasks.Task;

namespace GhostCoder.Editor
{
    /// <summary>
    /// The guide in the editor, as in VS Code: a lens above the step's first line (title, Why?, Back, Skip, Hint), a small
    /// ghost in the margin next to it, and the step's explanation when the mouse is over its code. One setting turns all
    /// three off (GhostCoderPackage.EditorGuide).
    /// </summary>
    internal static class StepGuide
    {
        /// <summary>The empty space made above the step's first line for the lens.</summary>
        public const double LensHeight = 22;

        /// <summary>The step being typed or deleted in this file, or null when the guide has nothing to show there.</summary>
        public static (GhostSession Session, PlanStep Step, ActiveStepState State)? For(string filePath)
        {
            var session = SessionGate.Session;
            var cur = session?.CurrentStepState;
            var step = session?.CurrentStep;
            return session != null && step != null && cur != null && session.State == SessionState.InProgress
                && (cur.Kind == StepKind.Type || cur.Kind == StepKind.DeleteCode)
                && GhostCoderPackage.Instance?.EditorGuide == true && SessionGate.IsCurrentStepFile(filePath)
                ? (session, step, cur)
                : ((GhostSession, PlanStep, ActiveStepState)?)null;
        }

        public static string Heading(GhostSession session, PlanStep step) => $"Step {session.CurrentStepIndex + 1}/{session.Plan.Steps.Count}: {step.Title}";
    }

    /// <summary>Makes room for the lens: some space above the first line of the step.</summary>
    internal sealed class LensLineTransform : ILineTransformSource
    {
        private readonly IWpfTextView _view;

        public LensLineTransform(IWpfTextView view) => _view = view;

        public LineTransform GetLineTransform(ITextViewLine line, double yPosition, ViewRelativePosition placement)
        {
            var own = line.DefaultLineTransform;
            var guide = StepGuide.For(SessionGate.GetFilePath(_view));
            if (guide == null || !line.IsFirstTextViewLineForSnapshotLine) return own;
            int start = guide.Value.State.Start;
            var snapshotLine = line.Start.GetContainingLine();
            return start >= snapshotLine.Start.Position && start <= snapshotLine.End.Position
                ? new LineTransform(own.TopSpace + StepGuide.LensHeight, own.BottomSpace, own.VerticalScale, own.Right)
                : own;
        }
    }

    [Export(typeof(ILineTransformSourceProvider))]
    [ContentType("text")]
    [TextViewRole(PredefinedTextViewRoles.Document)]
    internal sealed class LensLineTransformProvider : ILineTransformSourceProvider
    {
        public ILineTransformSource Create(IWpfTextView textView) => textView.Properties.GetOrCreateSingletonProperty(() => new LensLineTransform(textView));
    }

    /// <summary>
    /// The lens itself. It is built again only when its text changes and otherwise just moved: an element that is
    /// replaced while the user clicks on it would lose the click.
    /// </summary>
    internal sealed class StepLens
    {
        private static readonly Brush Text = Frozen(Color.FromRgb(236, 238, 244));
        private static readonly Brush Muted = Frozen(Color.FromRgb(156, 163, 175));
        private static readonly Brush Accent = Frozen(Color.FromRgb(96, 165, 250));
        private static readonly Brush Red = Frozen(Color.FromRgb(248, 113, 113));
        private static readonly Brush Back = Frozen(Color.FromArgb(235, 30, 32, 38));
        private static readonly Brush Edge = Frozen(Color.FromArgb(115, 96, 165, 250));
        private static readonly Brush ErrorEdge = Frozen(Color.FromArgb(150, 248, 113, 113));

        private static Brush Frozen(Color c)
        {
            var b = new SolidColorBrush(c);
            b.Freeze();
            return b;
        }

        private readonly IWpfTextView _view;
        private readonly IAdornmentLayer _layer;
        private Border? _lens;
        private Popup? _why;
        private string _shown = string.Empty;
        private ActiveStepState? _spaceFor; // the step the space above the line was made for
        private bool _layoutPending;

        public StepLens(IWpfTextView view, IAdornmentLayer layer)
        {
            _view = view;
            _layer = layer;
        }

        public void Update()
        {
            var guide = StepGuide.For(SessionGate.GetFilePath(_view));
            if (guide?.State != _spaceFor) MakeSpace(guide?.State);
            if (guide == null)
            {
                Remove();
                return;
            }
            var (session, step, cur) = guide.Value;
            var snapshot = _view.TextSnapshot;
            if (cur.Start < 0 || cur.Start > snapshot.Length || _view.TextViewLines == null) return;
            var start = new SnapshotPoint(snapshot, cur.Start);
            if (!_view.TextViewLines.ContainsBufferPosition(start))
            {
                Remove();
                return;
            }

            bool error = cur.Kind == StepKind.DeleteCode || cur.WrongPlaceWarning || cur.MatchResult?.Error == true;
            string shown = $"{session.CurrentStepIndex}|{session.Plan.Steps.Count}|{step.Title}|{session.GhostMode}|{error}|{cur.Kind}";
            if (_lens == null || shown != _shown)
            {
                Remove();
                _shown = shown;
                _lens = Build(session, step, cur, error);
                _layer.AddAdornment(AdornmentPositioningBehavior.OwnerControlled, null, "GhostCoderLens", _lens, null);
            }
            Place(_lens, start);
        }

        private void Remove()
        {
            if (_why != null) _why.IsOpen = false;
            _why = null;
            if (_lens != null) _layer.RemoveAdornment(_lens);
            _lens = null;
        }

        private void Place(Border lens, SnapshotPoint start)
        {
            lens.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            var line = _view.TextViewLines.GetTextViewLineContainingBufferPosition(start);
            // Above the line once the space is there; before that at the right edge, clear of the text.
            var first = line.IsFirstTextViewLineForSnapshotLine ? line : _view.TextViewLines.GetTextViewLineContainingBufferPosition(line.Start.GetContainingLine().Start);
            if (first != null && first.TextTop - first.Top >= StepGuide.LensHeight - 1)
            {
                double left = first == line ? _view.TextViewLines.GetCharacterBounds(start).Left : first.TextLeft;
                Canvas.SetLeft(lens, Math.Max(_view.ViewportLeft + 8, Math.Min(left, _view.ViewportRight - lens.DesiredSize.Width - 8)));
                Canvas.SetTop(lens, first.TextTop - lens.DesiredSize.Height - 2);
                lens.Visibility = Visibility.Visible;
                return;
            }
            double right = Math.Max(line.TextRight + 28, _view.ViewportRight - lens.DesiredSize.Width - 18);
            Canvas.SetLeft(lens, right);
            Canvas.SetTop(lens, line.TextTop - 2);
            lens.Visibility = right + lens.DesiredSize.Width <= _view.ViewportRight - 4 ? Visibility.Visible : Visibility.Hidden;
        }

        /// <summary>
        /// The space above a line (LensLineTransform) is only asked for during a layout, so a new step needs one. Not
        /// from here: this may be running inside a layout or an edit.
        /// </summary>
        private void MakeSpace(ActiveStepState? state)
        {
            _spaceFor = state;
            if (_layoutPending) return;
            _layoutPending = true;
            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                await GhostCoderPackage.Jtf.SwitchToMainThreadAsync(alwaysYield: true);
                _layoutPending = false;
                if (_view.IsClosed || _view.InLayout || _view.TextViewLines == null) return;
                var top = _view.TextViewLines.FirstVisibleLine;
                _view.DisplayTextLineContainingBufferPosition(top.Start, top.Top - _view.ViewportTop, ViewRelativePosition.Top);
                Update();
            }).FileAndForget("GhostCoder/LensLayout");
        }

        private Border Build(GhostSession session, PlanStep step, ActiveStepState cur, bool error)
        {
            string title = StepGuide.Heading(session, step);
            if (title.Length > 70) title = title.Substring(0, 69) + "…";
            var row = new StackPanel { Orientation = Orientation.Horizontal };
            row.Children.Add(new TextBlock { Text = "👻 " + title, Foreground = error ? Red : Text, FontSize = 11, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
            var why = Link("Why?", "What this step does", () => ShowWhy(session, step));
            row.Children.Add(why);
            if (session.CurrentStepIndex > 0) row.Children.Add(Link("Back", "Go back to the previous step", () => Run(session.PreviousStepAsync)));
            row.Children.Add(Link("Skip", "Skip this step / do it for me", () => Run(session.SkipCurrentStepAsync)));
            if (cur.Kind == StepKind.Type) row.Children.Add(Link($"Hint: {session.GhostMode.ToString().ToLowerInvariant()}", "Cycle the hint mode", session.CycleGhostMode));
            return new Border
            {
                Background = Back,
                BorderBrush = error ? ErrorEdge : Edge,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 1, 2, 1),
                Child = row
            };
        }

        private static void Run(Func<Task> action) => GhostCoderPackage.Jtf.RunAsync(action).FileAndForget("GhostCoder/Lens");

        /// <summary>Not a Button: that would take the keyboard from the text being typed.</summary>
        private static Border Link(string text, string tip, Action action)
        {
            var label = new TextBlock { Text = text, Foreground = Accent, FontSize = 11, VerticalAlignment = VerticalAlignment.Center };
            var link = new Border { Child = label, Background = Brushes.Transparent, Padding = new Thickness(6, 0, 6, 0), Cursor = Cursors.Hand, ToolTip = tip };
            link.MouseEnter += (s, e) => label.TextDecorations = TextDecorations.Underline;
            link.MouseLeave += (s, e) => label.TextDecorations = null;
            link.MouseLeftButtonDown += (s, e) => e.Handled = true; // the editor would move the caret here
            link.MouseLeftButtonUp += (s, e) =>
            {
                e.Handled = true;
                action();
            };
            return link;
        }

        /// <summary>The step's explanation (also in recall mode: the user asked).</summary>
        private void ShowWhy(GhostSession session, PlanStep step)
        {
            if (_why != null) _why.IsOpen = false;
            var text = new StackPanel { MaxWidth = 460 };
            text.Children.Add(new TextBlock { Text = StepGuide.Heading(session, step), Foreground = Text, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap });
            text.Children.Add(new TextBlock
            {
                Text = string.IsNullOrEmpty(step.Explanation) ? "The plan has no explanation for this step." : step.Explanation,
                Foreground = string.IsNullOrEmpty(step.Explanation) ? Muted : Text,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 4, 0, 0)
            });
            _why = new Popup
            {
                PlacementTarget = _lens,
                Placement = PlacementMode.Top,
                StaysOpen = false,
                AllowsTransparency = true,
                Child = new Border { Background = Back, BorderBrush = Edge, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4), Padding = new Thickness(10, 8, 10, 8), Child = text }
            };
            _why.IsOpen = true;
        }
    }

    /// <summary>Marks the step's first line for the margin.</summary>
    internal sealed class StepGlyphTag : IGlyphTag
    {
    }

    internal sealed class StepGlyphTagger : ITagger<StepGlyphTag>
    {
        private readonly ITextBuffer _buffer;
        private int? _line; // the line that has the ghost now
        private readonly ITextView _view;

        public event EventHandler<SnapshotSpanEventArgs>? TagsChanged;

        public StepGlyphTagger(ITextView view, ITextBuffer buffer)
        {
            _view = view;
            _buffer = buffer;
            VsEditorHost.DecorationsInvalidated += Refresh;
            view.Closed += (s, e) => VsEditorHost.DecorationsInvalidated -= Refresh;
        }

        private int? Line(ITextSnapshot snapshot)
        {
            int? start = StepGuide.For(SessionGate.GetFilePath(_view))?.State.Start;
            return start >= 0 && start <= snapshot.Length ? snapshot.GetLineNumberFromPosition(start.Value) : (int?)null;
        }

        private void Refresh()
        {
            var snapshot = _buffer.CurrentSnapshot;
            int? line = Line(snapshot);
            if (line == _line) return;
            _line = line;
            TagsChanged?.Invoke(this, new SnapshotSpanEventArgs(new SnapshotSpan(snapshot, 0, snapshot.Length)));
        }

        public IEnumerable<ITagSpan<StepGlyphTag>> GetTags(NormalizedSnapshotSpanCollection spans)
        {
            if (spans.Count == 0) yield break;
            var snapshot = spans[0].Snapshot;
            int? line = Line(snapshot);
            if (line == null) yield break;
            var extent = snapshot.GetLineFromLineNumber(line.Value).Extent;
            foreach (var span in spans)
            {
                if (!span.IntersectsWith(extent)) continue;
                yield return new TagSpan<StepGlyphTag>(extent, new StepGlyphTag());
                yield break;
            }
        }
    }

    [Export(typeof(IViewTaggerProvider))]
    [ContentType("text")]
    [TextViewRole(PredefinedTextViewRoles.Document)]
    [TagType(typeof(StepGlyphTag))]
    internal sealed class StepGlyphTaggerProvider : IViewTaggerProvider
    {
        public ITagger<T>? CreateTagger<T>(ITextView textView, ITextBuffer buffer) where T : ITag =>
            buffer == textView.TextDataModel.DocumentBuffer
                ? textView.Properties.GetOrCreateSingletonProperty(() => new StepGlyphTagger(textView, buffer)) as ITagger<T>
                : null;
    }

    internal sealed class StepGlyphFactory : IGlyphFactory
    {
        private static readonly Geometry Ghost = Geometry.Parse("F0 M2,14 V7 A5,5 0 0 1 12,7 V14 L10.3,12.4 L8.7,14 L7,12.4 L5.3,14 L3.7,12.4 Z M4.2,7 a1.1,1.3 0 1 0 2.2,0 a1.1,1.3 0 1 0 -2.2,0 M7.8,7 a1.1,1.3 0 1 0 2.2,0 a1.1,1.3 0 1 0 -2.2,0");
        private static readonly Brush Fill = new SolidColorBrush(Color.FromRgb(96, 165, 250));

        static StepGlyphFactory()
        {
            Ghost.Freeze();
            Fill.Freeze();
        }

        public UIElement? GenerateGlyph(IWpfTextViewLine line, IGlyphTag tag) =>
            tag is StepGlyphTag ? new System.Windows.Shapes.Path { Data = Ghost, Fill = Fill, Width = 14, Height = 15, ToolTip = "Ghost Coder: the step you are typing" } : null;
    }

    [Export(typeof(IGlyphFactoryProvider))]
    [Name("GhostCoderStepGlyph")]
    [Order(After = "VsTextMarker")]
    [ContentType("text")]
    [TagType(typeof(StepGlyphTag))]
    internal sealed class StepGlyphFactoryProvider : IGlyphFactoryProvider
    {
        public IGlyphFactory GetGlyphFactory(IWpfTextView view, IWpfTextViewMargin margin) => new StepGlyphFactory();
    }

    /// <summary>The step's story over its code; without the explanation in recall mode (the user is trying to remember).</summary>
    internal sealed class StepQuickInfoSource : IAsyncQuickInfoSource
    {
        private readonly ITextBuffer _buffer;

        public StepQuickInfoSource(ITextBuffer buffer) => _buffer = buffer;

        public Task<QuickInfoItem?> GetQuickInfoItemAsync(IAsyncQuickInfoSession session, CancellationToken cancellationToken) =>
            Task.FromResult(Item(session));

        private QuickInfoItem? Item(IAsyncQuickInfoSession session)
        {
            var snapshot = _buffer.CurrentSnapshot;
            var point = session.GetTriggerPoint(snapshot);
            var guide = StepGuide.For(SessionGate.GetFilePath(session.TextView));
            if (point == null || guide == null) return null;
            var (ghost, step, cur) = guide.Value;
            int start = Math.Max(0, Math.Min(cur.Start, snapshot.Length));
            int end = Math.Max(start, Math.Min(cur.End, snapshot.Length));
            if (point.Value.Position < start || point.Value.Position > end) return null;
            string text = "👻 " + StepGuide.Heading(ghost, step) + (ghost.Recall > 0 || string.IsNullOrEmpty(step.Explanation) ? string.Empty : "\n\n" + step.Explanation);
            return new QuickInfoItem(snapshot.CreateTrackingSpan(start, end - start, SpanTrackingMode.EdgeInclusive), text);
        }

        public void Dispose()
        {
        }
    }

    [Export(typeof(IAsyncQuickInfoSourceProvider))]
    [Name("GhostCoderStepQuickInfo")]
    [ContentType("text")]
    [Order(Before = "Default Quick Info Presenter")]
    internal sealed class StepQuickInfoSourceProvider : IAsyncQuickInfoSourceProvider
    {
        public IAsyncQuickInfoSource? TryCreateQuickInfoSource(ITextBuffer textBuffer) =>
            textBuffer.Properties.GetOrCreateSingletonProperty(() => new StepQuickInfoSource(textBuffer));
    }
}
