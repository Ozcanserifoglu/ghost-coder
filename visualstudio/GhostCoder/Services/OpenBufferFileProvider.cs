using System.Threading.Tasks;
using GhostCoder.Core.Planning;

namespace GhostCoder.Services
{
    /// <summary>The files as the user sees them: the text in the editor (also unsaved), else the file on disk.</summary>
    public sealed class OpenBufferFileProvider : IFileProvider
    {
        private readonly VsEditorHost _host;

        public OpenBufferFileProvider(VsEditorHost host)
        {
            _host = host;
        }

        public Task<bool> FileExistsAsync(string path) => _host.FileExistsAsync(path);

        public Task<string?> ReadFileAsync(string path) => _host.GetDocumentTextAsync(path);
    }
}
