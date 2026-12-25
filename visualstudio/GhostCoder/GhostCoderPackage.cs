using System;
using System.Collections.Generic;
using System.ComponentModel.Design;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using EnvDTE;
using EnvDTE80;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.ComponentModelHost;
using Microsoft.VisualStudio.Editor;
using Microsoft.VisualStudio.Settings;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.Shell.Settings;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.TextManager.Interop;
using Microsoft.VisualStudio.Threading;
using GhostCoder.Core.Agents;
using GhostCoder.Core.Mcp;
using GhostCoder.Core.Models;
using GhostCoder.Core.Planning;
using GhostCoder.Core.Security;
using GhostCoder.Core.Session;
using GhostCoder.Core.Skins;
using GhostCoder.Core.Stats;
using GhostCoder.Core.Updates;
using GhostCoder.Editor;
using GhostCoder.Services;
using GhostCoder.UI;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Task = System.Threading.Tasks.Task;

namespace GhostCoder
{
    [PackageRegistration(UseManagedResourcesOnly = true, AllowsBackgroundLoading = true)]
    [Guid(GhostCoderPackage.PackageGuidString)]
    [ProvideMenuResource("Menus.ctmenu", 1)]
    [ProvideAutoLoad(UIContextGuids80.SolutionExists, PackageAutoLoadFlags.BackgroundLoad)]
    [ProvideAutoLoad(UIContextGuids80.NoSolution, PackageAutoLoadFlags.BackgroundLoad)]
    public sealed class GhostCoderPackage : AsyncPackage
    {
        public const string PackageGuidString = "afc43c2f-adde-41ea-bd64-d4a332a847d0";
        public static readonly Guid CommandSetGuid = new Guid("b91f06f7-b244-4846-a4c3-b3c959714eb1");

        public const int CmdidShowToolWindow = 0x0100;
        public const int CmdidStart = 0x0101;
        public const int CmdidSkip = 0x0102;
        public const int CmdidCycleHint = 0x0103;
        public const int CmdidStop = 0x0104;

        private const string SettingsCollection = "GhostCoder";
        private const string ApiKeyProperty = "AnthropicApiKey";
        private const string DisableConflictingFeaturesProperty = "DisableConflictingFeatures";
        private const string WindowPositionProperty = "PanelWindowPosition";
        private const string OpenOnStartupProperty = "OpenPanelOnStartup";
        private const string AlwaysOnTopProperty = "PanelAlwaysOnTop";
        private const string AutoUpdateProperty = "AutoUpdate";
        private const string GhostModeProperty = "GhostMode";
        private const string TabAcceptModeProperty = "TabAcceptMode";
        private const string RecallModeProperty = "RecallMode";
        private const string SaveAfterEveryLineProperty = "SaveAfterEveryLine";
        private const string ModelProperty = "ApiModel";
        private const string AgentOrderProperty = "AgentOrder";
        private const string EffortProperty = "ApiEffort";
        private const string EditorGuideProperty = "EditorGuide";
        private const string ShareMistakesProperty = "ShareMistakes";

        private static readonly string[] ExcludedDirectories = { ".git", ".vs", "bin", "obj", "node_modules", "packages", "TestResults" };
        private const int MaxProjectFiles = 400;

        public static GhostCoderPackage? Instance { get; private set; }

        /// <summary>
        /// For fire-and-forget work (editor parts, the panel): the package's factory, whose tasks Visual Studio waits for
        /// or cancels on shutdown, unlike ThreadHelper's (VSSDK007). ThreadHelper's only before the package is loaded.
        /// </summary>
        internal static JoinableTaskFactory Jtf => Instance?.JoinableTaskFactory ?? ThreadHelper.JoinableTaskFactory;

        public GhostSession? ActiveSession { get; private set; }

        /// <summary>"127.0.0.1:port" once the MCP server runs; read by the tool window when it opens.</summary>
        public string? McpEndpoint { get; private set; }

        /// <summary>Turn off IntelliSense, inline suggestions and brace completion while a session runs.</summary>
        public bool DisableConflictingFeatures { get; private set; } = true;

        /// <summary>Show the panel window (without the focus) when Visual Studio starts.</summary>
        public bool OpenOnStartup { get; private set; } = true;

        /// <summary>Look for a newer GitHub Release when Visual Studio starts (it is only installed when the user says so).</summary>
        public bool AutoUpdate { get; private set; } = true;

        /// <summary>The newer version found at the start, for the panel's banner; null: none.</summary>
        public UpdateChecker.Result? AvailableUpdate { get; set; }

        /// <summary>Recall mode: a plan started again gets fewer hints with every run (off by default).</summary>
        public bool RecallMode { get; private set; }

        /// <summary>The guide in the editor: the step above the line (Why?, Back, Skip, Hint), the ghost in the margin, the hover.</summary>
        public bool EditorGuide { get; private set; } = true;

        /// <summary>Save the file after each correctly typed line during a session (on by default).</summary>
        public bool SaveAfterEveryLine { get; private set; } = true;

        /// <summary>The model Generate plan asks (API-key mode); the panel's picker changes it.</summary>
        public string Model { get; private set; } = LlmClient.DefaultModel;

        /// <summary>The effort level for it, or empty: the model's own default.</summary>
        public string Effort { get; private set; } = string.Empty;

        /// <summary>Ids of the connected agents in the order the user connected them (the panel's plan limits follow it).</summary>
        public IReadOnlyList<string> AgentOrder { get; private set; } = new string[0];

        /// <summary>The hint mode the user chose (a recall run may show less while it lasts).</summary>
        private GhostMode _chosenGhostMode = GhostMode.Line;

        /// <summary>What pressing Tab completes during a typing step (line / word / off).</summary>
        public TabAcceptMode TabAcceptMode { get; private set; } = TabAcceptMode.Line;

        /// <summary>The panel window stays above every app; off: only above Visual Studio (its owner).</summary>
        public bool AlwaysOnTop { get; private set; }

        public event Action? SettingsChanged;

        /// <summary>Raised (on any thread) after a session was added to the stats file.</summary>
        public event Action? StatsChanged;
        /// <summary>A plan was added to ~/.ghost-coder/history.json (the panel lists the recent plans).</summary>
        public event Action? HistoryChanged;
        /// <summary>~/.ghost-coder/mistakes.json changed (the lines the user mistyped).</summary>
        public event Action? MistakesChanged;

        private VsEditorHost? _editorHost;
        private IVsEditorAdaptersFactoryService? _adapters;
        private McpServer? _mcpServer;
        private DTE2? _dte;
        private SolutionEvents? _solutionEvents; // must be kept alive or DTE drops the handlers
        private WritableSettingsStore? _settings;
        private GhostCoderWindow? _panelWindow;
        private string? _windowRegistryFile;
        private FileSystemWatcher? _fileStepWatcher;
        private string? _watchedFilePath;

        protected override async Task InitializeAsync(CancellationToken cancellationToken, IProgress<ServiceProgressData> progress)
        {
            await base.InitializeAsync(cancellationToken, progress);
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);

            _settings = new ShellSettingsManager(this).GetWritableSettingsStore(SettingsScope.UserSettings);
            if (!_settings.CollectionExists(SettingsCollection)) _settings.CreateCollection(SettingsCollection);
            DisableConflictingFeatures = _settings.GetBoolean(SettingsCollection, DisableConflictingFeaturesProperty, true);
            OpenOnStartup = _settings.GetBoolean(SettingsCollection, OpenOnStartupProperty, true);
            AlwaysOnTop = _settings.GetBoolean(SettingsCollection, AlwaysOnTopProperty, false);
            AutoUpdate = _settings.GetBoolean(SettingsCollection, AutoUpdateProperty, true);
            RecallMode = _settings.GetBoolean(SettingsCollection, RecallModeProperty, false);
            SaveAfterEveryLine = _settings.GetBoolean(SettingsCollection, SaveAfterEveryLineProperty, true);
            EditorGuide = _settings.GetBoolean(SettingsCollection, EditorGuideProperty, true);
            AgentOrder = _settings.GetString(SettingsCollection, AgentOrderProperty, string.Empty).Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            string model = _settings.GetString(SettingsCollection, ModelProperty, LlmClient.DefaultModel);
            Model = IsModelId(model) ? model : LlmClient.DefaultModel;
            string effort = _settings.GetString(SettingsCollection, EffortProperty, string.Empty);
            Effort = ModelCatalog.Efforts.Contains(effort) ? effort : string.Empty;

            _dte = await GetServiceAsync(typeof(DTE)) as DTE2;
            var componentModel = await GetServiceAsync(typeof(SComponentModel)) as IComponentModel;
            _adapters = componentModel?.GetService<IVsEditorAdaptersFactoryService>();

            if (_adapters != null)
            {
                _editorHost = new VsEditorHost(this, _adapters);
                ActiveSession = new GhostSession(_editorHost);
                if (Enum.TryParse(_settings.GetString(SettingsCollection, GhostModeProperty, string.Empty), true, out GhostMode mode))
                    ActiveSession.GhostMode = _chosenGhostMode = mode;
                if (Enum.TryParse(_settings.GetString(SettingsCollection, TabAcceptModeProperty, string.Empty), true, out TabAcceptMode tabMode))
                    ActiveSession.TabAcceptMode = TabAcceptMode = tabMode;
                ActiveSession.ShareMistakes = _settings.GetBoolean(SettingsCollection, ShareMistakesProperty, true);
                ActiveSession.SessionChanged += OnSessionChanged;
                ActiveSession.SessionEnded += OnSessionEnded;
            }

            if (_dte != null)
            {
                _solutionEvents = _dte.Events.SolutionEvents;
                _solutionEvents.Opened += RegisterMcpWindow;
                _solutionEvents.AfterClosing += RegisterMcpWindow;
            }

            if (await GetServiceAsync(typeof(IMenuCommandService)) is OleMenuCommandService commandService)
            {
                RegisterCommands(commandService);
            }

            // Published last: editor components look the session up through Instance.
            Instance = this;

            StartMcpServer();

            // Views opened before the package loaded need a first paint / suppression pass.
            _editorHost?.RefreshDecorations();

            // The package loads with Visual Studio (ProvideAutoLoad), so this is "when Visual Studio starts".
            if (OpenOnStartup) ShowPanel(activate: false);

            JoinableTaskFactory.RunAsync(async () =>
            {
                await Task.Delay(4000, cancellationToken).ConfigureAwait(false);
                await CheckForUpdateAtStartAsync(cancellationToken);
            }).FileAndForget("GhostCoder/AutoUpdate");
        }

        /// <summary>Only tells about a newer version: nothing is downloaded or opened before the user clicks Install.</summary>
        private async Task CheckForUpdateAtStartAsync(CancellationToken cancellationToken)
        {
            if (!AutoUpdate) return;
            var result = await UpdateChecker.CheckAsync(GhostCoderPanel.ExtensionVersionValue, flavor: "vs2026", cancellationToken: cancellationToken).ConfigureAwait(false);
            if (result.Status != "available") return;
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
            AvailableUpdate = result;
            if (_panelWindow != null) _panelWindow.Panel.PostAvailableUpdate();
            else if (_editorHost != null) await _editorHost.SetStatusBarMessageAsync($"Ghost Coder v{result.Latest} is available: open the panel to install it.");
        }

        private void RegisterCommands(OleMenuCommandService commandService)
        {
            commandService.AddCommand(new MenuCommand((s, e) => { ThreadHelper.ThrowIfNotOnUIThread(); ShowPanel(); }, new CommandID(CommandSetGuid, CmdidShowToolWindow)));
            commandService.AddCommand(new MenuCommand((s, e) => { ThreadHelper.ThrowIfNotOnUIThread(); PromptAndStartSession(); }, new CommandID(CommandSetGuid, CmdidStart)));
            commandService.AddCommand(new MenuCommand((s, e) => RunInBackground(() => ActiveSession?.SkipCurrentStepAsync()), new CommandID(CommandSetGuid, CmdidSkip)));
            commandService.AddCommand(new MenuCommand((s, e) => ActiveSession?.CycleGhostMode(), new CommandID(CommandSetGuid, CmdidCycleHint)));
            commandService.AddCommand(new MenuCommand((s, e) => RunInBackground(() => ActiveSession?.StopAsync("Stopped by user")), new CommandID(CommandSetGuid, CmdidStop)));
        }

        private void RunInBackground(Func<Task?> action)
        {
            JoinableTaskFactory.RunAsync(async () =>
            {
                Task? task = action();
                if (task != null) await task;
            }).FileAndForget("GhostCoder/Command");
        }

        /// <summary>
        /// Shows the panel's floating window (created on first use, again after Alt+F4). <paramref name="activate"/>
        /// false: an agent started a plan, so the window appears without taking the keyboard from the editor.
        /// </summary>
        public GhostCoderWindow ShowPanel(bool activate = true)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_panelWindow == null)
            {
                var owner = System.Windows.Application.Current?.MainWindow;
                var window = new GhostCoderWindow { Owner = owner, Topmost = AlwaysOnTop };
                window.PlaceInitially(owner, LoadWindowPosition());
                window.Closed += (s, e) => { if (_panelWindow == window) _panelWindow = null; };
                _panelWindow = window;
            }
            if (!_panelWindow.IsVisible)
            {
                _panelWindow.ShowActivated = activate;
                _panelWindow.Show();
            }
            else if (activate)
            {
                _panelWindow.Activate();
            }
            return _panelWindow;
        }

        /// <summary>Ctrl+Alt+G: opens the panel with the task box focused.</summary>
        public void PromptAndStartSession()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ShowPanel().Panel.FocusTask();
        }

        /// <summary>Panel "Back to editor": bring the current step's file to the front.</summary>
        public async Task FocusCurrentStepFileAsync()
        {
            string? path = ActiveSession?.CurrentStepState?.FilePath;
            if (_editorHost == null || string.IsNullOrEmpty(path)) return;
            await _editorHost.OpenFileAsync(path!);
        }

        #region Settings

        public void SetDisableConflictingFeatures(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            DisableConflictingFeatures = value;
            _settings?.SetBoolean(SettingsCollection, DisableConflictingFeaturesProperty, value);
            ConflictingFeatureSuppressor.RefreshAll();
            SettingsChanged?.Invoke();
        }

        /// <summary>The panel's hint mode picker: the running session and the next ones (kept across restarts).</summary>
        public void SetGhostMode(GhostMode mode)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _chosenGhostMode = mode;
            _settings?.SetString(SettingsCollection, GhostModeProperty, mode.ToString());
            ActiveSession?.SetGhostMode(mode);
            SettingsChanged?.Invoke();
        }

        public void SetTabAcceptMode(TabAcceptMode mode)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            TabAcceptMode = mode;
            _settings?.SetString(SettingsCollection, TabAcceptModeProperty, mode.ToString());
            if (ActiveSession != null) ActiveSession.TabAcceptMode = mode;
            SettingsChanged?.Invoke();
        }

        private static bool IsModelId(string? id) => id != null && System.Text.RegularExpressions.Regex.IsMatch(id, "^[A-Za-z0-9._-]{1,80}$");

        public void SetModel(string id)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (!IsModelId(id)) return;
            Model = id;
            _settings?.SetString(SettingsCollection, ModelProperty, id);
            SettingsChanged?.Invoke();
        }

        /// <summary>An effort level, or empty for the model's own default; anything else is ignored.</summary>
        public void SetEffort(string value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (value.Length > 0 && !ModelCatalog.Efforts.Contains(value)) return;
            Effort = value;
            _settings?.SetString(SettingsCollection, EffortProperty, value);
            SettingsChanged?.Invoke();
        }

        /// <summary>The models the API key can use (the panel's model picker); empty without a key.</summary>
        public async Task<JArray> ListModelsAsync(CancellationToken cancellationToken)
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
            string? apiKey = LoadApiKey();
            await TaskScheduler.Default;
            return string.IsNullOrEmpty(apiKey) ? new JArray() : await ModelCatalog.ListAsync(apiKey!, cancellationToken).ConfigureAwait(false);
        }

        /// <summary>Remembers that the user connected (or disconnected) an agent: a new one goes last.</summary>
        public void RememberAgent(string id, bool connected)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var order = AgentOrder.Where(x => x != id).ToList();
            if (connected) order.Add(id);
            AgentOrder = order;
            _settings?.SetString(SettingsCollection, AgentOrderProperty, string.Join(",", order));
        }

        public void SetRecallMode(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            RecallMode = value;
            _settings?.SetBoolean(SettingsCollection, RecallModeProperty, value);
            SettingsChanged?.Invoke();
        }

        public void SetSaveAfterEveryLine(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            SaveAfterEveryLine = value;
            _settings?.SetBoolean(SettingsCollection, SaveAfterEveryLineProperty, value);
            SettingsChanged?.Invoke();
        }

        public void SetEditorGuide(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            EditorGuide = value;
            _settings?.SetBoolean(SettingsCollection, EditorGuideProperty, value);
            _editorHost?.RefreshDecorations();
            SettingsChanged?.Invoke();
        }

        /// <summary>Whether ghost_coder_status names the lines of an agent's plan the user mistyped.</summary>
        public void SetShareMistakes(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (ActiveSession != null) ActiveSession.ShareMistakes = value;
            _settings?.SetBoolean(SettingsCollection, ShareMistakesProperty, value);
            SettingsChanged?.Invoke();
        }

        public void SetOpenOnStartup(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            OpenOnStartup = value;
            _settings?.SetBoolean(SettingsCollection, OpenOnStartupProperty, value);
            SettingsChanged?.Invoke();
        }

        public void SetAutoUpdate(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            AutoUpdate = value;
            _settings?.SetBoolean(SettingsCollection, AutoUpdateProperty, value);
            SettingsChanged?.Invoke();
        }

        public void SetAlwaysOnTop(bool value)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            AlwaysOnTop = value;
            _settings?.SetBoolean(SettingsCollection, AlwaysOnTopProperty, value);
            if (_panelWindow != null) _panelWindow.Topmost = value;
            SettingsChanged?.Invoke();
        }

        /// <summary>Where the user last left the panel window ("left,top" in WPF units).</summary>
        public void SaveWindowPosition(double left, double top)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _settings?.SetString(SettingsCollection, WindowPositionProperty,
                string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:0},{1:0}", left, top));
        }

        private System.Windows.Point? LoadWindowPosition()
        {
            string? text = _settings?.GetString(SettingsCollection, WindowPositionProperty, string.Empty);
            string[] parts = (text ?? string.Empty).Split(',');
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            return parts.Length == 2
                && double.TryParse(parts[0], System.Globalization.NumberStyles.Float, inv, out double left)
                && double.TryParse(parts[1], System.Globalization.NumberStyles.Float, inv, out double top)
                ? new System.Windows.Point(left, top)
                : (System.Windows.Point?)null;
        }

        public bool HasApiKey => !string.IsNullOrEmpty(LoadApiKey());

        /// <summary>Stores the key DPAPI-encrypted (current Windows user); an empty value removes it.</summary>
        public void SaveApiKey(string apiKey)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_settings == null) return;

            if (string.IsNullOrWhiteSpace(apiKey))
            {
                if (_settings.PropertyExists(SettingsCollection, ApiKeyProperty)) _settings.DeleteProperty(SettingsCollection, ApiKeyProperty);
            }
            else
            {
                _settings.SetString(SettingsCollection, ApiKeyProperty, SecureSecretStore.Protect(apiKey.Trim()));
            }
            SettingsChanged?.Invoke();
        }

        private string? LoadApiKey()
        {
            string? cipher = _settings?.GetString(SettingsCollection, ApiKeyProperty, string.Empty);
            string? key = string.IsNullOrEmpty(cipher) ? null : SecureSecretStore.Unprotect(cipher!);
            return !string.IsNullOrEmpty(key) ? key : Environment.GetEnvironmentVariable("ANTHROPIC_API_KEY");
        }

        #endregion

        #region Direct API mode (Ctrl+Alt+G)

        /// <summary>
        /// Asks Claude for a plan for <paramref name="task"/> in the active editor and starts the session.
        /// Returns an error message for the panel, or null on success.
        /// </summary>
        public async Task<string?> StartFromTaskAsync(string task, CancellationToken cancellationToken)
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);

            if (ActiveSession == null || _adapters == null) return "Ghost Coder is not initialized yet.";
            if (string.IsNullOrWhiteSpace(task)) return "Describe what you want to do first.";

            string? apiKey = LoadApiKey();
            if (string.IsNullOrEmpty(apiKey)) return "Set your Anthropic API key first (or the ANTHROPIC_API_KEY environment variable).";

            IWpfTextView? view = GetActiveTextView();
            string filePath = view != null ? SessionGate.GetFilePath(view) : string.Empty;
            if (view == null || string.IsNullOrEmpty(filePath)) return "Open a file in the editor first.";

            if (SecretFiles.IsSecret(filePath))
            {
                int send = VsShellUtilities.ShowMessageBox(this,
                    $"{Path.GetFileName(filePath)} looks like a file with passwords or keys. Its whole content would be sent to the Anthropic API with your task.\n\nSend it anyway?",
                    "Ghost Coder", OLEMSGICON.OLEMSGICON_WARNING, OLEMSGBUTTON.OLEMSGBUTTON_YESNO, OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_SECOND);
                if (send != (int)VSConstants.MessageBoxResult.IDYES) return null;
            }

            if (!await StopRunningAsync()) return null;

            var caret = view.Caret.Position.BufferPosition;
            int caretOffset = caret.Position;
            int cursorLine = caret.GetContainingLine().LineNumber;
            string selection = view.Selection.IsEmpty ? string.Empty : view.Selection.StreamSelectionSpan.GetText();
            string fileText = view.TextDataModel.DocumentBuffer.CurrentSnapshot.GetText();
            string languageId = view.TextDataModel.DocumentBuffer.ContentType.TypeName;
            string projectRoot = GetProjectRoot(filePath);
            var openFiles = _editorHost?.OtherOpenDocuments(filePath) ?? new List<(string Path, string Text)>();

            await TaskScheduler.Default;

            List<string> projectFiles = ListProjectFiles(projectRoot);
            var otherFiles = LlmClient.PickOtherFiles(openFiles.Select(f => (RelativeTo(projectRoot, f.Path), f.Text)));
            string userMessage = LlmClient.BuildUserMessage(
                RelativeTo(projectRoot, filePath), languageId, fileText, cursorLine, selection, task, projectFiles, otherFiles);

            Plan plan;
            try
            {
                // Checked like an agent's plan; one that does not fit the files goes back to the model once.
                var client = new LlmClient();
                plan = await client.GeneratePlanAsync(apiKey!, userMessage, model: Model, effort: Effort, cancellationToken: cancellationToken);
                var problems = await PlanValidator.ValidatePlanAsync(plan, projectRoot, filePath, Files, addMissing: true);
                if (problems.Count > 0)
                {
                    GhostOutputPane.WriteLine($"Plan does not fit the files, asking again: {string.Join("; ", problems)}");
                    await TaskScheduler.Default;
                    plan = await client.GeneratePlanAsync(apiKey!, LlmClient.BuildRetryMessage(userMessage, problems), model: Model, effort: Effort, cancellationToken: cancellationToken);
                    problems = await PlanValidator.ValidatePlanAsync(plan, projectRoot, filePath, Files, addMissing: true);
                    if (problems.Count > 0) return $"The plan does not fit your files, so it was not started. {problems[0]}";
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                return null;
            }
            catch (Exception ex) when (ex is InvalidOperationException || ex is HttpRequestException || ex is JsonException || ex is TaskCanceledException)
            {
                return ex is TaskCanceledException ? "The request timed out." : ex.Message;
            }

            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
            await ActiveSession.StartAsync(plan, projectRoot, filePath, caretOffset);
            return null;
        }

        /// <summary>Asks before a new session takes the place of the running one.</summary>
        private async Task<bool> StopRunningAsync()
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (ActiveSession?.State != SessionState.InProgress) return true;
            if (!Ask("A session is already running. Stop it and start a new one?", OLEMSGICON.OLEMSGICON_QUERY)) return false;
            await ActiveSession.StopAsync("Replaced by a new task.");
            return true;
        }

        /// <summary>A yes/no question; "no" is the default.</summary>
        private bool Ask(string question, OLEMSGICON icon)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            return VsShellUtilities.ShowMessageBox(this, question, "Ghost Coder", icon, OLEMSGBUTTON.OLEMSGBUTTON_YESNO, OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_SECOND)
                == (int)VSConstants.MessageBoxResult.IDYES;
        }

        /// <summary>What a plan is checked against: the open buffers, else the disk.</summary>
        private IFileProvider Files => _editorHost != null ? new OpenBufferFileProvider(_editorHost) : (IFileProvider)new DiskFileProvider();

        /// <summary>What the user typed in the current step so far (the document may not be saved).</summary>
        public async Task<string> TypedInStepAsync(ActiveStepState step)
        {
            string text = _editorHost == null ? string.Empty : await _editorHost.GetDocumentTextAsync(step.FilePath) ?? string.Empty;
            int start = Math.Min(step.Start, text.Length);
            return text.Substring(start, Math.Max(0, Math.Min(step.End, text.Length) - start));
        }

        /// <summary>
        /// The model's explanation of a line (LineExplainer): with the API key, else through a connected agent
        /// (AgentAsker; <paramref name="planAgent"/>, who made the running plan, comes first).
        /// Problems are InvalidOperationException, AgentConfigException, HttpRequestException, JsonException or a timeout.
        /// </summary>
        public async Task<string> ExplainAsync(string userMessage, string? planAgent, CancellationToken cancellationToken)
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);
            string? apiKey = LoadApiKey();
            string model = Model;
            string effort = Effort;
            await TaskScheduler.Default;
            string system = PromptTemplates.ExplainPrompt(SkinLibrary.SelectedLang(SkinLibrary.ReadSettings()) == "tr" ? "Turkish" : "English");
            if (!string.IsNullOrEmpty(apiKey))
            {
                return (await new LlmClient().AskAsync(apiKey!, system, userMessage, model, LineExplainer.MaxTokens, effort,
                    "The answer was cut off (max_tokens reached).", cancellationToken).ConfigureAwait(false)).Trim();
            }
            var cli = new ProcessAgentCli(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            var connected = CreateAgentConnections().List().Where(a => a.State == AgentState.Connected).Select(a => a.Id);
            string? asker = AgentAsker.Pick(connected, planAgent, AgentOrder, name => cli.Find(name) != null);
            if (asker == null)
            {
                throw new InvalidOperationException("Add your Anthropic API key (settings → Editor), or connect Claude Code, Codex, Gemini CLI or the Antigravity CLI (settings → Agents) to get explanations.");
            }
            return AgentAsker.Ask(cli, asker, system, userMessage, SkinLibrary.Home());
        }

        private IWpfTextView? GetActiveTextView()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_adapters == null || !(GetService(typeof(SVsTextManager)) is IVsTextManager textManager)) return null;
            if (textManager.GetActiveView(1, null, out IVsTextView vsView) != VSConstants.S_OK || vsView == null) return null;
            return _adapters.GetWpfTextView(vsView);
        }

        /// <summary>Solution folder when the file lives under it, otherwise the file's own folder.</summary>
        private string GetProjectRoot(string filePath)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            string fileDir = Path.GetDirectoryName(filePath) ?? string.Empty;
            string? solutionDir = SolutionFolder();
            return !string.IsNullOrEmpty(solutionDir) && PathValidator.IsSafePath(solutionDir!, filePath, out _)
                ? solutionDir!
                : fileDir;
        }

        private static List<string> ListProjectFiles(string root)
        {
            var result = new List<string>();
            if (!Directory.Exists(root)) return result;

            var pending = new Stack<string>();
            pending.Push(root);
            while (pending.Count > 0 && result.Count < MaxProjectFiles)
            {
                string dir = pending.Pop();
                try
                {
                    foreach (string file in Directory.EnumerateFiles(dir))
                    {
                        result.Add(RelativeTo(root, file));
                        if (result.Count >= MaxProjectFiles) break;
                    }
                    foreach (string sub in Directory.EnumerateDirectories(dir))
                    {
                        if (!ExcludedDirectories.Contains(Path.GetFileName(sub), StringComparer.OrdinalIgnoreCase)) pending.Push(sub);
                    }
                }
                catch (Exception ex) when (ex is UnauthorizedAccessException || ex is IOException)
                {
                    // Unreadable folder: the list is a hint for the model, keep going without it.
                }
            }

            result.Sort(StringComparer.OrdinalIgnoreCase);
            return result;
        }

        private static string RelativeTo(string root, string path)
        {
            string fullRoot = Path.GetFullPath(root).TrimEnd('\\', '/') + "\\";
            string fullPath = Path.GetFullPath(path);
            return fullPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)
                ? fullPath.Substring(fullRoot.Length).Replace('\\', '/')
                : fullPath;
        }

        #endregion

        #region MCP

        private void StartMcpServer()
        {
            try
            {
                _mcpServer = new McpServer(name: "ghost-coder-vs2026", version: GhostCoderPanel.ExtensionVersionValue ?? "0.13.0");
                _mcpServer.LogMessage += msg => GhostOutputPane.WriteLine(msg);

                _mcpServer.RegisterTool("ghost_coder_start", async (args, call) =>
                {
                    string? projectRoot = args["project_root"]?.ToString();
                    var stepsToken = args["steps"] as JArray;

                    if (stepsToken == null || stepsToken.Count == 0)
                    {
                        GhostOutputPane.WriteLine($"MCP ghost_coder_start rejected ({call.Client ?? "mcp"}): steps array is required.");
                        return new McpToolCallResult("Invalid plan: steps array is required.", true);
                    }

                    Plan plan;
                    try
                    {
                        plan = PlanNormalizer.Normalize(args);
                    }
                    catch (Exception ex)
                    {
                        GhostOutputPane.WriteLine($"MCP ghost_coder_start rejected ({call.Client ?? "mcp"}): {ex.Message}");
                        return new McpToolCallResult($"Invalid plan: {ex.Message}", true);
                    }

                    var errors = await PlanValidator.ValidatePlanAsync(plan, projectRoot, null, Files);
                    if (errors.Count > 0)
                    {
                        GhostOutputPane.WriteLine($"Plan rejected ({call.Client ?? "mcp"}): {string.Join("; ", errors)}");
                        return new McpToolCallResult($"The plan was NOT started. Fix these problems and call ghost_coder_start again:\n- {string.Join("\n- ", errors)}", true);
                    }

                    await JoinableTaskFactory.SwitchToMainThreadAsync();
                    if (ActiveSession?.State == SessionState.InProgress)
                    {
                        // A plan the user is still typing is never replaced. Rejected right away: the bridge gives up on a call
                        // after 60 seconds, so a question here could be answered too late.
                        string progress = $"step {ActiveSession.CurrentStepIndex + 1}/{ActiveSession.Plan.Steps.Count}";
                        GhostOutputPane.WriteLine($"Plan not started ({call.Client ?? "mcp"}): the user is still on {progress} of another plan.");
                        if (_editorHost != null)
                            await _editorHost.SetStatusBarMessageAsync($"Ghost Coder: {call.Client ?? "your agent"} sent a new plan. Stop the running one first, then ask for it again.");
                        return new McpToolCallResult(
                            $"The plan was NOT started: the user is still carrying out another Ghost Coder plan ({progress}). "
                            + "Do NOT edit any files. Tell the user to finish or stop the running plan, and send this plan again when they say so.", true);
                    }
                    if (ActiveSession != null)
                    {
                        // The agent's own name when it came through the bridge (X-Ghost-Client).
                        await ActiveSession.StartAsync(plan, projectRoot, agent: call.Client ?? "mcp");
                    }

                    GhostOutputPane.WriteLine($"Plan started ({call.Client ?? "mcp"}): {plan.Steps.Count} step(s) in {projectRoot ?? "(no root)"}");
                    ShowPanel(activate: false);

                    return new McpToolCallResult($"OK: the plan ({plan.Steps.Count} steps) was handed to the user in Visual Studio 2026. Do NOT edit files yourself.");
                });

                _mcpServer.RegisterTool("ghost_coder_status", args =>
                {
                    object status = ActiveSession != null ? ActiveSession.GetStatus() : new { state = "idle" };
                    return Task.FromResult(new McpToolCallResult(JsonConvert.SerializeObject(status, Formatting.Indented)));
                });

                _mcpServer.Start();
                McpEndpoint = $"127.0.0.1:{_mcpServer.Port}";
                GhostOutputPane.WriteLine($"MCP server listening on {McpEndpoint}");
                SettingsChanged?.Invoke();

                RegisterMcpWindow();
                InstallBridge();
            }
            catch (Exception ex)
            {
                McpEndpoint = null;
                GhostOutputPane.WriteLine($"MCP server failed to start: {ex.Message}");
                ActivityLog.TryLogError("GhostCoder", $"Error starting MCP server: {ex}");
            }
        }

        /// <summary>
        /// Copies the agent bridge from the VSIX (bridge\) to ~/.ghost-coder/bridge/, the fixed path agent configs
        /// point at, and writes ~/.ghost-coder/tools.json. In the background: file I/O only.
        /// </summary>
        private void InstallBridge()
        {
            JoinableTaskFactory.RunAsync(async () =>
            {
                await TaskScheduler.Default;
                try
                {
                    EnsureBridgeInstalled();
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogError("GhostCoder", $"Could not install the agent bridge: {ex.Message}");
                }
            }).FileAndForget("GhostCoder/InstallBridge");
        }

        private static string GhostCoderHome() =>
            Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");

        /// <summary>Installs or updates the bridge and tools.json (file I/O: call off the UI thread). Returns the exe path.</summary>
        public string EnsureBridgeInstalled()
        {
            string home = GhostCoderHome();
            string source = Path.Combine(Path.GetDirectoryName(typeof(GhostCoderPackage).Assembly.Location)!, "bridge");
            BridgeInstaller.WriteTools(home);
            var written = BridgeInstaller.Install(source, home);
            if (written.Count > 0) ActivityLog.TryLogInformation("GhostCoder", $"Agent bridge updated: {string.Join(", ", written)}");
            return BridgeInstaller.ExePath(home);
        }

        /// <summary>The agents' configs (Claude Code, Codex, ...) live in the real user folder, not GHOST_CODER_HOME.</summary>
        public static AgentConnections CreateAgentConnections()
        {
            string userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return new AgentConnections(userHome, BridgeInstaller.ExePath(GhostCoderHome()), new ProcessAgentCli(userHome));
        }

        /// <summary>
        /// Writes ~/.ghost-coder/windows/vs_&lt;pid&gt;.json so agents can find this VS instance.
        /// Re-run when a solution opens or closes, since "folders" is how agents pick the right window.
        /// </summary>
        private void RegisterMcpWindow()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_mcpServer == null || !_mcpServer.IsRunning) return;

            try
            {
                string home = Environment.GetEnvironmentVariable("GHOST_CODER_HOME")
                    ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ghost-coder");
                string windowsDir = Path.Combine(home, "windows");
                Directory.CreateDirectory(windowsDir);

                int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
                _windowRegistryFile = Path.Combine(windowsDir, $"vs_{pid}.json");

                string? solutionFolder = SolutionFolder();
                var data = new
                {
                    pid,
                    port = _mcpServer.Port,
                    token = _mcpServer.Token,
                    folders = string.IsNullOrEmpty(solutionFolder) ? new string[0] : new[] { solutionFolder },
                    updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    ide = "VisualStudio2026"
                };

                string json = JsonConvert.SerializeObject(data, Formatting.Indented);
                string tmp = $"{_windowRegistryFile}.{Guid.NewGuid():N}.tmp";
                try
                {
                    File.WriteAllText(tmp, json);
                    if (File.Exists(_windowRegistryFile))
                    {
                        File.Replace(tmp, _windowRegistryFile, null);
                    }
                    else
                    {
                        File.Move(tmp, _windowRegistryFile);
                    }
                }
                finally
                {
                    if (File.Exists(tmp))
                    {
                        try { File.Delete(tmp); } catch { }
                    }
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                ActivityLog.TryLogError("GhostCoder", $"Could not write the MCP window registry file: {ex.Message}");
            }
        }

        private string? SolutionFolder()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            string? solutionPath = _dte?.Solution?.FullName;
            return string.IsNullOrEmpty(solutionPath) ? null : Path.GetDirectoryName(solutionPath);
        }

        #endregion

        #region Session events

        /// <summary>Adds the ended session to ~/.ghost-coder/stats.json and its plan to history.json (both shared with VS Code) in the background.</summary>
        private void OnSessionEnded(SessionSummary summary)
        {
            var session = ActiveSession;
            JObject? planEntry = null;
            if (session != null) SaveMistakes(session);
            if (session?.Plan != null && session.Plan.Steps.Count > 0 && !session.Practice)
            {
                int done = summary.Outcome == "finished" ? session.Plan.Steps.Count : session.CurrentStepIndex;
                planEntry = HistoryStore.Entry(session.Plan, session.ProjectRoot, session.Agent, summary.Outcome, done,
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), session.HistoryId, session.PriorRuns,
                    session.LastRunResult ?? session.PrevResult);
            }
            if (session != null && session.Recall > 0) session.GhostMode = _chosenGhostMode; // the next plan starts in the chosen mode again
            if (planEntry != null)
            {
                JoinableTaskFactory.RunAsync(async () =>
                {
                    await TaskScheduler.Default;
                    try
                    {
                        await HistoryStore.RecordPlanAsync(planEntry);
                        HistoryChanged?.Invoke();
                    }
                    catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                    {
                        ActivityLog.TryLogError("GhostCoder", $"Could not save the plan to the history: {ex.Message}");
                    }
                }).FileAndForget("GhostCoder/History");
            }

            JoinableTaskFactory.RunAsync(async () =>
            {
                await TaskScheduler.Default;
                try
                {
                    var result = await StatsFile.RecordSessionAsync(summary);
                    StatsChanged?.Invoke();
                    if (result.MovedAside != null && _editorHost != null)
                    {
                        await _editorHost.ShowMessageAsync($"Ghost Coder: the stats file couldn't be read, so it was moved to {result.MovedAside} and a new one was started.", "warning");
                    }
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is StatsFileException)
                {
                    ActivityLog.TryLogError("GhostCoder", $"Could not save stats: {ex.Message}");
                }
            }).FileAndForget("GhostCoder/Stats");
        }

        /// <summary>Adds the ended session's mistyped lines to the list (MistakeStore) in the background.</summary>
        private void SaveMistakes(GhostSession session)
        {
            // Read now: the session object goes on with the next plan.
            var found = session.Struggles;
            var results = session.Practice ? session.PracticeResults() : null;
            if (found.Count == 0 && results == null) return;
            long at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            JoinableTaskFactory.RunAsync(async () =>
            {
                await TaskScheduler.Default;
                try
                {
                    await MistakeStore.UpdateAsync(lines => results != null ? MistakeStore.Settle(lines, results, at) : MistakeStore.Add(lines, found, at));
                    MistakesChanged?.Invoke();
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    ActivityLog.TryLogError("GhostCoder", $"Could not save the mistyped lines: {ex.Message}");
                }
            }).FileAndForget("GhostCoder/Mistakes");
        }

        /// <summary>"Practice" in the panel: the user's worst lines again, in a file of our own. Returns a problem for the panel, or null.</summary>
        public async Task<string?> PracticeAsync()
        {
            await TaskScheduler.Default;
            Plan? plan;
            try
            {
                plan = MistakeStore.PracticePlan(MistakeStore.Load());
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return $"Couldn't read the mistyped lines ({ex.Message}).";
            }
            if (plan == null) return "There is no mistyped line to practise.";
            if (ActiveSession == null || _editorHost == null) return "Ghost Coder is not ready yet.";
            if (!await StopRunningAsync()) return null;

            plan.Task = "Practise the lines I mistyped";
            string root = Path.Combine(GhostCoderHome(), "practice");
            string file = Path.Combine(root, plan.Steps[0].File!);
            try
            {
                await _editorHost.EmptyFileAsync(file);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return $"Couldn't prepare the practice file ({ex.Message}).";
            }
            await JoinableTaskFactory.SwitchToMainThreadAsync(); // the session draws in the editor
            await ActiveSession.StartAsync(plan, root, file, agent: "practice", practice: true);
            return null;
        }

        /// <summary>"Clear" in the panel. Returns a problem for the panel, or null.</summary>
        public async Task<string?> ClearMistakesAsync()
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (!Ask("Forget all the lines you mistyped? They leave the practice list for good.", OLEMSGICON.OLEMSGICON_WARNING)) return null;
            await TaskScheduler.Default;
            try
            {
                await MistakeStore.UpdateAsync(_ => new List<MistypedLine>());
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return $"Couldn't clear the list ({ex.Message}).";
            }
            MistakesChanged?.Invoke();
            return null;
        }

        /// <summary>"Share" in the panel: a recent plan as a file (PlanFile), where the user wants it. Returns a problem for the panel, or null.</summary>
        public async Task<string?> SharePlanAsync(string id)
        {
            await TaskScheduler.Default;
            try
            {
                var entry = (HistoryStore.Load()["plans"] as JArray)?.OfType<JObject>().FirstOrDefault(p => (string?)p["id"] == id);
                if (entry == null) return "That plan is not in the history any more.";
                string text = PlanFile.Export(entry).ToString(Formatting.Indented) + "\n";
                var secret = PlanFile.SecretFilesOf(entry["steps"]!);

                await JoinableTaskFactory.SwitchToMainThreadAsync();
                if (secret.Count > 0 && !Ask($"This plan has code for {string.Join(", ", secret)}, which looks like a file with passwords or keys. It would be in the plan file as it is.\n\nShare it anyway?", OLEMSGICON.OLEMSGICON_WARNING)) return null;
                var dialog = new Microsoft.Win32.SaveFileDialog
                {
                    Title = "Save the plan",
                    FileName = PlanFile.FileName((string?)entry["task"] ?? string.Empty, (string?)entry["summary"] ?? string.Empty),
                    Filter = "Ghost Coder plan (*.ghostplan.json)|*.ghostplan.json|JSON (*.json)|*.json",
                    InitialDirectory = SolutionFolder() ?? string.Empty
                };
                if (dialog.ShowDialog(System.Windows.Application.Current?.MainWindow) != true) return null;
                File.WriteAllText(dialog.FileName, text, new System.Text.UTF8Encoding(false));
                if (_editorHost != null) await _editorHost.SetStatusBarMessageAsync($"Ghost Coder: the plan is in {dialog.FileName}");
                return null;
            }
            catch (InvalidOperationException ex)
            {
                return ex.Message;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return $"Couldn't save the plan ({ex.Message}).";
            }
        }

        /// <summary>
        /// A plan file someone shared: checked against the open solution, shown to the user (its files and commands), then
        /// started. Returns an error message for the panel, or null.
        /// </summary>
        public async Task<JObject?> OpenPlanFileAsync()
        {
            static JObject Problem(string msg) => new JObject { ["type"] = "error", ["message"] = msg };

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            string? root = SolutionFolder();
            if (string.IsNullOrEmpty(root) || ActiveSession == null) return Problem("Open the project the plan is for first.");
            var dialog = new Microsoft.Win32.OpenFileDialog { Title = "Open a Ghost Coder plan", Filter = "Ghost Coder plan (*.json)|*.json", InitialDirectory = root };
            if (dialog.ShowDialog(System.Windows.Application.Current?.MainWindow) != true) return null;

            await TaskScheduler.Default;
            Plan plan;
            try
            {
                if (new FileInfo(dialog.FileName).Length > PlanFile.MaxBytes) return Problem("That file is too big for a plan.");
                plan = PlanFile.Parse(File.ReadAllText(dialog.FileName));
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is InvalidOperationException)
            {
                return Problem(ex.Message);
            }
            var errors = await PlanValidator.ValidatePlanAsync(plan, root, null, Files);
            if (errors.Count > 0)
            {
                var problem = Problem($"This plan doesn't fit the project ({errors[0]}).");
                problem["details"] = new JArray(errors.Take(4));
                return problem;
            }

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            string name = !string.IsNullOrEmpty(plan.Task) ? plan.Task! : plan.Summary.Length > 0 ? plan.Summary : Path.GetFileName(dialog.FileName);
            if (name.Length > 300) name = name.Substring(0, 300);
            if (!Ask($"Start this plan?\n\n{name}\n\n{PlanFile.Describe(plan.Steps)}", OLEMSGICON.OLEMSGICON_QUERY) || !await StopRunningAsync()) return null;
            if (string.IsNullOrEmpty(plan.Task)) plan.Task = plan.Summary;
            await ActiveSession.StartAsync(plan, root, agent: "file");
            return null;
        }

        /// <summary>Brings the terminal to the front; nothing is typed into it. False: this Visual Studio has none.</summary>
        public bool OpenTerminal()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            try
            {
                _dte?.ExecuteCommand("View.Terminal");
                return _dte != null;
            }
            catch (COMException)
            {
                return false;
            }
        }

        /// <summary>The folders a recent plan must be in to be started again in this window (the open solution's).</summary>
        public IReadOnlyList<string> OpenFolders()
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            string? folder = SolutionFolder();
            return string.IsNullOrEmpty(folder) ? new string[0] : new[] { folder! };
        }

        /// <summary>
        /// "Again" in the panel: a recent plan from the first step, if it still fits the files (the user undid its
        /// changes). Returns an enriched error JObject (with details & optional replayFix) on failure, or null on success.
        /// </summary>
        public async Task<JObject?> ReplayAsync(string id)
        {
            static JObject SimpleError(string msg) => new JObject { ["type"] = "error", ["message"] = msg };

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            var folders = OpenFolders();
            await TaskScheduler.Default;

            JObject? entry;
            try
            {
                entry = (HistoryStore.Load()["plans"] as JArray)?.OfType<JObject>().FirstOrDefault(p => (string?)p["id"] == id);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return SimpleError($"Couldn't read the history ({ex.Message}).");
            }
            string? root = (string?)entry?["root"];
            if (entry == null || string.IsNullOrEmpty(root)) return SimpleError("That plan is not in the history any more.");
            var here = HistoryStore.Message(new JObject { ["plans"] = new JArray(entry) }, folders)["plans"]![0]!["here"]!;
            if (!(bool)here) return SimpleError("Open the project of that plan in this window to start it again.");

            Plan plan;
            try
            {
                plan = PlanNormalizer.Normalize(new JObject { ["summary"] = entry["summary"], ["task"] = entry["task"], ["steps"] = entry["steps"] });
            }
            catch (Exception ex)
            {
                return SimpleError($"That plan can't be started: {ex.Message}");
            }
            var errors = await PlanValidator.ValidatePlanAsync(plan, root!, null, Files);
            if (errors.Count > 0)
            {
                GhostOutputPane.WriteLine($"Replay blocked ({id}): {string.Join("; ", errors)}");
                var gs = await PlanGitHelper.InspectStatusAsync(root!, plan);
                var errObj = new JObject
                {
                    ["type"] = "error",
                    ["message"] = $"This plan doesn't fit the files any more ({errors[0]}).{(gs.CanReset ? "" : " Undo its changes first (e.g. with git) to practise it again.")}",
                    ["details"] = new JArray(errors.Take(4)),
                };
                if (gs.CanReset)
                {
                    errObj["replayFix"] = new JObject
                    {
                        ["id"] = id,
                        ["files"] = new JArray(gs.AllResettableFiles),
                        ["canGitReset"] = true,
                    };
                }
                return errObj;
            }

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (ActiveSession == null) return SimpleError("Ghost Coder is not ready yet.");
            int runs = (int?)entry["runs"] ?? 0;
            bool recall = RecallMode && runs > 0;
            if (recall) ActiveSession.GhostMode = HistoryStore.RecallMode(_chosenGhostMode, runs);
            GhostOutputPane.WriteLine($"Replaying plan ({id}, run {runs + 1}): {plan.Steps.Count} step(s)");
            await ActiveSession.StartAsync(plan, root, agent: (string?)entry["agent"] ?? "api",
                historyId: (string?)entry["id"], priorRuns: runs, recall: recall,
                prevResult: HistoryStore.ParseRunMetrics(entry["lastResult"]));
            return null;
        }

        /// <summary>Confirmed git reset for only the files touched by a recent plan, then restarts ReplayAsync.</summary>
        public async Task<JObject?> ResetAndReplayAsync(string id)
        {
            static JObject SimpleError(string msg) => new JObject { ["type"] = "error", ["message"] = msg };

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            var folders = OpenFolders();
            await TaskScheduler.Default;

            JObject? entry;
            try
            {
                entry = (HistoryStore.Load()["plans"] as JArray)?.OfType<JObject>().FirstOrDefault(p => (string?)p["id"] == id);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return SimpleError($"Couldn't read the history ({ex.Message}).");
            }
            string? root = (string?)entry?["root"];
            if (entry == null || string.IsNullOrEmpty(root)) return SimpleError("That plan is not in the history any more.");
            var here = HistoryStore.Message(new JObject { ["plans"] = new JArray(entry) }, folders)["plans"]![0]!["here"]!;
            if (!(bool)here) return SimpleError("Open the project of that plan in this window to start it again.");

            Plan plan;
            try
            {
                plan = PlanNormalizer.Normalize(new JObject { ["summary"] = entry["summary"], ["task"] = entry["task"], ["steps"] = entry["steps"] });
            }
            catch (Exception ex)
            {
                return SimpleError($"That plan can't be started: {ex.Message}");
            }

            var gs = await PlanGitHelper.InspectStatusAsync(root!, plan);
            if (!gs.CanReset)
            {
                return SimpleError("No uncommitted git changes found for this plan's files. Undo changes manually and click Again.");
            }

            var lines = new List<string>();
            if (gs.TrackedChanged.Count > 0) lines.Add("Revert via git checkout:\n• " + string.Join("\n• ", gs.TrackedChanged));
            if (gs.UntrackedCreated.Count > 0) lines.Add("Delete untracked file(s) created by this plan:\n• " + string.Join("\n• ", gs.UntrackedCreated));

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            int answer = VsShellUtilities.ShowMessageBox(
                this,
                $"Reset these files and restart the plan?\n\n{string.Join("\n\n", lines)}\n\nThis undoes every uncommitted change in these files, also the ones you made before the plan. A copy of each file is saved in ~/.ghost-coder/backups first.",
                "Ghost Coder",
                OLEMSGICON.OLEMSGICON_WARNING,
                OLEMSGBUTTON.OLEMSGBUTTON_YESNO,
                OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_SECOND);
            if (answer != (int)VSConstants.MessageBoxResult.IDYES) return null;

            await TaskScheduler.Default;
            var res = await PlanGitHelper.ResetFilesAsync(root!, gs);
            if (!res.Ok)
            {
                GhostOutputPane.WriteLine($"Replay git reset failed ({id}): {res.Error}");
                return SimpleError($"Couldn't reset files ({res.Error}).");
            }
            GhostOutputPane.WriteLine($"Replay git reset succeeded ({id}): {string.Join(", ", gs.AllResettableFiles)}. Their previous content is in {res.BackupDir}");
            return await ReplayAsync(id);
        }

        /// <summary>Resumes a stopped plan from history starting at the first unfinished step (entry.done).</summary>
        public async Task<JObject?> ResumePlanAsync(string id)
        {
            static JObject SimpleError(string msg) => new JObject { ["type"] = "error", ["message"] = msg };

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            var folders = OpenFolders();
            await TaskScheduler.Default;

            JObject? entry;
            try
            {
                entry = (HistoryStore.Load()["plans"] as JArray)?.OfType<JObject>().FirstOrDefault(p => (string?)p["id"] == id);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                return SimpleError($"Couldn't read the history ({ex.Message}).");
            }
            string? root = (string?)entry?["root"];
            if (entry == null || string.IsNullOrEmpty(root)) return SimpleError("That plan is not in the history any more.");
            var here = HistoryStore.Message(new JObject { ["plans"] = new JArray(entry) }, folders)["plans"]![0]!["here"]!;
            if (!(bool)here) return SimpleError("Open the project of that plan in this window to resume it.");

            Plan plan;
            try
            {
                plan = PlanNormalizer.Normalize(new JObject { ["summary"] = entry["summary"], ["task"] = entry["task"], ["steps"] = entry["steps"] });
            }
            catch (Exception ex)
            {
                return SimpleError($"That plan can't be resumed: {ex.Message}");
            }
            int done = (int?)entry["done"] ?? 0;
            int startAt = Math.Max(0, Math.Min(done, plan.Steps.Count - 1));
            var remaining = new Plan { Summary = plan.Summary, Task = plan.Task, Steps = plan.Steps.Skip(startAt).ToList() };
            var errors = await PlanValidator.ValidatePlanAsync(remaining, root!, null, Files);
            if (errors.Count > 0)
            {
                GhostOutputPane.WriteLine($"Resume blocked ({id}, step {startAt + 1}): {string.Join("; ", errors)}");
                return new JObject
                {
                    ["type"] = "error",
                    ["message"] = $"Couldn't resume from step {startAt + 1} ({errors[0]}).",
                    ["details"] = new JArray(errors.Take(4)),
                };
            }

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (ActiveSession == null) return SimpleError("Ghost Coder is not ready yet.");
            int runs = (int?)entry["runs"] ?? 0;
            GhostOutputPane.WriteLine($"Resuming plan ({id}) from step {startAt + 1}/{plan.Steps.Count}");
            await ActiveSession.StartAsync(plan, root, agent: (string?)entry["agent"] ?? "api",
                historyId: (string?)entry["id"], priorRuns: runs, recall: false,
                prevResult: HistoryStore.ParseRunMetrics(entry["lastResult"]), startStepIdx: startAt);
            return null;
        }

        private void OnSessionChanged()
        {
            JoinableTaskFactory.Run(async () =>
            {
                await JoinableTaskFactory.SwitchToMainThreadAsync();
                if (ActiveSession == null) return;

                if (await GetServiceAsync(typeof(SVsStatusbar)) is IVsStatusbar statusbar)
                {
                    if (ActiveSession.State == SessionState.InProgress)
                    {
                        int current = ActiveSession.CurrentStepIndex + 1;
                        int total = ActiveSession.Plan.Steps.Count;
                        int percent = total > 0 ? (int)((double)(current - 1) / total * 100) : 0;
                        statusbar.SetText($"Ghost {current}/{total} · {percent}%");
                    }
                    else if (ActiveSession.State == SessionState.Finished)
                    {
                        statusbar.SetText("Ghost Coder: All steps finished ✓");
                    }
                }

                ConflictingFeatureSuppressor.RefreshAll();
                UpdateFileStepWatcher();
                _editorHost?.RefreshDecorations();
            });
        }

        /// <summary>
        /// create_file / delete_file steps complete when the user does it by hand (Solution Explorer,
        /// Explorer, terminal...), so the file system is watched while such a step is active.
        /// </summary>
        private void UpdateFileStepWatcher()
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            var cur = ActiveSession?.CurrentStepState;
            string? path = ActiveSession?.State == SessionState.InProgress && cur != null
                           && (cur.Kind == StepKind.CreateFile || cur.Kind == StepKind.DeleteFile)
                ? cur.FilePath
                : null;

            if (string.Equals(path, _watchedFilePath, StringComparison.OrdinalIgnoreCase)) return;

            _fileStepWatcher?.Dispose();
            _fileStepWatcher = null;
            _watchedFilePath = path;
            if (path == null) return;

            // The target folder may not exist yet (create_file "src/new/Foo.cs"): watch the nearest existing ancestor.
            string? dir = Path.GetDirectoryName(path);
            while (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) dir = Path.GetDirectoryName(dir);
            if (string.IsNullOrEmpty(dir)) return;

            var watcher = new FileSystemWatcher(dir)
            {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName
            };
            watcher.Created += OnWatchedFileSystemEvent;
            watcher.Deleted += OnWatchedFileSystemEvent;
            watcher.Renamed += OnWatchedFileSystemEvent;
            watcher.EnableRaisingEvents = true;
            _fileStepWatcher = watcher;
        }

        // Raised on a thread-pool thread.
        private void OnWatchedFileSystemEvent(object sender, FileSystemEventArgs e)
        {
            string? path = _watchedFilePath;
            if (path == null) return;

            bool relevant = AffectsPath(e.FullPath, path) || (e is RenamedEventArgs r && AffectsPath(r.OldFullPath, path));
            if (!relevant) return;

            JoinableTaskFactory.RunAsync(async () =>
            {
                await JoinableTaskFactory.SwitchToMainThreadAsync(DisposalToken);
                if (ActiveSession != null) await ActiveSession.OnFileCreatedOrDeletedAsync(path);
            }).FileAndForget("GhostCoder/FileStepWatcher");
        }

        /// <summary>The event is for the file itself or for one of its parent folders (folder deleted / renamed).</summary>
        private static bool AffectsPath(string eventPath, string watchedPath)
        {
            string ev = eventPath.TrimEnd('\\', '/');
            return string.Equals(ev, watchedPath, StringComparison.OrdinalIgnoreCase)
                || watchedPath.StartsWith(ev + "\\", StringComparison.OrdinalIgnoreCase);
        }

        #endregion

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _panelWindow?.Close();
                _panelWindow = null;
                _fileStepWatcher?.Dispose();
                _fileStepWatcher = null;
                _mcpServer?.Stop();
                try
                {
                    if (!string.IsNullOrEmpty(_windowRegistryFile) && File.Exists(_windowRegistryFile))
                    {
                        File.Delete(_windowRegistryFile);
                    }
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    // Shutting down; a stale registry file is ignored by agents once the port stops answering.
                }
            }
            base.Dispose(disposing);
        }
    }
}
