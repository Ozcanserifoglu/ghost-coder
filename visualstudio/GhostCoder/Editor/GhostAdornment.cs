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
                RenderTypeStepAdornments(session, cur, snapshot);
            }
            else if (cur.Kind == StepKind.DeleteCode)
            {
                RenderDeleteStepAdornments(cur, snapshot);
            }
        }

        private void RenderTypeStepAdornments(GhostSession session, ActiveStepState cur, ITextSnapshot snapshot)
        {
            var step = session.CurrentStep;
            if (step == null) return;

            var matchRes = cur.MatchResult;
            if (matchRes == null) return;

            // 1. Error highlighting if mistyped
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
                            Background = new SolidColorBrush(Color.FromArgb(50, 255, 60, 60)),
                            BorderBrush = new SolidColorBrush(Color.FromArgb(190, 255, 60, 60)),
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
            }

            // 2. Ghost Text preview
            if (session.GhostMode != GhostMode.Off)
            {
                int targetPos = matchRes.TargetIndex;
                int holePos = (matchRes.Holes.Count > 0) ? cur.Start + matchRes.HoleAt : cur.End;

                if (holePos <= snapshot.Length)
                {
                    string preview = CodeMatcher.GhostPreview(
                        step.Code,
                        targetPos,
                        holePos == 0 || char.IsWhiteSpace(snapshot.GetText(Math.Max(0, holePos - 1), 1)[0]),
                        session.GhostMode,
                        120,
                        false,
                        session.BracketOrder == BracketOrder.OutsideIn,
                        step.BracketPairs,
                        matchRes.HoleClose);

                    var point = new SnapshotPoint(snapshot, holePos);
                    // GetCharacterBounds throws for lines that are not formatted (scrolled out of view).
                    if (!string.IsNullOrEmpty(preview) && _view.TextViewLines.ContainsBufferPosition(point))
                    {
                        var span = new SnapshotSpan(snapshot, holePos, 0);
                        var charBounds = _view.TextViewLines.GetCharacterBounds(point);

                        // Match the editor's font and zoom so the ghost lines up with real text.
                        var textProps = _view.FormattedLineSource.DefaultTextProperties;
                        var textBlock = new TextBlock
                        {
                            Text = preview,
                            Foreground = new SolidColorBrush(Color.FromArgb(160, 140, 140, 140)),
                            FontFamily = textProps.Typeface.FontFamily,
                            FontSize = textProps.FontRenderingEmSize
                        };

                        Canvas.SetLeft(textBlock, charBounds.Left);
                        Canvas.SetTop(textBlock, charBounds.TextTop);
                        _layer.AddAdornment(AdornmentPositioningBehavior.TextRelative, span, "GhostCoderPreview", textBlock, null);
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
                        Background = new SolidColorBrush(Color.FromArgb(40, 255, 60, 60)),
                        BorderBrush = new SolidColorBrush(Color.FromArgb(160, 255, 80, 80)),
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
                        Stroke = new SolidColorBrush(Color.FromArgb(200, 255, 80, 80)),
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
