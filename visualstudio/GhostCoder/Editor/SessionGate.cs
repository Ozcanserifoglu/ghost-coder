using System;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using GhostCoder.Core.Models;
using GhostCoder.Core.Security;
using GhostCoder.Core.Session;

namespace GhostCoder.Editor
{
    /// <summary>
    /// Looks the session up at call time instead of capturing it, so editor components
    /// created before the (background-loaded) package keep working once it loads.
    /// </summary>
    internal static class SessionGate
    {
        public static GhostSession? Session => GhostCoderPackage.Instance?.ActiveSession;

        public static bool IsSessionActive => Session?.State == SessionState.InProgress;

        /// <summary>IntelliSense, inline suggestions and brace completion are suppressed while this is true.</summary>
        public static bool SuppressConflictingFeatures =>
            IsSessionActive && GhostCoderPackage.Instance?.DisableConflictingFeatures == true;

        public static string GetFilePath(ITextView view)
        {
            return view.TextDataModel.DocumentBuffer.Properties.TryGetProperty(typeof(ITextDocument), out ITextDocument doc)
                ? doc.FilePath
                : string.Empty;
        }

        public static bool IsCurrentStepFile(string filePath)
        {
            var cur = Session?.CurrentStepState;
            if (cur == null || string.IsNullOrEmpty(filePath) || string.IsNullOrEmpty(cur.FilePath)) return false;
            try
            {
                return PathValidator.Normalize(filePath) == PathValidator.Normalize(cur.FilePath);
            }
            catch (Exception)
            {
                // Non-file buffers can carry monikers that are not valid paths.
                return false;
            }
        }
    }
}
