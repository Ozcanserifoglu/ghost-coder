using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using GhostCoder.Core.Agents;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Session;
using GhostCoder.Core.Skins;
using GhostCoder.Core.Stats;
using GhostCoder.Core.Updates;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace GhostCoder.UI
{
    /// <summary>
    /// Hosts the shared web panel (shared/panel, copied into the VSIX as "panel\") in a WebView2 and
    /// speaks the protocol from shared/panel/PROTOCOL.md. The same panel runs in VS Code's webview.
    /// </summary>
    public sealed class GhostCoderPanel : Grid
    {
        private readonly WebView2 _webView = new WebView2();
        private readonly TextBlock _fallback = new TextBlock
        {
            Margin = new Thickness(14),
            TextWrapping = TextWrapping.Wrap,
            Foreground = new SolidColorBrush(Color.FromRgb(0xD4, 0xD4, 0xD8)),
            Visibility = Visibility.Collapsed
        };

        private GhostCoderPackage? _package;
        private GhostSession? _session;
        private CancellationTokenSource? _planCts;
        private string? _preparingTask;
        private bool _ready;
        private bool _initStarted;
        private DateTime? _finishedAt;
        private readonly System.Collections.Generic.List<FileSystemWatcher> _skinWatchers = new System.Collections.Generic.List<FileSystemWatcher>();
        private Timer? _skinsRefresh;
        // UI thread only: the agent being connected / disconnected, and the last problem per agent.
        private string? _agentBusy;
        private readonly Dictionary<string, string> _agentErrors = new Dictionary<string, string>();
        // UI thread only: the connected agents' plan limits (PROTOCOL.md, "usage"). Claude Code's come from its CLI (a few
        // seconds, no model call), so they are asked at most every few minutes and only while the panel is visible.
        private static readonly TimeSpan UsageEvery = TimeSpan.FromMinutes(1);
        // The timer ticks more often than that: a tick exactly one interval after the last one would find the answer
        // still too young and wait for the next.
        private static readonly TimeSpan UsageTick = TimeSpan.FromSeconds(10);
        private JObject? _lastUsage;
        private DateTime _lastUsageAt = DateTime.MinValue;
        private bool _usageRunning;
        private System.Windows.Threading.DispatcherTimer? _usageTimer;
        // In GhostCoderWindow: the panel draws the card and drives the window (PROTOCOL.md, features.window).
        private readonly bool _windowMode;
        private string? _activeTheme;

        public GhostCoderPanel(bool windowMode = false)
        {
            _windowMode = windowMode;
            var initial = VsThemePalette.Current();
            Background = new SolidColorBrush(initial.Background);
            // Shown until the page paints, so the tool window matches Visual Studio immediately without a flash.
            _webView.DefaultBackgroundColor = System.Drawing.Color.FromArgb(initial.Background.R, initial.Background.G, initial.Background.B);
            Children.Add(_webView);
            Children.Add(_fallback);

            Loaded += OnLoaded;
            Unloaded += OnUnloaded;
        }

        // Loaded/Unloaded fire again whenever the tool window is docked or moved, so subscriptions are paired.
        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _package = GhostCoderPackage.Instance;
            _session = _package?.ActiveSession;
            if (_session != null) _session.SessionChanged += OnSessionChanged;
            if (_package != null) _package.SettingsChanged += OnSettingsChanged;
            if (_package != null) _package.StatsChanged += PostStats;
            if (_package != null) _package.HistoryChanged += OnHistoryChanged;
            if (_package != null) _package.MistakesChanged += PostMistakes;
            VSColorTheme.ThemeChanged += OnVsThemeChanged;
            if (_usageTimer == null)
            {
                _usageTimer = new System.Windows.Threading.DispatcherTimer { Interval = UsageTick };
                _usageTimer.Tick += (s, a) => { if (IsVisible) PostUsage(false); };
            }
            _usageTimer.Start();

            if (!_initStarted)
            {
                _initStarted = true;
                GhostCoderPackage.Jtf.RunAsync(InitializeWebViewAsync).FileAndForget("GhostCoder/PanelInit");
            }
            else
            {
                Refresh();
            }
        }

        /// <summary>Shown again: another editor may have added sessions or skins, the user may have edited an agent's config.</summary>
        public void Refresh()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            PostHostInfo();
            PostState();
            PostStats();
            PostSkins();
            PostAgents();
            PostUsage(false);
            PostHistory();
            PostMistakes();
        }

        private void OnUnloaded(object sender, RoutedEventArgs e)
        {
            if (_session != null) _session.SessionChanged -= OnSessionChanged;
            if (_package != null) _package.SettingsChanged -= OnSettingsChanged;
            if (_package != null) _package.StatsChanged -= PostStats;
            if (_package != null) _package.HistoryChanged -= OnHistoryChanged;
            if (_package != null) _package.MistakesChanged -= PostMistakes;
            VSColorTheme.ThemeChanged -= OnVsThemeChanged;
            _usageTimer?.Stop();
        }

        private void OnVsThemeChanged(ThemeChangedEventArgs e)
        {
            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (string.IsNullOrEmpty(_activeTheme) || string.Equals(_activeTheme, "auto", StringComparison.OrdinalIgnoreCase))
                {
                    (Window.GetWindow(this) as GhostCoderWindow)?.ApplyTheme("auto");
                }
                Post(new JObject { ["type"] = "hostTheme", ["theme"] = VsThemePalette.Current().PanelTheme });
            }).FileAndForget("GhostCoder/ThemeChanged");
        }

        private async System.Threading.Tasks.Task InitializeWebViewAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            try
            {
                // The default user data folder would be next to devenv.exe (Program Files, not writable).
                string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GhostCoder", "WebView2");
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir);
                await _webView.EnsureCoreWebView2Async(env);

                var settings = _webView.CoreWebView2.Settings;
                settings.AreDevToolsEnabled = false;
                settings.AreDefaultContextMenusEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.IsZoomControlEnabled = false;

                _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                // The panel is a local page: nothing it shows may navigate it away or open new windows.
                _webView.CoreWebView2.NewWindowRequested += (s, e) => e.Handled = true;
                _webView.CoreWebView2.NavigationStarting += (s, e) =>
                {
                    if (!e.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && e.Uri != "about:blank") e.Cancel = true;
                };

                _webView.NavigateToString(BuildHtml());
                WatchSkins();
            }
            catch (Exception ex) when (ex is WebView2RuntimeNotFoundException || ex is IOException || ex is UnauthorizedAccessException || ex is InvalidOperationException)
            {
                ActivityLog.TryLogError("GhostCoder", $"Ghost Coder panel could not start: {ex}");
                _webView.Visibility = Visibility.Collapsed;
                _fallback.Text = "Ghost Coder: the panel could not start (" + ex.Message + "). The Microsoft Edge WebView2 Runtime is required.";
                _fallback.Visibility = Visibility.Visible;
            }
        }

        /// <summary>shared/panel/panel.html with the CSS and JS inlined (see shared/README.md).</summary>
        private static string BuildHtml()
        {
            string dir = Path.Combine(Path.GetDirectoryName(typeof(GhostCoderPanel).Assembly.Location)!, "panel");
            string Read(string file) => File.ReadAllText(Path.Combine(dir, file));

            byte[] bytes = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            string nonce = BitConverter.ToString(bytes).Replace("-", string.Empty);

            return Read("panel.html")
                .Replace("{{CSP_SOURCE}}", string.Empty)
                .Replace("{{NONCE}}", nonce)
                .Replace("{{STYLE}}", Read("panel.css"))
                .Replace("{{GHOST}}", Read("ghost.js"))
                .Replace("{{SCRIPT}}", Read("panel.js"));
        }

        public void FocusTask()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _webView.Focus();
            Post(new JObject { ["type"] = "focusTask" });
        }

        /// <summary>The theme's background, shown before the page paints (no flash of another colour).</summary>
        public void SetBackground(Color color)
        {
            Background = new SolidColorBrush(color);
            _webView.DefaultBackgroundColor = System.Drawing.Color.FromArgb(color.R, color.G, color.B);
        }

        /// <summary>The window closed for good: stop watching files and release the browser.</summary>
        public void Shutdown()
        {
            VSColorTheme.ThemeChanged -= OnVsThemeChanged;
            _skinsRefresh?.Dispose();
            _skinsRefresh = null;
            foreach (var w in _skinWatchers) w.Dispose();
            _skinWatchers.Clear();
            _webView.Dispose();
        }

        #region Editor -> panel

        private void OnSessionChanged()
        {
            ThreadHelper.JoinableTaskFactory.Run(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                PostState();
            });
        }

        private void OnSettingsChanged()
        {
            ThreadHelper.JoinableTaskFactory.Run(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                PostHostInfo();
            });
        }

        private void Post(JObject message)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (!_ready || _webView.CoreWebView2 == null) return;
            _webView.CoreWebView2.PostWebMessageAsJson(message.ToString(Formatting.None));
        }

        private void PostHostInfo()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var info = new JObject
            {
                ["type"] = "host",
                ["name"] = "visualstudio",
                ["mcp"] = _package?.McpEndpoint,
                ["hasApiKey"] = _package?.HasApiKey == true,
                ["disableConflicting"] = _package?.DisableConflictingFeatures ?? true,
                ["saveAfterEveryLine"] = _package?.SaveAfterEveryLine ?? true,
                ["openOnStartup"] = _package?.OpenOnStartup ?? true,
                ["autoUpdate"] = _package?.AutoUpdate ?? true,
                ["recallMode"] = _package?.RecallMode ?? false,
                ["editorGuide"] = _package?.EditorGuide ?? true,
                ["shareMistakes"] = _package?.ActiveSession?.ShareMistakes ?? true,
                ["model"] = _package?.Model ?? LlmClient.DefaultModel,
                ["effort"] = _package?.Effort ?? string.Empty,
                ["ghostMode"] = (_package?.ActiveSession?.GhostMode ?? GhostMode.Line).ToString().ToLowerInvariant(),
                ["tabAccept"] = (_package?.TabAcceptMode ?? TabAcceptMode.Line).ToString().ToLowerInvariant(),
                ["features"] = new JObject { ["reveal"] = false, ["window"] = _windowMode, ["terminal"] = true, ["planFiles"] = true },
                ["hostTheme"] = VsThemePalette.Current().PanelTheme,
                ["version"] = ExtensionVersion.Value
            };
            if (_windowMode) info["alwaysOnTop"] = _package?.AlwaysOnTop ?? false; // only the own window can float above apps
            Post(info);
        }

        /// <summary>The TODAY / 7 DAYS numbers from the shared stats file (PROTOCOL.md, "stats"). Safe from any thread.</summary>
        private void PostStats()
        {
            var package = _package;
            if (package == null) return;
            // The package's factory: the work is tracked and joined when VS shuts down.
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                JObject message;
                try
                {
                    message = StatsStore.PanelMessage(StatsFile.Load(StatsFile.DefaultPath()), StatsStore.LocalDay(DateTime.Now));
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is StatsFileException)
                {
                    // A writer may be replacing the file right now; the next refresh shows it.
                    ActivityLog.TryLogWarning("GhostCoder", $"Could not read stats: {ex.Message}");
                    return;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                Post(message);
            }).FileAndForget("GhostCoder/PanelStats");
        }

        /// <summary>The installed extension's version (extension.vsixmanifest next to the DLL), or null.</summary>
        public static string? ExtensionVersionValue => ExtensionVersion.Value;

        private static readonly Lazy<string?> ExtensionVersion = new Lazy<string?>(() =>
        {
            try
            {
                string file = Path.Combine(Path.GetDirectoryName(typeof(GhostCoderPanel).Assembly.Location)!, "extension.vsixmanifest");
                var identity = System.Xml.Linq.XDocument.Load(file).Descendants().FirstOrDefault(e => e.Name.LocalName == "Identity");
                return identity?.Attribute("Version")?.Value;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is System.Xml.XmlException)
            {
                return null;
            }
        });

        private static string BuiltInSkinsDir() =>
            Path.Combine(Path.GetDirectoryName(typeof(GhostCoderPanel).Assembly.Location)!, "skins");

        /// <summary>Ghost's skins and the selected one (PROTOCOL.md, "skins"). Safe from any thread.</summary>
        private void PostSkins()
        {
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                JObject message;
                string? theme;
                try
                {
                    var settings = SkinLibrary.ReadSettings();
                    theme = SkinLibrary.SelectedTheme(settings);
                    message = new JObject
                    {
                        ["type"] = "skins",
                        ["skins"] = SkinLibrary.ListSkins(BuiltInSkinsDir(), SkinLibrary.UserSkinsDir()),
                        ["selected"] = SkinLibrary.SelectedSkin(settings),
                        ["theme"] = theme,
                        ["sky"] = SkinLibrary.SelectedSky(settings),
                        ["lang"] = SkinLibrary.SelectedLang(settings)
                    };
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogWarning("GhostCoder", $"Could not read skins: {ex.Message}");
                    return;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                _activeTheme = theme;
                (Window.GetWindow(this) as GhostCoderWindow)?.ApplyTheme(theme);
                Post(message);
            }).FileAndForget("GhostCoder/PanelSkins");
        }

        /// <summary>Refreshes the panel when another editor picks a skin or the user edits a skin file.</summary>
        private void WatchSkins()
        {
            try
            {
                string userDir = SkinLibrary.EnsureUserFolder(BuiltInSkinsDir());
                // PostSkins is safe from any thread (it hands the work to the package's JoinableTaskFactory).
                Action refresh = PostSkins;
                _skinsRefresh = new Timer(_ => refresh());
                void Changed(object s, FileSystemEventArgs e) => _skinsRefresh?.Change(300, Timeout.Infinite);
                foreach (var w in new[]
                {
                    new FileSystemWatcher(SkinLibrary.Home(), "settings.json"),
                    new FileSystemWatcher(userDir, "*.txt")
                })
                {
                    w.Changed += Changed;
                    w.Created += Changed;
                    w.Deleted += Changed;
                    w.Renamed += (s, e) => Changed(s, e);
                    w.EnableRaisingEvents = true;
                    _skinWatchers.Add(w);
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is ArgumentException)
            {
                ActivityLog.TryLogWarning("GhostCoder", $"Could not watch the skins folder: {ex.Message}");
            }
        }

        /// <summary>"setSkin" / "setTheme": saved in ~/.ghost-coder/settings.json (the panel already shows the choice).</summary>
        private void SaveSetting(string key, string id)
        {
            var package = _package;
            if (package == null || !SkinLibrary.IsValidId(id)) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                try
                {
                    SkinLibrary.WriteSetting(key, id);
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogError("GhostCoder", $"Could not save the {key}: {ex.Message}");
                }
            }).FileAndForget("GhostCoder/SaveSetting");
        }

        private static void OpenSkinsFolder()
        {
            try
            {
                string dir = SkinLibrary.EnsureUserFolder(BuiltInSkinsDir());
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(dir) { UseShellExecute = true })?.Dispose();
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is System.ComponentModel.Win32Exception)
            {
                ActivityLog.TryLogError("GhostCoder", $"Could not open the skins folder: {ex.Message}");
            }
        }

        /// <summary>The newer version found when Visual Studio started (the panel shows a banner with Install).</summary>
        internal void PostAvailableUpdate()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_package?.AvailableUpdate != null) PostUpdate(_package.AvailableUpdate);
        }

        /// <summary>Check GitHub Releases; <paramref name="install"/> (the user clicked Install): download the VSIX and open its installer.</summary>
        private void RunUpdateCheck(bool install)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            string? current = ExtensionVersion.Value;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                var result = await UpdateChecker.CheckAsync(current, flavor: "vs2026").ConfigureAwait(false);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (!install || !result.CanInstall)
                {
                    PostUpdate(result);
                    return;
                }

                PostUpdate(result, status: "installing");
                try
                {
                    string file = await UpdateChecker.DownloadVsixAsync(result.VsixUrl!, result.Sha256).ConfigureAwait(false);
                    await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(file) { UseShellExecute = true })?.Dispose();
                    package.AvailableUpdate = null;
                    PostUpdate(result, status: "installed");
                }
                catch (Exception ex) when (ex is HttpRequestException || ex is IOException || ex is UnauthorizedAccessException
                    || ex is InvalidOperationException || ex is System.ComponentModel.Win32Exception || ex is TaskCanceledException)
                {
                    await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                    PostUpdate(result, status: "error", message: ex.Message);
                    ActivityLog.TryLogError("GhostCoder", $"Update failed: {ex.Message}");
                }
            }).FileAndForget("GhostCoder/CheckForUpdates");
        }

        private void PostUpdate(UpdateChecker.Result result, string? status = null, string? message = null)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var msg = new JObject
            {
                ["type"] = "update",
                ["status"] = status ?? result.Status,
                ["current"] = result.Current,
            };
            if (status == null && result.CanInstall) msg["canInstall"] = true;
            if (result.Latest != null) msg["latest"] = result.Latest;
            if (result.Url != null) msg["url"] = result.Url;
            string? err = message ?? result.Message;
            if (err != null) msg["message"] = err;
            Post(msg);
        }

        private static void OpenUpdateUrl(string? url)
        {
            if (!UpdateChecker.IsReleaseUrl(url)) return;
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url!) { UseShellExecute = true })?.Dispose();
            }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception || ex is InvalidOperationException)
            {
                ActivityLog.TryLogError("GhostCoder", $"Could not open the release page: {ex.Message}");
            }
        }

        // UI thread only: "Explain this line" answers by question, and the question being asked.
        private readonly Dictionary<string, string> _explained = new Dictionary<string, string>();
        private string? _explaining;

        /// <summary>
        /// "Explain this line": the line to type next, explained by the model (PROTOCOL.md, "lineExplanation"). The same
        /// line is asked only once; an answer for a step that is over is dropped.
        /// </summary>
        private void ExplainLine()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            var session = _session;
            var step = session?.CurrentStep;
            var cur = session?.CurrentStepState;
            var match = cur?.MatchResult;
            if (package == null || session == null || step == null || cur == null || match == null
                || session.State != SessionState.InProgress || cur.Kind != StepKind.Type) return;

            int stepIdx = session.CurrentStepIndex;
            var line = LineExplainer.CurrentLine(step.Code, match.TargetIndex);
            void Send(string status, string? key = null, string? value = null)
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                if (session.CurrentStepState != cur) return;
                var message = new JObject { ["type"] = "lineExplanation", ["stepIdx"] = stepIdx, ["line"] = line.Text, ["status"] = status };
                if (key != null) message[key] = value;
                Post(message);
            }

            package.JoinableTaskFactory.RunAsync(async () =>
            {
                string typed = match.Error ? LineExplainer.LineAt(await package.TypedInStepAsync(cur), match.ErrorAt).Text : string.Empty;
                string question = LineExplainer.BuildMessage(step.File ?? Path.GetFileName(cur.FilePath), step.Title, step.Explanation, step.Code, line, typed);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (_explaining == question) return;
                if (_explained.TryGetValue(question, out string? known))
                {
                    Send("ready", "text", known);
                    return;
                }
                _explaining = question;
                Send("loading");
                string? text = null;
                string? error = null;
                try
                {
                    text = await package.ExplainAsync(question, session.Agent, package.DisposalToken);
                    if (text.Length == 0) error = "The model gave no answer.";
                }
                catch (Exception ex) when (ex is InvalidOperationException || ex is AgentConfigException || ex is HttpRequestException
                    || ex is JsonException || ex is IOException || ex is UnauthorizedAccessException
                    || ex is System.ComponentModel.Win32Exception || ex is TaskCanceledException)
                {
                    error = ex is TaskCanceledException ? "The request timed out." : ex.Message;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (error == null) _explained[question] = text!;
                if (_explaining != question) return; // another line was asked meanwhile
                _explaining = null;
                if (error == null) Send("ready", "text", text);
                else Send("error", "message", error.Length > 300 ? error.Substring(0, 300) : error);
            }).FileAndForget("GhostCoder/PanelExplain");
        }

        /// <summary>The coding agents and whether our bridge is in their config (PROTOCOL.md, "agents").</summary>
        private void PostAgents()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            string? busy = _agentBusy;
            var errors = new Dictionary<string, string>(_agentErrors);
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                var list = new JArray(GhostCoderPackage.CreateAgentConnections().List().Select(a =>
                {
                    var j = a.ToJson();
                    if (j["error"] == null && errors.TryGetValue(a.Id, out string? error)) j["error"] = error;
                    return j;
                }));
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                Post(new JObject { ["type"] = "agents", ["agents"] = list, ["busy"] = busy });
            }).FileAndForget("GhostCoder/PanelAgents");
        }

        // Raised on a background thread after the history file was written.
        private void OnHistoryChanged()
        {
            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                PostHistory();
            }).FileAndForget("GhostCoder/PanelHistoryChanged");
        }

        /// <summary>Recent plans (PROTOCOL.md, "history"); the file is shared with VS Code.</summary>
        private void PostHistory()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null || !_ready) return;
            var folders = package.OpenFolders();
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                JObject message;
                try
                {
                    message = HistoryStore.Message(HistoryStore.Load(), folders);
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogError("GhostCoder", $"Could not read the history: {ex.Message}");
                    return;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                Post(message);
            }).FileAndForget("GhostCoder/PanelHistory");
        }

        /// <summary>The lines the user mistyped (PROTOCOL.md, "mistakes"); the file is shared with VS Code. Safe from any thread.</summary>
        private void PostMistakes()
        {
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                JObject message;
                try
                {
                    message = MistakeStore.Message(MistakeStore.Load());
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogWarning("GhostCoder", $"Could not read the mistyped lines: {ex.Message}");
                    return;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                Post(message);
            }).FileAndForget("GhostCoder/PanelMistakes");
        }

        /// <summary>Runs something the user clicked and shows the problem it returns, if any.</summary>
        private void Try(Func<GhostCoderPackage, System.Threading.Tasks.Task<JObject?>> action)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                JObject? problem = await action(package);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (problem != null) Post(problem);
            }).FileAndForget("GhostCoder/PanelAction");
        }

        private static JObject? Problem(string? message) => message == null ? null : new JObject { ["type"] = "error", ["message"] = message };

        /// <summary>"Again": start a recent plan from the beginning, or tell why it can't be (with optional git reset action).</summary>
        private void Replay(string id)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                JObject? problem = await package.ReplayAsync(id);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (problem != null) Post(problem);
            }).FileAndForget("GhostCoder/PanelReplay");
        }

        private void ReplayReset(string id)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                JObject? problem = await package.ResetAndReplayAsync(id);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (problem != null) Post(problem);
            }).FileAndForget("GhostCoder/PanelReplayReset");
        }

        private void ResumePlan(string id)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                JObject? problem = await package.ResumePlanAsync(id);
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (problem != null) Post(problem);
            }).FileAndForget("GhostCoder/PanelResumePlan");
        }

        /// <summary>The models the API key can use, for the model picker (PROTOCOL.md, "models").</summary>
        private void PostModels()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null || !_ready) return;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                var message = new JObject { ["type"] = "models" };
                try
                {
                    message["models"] = await package.ListModelsAsync(System.Threading.CancellationToken.None);
                }
                catch (Exception ex) when (ex is InvalidOperationException || ex is System.Net.Http.HttpRequestException || ex is JsonException || ex is System.Threading.Tasks.TaskCanceledException)
                {
                    message["models"] = new JArray();
                    message["error"] = ex.Message.Length > 200 ? ex.Message.Substring(0, 200) : ex.Message;
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                Post(message);
            }).FileAndForget("GhostCoder/PanelModels");
        }

        /// <summary>The connected agents' plan limits: the last answer right away, a new one when it is old (or forced).</summary>
        private void PostUsage(bool force)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null || !_ready) return;
            if (_lastUsage != null) Post(_lastUsage);
            if (_usageRunning || (!force && _lastUsage != null && DateTime.UtcNow - _lastUsageAt < UsageEvery)) return;
            _usageRunning = true;
            string? first = _session?.Agent;
            var order = package.AgentOrder;
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                JObject? message = null;
                try
                {
                    await System.Threading.Tasks.TaskScheduler.Default;
                    string userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                    var agents = GhostCoderPackage.CreateAgentConnections().List();
                    message = AgentUsage.Message(agents, new ProcessAgentCli(userHome), userHome, first, DateTimeOffset.UtcNow, order);
                }
                finally
                {
                    await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                    _usageRunning = false;
                    if (message != null)
                    {
                        _lastUsage = message;
                        _lastUsageAt = DateTime.UtcNow;
                        Post(message);
                    }
                }
            }).FileAndForget("GhostCoder/PanelUsage");
        }

        /// <summary>Connect / Disconnect from the panel: the only place that changes an agent's config.</summary>
        private void ChangeAgent(string id, bool connect)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var package = _package;
            if (package == null || _agentBusy != null) return;
            _agentBusy = id;
            _agentErrors.Remove(id);
            package.JoinableTaskFactory.RunAsync(async () =>
            {
                await System.Threading.Tasks.TaskScheduler.Default;
                string? error = null;
                try
                {
                    if (connect) package.EnsureBridgeInstalled();
                    var agents = GhostCoderPackage.CreateAgentConnections();
                    var status = connect ? agents.Connect(id) : agents.Disconnect(id);
                    ActivityLog.TryLogInformation("GhostCoder", $"{status.Name}: {status.State} ({status.File})");
                }
                catch (Exception ex) when (ex is AgentConfigException || ex is IOException || ex is UnauthorizedAccessException
                    || ex is System.ComponentModel.Win32Exception)
                {
                    error = ex.Message;
                    ActivityLog.TryLogError("GhostCoder", $"Could not {(connect ? "connect" : "disconnect")} {id}: {ex.Message}");
                }
                await package.JoinableTaskFactory.SwitchToMainThreadAsync();
                _agentBusy = null;
                if (error != null) _agentErrors[id] = error;
                else package.RememberAgent(id, connect);
                PostAgents();
                PostUsage(true);
            }).FileAndForget("GhostCoder/ChangeAgent");
        }

        private void PostState()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            Post(BuildState());
        }

        private JObject BuildState()
        {
            if (_planCts != null)
            {
                return new JObject { ["type"] = "state", ["phase"] = "preparing", ["prompt"] = _preparingTask, ["steps"] = new JArray() };
            }

            var session = _session;
            if (session == null || session.State == SessionState.Idle)
            {
                return new JObject { ["type"] = "state", ["phase"] = "idle", ["steps"] = new JArray() };
            }

            string phase = session.State switch
            {
                SessionState.InProgress => "in_progress",
                SessionState.Finished => "finished",
                _ => "stopped"
            };

            bool finished = session.State == SessionState.Finished;
            var cur = session.CurrentStepState;
            var match = cur?.Kind == StepKind.Type ? cur.MatchResult : null;

            var steps = new JArray(session.Plan.Steps.Select((s, i) => new JObject
            {
                ["kind"] = s.Kind.ToWire(),
                ["file"] = s.File,
                ["title"] = s.Title,
                ["explanation"] = s.Explanation,
                ["code"] = s.Code,
                ["done"] = finished || i < session.CurrentStepIndex,
                ["skipped"] = s.Skipped
            }));

            var state = new JObject
            {
                ["type"] = "state",
                ["phase"] = phase,
                ["prompt"] = session.Plan.Task,
                ["summary"] = session.Plan.Summary,
                ["agent"] = session.Agent,
                ["stepIdx"] = session.CurrentStepIndex,
                ["ghostMode"] = session.GhostMode.ToString().ToLowerInvariant(),
                ["recall"] = session.Recall,
                ["steps"] = steps,
                ["progress"] = match?.TargetIndex ?? 0,
                ["error"] = match?.Error ?? false,
                ["accepted"] = cur?.AcceptedChars ?? 0,
                ["wrongPlace"] = cur?.WrongPlaceWarning ?? false,
                ["canResume"] = session.CanResume
            };

            if (finished)
            {
                _finishedAt ??= DateTime.UtcNow;
                var resultObj = new JObject
                {
                    ["secs"] = session.LastRunResult?.Secs ?? (int)(_finishedAt.Value - session.Stats.StartedAt).TotalSeconds,
                    ["errors"] = session.Stats.Errors,
                    ["skipped"] = session.Stats.Skipped,
                    ["wpm"] = session.LastRunResult?.Wpm ?? 0
                };
                if (session.PrevResult != null) resultObj["prev"] = session.PrevResult.ToJson();
                state["result"] = resultObj;
            }
            else
            {
                _finishedAt = null;
            }

            return state;
        }

        #endregion

        #region Panel -> editor

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            JObject message;
            try
            {
                message = JObject.Parse(e.WebMessageAsJson);
            }
            catch (JsonException)
            {
                return;
            }

            string type = message["type"]?.ToString() ?? string.Empty;
            var session = _session;

            switch (type)
            {
                case "ready":
                    _ready = true;
                    PostHostInfo();
                    PostState();
                    PostStats();
                    PostSkins();
                    PostAgents();
                    PostUsage(false);
                    PostHistory();
                    PostMistakes();
                    PostAvailableUpdate();
                    break;
                case "explainLine":
                    ExplainLine();
                    break;
                case "replay":
                    if (message["id"]?.Type == JTokenType.String) Replay((string)message["id"]!);
                    break;
                case "replayReset":
                    if (message["id"]?.Type == JTokenType.String) ReplayReset((string)message["id"]!);
                    break;
                case "resume":
                    RunInBackground(() => session?.ResumeStoppedAsync());
                    break;
                case "resumePlan":
                    if (message["id"]?.Type == JTokenType.String) ResumePlan((string)message["id"]!);
                    break;
                case "prev":
                    RunInBackground(() => session?.PreviousStepAsync());
                    break;
                case "setSkin":
                    SaveSetting("skin", message["id"]?.ToString() ?? string.Empty);
                    break;
                case "setTheme":
                    string theme = message["id"]?.ToString() ?? string.Empty;
                    if (!SkinLibrary.IsValidId(theme)) break;
                    _activeTheme = theme;
                    (Window.GetWindow(this) as GhostCoderWindow)?.ApplyTheme(theme);
                    SaveSetting("theme", theme);
                    break;
                case "setSky":
                    SaveSetting("sky", message["id"]?.ToString() ?? string.Empty);
                    break;
                case "setLang":
                    string langId = message["id"]?.ToString() ?? string.Empty;
                    if (langId == "en" || langId == "tr") SaveSetting("lang", langId);
                    break;
                case "openSkinsFolder":
                    OpenSkinsFolder();
                    break;
                case "checkUpdates":
                    RunUpdateCheck(install: false);
                    break;
                case "installUpdate":
                    RunUpdateCheck(install: true);
                    break;
                case "setAutoUpdate":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetAutoUpdate((bool)message["value"]!);
                    break;
                case "openUpdate":
                    OpenUpdateUrl(message["url"]?.ToString());
                    break;
                case "connectAgent":
                case "disconnectAgent":
                    if (message["id"]?.Type == JTokenType.String) ChangeAgent((string)message["id"]!, type == "connectAgent");
                    break;
                case "generate":
                    StartFromTask(message["task"]?.ToString() ?? string.Empty);
                    break;
                case "cancel":
                    _planCts?.Cancel();
                    break;
                case "stop":
                    if (_planCts != null) _planCts.Cancel();
                    else RunInBackground(() => session?.StopAsync("Stopped from the panel"));
                    break;
                case "skip":
                    RunInBackground(() => session?.SkipCurrentStepAsync());
                    break;
                case "mode":
                    session?.CycleGhostMode();
                    break;
                case "check":
                    var path = session?.CurrentStepState?.FilePath;
                    if (session?.CurrentStep?.Kind == StepKind.Run) RunInBackground(() => session.CommandDoneAsync());
                    else if (path != null) RunInBackground(() => session!.OnFileCreatedOrDeletedAsync(path));
                    break;
                case "focusEditor":
                    RunInBackground(() => _package?.FocusCurrentStepFileAsync());
                    break;
                case "copyPath":
                    var step = session?.CurrentStep;
                    var copy = step?.Kind == StepKind.Run ? step.Code : step?.File ?? session?.CurrentStepState?.FilePath;
                    if (string.IsNullOrEmpty(copy)) break;
                    bool copied = true;
                    try
                    {
                        Clipboard.SetText(copy);
                    }
                    catch (System.Runtime.InteropServices.ExternalException)
                    {
                        // Another program holds the clipboard open; the user can simply click again.
                        copied = false;
                    }
                    Post(new JObject { ["type"] = "copied", ["ok"] = copied });
                    break;
                case "openTerminal":
                    if (_package?.OpenTerminal() == false) Post(Problem("Couldn't open the terminal. Use any terminal in the project folder.")!);
                    break;
                case "practice":
                    Try(async p => Problem(await p.PracticeAsync()));
                    break;
                case "clearMistakes":
                    Try(async p => Problem(await p.ClearMistakesAsync()));
                    break;
                case "sharePlan":
                    if (message["id"]?.Type == JTokenType.String) Try(async p => Problem(await p.SharePlanAsync((string)message["id"]!)));
                    break;
                case "openPlanFile":
                    Try(p => p.OpenPlanFileAsync());
                    break;
                case "setEditorGuide":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetEditorGuide((bool)message["value"]!);
                    break;
                case "setShareMistakes":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetShareMistakes((bool)message["value"]!);
                    break;
                case "saveApiKey":
                    _package?.SaveApiKey(message["key"]?.ToString() ?? string.Empty);
                    break;
                case "setDisableConflicting":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetDisableConflictingFeatures((bool)message["value"]!);
                    break;
                case "setGhostMode":
                    if (message["mode"]?.Type == JTokenType.String
                        && Enum.TryParse((string)message["mode"]!, true, out GhostMode ghostMode) && Enum.IsDefined(typeof(GhostMode), ghostMode))
                        _package?.SetGhostMode(ghostMode);
                    break;
                case "setTabAccept":
                    if (message["mode"]?.Type == JTokenType.String
                        && Enum.TryParse((string)message["mode"]!, true, out TabAcceptMode tabMode) && Enum.IsDefined(typeof(TabAcceptMode), tabMode))
                        _package?.SetTabAcceptMode(tabMode);
                    break;
                case "listModels":
                    PostModels();
                    break;
                case "setModel":
                    if (message["id"]?.Type == JTokenType.String) _package?.SetModel((string)message["id"]!);
                    break;
                case "setEffort":
                    if (message["value"]?.Type == JTokenType.String) _package?.SetEffort((string)message["value"]!);
                    break;
                case "setRecallMode":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetRecallMode((bool)message["value"]!);
                    break;
                case "setSaveAfterEveryLine":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetSaveAfterEveryLine((bool)message["value"]!);
                    break;
                case "setOpenOnStartup":
                    if (message["value"]?.Type == JTokenType.Boolean) _package?.SetOpenOnStartup((bool)message["value"]!);
                    break;
                case "setAlwaysOnTop":
                    if (message["value"]?.Type == JTokenType.Boolean && _windowMode) _package?.SetAlwaysOnTop((bool)message["value"]!);
                    break;
                case "resizeWindow":
                    var window = Window.GetWindow(this) as GhostCoderWindow;
                    if (IsNumber(message["width"])) window?.SetContentWidth((double)message["width"]!);
                    if (IsNumber(message["height"])) window?.SetContentHeight((double)message["height"]!);
                    window?.SetCards(IsNumber(message["mainHeight"]) ? (double)message["mainHeight"]! : 0,
                        IsNumber(message["sideHeight"]) ? (double)message["sideHeight"]! : 0);
                    break;
                case "dragWindow":
                    (Window.GetWindow(this) as GhostCoderWindow)?.BeginDrag();
                    break;
                case "closeWindow":
                    Window.GetWindow(this)?.Hide();
                    break;
                case "usageWarning":
                    // A plan limit nearly reached (the panel shows it too): a status bar line, readable while the panel is hidden.
                    if (message["message"]?.Type == JTokenType.String
                        && Package.GetGlobalService(typeof(Microsoft.VisualStudio.Shell.Interop.SVsStatusbar)) is Microsoft.VisualStudio.Shell.Interop.IVsStatusbar bar)
                    {
                        string text = (string)message["message"]!;
                        bar.SetText("Ghost Coder: " + (text.Length > 300 ? text.Substring(0, 300) : text));
                    }
                    break;
            }
        }

        private static bool IsNumber(JToken? t) => t != null && (t.Type == JTokenType.Integer || t.Type == JTokenType.Float);

        private void StartFromTask(string task)
        {
            if (_package == null || _planCts != null || string.IsNullOrWhiteSpace(task)) return;

            var cts = new CancellationTokenSource();
            _planCts = cts;
            _preparingTask = task;
            PostState();

            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                string? error;
                try
                {
                    error = await _package.StartFromTaskAsync(task, cts.Token);
                }
                finally
                {
                    await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                    _planCts = null;
                    _preparingTask = null;
                    cts.Dispose();
                    PostState();
                }

                if (error != null) Post(new JObject { ["type"] = "error", ["message"] = error });
            }).FileAndForget("GhostCoder/StartFromTask");
        }

        private static void RunInBackground(Func<System.Threading.Tasks.Task?> action)
        {
            GhostCoderPackage.Jtf.RunAsync(async () =>
            {
                var task = action();
                if (task != null) await task;
            }).FileAndForget("GhostCoder/Panel");
        }

        #endregion
    }
}
