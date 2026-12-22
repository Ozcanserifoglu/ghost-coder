using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Text.Formatting;
using GhostCoder.Core.Matcher;
using GhostCoder.Core.Models;
using GhostCoder.Core.Session;
using GhostCoder.Services;

namespace GhostCoder.Editor
{
    public class GhostAdornment
    {
        private static readonly Brush ErrorBgBrush = Freeze(new SolidColorBrush(Color.FromArgb(48, 248, 81, 73)));
        private static readonly Brush ErrorBorderBrush = Freeze(new SolidColorBrush(Color.FromArgb(185, 248, 81, 73)));
        private static readonly Brush ErrorHintBrush = Freeze(new SolidColorBrush(Color.FromRgb(248, 113, 113)));
        private static readonly Brush NavHintBrush = Freeze(new SolidColorBrush(Color.FromRgb(96, 165, 250)));
        private static readonly Brush DeleteBgBrush = Freeze(new SolidColorBrush(Color.FromArgb(36, 248, 81, 73)));
        private static readonly Brush DeleteBorderBrush = Freeze(new SolidColorBrush(Color.FromArgb(150, 248, 81, 73)));
        private static readonly Brush DeleteStrikeBrush = Freeze(new SolidColorBrush(Color.FromArgb(190, 248, 81, 73)));
        private static readonly Brush FallbackGhostBrush = Freeze(new SolidColorBrush(Color.FromArgb(150, 140, 140, 140)));
        private static readonly Brush StepBarTypeBrush = Freeze(new SolidColorBrush(Color.FromArgb(215, 59, 130, 246)));
        private static readonly Brush StepBarErrorBrush = Freeze(new SolidColorBrush(Color.FromArgb(225, 248, 113, 113)));
        private static readonly Brush StepBadgeBgBrush = Freeze(new SolidColorBrush(Color.FromArgb(220, 30, 32, 38)));
        private static readonly Brush StepBadgeBorderBrush = Freeze(new SolidColorBrush(Color.FromArgb(115, 96, 165, 250)));
        private static readonly Brush StepBadgeErrorBorderBrush = Freeze(new SolidColorBrush(Color.FromArgb(150, 248, 113, 113)));
        private static readonly Brush StepBadgeTextBrush = Freeze(new SolidColorBrush(Color.FromRgb(236, 238, 244)));
        private static readonly Brush StepBadgeMutedBrush = Freeze(new SolidColorBrush(Color.FromRgb(156, 163, 175)));

        private static Brush Freeze(SolidColorBrush b) { b.Freeze(); return b; }

        private readonly IWpfTextView _view;
        private readonly IAdornmentLayer _layer;
        private readonly DocumentChangeForwarder _forwarder;

        public GhostAdornment(IWpfTextView view, IAdornmentLayer layer)
        {
            _view = view ?? throw new ArgumentNullException(nameof(view));
            _layer = layer ?? throw new ArgumentNullException(nameof(layer));

            // Edits are forwarded once per document (not per view), see DocumentChangeForwarder.
            _forwarder = DocumentChangeForwarder.Acquire(_view.TextDataModel.DocumentBuffer);

            _view.LayoutChanged += OnLayoutChanged;
            _view.Caret.PositionChanged += OnCaretPositionChanged;
            _view.Closed += OnClosed;
            VsEditorHost.DecorationsInvalidated += OnDecorationsInvalidated;
        }

        private void OnLayoutChanged(object sender, TextViewLayoutChangedEventArgs e)
        {
            UpdateAdornments();
        }

        private void OnCaretPositionChanged(object sender, CaretPositionChangedEventArgs e)
        {
            UpdateAdornments();
        }

        private void OnDecorationsInvalidated()
        {
            if (!_view.IsClosed) UpdateAdornments();
        }

        private void OnClosed(object sender, EventArgs e)
        {
            VsEditorHost.DecorationsInvalidated -= OnDecorationsInvalidated;
            _view.LayoutChanged -= OnLayoutChanged;
            _view.Caret.PositionChanged -= OnCaretPositionChanged;
            _view.Closed -= OnClosed;
            _forwarder.Release();
        }

        public void UpdateAdornments()
        {
            _layer.RemoveAllAdornments();

            var session = SessionGate.Session;
            var cur = session?.CurrentStepState;
            if (session == null || session.State != SessionState.InProgress || cur == null)
            {
                return;
            }

            if (!SessionGate.IsCurrentStepFile(SessionGate.GetFilePath(_view)))
            {
                return;
            }

            var snapshot = _view.TextSnapshot;

            if (cur.Kind == StepKind.Type)
            {
                RenderStepGuide(session, cur, snapshot);
                RenderTypeStepAdornments(session, cur, snapshot);
            }
            else if (cur.Kind == StepKind.DeleteCode)
            {
                RenderStepGuide(session, cur, snapshot);
                RenderDeleteStepAdornments(cur, snapshot);
            }
        }

        /// <summary>
        /// Editor guide parity with VS Code: a slim left accent bar on the active step's lines plus a compact
        /// non-interactive step badge (step index, title, hint mode) placed clear of the typed text on the first line.
        /// </summary>
        private void RenderStepGuide(GhostSession session, ActiveStepState cur, ITextSnapshot snapshot)
        {
            var step = session.CurrentStep;
            if (step == null || cur.Start < 0 || cur.Start > snapshot.Length) return;

            var startPoint = new SnapshotPoint(snapshot, cur.Start);
            if (!_view.TextViewLines.ContainsBufferPosition(startPoint)) return;

            var firstLine = _view.TextViewLines.GetTextViewLineContainingBufferPosition(startPoint);
            if (firstLine == null) return;

            int endOffset = Math.Min(Math.Max(cur.Start, cur.End), snapshot.Length);
            var endPoint = new SnapshotPoint(snapshot, endOffset);
            var lastLine = _view.TextViewLines.ContainsBufferPosition(endPoint)
                ? _view.TextViewLines.GetTextViewLineContainingBufferPosition(endPoint)
                : firstLine;

            bool isError = cur.Kind == StepKind.DeleteCode
                || cur.WrongPlaceWarning
                || (cur.MatchResult != null && cur.MatchResult.Error);

            // 1. Slim left-edge accent marker spanning the visible lines of the active step
            double barHeight = Math.Max(firstLine.Height, (lastLine?.Bottom ?? firstLine.Bottom) - firstLine.Top);
            var marker = new Border
            {
                Width = 3,
                Height = Math.Max(4, barHeight - 2),
                CornerRadius = new CornerRadius(1.5),
                Background = isError ? StepBarErrorBrush : StepBarTypeBrush,
                IsHitTestVisible = false
            };
            Canvas.SetLeft(marker, _view.ViewportLeft + 2);
            Canvas.SetTop(marker, firstLine.Top + 1);
            _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, new SnapshotSpan(snapshot, cur.Start, 0), "GhostCoderGutterBar", marker, null);

            // 2. Compact right-aligned step header pill on the step's first line (never overlaps text)
            int total = session.Plan?.Steps.Count ?? 0;
            string title = step.Title ?? string.Empty;
            if (title.Length > 42) title = title.Substring(0, 41) + "…";
            string hint = session.GhostMode.ToString().ToLowerInvariant();
            string meta = cur.Kind == StepKind.DeleteCode ? "delete" : $"hint:{hint}";

            var stack = new StackPanel { Orientation = Orientation.Horizontal };
            stack.Children.Add(new TextBlock
            {
                Text = $"👻 {session.CurrentStepIndex + 1}/{total}",
                Foreground = isError ? ErrorHintBrush : NavHintBrush,
                FontWeight = FontWeights.SemiBold,
                FontSize = 11,
                Margin = new Thickness(0, 0, 5, 0)
            });
            if (!string.IsNullOrEmpty(title))
            {
                stack.Children.Add(new TextBlock
                {
                    Text = title,
                    Foreground = StepBadgeTextBrush,
                    FontSize = 11,
                    Margin = new Thickness(0, 0, 6, 0)
                });
            }
            stack.Children.Add(new TextBlock
            {
                Text = meta,
                Foreground = StepBadgeMutedBrush,
                FontSize = 10.5
            });

            var badge = new Border
            {
                Background = StepBadgeBgBrush,
                BorderBrush = isError ? StepBadgeErrorBorderBrush : StepBadgeBorderBrush,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 1, 6, 1),
                Child = stack,
                IsHitTestVisible = false
            };
            badge.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            double desiredW = badge.DesiredSize.Width;
            double desiredH = badge.DesiredSize.Height;
            double minLeft = firstLine.TextRight + 28;
            double rightAligned = _view.ViewportRight - desiredW - 18;
            double left = Math.Max(minLeft, rightAligned);
            // Only show if it fits inside the viewport without colliding with typed/ghost code on this line.
            // Lift slightly above the line's baseline when room exists so it breathes cleanly above the code.
            if (left + desiredW <= _view.ViewportRight - 4)
            {
                double top = Math.Max(0, firstLine.Top - 2);
                Canvas.SetLeft(badge, left);
                Canvas.SetTop(badge, top);
                _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, new SnapshotSpan(snapshot, cur.Start, 0), "GhostCoderStepBadge", badge, null);
            }
        }

        private void RenderTypeStepAdornments(GhostSession session, ActiveStepState cur, ITextSnapshot snapshot)
        {
            var step = session.CurrentStep;
            if (step == null) return;

            var matchRes = cur.MatchResult;
            if (matchRes == null) return;

            var textProps = _view.FormattedLineSource?.DefaultTextProperties;

            // 1. Error highlighting + inline expected hint if mistyped
            if (matchRes.Error && matchRes.ErrorAt < cur.End - cur.Start)
            {
                int errorStart = cur.Start + matchRes.ErrorAt;
                int errorLength = Math.Max(1, cur.End - errorStart);

                if (errorStart + errorLength <= snapshot.Length)
                {
                    var span = new SnapshotSpan(snapshot, errorStart, errorLength);
                    var geometry = _view.TextViewLines.GetMarkerGeometry(span);
                    if (geometry != null)
                    {
                        var errorBorder = new Border
                        {
                            Background = ErrorBgBrush,
                            BorderBrush = ErrorBorderBrush,
                            BorderThickness = new Thickness(1),
                            CornerRadius = new CornerRadius(2),
                            Width = geometry.Bounds.Width,
                            Height = geometry.Bounds.Height
                        };

                        Canvas.SetLeft(errorBorder, geometry.Bounds.Left);
                        Canvas.SetTop(errorBorder, geometry.Bounds.Top);
                        _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, span, "GhostCoderError", errorBorder, null);
                    }
                }

                if (cur.End <= snapshot.Length && textProps != null)
                {
                    var endPoint = new SnapshotPoint(snapshot, cur.End);
                    if (_view.TextViewLines.ContainsBufferPosition(endPoint))
                    {
                        string expected = CodeMatcher.GhostPreview(
                            step.Code,
                            matchRes.TargetIndex,
                            true,
                            GhostMode.Word,
                            40,
                            CodeMatcher.IsIndentSensitiveFile(cur.FilePath),
                            session.BracketOrder == BracketOrder.OutsideIn,
                            step.BracketPairs,
                            matchRes.HoleClose);
                        if (string.IsNullOrEmpty(expected)) expected = "(step is done, delete the extra)";
                        string reason = string.IsNullOrEmpty(matchRes.Reason) ? string.Empty : $"{matchRes.Reason} — ";
                        var charBounds = _view.TextViewLines.GetCharacterBounds(endPoint);
                        var hint = new TextBlock
                        {
                            Text = $"  ✗ {reason}expected: {expected}",
                            Foreground = ErrorHintBrush,
                            FontFamily = textProps.Typeface.FontFamily,
                            FontSize = textProps.FontRenderingEmSize,
                            IsHitTestVisible = false
                        };
                        Canvas.SetLeft(hint, charBounds.Left);
                        Canvas.SetTop(hint, charBounds.TextTop);
                        _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, new SnapshotSpan(snapshot, cur.End, 0), "GhostCoderHint", hint, null);
                    }
                }
                return;
            }

            // 2. Ghost Text preview (uses editor's own themed foreground at subtle opacity)
            int holePos = (matchRes.Holes.Count > 0) ? cur.Start + matchRes.HoleAt : cur.End;
            if (session.GhostMode != GhostMode.Off && holePos <= snapshot.Length && textProps != null)
            {
                int targetPos = matchRes.TargetIndex;
                string preview = CodeMatcher.GhostPreview(
                    step.Code,
                    targetPos,
                    holePos <= cur.Start || holePos == 0 || char.IsWhiteSpace(snapshot.GetText(Math.Max(0, holePos - 1), 1)[0]),
                    session.GhostMode,
                    120,
                    CodeMatcher.IsIndentSensitiveFile(cur.FilePath),
                    session.BracketOrder == BracketOrder.OutsideIn,
                    step.BracketPairs,
                    matchRes.HoleClose);

                var point = new SnapshotPoint(snapshot, holePos);
                // GetCharacterBounds throws for lines that are not formatted (scrolled out of view).
                if (!string.IsNullOrEmpty(preview) && _view.TextViewLines.ContainsBufferPosition(point))
                {
                    var span = new SnapshotSpan(snapshot, holePos, 0);
                    var charBounds = _view.TextViewLines.GetCharacterBounds(point);

                    var textBlock = new TextBlock
                    {
                        Text = preview,
                        Foreground = textProps.ForegroundBrush ?? FallbackGhostBrush,
                        Opacity = 0.45,
                        FontStyle = FontStyles.Italic,
                        FontFamily = textProps.Typeface.FontFamily,
                        FontSize = textProps.FontRenderingEmSize,
                        IsHitTestVisible = false
                    };

                    Canvas.SetLeft(textBlock, charBounds.Left);
                    Canvas.SetTop(textBlock, charBounds.TextTop);
                    _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, span, "GhostCoderPreview", textBlock, null);
                }
            }

            // 3. Outside-in bracket navigation cue when caret is away from the next hole
            if (textProps != null && holePos <= snapshot.Length)
            {
                int caretPos = _view.Caret.Position.BufferPosition.Position;
                bool away = matchRes.Holes.Count > 0 || caretPos < holePos;
                if (away && caretPos >= cur.Start && caretPos <= cur.End)
                {
                    int a = Math.Min(caretPos, holePos);
                    int b = Math.Max(caretPos, holePos);
                    string between = b <= snapshot.Length ? snapshot.GetText(a, b - a) : string.Empty;
                    if (!string.IsNullOrEmpty(CodeMatcher.StripWs(between)))
                    {
                        var caretPoint = new SnapshotPoint(snapshot, caretPos);
                        if (_view.TextViewLines.ContainsBufferPosition(caretPoint))
                        {
                            var charBounds = _view.TextViewLines.GetCharacterBounds(caretPoint);
                            var nav = new TextBlock
                            {
                                Text = caretPos > holePos ? " ◂ step inside (←)" : " ▸ move on (→)",
                                Foreground = NavHintBrush,
                                FontWeight = FontWeights.SemiBold,
                                FontFamily = textProps.Typeface.FontFamily,
                                FontSize = textProps.FontRenderingEmSize,
                                IsHitTestVisible = false
                            };
                            Canvas.SetLeft(nav, charBounds.Left);
                            Canvas.SetTop(nav, charBounds.TextTop);
                            _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, new SnapshotSpan(snapshot, caretPos, 0), "GhostCoderNav", nav, null);
                        }
                    }
                }
            }
        }

        private void RenderDeleteStepAdornments(ActiveStepState cur, ITextSnapshot snapshot)
        {
            if (cur.Start < cur.End && cur.End <= snapshot.Length)
            {
                var span = new SnapshotSpan(snapshot, cur.Start, cur.End - cur.Start);
                var geometry = _view.TextViewLines.GetMarkerGeometry(span);
                if (geometry != null)
                {
                    var delBorder = new Border
                    {
                        Background = DeleteBgBrush,
                        BorderBrush = DeleteBorderBrush,
                        BorderThickness = new Thickness(1),
                        Width = geometry.Bounds.Width,
                        Height = geometry.Bounds.Height
                    };

                    var line = new System.Windows.Shapes.Line
                    {
                        X1 = 0,
                        Y1 = geometry.Bounds.Height / 2,
                        X2 = geometry.Bounds.Width,
                        Y2 = geometry.Bounds.Height / 2,
                        Stroke = DeleteStrikeBrush,
                        StrokeThickness = 1.5
                    };
                    delBorder.Child = line;

                    Canvas.SetLeft(delBorder, geometry.Bounds.Left);
                    Canvas.SetTop(delBorder, geometry.Bounds.Top);
                    _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, span, "GhostCoderDelete", delBorder, null);
                }
            }
        }
    }
}
