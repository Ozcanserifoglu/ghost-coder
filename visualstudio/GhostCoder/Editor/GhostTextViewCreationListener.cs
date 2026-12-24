using System.ComponentModel.Composition;
using Microsoft.VisualStudio.Language.Intellisense;
using Microsoft.VisualStudio.Language.Intellisense.AsyncCompletion;
using Microsoft.VisualStudio.Language.Suggestions;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace GhostCoder.Editor
{
    [Export(typeof(IWpfTextViewCreationListener))]
    [ContentType("text")]
    [TextViewRole(PredefinedTextViewRoles.Document)]
    public class GhostTextViewCreationListener : IWpfTextViewCreationListener
    {
        [Export(typeof(AdornmentLayerDefinition))]
        [Name("GhostCoderAdornmentLayer")]
        [Order(After = PredefinedAdornmentLayers.Selection, Before = PredefinedAdornmentLayers.Text)]
        public AdornmentLayerDefinition? GhostCoderAdornmentLayerDefinition;

        // Above the text: the step's lens has to get the mouse.
        [Export(typeof(AdornmentLayerDefinition))]
        [Name("GhostCoderLensLayer")]
        [Order(After = PredefinedAdornmentLayers.Text, Before = PredefinedAdornmentLayers.Caret)]
        public AdornmentLayerDefinition? GhostCoderLensLayerDefinition;

        [Import]
        internal IAsyncCompletionBroker CompletionBroker = null!;

        [Import]
        internal IIntellisenseSessionStackMapService SessionStackMap = null!;

        // Not guaranteed to be exported in every VS edition; inline-suggestion dismissal is skipped without it.
        [Import(AllowDefault = true)]
        internal SuggestionServiceBase? SuggestionService = null;

        public void TextViewCreated(IWpfTextView textView)
        {
            ConflictingFeatureSuppressor.EnsureBrokerHooks(CompletionBroker, SuggestionService);

            // Attached even before the package has loaded: both components look the session up lazily.
            var layer = textView.GetAdornmentLayer("GhostCoderAdornmentLayer");
            textView.Properties.GetOrCreateSingletonProperty(() => new GhostAdornment(textView, layer, new StepLens(textView, textView.GetAdornmentLayer("GhostCoderLensLayer"))));
            textView.Properties.GetOrCreateSingletonProperty(() => new ConflictingFeatureSuppressor(textView, SessionStackMap));
        }
    }
}
