using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio.Language.Intellisense;
using Microsoft.VisualStudio.Language.Intellisense.AsyncCompletion;
using Microsoft.VisualStudio.Language.Intellisense.AsyncCompletion.Data;
using Microsoft.VisualStudio.Language.Suggestions;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Threading;

namespace GhostCoder.Editor
{
    /// <summary>
    /// While a Ghost Coder session runs, keeps Visual Studio's own typing assistance out of the way of
    /// the ghost text (the VS port of the VS Code extension's "disableConflictingFeatures" overrides):
    /// IntelliSense completion, parameter info, inline (IntelliCode / Copilot) suggestions, brace completion.
    /// Nothing is persisted: brace completion is overridden per view and restored when the session ends.
    /// Inline suggestions are additionally blocked at the source by <see cref="GhostProposalManagerProvider"/>.
    /// </summary>
    internal sealed class ConflictingFeatureSuppressor
    {
        private static readonly List<ConflictingFeatureSuppressor> LiveViews = new List<ConflictingFeatureSuppressor>();
        private static IAsyncCompletionBroker? _completionBroker;
        private static SuggestionServiceBase? _suggestionService;

        // Additional view/global editor options for Visual Studio 2022/2026 auto-completion, inline suggestions,
        // and format-on-type. SavedOption<bool>.Override safely skips any option name not defined in this VS build.
        private static readonly string[] ExtraBoolOptionsToDisable =
        {
            "AutoListMembers",
            "AutoListParams",
            "AutomaticInsertionOfBrace",
            "TextView/ShowInlineCompletions",
            "InlineCompletionsEnabled",
            "Completions/ShowInlineCompletions",
            "Copilot/EnableCompletions",
            "Formatting/AutoFormatOnReturn",
            "Formatting/AutoFormatOnSemicolon",
            "Formatting/AutoFormatOnCloseBrace",
        };

        private readonly IWpfTextView _view;
        private readonly IIntellisenseSessionStack _sessionStack;
        private bool _applied;
        private SavedOption<bool>? _braceCompletion;
        private SavedOption<bool>? _autoSurround;
        private readonly List<SavedOption<bool>> _extraOptions = new List<SavedOption<bool>>();

        public ConflictingFeatureSuppressor(IWpfTextView view, IIntellisenseSessionStackMapService stackMap)
        {
            _view = view;
            _sessionStack = stackMap.GetStackForTextView(view);

            if (_sessionStack.Sessions is INotifyCollectionChanged sessions)
            {
                sessions.CollectionChanged += OnIntellisenseSessionsChanged;
            }
            _view.TextBuffer.PostChanged += OnBufferPostChanged;
            _view.Closed += OnClosed;

            LiveViews.Add(this);
            Refresh();
        }

        /// <summary>Hooks the broker-wide events once; called by the view listener, which has the MEF imports.</summary>
        public static void EnsureBrokerHooks(IAsyncCompletionBroker completionBroker, SuggestionServiceBase? suggestionService)
        {
            if (_completionBroker == null)
            {
                _completionBroker = completionBroker;
                _completionBroker.CompletionTriggered += OnCompletionTriggered;
            }

            if (_suggestionService == null && suggestionService != null)
            {
                _suggestionService = suggestionService;
                _suggestionService.ProposalDisplayed += OnProposalDisplayed;
            }
        }

        /// <summary>Applies or restores the overrides in every open view; call whenever the session state changes.</summary>
        public static void RefreshAll()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            foreach (var suppressor in LiveViews.ToArray())
            {
                suppressor.Refresh();
            }
        }

        private void Refresh()
        {
            bool suppress = SessionGate.SuppressConflictingFeatures;
            if (suppress == _applied) return;
            _applied = suppress;

            if (suppress)
            {
                _braceCompletion = SavedOption<bool>.Override(_view.Options, DefaultTextViewOptions.BraceCompletionEnabledOptionName, false);
                _autoSurround = SavedOption<bool>.Override(_view.Options, DefaultTextViewOptions.EnableAutoBraceSurroundOptionId.Name, false);
                foreach (string name in ExtraBoolOptionsToDisable)
                {
                    var saved = SavedOption<bool>.Override(_view.Options, name, false);
                    if (saved != null) _extraOptions.Add(saved);
                }
                DismissOpenPopups();
            }
            else
            {
                _braceCompletion?.Restore();
                _autoSurround?.Restore();
                foreach (var saved in _extraOptions) saved.Restore();
                _extraOptions.Clear();
                _braceCompletion = null;
                _autoSurround = null;
            }
        }

        private void DismissOpenPopups()
        {
            _completionBroker?.GetSession(_view)?.Dismiss();

            foreach (var session in _sessionStack.Sessions)
            {
                if (IsConflicting(session) && !session.IsDismissed) session.Dismiss();
            }

            if (_suggestionService != null)
            {
                DismissInlineSuggestion(_view);
            }
        }

        private void OnIntellisenseSessionsChanged(object sender, NotifyCollectionChangedEventArgs e)
        {
            if (e.Action != NotifyCollectionChangedAction.Add || e.NewItems == null || !SessionGate.SuppressConflictingFeatures) return;

            foreach (var item in e.NewItems)
            {
                if (item is IIntellisenseSession session && IsConflicting(session))
                {
                    // The stack's collection can't be modified while it is raising CollectionChanged: dismiss right after.
                    GhostCoderPackage.Jtf.RunAsync(async () =>
                    {
                        await Task.Yield();
                        if (!session.IsDismissed) session.Dismiss();
                    }).FileAndForget("GhostCoder/DismissIntellisense");
                }
            }
        }

        // Legacy completion and parameter info. Quick info (hover) is left alone: it never covers the ghost text while typing.
        private static bool IsConflicting(IIntellisenseSession session) =>
            session is ICompletionSession || session is ISignatureHelpSession;

        private static void OnCompletionTriggered(object sender, CompletionTriggeredEventArgs e)
        {
            if (SessionGate.SuppressConflictingFeatures)
            {
                e.CompletionSession.Dismiss();
            }
        }

        private static void OnProposalDisplayed(object sender, ProposalDisplayedEventArgs e)
        {
            if (SessionGate.SuppressConflictingFeatures)
            {
                DismissInlineSuggestion(e.View);
            }
        }

        private static void DismissInlineSuggestion(ITextView view)
        {
            var service = _suggestionService;
            if (service == null) return;

            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                await service.DismissProposalAsync(view, ReasonForDismiss.DismissedBySession, CancellationToken.None);
            }).FileAndForget("GhostCoder/DismissInlineSuggestion");
        }

        private void OnBufferPostChanged(object sender, EventArgs e)
        {
            if (SessionGate.SuppressConflictingFeatures)
            {
                DismissOpenPopups();
            }
        }

        private void OnClosed(object sender, EventArgs e)
        {
            if (_sessionStack.Sessions is INotifyCollectionChanged sessions)
            {
                sessions.CollectionChanged -= OnIntellisenseSessionsChanged;
            }
            _view.TextBuffer.PostChanged -= OnBufferPostChanged;
            _view.Closed -= OnClosed;
            LiveViews.Remove(this);
        }

        /// <summary>A view option overridden for the session, restored to exactly what it was before.</summary>
        private sealed class SavedOption<T>
        {
            private readonly IEditorOptions _options;
            private readonly string _optionId;
            private readonly bool _wasLocal;
            private readonly T _previous;

            private SavedOption(IEditorOptions options, string optionId)
            {
                _options = options;
                _optionId = optionId;
                _wasLocal = options.IsOptionDefined(optionId, true);
                _previous = options.GetOptionValue<T>(optionId);
            }

            public static SavedOption<T>? Override(IEditorOptions options, string optionId, T value)
            {
                if (!options.IsOptionDefined(optionId, false)) return null;

                var saved = new SavedOption<T>(options, optionId);
                options.SetOptionValue(optionId, value);
                return saved;
            }

            public void Restore()
            {
                // An option that wasn't set on the view itself goes back to inheriting (e.g. per-language settings).
                if (_wasLocal) _options.SetOptionValue(_optionId, _previous);
                else _options.ClearOptionValue(_optionId);
            }
        }
    }
}
