using System.ComponentModel.Composition;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio.Language.Proposals;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace GhostCoder.Editor
{
    /// <summary>
    /// Tells the inline-completion pipeline (IntelliCode whole-line and Copilot gray text) not to
    /// generate proposals while a Ghost Coder session runs. Managers are asked in order and the first
    /// one that answers wins, so this one is ordered before the ones Visual Studio ships.
    /// </summary>
    [Export(typeof(ProposalManagerProviderBase))]
    [Name("GhostCoderProposalManager")]
    [ContentType("any")]
    [Order(Before = "default")]
    [Order(Before = ProposalManagerProviders.IntelliCodeCPlusPlusProposalManager)]
    [Order(Before = "IntelliCodeCSharpProposalManager")]
    [Order(Before = "IntelliCodeProposalManager")]
    [Order(Before = "InlineCSharpProposalManager")]
    [Order(Before = "InlineCompletionsProposalManager")]
    [Order(Before = "CompletionsProposalManager")]
    [Order(Before = "CopilotProposalManager")]
    [Order(Before = "GitHubCopilotProposalManager")]
    [Order(Before = "VCProposalManager")]
    internal sealed class GhostProposalManagerProvider : ProposalManagerProviderBase
    {
        private static readonly GhostProposalManager Manager = new GhostProposalManager();

        public override Task<ProposalManagerBase?> GetProposalManagerAsync(ITextView view, CancellationToken cancel)
        {
            return Task.FromResult<ProposalManagerBase?>(Manager);
        }

        private sealed class GhostProposalManager : ProposalManagerBase
        {
            public override bool TryGetIsProposalPosition(VirtualSnapshotPoint caret, ProposalScenario scenario, char triggerCharacter, ref bool isProposalPosition)
            {
                if (!SessionGate.SuppressConflictingFeatures)
                {
                    return false; // no opinion: leave the value to the other managers
                }

                isProposalPosition = false;
                return true; // answered: don't ask the next manager
            }
        }
    }
}
