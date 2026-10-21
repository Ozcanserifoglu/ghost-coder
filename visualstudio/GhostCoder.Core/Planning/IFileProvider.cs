using System.Threading.Tasks;

namespace GhostCoder.Core.Planning
{
    public interface IFileProvider
    {
        Task<bool> FileExistsAsync(string path);
        Task<string?> ReadFileAsync(string path);
    }

    public class MemoryFileProvider : IFileProvider
    {
        private readonly System.Collections.Generic.Dictionary<string, string?> _files;

        public MemoryFileProvider(System.Collections.Generic.Dictionary<string, string?>? initialFiles = null)
        {
            _files = initialFiles != null
                ? new System.Collections.Generic.Dictionary<string, string?>(initialFiles, System.StringComparer.OrdinalIgnoreCase)
                : new System.Collections.Generic.Dictionary<string, string?>(System.StringComparer.OrdinalIgnoreCase);
        }

        public Task<bool> FileExistsAsync(string path)
        {
            string norm = Security.PathValidator.Normalize(path);
            return Task.FromResult(_files.ContainsKey(norm) && _files[norm] != null);
        }

        public Task<string?> ReadFileAsync(string path)
        {
            string norm = Security.PathValidator.Normalize(path);
            if (_files.TryGetValue(norm, out string? content))
            {
                return Task.FromResult(content);
            }
            return Task.FromResult<string?>(null);
        }

        public void SetFile(string path, string? content)
        {
            string norm = Security.PathValidator.Normalize(path);
            _files[norm] = content;
        }
    }

    public class DiskFileProvider : IFileProvider
    {
        public Task<bool> FileExistsAsync(string path)
        {
            return Task.FromResult(System.IO.File.Exists(path));
        }

        public Task<string?> ReadFileAsync(string path)
        {
            if (System.IO.File.Exists(path))
            {
                return Task.FromResult<string?>(System.IO.File.ReadAllText(path));
            }
            return Task.FromResult<string?>(null);
        }
    }
}
