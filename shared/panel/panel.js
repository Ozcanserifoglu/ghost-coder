'use strict';
// Ghost Coder panel. Runs unchanged in a VS Code webview and in a Visual Studio WebView2;
// talks to the editor with the messages in PROTOCOL.md. No dependencies.

/* All UI text in one place: English and Turkish locale tables. */
const LOCALES = {
  en: {
    title: 'GHOST CODER',
    settingsTitle: (v) => (v ? `SETTINGS · v${v}` : 'SETTINGS'),
    back: 'Back',
    tabs: { look: 'Look', agents: 'Agents', editor: 'Editor' },
    themeSection: 'THEME',
    themeNames: { oled: 'OLED black', cyberpunk: 'Cyberpunk', light: 'Light', voltage: 'Voltage', paper: 'Paper', aurora: 'Aurora', sakura: 'Sakura', lofi: 'Lofi desk', auto: 'Match editor' },
    skySection: 'BACKGROUND SCENE',
    skyNames: { auto: 'Theme default', none: 'None', oled: 'Night sky', cyberpunk: 'Cyberpunk', light: 'Daylight', voltage: 'Voltage', paper: 'Paper hills', aurora: 'Aurora', sakura: 'Sakura', lofi: 'Lofi desk' },
    settingsFoot: 'Your own skins go in ~/.ghost-coder/skins',
    checkUpdates: 'Check for updates',
    updateChecking: 'Checking…',
    updateInstalling: (v) => `Installing v${v}…`,
    updateInstalled: (v) => `v${v} installed — reload the window`,
    updateLatest: (v) => `You're on the latest (v${v})`,
    updateAvailable: (v) => `Update available: v${v}`,
    updateFailed: (m) => `Couldn't check: ${m}`,
    updateInstallerOpen: (v) => `v${v}: the installer is open. Close Visual Studio to finish.`,
    updateBanner: (v) => `Ghost Coder v${v} is available.`,
    installUpdate: 'Install',
    autoUpdate: 'Install new versions automatically',
    autoUpdateVs: 'Look for a new version when Visual Studio starts',
    openUpdate: 'Open release',
    close: 'Close',
    details: 'Details',
    stepOf: (i, n, kind) => `Step ${i} of ${n} · ${kind}`,
    hint: { line: 'Hint: rest of the line', word: 'Hint: next word', off: 'Hint: off (mistakes only)' },
    hintShort: { line: 'line', word: 'word', off: 'off' },
    hintPick: { line: 'Full line', word: 'Next word', off: 'Mistakes only' },
    skip: { type: 'Type this step for me', delete_code: 'Delete it for me', create_file: 'Create it for me', delete_file: 'Skip without deleting', run: 'Skip without running' },
    prevStep: 'Previous step (Ctrl+Alt+,)',
    resume: 'Resume',
    resumeStep: (i, n) => `Resume · Step ${i}/${n}`,
    resumeHelp: 'Continue this stopped plan from where it left off',
    stop: 'Stop session',
    settings: 'Settings',
    kind: { type: 'Type', delete_code: 'Delete code', create_file: 'Create file', delete_file: 'Delete file', run: 'Run command' },
    phase: {
      idle: 'Ready, waiting for a plan',
      preparing: 'Preparing the solution…',
      finished: 'All steps finished. Nice work!',
      stopped: 'Session stopped',
    },
    doneTitle: 'Plan complete',
    doneTime: 'time',
    doneWpm: 'wpm',
    doneMistakes: 'mistakes',
    doneSteps: 'typed',
    deltaPrev: 'vs last run',
    typeHelp: 'Type the code shown below into the editor.',
    deleteHelp: 'Delete the code marked in red in the editor.',
    createHelp: 'Create this empty file (missing folders are created when you type the full path):',
    deleteFileHelp: 'Delete this file:',
    runHelp: 'Run this command in a terminal in the project folder:',
    copyCommand: 'Copy command',
    openTerminal: 'Open terminal',
    doneRan: 'Done, I ran it',
    copied: 'Copied',
    copyFailed: "Couldn't copy",
    wrongPlace: 'Something outside the marked code changed. Undo it with Ctrl+Z.',
    backToEditor: 'Back to editor',
    hideCode: 'Hide code',
    showCode: 'Show code',
    copyPath: 'Copy path',
    reveal: 'Reveal in file tree',
    doneCreated: 'Done, created',
    doneDeleted: 'Done, deleted',
    allSteps: (n) => `ALL STEPS · ${n}`,
    stepPreviewHint: 'Click a step to preview',
    ctrlEnter: 'Ctrl+Enter',
    taskPlaceholder: 'What do you want to do?',
    taskPlaceholderAgent: 'Ask your agent, or type a task…',
    composerAgentMeta: 'Agent MCP ready · Ctrl+Enter',
    composerApiMeta: 'API key mode · Ctrl+Enter',
    generate: 'Generate plan',
    generateShort: 'Plan',
    cancel: 'Cancel',
    languageSection: 'LANGUAGE',
    languageNames: { en: 'English', tr: 'Türkçe' },
    editorSection: 'EDITOR',
    tabAcceptSection: 'TAB AUTOCOMPLETE',
    tabAcceptPick: { line: 'Full line', word: 'Next word', off: 'Off' },
    tabAcceptHelp: 'What Tab completes while typing (works in both Full line and Next word hint modes).',
    conflicting: 'Turn off IntelliSense, inline suggestions and auto brackets while a session runs',
    openOnStartup: 'Open Ghost Coder when the editor starts',
    alwaysOnTop: 'Keep the widget above other apps',
    recallMode: 'Recall mode: hints fade each time you start a recent plan again',
    editorGuide: 'Guide in the editor: step title, Why?, Skip and Hint above the line you type',
    shareMistakes: 'Let the agent see which lines of its plan you mistyped (it may send them to its own service)',
    saveAfterEveryLine: 'Save the file after every correctly typed line',
    why: 'Why this step?',
    explainLine: 'Explain this line',
    explaining: 'Asking the model…',
    explainFailed: (m) => `Couldn't explain it: ${m}`,
    model: 'Model',
    modelNeedsKey: 'Add your API key to choose',
    modelsLoading: 'Loading…',
    modelsFailed: (m) => `Couldn't load: ${m}`,
    modelUnavailable: 'unavailable',
    keyHelp: 'The key is for Generate plan and works with Claude. Using Codex, Gemini or Antigravity? Connect it under Agents and ask it from its terminal, no key needed.',
    modelHelp: 'Agents like Claude Code keep using their own model.',
    effortAuto: 'Automatic effort',
    effortNames: { low: 'Low effort', medium: 'Medium effort', high: 'High effort', xhigh: 'Extra high effort', max: 'Max effort' },
    whyMore: 'More',
    whyLess: 'Less',
    recallRun: (n) => `Recall · run ${n}`,
    apiKey: 'ANTHROPIC API KEY',
    keySet: 'set',
    keyNotSet: 'not set',
    save: 'Save',
    keyPlaceholder: 'sk-ant-…',
    mcpOff: 'MCP Off',
    mcpConnected: 'MCP Connected',
    mcp: (e) => `MCP · ${e}`,
    dismiss: 'Dismiss',
    resetAndRetry: 'Reset files & retry',
    affectedFiles: (files) => `Affected: ${files.join(', ')}`,
    ghost: 'Ghost',
    ghostSection: 'GHOST\'S SKIN',
    yours: 'yours',
    yourOwn: 'Your own…',
    yourOwnHint: 'Open the skins folder: drop a .txt there (see README.md)',
    skinError: (e) => `This skin can't be used: ${e}`,
    today: 'TODAY',
    todayShort: 'Today',
    week: '7 DAYS',
    weekShort: '7d',
    chars: 'chars',
    accShort: 'acc',
    sessionsShort: 'sessions',
    nothingTyped: 'nothing typed yet',
    activeSub: (dur) => `${dur} active`,
    statsSub: (t) => (t.accuracy == null ? 'nothing typed yet' : `${t.accuracy}% accuracy · ${fmtDuration(t.activeSeconds)} active`),
    streak: (n) => (n ? `${n}-day streak` : 'No streak yet'),
    weekFoot: (w) => `${fmtNum(w.lines)} line${w.lines === 1 ? '' : 's'} · ${fmtNum(w.sessions)} session${w.sessions === 1 ? '' : 's'}`,
    agentsSection: 'AGENTS',
    agentsHelp: 'Lets the agent hand its plans to Ghost Coder. Restart the agent after a change.',
    mistakesSection: (n) => `LINES YOU MISTYPED · ${n}`,
    mistakesTimes: (n) => `${n}×`,
    mistakesCount: (n) => `${n} mistake${n === 1 ? '' : 's'}`,
    practice: 'Practice',
    practiceHelp: 'Type your worst lines again. One typed without a mistake leaves the list.',
    forget: 'Clear',
    forgetHelp: 'Forget all these lines',
    historySection: 'RECENT PLANS',
    openPlanFile: 'Open a plan file…',
    openPlanFileHelp: 'Start a plan someone shared with you',
    share: 'Share',
    shareHelp: 'Save this plan as a file to give to someone',
    again: 'Again',
    againHelp: 'Start this plan again from the first step (undo its changes first, e.g. with git)',
    historyMeta: (p, agent, when) => `${[agent, p.project, `${p.done}/${p.steps} steps`, p.runs > 1 ? `${p.runs} runs` : '', when].filter(Boolean).join(' · ')}`,
    usageSection: 'PLAN LIMITS',
    usageWindow: { session: 'Session', week: 'Week' },
    usageResets: (when) => `resets ${when}`,
    usageUnavailable: 'no limits to show',
    usageWarning: (name, win, used, when) => `${name}: ${win === 'session' ? 'session' : 'weekly'} limit ${used}% used${when ? ` · resets ${when}` : ''}.`,
    usageIdle: (names) => `No use yet: ${names.join(', ')}`,
    agentState: { connected: 'Connected', off: 'Not connected', different: 'Has another ghost-coder server', missing: 'Not found' },
    connect: 'Connect',
    disconnect: 'Disconnect',
    replace: 'Replace',
    working: 'Working…',
    connectedTo: (a) => `Connected: ${a}`,
    planBy: (a) => `Plan by ${a}`,
    hintBadge: (m) => `hint · ${m}`,
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    agentNames: {
      mcp: 'your agent',
      'claude-code': 'Claude Code',
      'codex-mcp-client': 'Codex',
      'gemini-cli-mcp-client': 'Gemini CLI',
    },
  },
  tr: {
    title: 'GHOST CODER',
    settingsTitle: (v) => (v ? `AYARLAR · v${v}` : 'AYARLAR'),
    back: 'Geri',
    tabs: { look: 'Görünüm', agents: 'Ajanlar', editor: 'Editör' },
    themeSection: 'TEMA',
    themeNames: { oled: 'OLED siyah', cyberpunk: 'Cyberpunk', light: 'Açık', voltage: 'Voltage', paper: 'Kağıt', aurora: 'Aurora', sakura: 'Sakura', lofi: 'Lofi masa', auto: 'Editöre uyumlu' },
    skySection: 'ARKA PLAN SAHNESİ',
    skyNames: { auto: 'Tema varsayılanı', none: 'Yok', oled: 'Gece gökyüzü', cyberpunk: 'Cyberpunk', light: 'Gündüz', voltage: 'Voltage', paper: 'Kağıt tepeler', aurora: 'Aurora', sakura: 'Sakura', lofi: 'Lofi masa' },
    settingsFoot: 'Kendi kostümlerin ~/.ghost-coder/skins klasöründe durur',
    checkUpdates: 'Güncellemeleri kontrol et',
    updateChecking: 'Kontrol ediliyor…',
    updateInstalling: (v) => `v${v} kuruluyor…`,
    updateInstalled: (v) => `v${v} kuruldu — pencereyi yeniden yükle`,
    updateLatest: (v) => `En güncel sürümdesin (v${v})`,
    updateAvailable: (v) => `Güncelleme var: v${v}`,
    updateFailed: (m) => `Kontrol edilemedi: ${m}`,
    updateInstallerOpen: (v) => `v${v}: kurucu açıldı. Bitirmek için Visual Studio'yu kapat.`,
    updateBanner: (v) => `Ghost Coder v${v} çıktı.`,
    installUpdate: 'Kur',
    autoUpdate: 'Yeni sürümleri otomatik kur',
    autoUpdateVs: 'Visual Studio açılırken yeni sürüm var mı bak',
    openUpdate: 'Sürümü aç',
    close: 'Kapat',
    details: 'Detaylar',
    stepOf: (i, n, kind) => `Adım ${i}/${n} · ${kind}`,
    hint: { line: 'İpucu: satırın devamı', word: 'İpucu: sonraki kelime', off: 'İpucu: kapalı (sadece hatalar)' },
    hintShort: { line: 'satır', word: 'kelime', off: 'kapalı' },
    hintPick: { line: 'Tam satır', word: 'Sonraki kelime', off: 'Sadece hatalar' },
    skip: { type: 'Bu adımı benim yerime yaz', delete_code: 'Benim yerime sil', create_file: 'Benim yerime oluştur', delete_file: 'Silmeden atla', run: 'Çalıştırmadan atla' },
    prevStep: 'Önceki adım (Ctrl+Alt+,)',
    resume: 'Devam et',
    resumeStep: (i, n) => `Devam et · Adım ${i}/${n}`,
    resumeHelp: 'Durdurulan bu plana kaldığın adımdan devam et',
    stop: 'Oturumu durdur',
    settings: 'Ayarlar',
    kind: { type: 'Yaz', delete_code: 'Kod sil', create_file: 'Dosya oluştur', delete_file: 'Dosya sil', run: 'Komut çalıştır' },
    phase: {
      idle: 'Hazır, plan bekleniyor',
      preparing: 'Çözüm hazırlanıyor…',
      finished: 'Tüm adımlar tamamlandı. Eline sağlık!',
      stopped: 'Oturum durduruldu',
    },
    doneTitle: 'Plan tamamlandı',
    doneTime: 'süre',
    doneWpm: 'wpm',
    doneMistakes: 'hata',
    doneSteps: 'yazılan',
    deltaPrev: 'önceki denemeye göre',
    typeHelp: 'Aşağıdaki kodu editöre yaz.',
    deleteHelp: 'Editörde kırmızıyla işaretlenen kodu sil.',
    createHelp: 'Bu boş dosyayı oluştur (tam yolu yazdığında eksik klasörler de oluşur):',
    deleteFileHelp: 'Bu dosyayı sil:',
    runHelp: 'Bu komutu proje klasöründe bir terminalde çalıştır:',
    copyCommand: 'Komutu kopyala',
    openTerminal: 'Terminali aç',
    doneRan: 'Çalıştırdım',
    copied: 'Kopyalandı',
    copyFailed: 'Kopyalanamadı',
    wrongPlace: 'İşaretli alanın dışında bir değişiklik oldu. Ctrl+Z ile geri al.',
    backToEditor: 'Editöre dön',
    hideCode: 'Kodu gizle',
    showCode: 'Kodu göster',
    copyPath: 'Yolu kopyala',
    reveal: 'Dosya ağacında göster',
    doneCreated: 'Oluşturdum',
    doneDeleted: 'Sildim',
    allSteps: (n) => `TÜM ADIMLAR · ${n}`,
    stepPreviewHint: 'Önizlemek için adıma tıkla',
    ctrlEnter: 'Ctrl+Enter',
    taskPlaceholder: 'Ne yapmak istiyorsun?',
    taskPlaceholderAgent: 'Ajanına sor veya bir görev yaz…',
    composerAgentMeta: 'Ajan MCP hazır · Ctrl+Enter',
    composerApiMeta: 'API anahtarı modu · Ctrl+Enter',
    generate: 'Plan oluştur',
    generateShort: 'Plan',
    cancel: 'İptal',
    languageSection: 'DİL',
    languageNames: { en: 'English', tr: 'Türkçe' },
    editorSection: 'EDİTÖR',
    tabAcceptSection: 'TAB İLE TAMAMLAMA',
    tabAcceptPick: { line: 'Tam satır', word: 'Tek kelime', off: 'Kapalı' },
    tabAcceptHelp: 'Yazarken Tab tuşunun ne tamamlayacağı (Tam satır ve Sonraki kelime modlarının ikisinde de geçerlidir).',
    conflicting: 'Oturum sırasında IntelliSense, satır içi öneriler ve otomatik parantezi kapat',
    openOnStartup: 'Editör açıldığında Ghost Coder\'ı aç',
    alwaysOnTop: 'Pencereyi diğer uygulamaların üstünde tut',
    recallMode: 'Hatırlama modu: eski bir planı tekrar açtıkça ipuçları azalır',
    editorGuide: 'Editörde rehber: yazdığın satırın üstünde adım başlığı, Neden?, Atla ve İpucu',
    shareMistakes: 'Ajan, planının hangi satırlarında hata yaptığını görebilsin (kendi servisine gönderebilir)',
    saveAfterEveryLine: 'Doğru yazılan her satırdan sonra dosyayı kaydet',
    why: 'Neden bu adım?',
    explainLine: 'Bu satırı açıkla',
    explaining: 'Modele soruluyor…',
    explainFailed: (m) => `Açıklanamadı: ${m}`,
    model: 'Model',
    modelNeedsKey: 'Seçmek için API anahtarını ekle',
    modelsLoading: 'Yükleniyor…',
    modelsFailed: (m) => `Yüklenemedi: ${m}`,
    modelUnavailable: 'kullanılamıyor',
    keyHelp: 'Anahtar sadece Plan oluştur (Claude) içindir. Codex, Gemini veya Antigravity kullanıyorsan Ajanlar sekmesinden bağla; anahtar gerekmez.',
    modelHelp: 'Claude Code gibi ajanlar kendi modellerini kullanmaya devam eder.',
    effortAuto: 'Otomatik efor',
    effortNames: { low: 'Düşük efor', medium: 'Orta efor', high: 'Yüksek efor', xhigh: 'Çok yüksek efor', max: 'Maksimum efor' },
    whyMore: 'Daha fazla',
    whyLess: 'Daha az',
    recallRun: (n) => `Hatırlama · ${n}. deneme`,
    apiKey: 'ANTHROPIC API ANAHTARI',
    keySet: 'kayıtlı',
    keyNotSet: 'yok',
    save: 'Kaydet',
    keyPlaceholder: 'sk-ant-…',
    mcpOff: 'MCP Kapalı',
    mcpConnected: 'MCP Bağlı',
    mcp: (e) => `MCP · ${e}`,
    dismiss: 'Kapat',
    resetAndRetry: 'Dosyaları sıfırla ve dene',
    affectedFiles: (files) => `Etkilenen: ${files.join(', ')}`,
    ghost: 'Hayalet',
    ghostSection: 'HAYALET KOSTÜMÜ',
    yours: 'senin',
    yourOwn: 'Kendi kostümün…',
    yourOwnHint: 'Kostüm klasörünü aç: içine .txt dosyası bırak (README.md)',
    skinError: (e) => `Bu kostüm kullanılamıyor: ${e}`,
    today: 'BUGÜN',
    todayShort: 'Bugün',
    week: '7 GÜN',
    weekShort: '7g',
    chars: 'karakter',
    accShort: 'doğruluk',
    sessionsShort: 'oturum',
    nothingTyped: 'henüz yazılan yok',
    activeSub: (dur) => `${dur} aktif`,
    statsSub: (t) => (t.accuracy == null ? 'henüz yazılan yok' : `%${t.accuracy} doğruluk · ${fmtDuration(t.activeSeconds)} aktif`),
    streak: (n) => (n ? `${n} günlük seri` : 'Henüz seri yok'),
    weekFoot: (w) => `${fmtNum(w.lines)} satır · ${fmtNum(w.sessions)} oturum`,
    agentsSection: 'AJANLAR',
    agentsHelp: 'Ajanın planlarını Ghost Coder\'a aktarmasını sağlar. Değişiklikten sonra ajanı yeniden başlat.',
    mistakesSection: (n) => `HATA YAPTIĞIN SATIRLAR · ${n}`,
    mistakesTimes: (n) => `${n}×`,
    mistakesCount: (n) => `${n} hata`,
    practice: 'Çalış',
    practiceHelp: 'En çok hata yaptığın satırları yeniden yaz. Hatasız yazdığın satır listeden çıkar.',
    forget: 'Temizle',
    forgetHelp: 'Bu satırların hepsini unut',
    historySection: 'SON PLANLAR',
    openPlanFile: 'Plan dosyası aç…',
    openPlanFileHelp: 'Seninle paylaşılan bir planı başlat',
    share: 'Paylaş',
    shareHelp: 'Bu planı birine vermek için dosyaya kaydet',
    again: 'Tekrar',
    againHelp: 'Bu planı ilk adımdan tekrar başlat (önce değişiklikleri git ile geri al)',
    historyMeta: (p, agent, when) => `${[agent, p.project, `${p.done}/${p.steps} adım`, p.runs > 1 ? `${p.runs} deneme` : '', when].filter(Boolean).join(' · ')}`,
    usageSection: 'PLAN LİMİTLERİ',
    usageWindow: { session: 'Oturum', week: 'Haftalık' },
    usageResets: (when) => `yenilenme ${when}`,
    usageUnavailable: 'gösterilecek limit yok',
    usageWarning: (name, win, used, when) => `${name}: ${win === 'session' ? 'oturum' : 'haftalık'} limitinin %${used} kadarı doldu${when ? ` · yenilenme ${when}` : ''}.`,
    usageIdle: (names) => `Henüz kullanım yok: ${names.join(', ')}`,
    agentState: { connected: 'Bağlı', off: 'Bağlı değil', different: 'Başka bir ghost-coder sunucusu var', missing: 'Bulunamadı' },
    connect: 'Bağla',
    disconnect: 'Bağlantıyı kes',
    replace: 'Değiştir',
    working: 'İşleniyor…',
    connectedTo: (a) => `Bağlı: ${a}`,
    planBy: (a) => `Plan: ${a}`,
    hintBadge: (m) => `ipucu · ${m}`,
    months: ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'],
    agentNames: {
      mcp: 'ajanın',
      'claude-code': 'Claude Code',
      'codex-mcp-client': 'Codex',
      'gemini-cli-mcp-client': 'Gemini CLI',
    },
  },
};
let lang = 'en';
let STRINGS = LOCALES.en;

const ICONS = {
  prev: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13 2.5l-8 5.5 8 5.5z" stroke-linejoin="round"/><path d="M2.5 2.5v11"/></svg>',
  skip: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 2.5l8 5.5-8 5.5z" stroke-linejoin="round"/><path d="M13.5 2.5v11"/></svg>',
  stop: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>',
  close: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  send: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
};

/* ---------------------------------------------------------------- host ---- */

const host = (() => {
  const listenWindow = (fn) => window.addEventListener('message', (e) => fn(e.data));
  if (typeof acquireVsCodeApi === 'function') {
    const api = acquireVsCodeApi();
    return { post: (m) => api.postMessage(m), getState: () => api.getState() || {}, setState: (s) => api.setState(s), listen: listenWindow };
  }
  if (window.chrome && window.chrome.webview) {
    let saved = {};
    const wv = window.chrome.webview;
    return { post: (m) => wv.postMessage(m), getState: () => saved, setState: (s) => { saved = s; }, listen: (fn) => wv.addEventListener('message', (e) => fn(e.data)) };
  }
  // Opened directly in a browser (design preview): log what would be sent.
  let saved = {};
  return { post: (m) => console.log('[panel → editor]', m), getState: () => saved, setState: (s) => { saved = s; }, listen: listenWindow };
})();

/* --------------------------------------------------------------- state ---- */

let hostInfo = { name: '', mcp: null, hasApiKey: false, disableConflicting: true, features: {} };
let modelList = null; // the "models" message: [{ id, name, efforts }], null until it arrives
let modelsError = '';
let modelsAsked = false;
let modelSig = '';
let state = { phase: 'idle', steps: [], stepIdx: 0, ghostMode: 'line', progress: 0, error: false, wrongPlace: false };
// detailsOpen: null until the user toggles it (then open by default only in a docked view, where there is room).
const ui = Object.assign({ settingsOpen: false, hideCode: false, detailsOpen: null, task: '', previewStep: null }, host.getState());
ui.settingsOpen = false; // a (re)opened panel always starts on the main view
ui.previewStep = null;
lang = ui.lang === 'tr' ? 'tr' : 'en';
STRINGS = LOCALES[lang];
let errorMessage = null;
let errorDetails = [];
let updateBusy = false;
let updateInfo = null; // last "update" message from the host ({ status, current, latest?, url?, message? })
let errorReplayFix = null;
let lineExp = null; // "Explain this line": the last lineExplanation of the current step
let lineExpHtml = '';
let updateDismissed = null; // the version whose banner the user closed
let usageNotice = null; // a plan limit nearly reached (yellow banner below an error)
const USAGE_WARN_AT = 90; // % of a window
let stats = null; // last "stats" message; the section stays hidden until one arrives
let agents = null; // last "agents" message; hosts that can't connect agents never send one, so it stays hidden
let usage = null; // last "usage" message (the connected agents' plan limits)
let historyMsg = null; // last "history" message (recent plans)
let mistakesMsg = null; // last "mistakes" message (the lines the user mistyped)
let copyTimer = null;

function saveUi() { host.setState(ui); }

/* ------------------------------------------------------------- helpers ---- */

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtNum = (n) => String(Math.max(0, Math.floor(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function fmtDuration(secs) {
  const s = Math.max(0, Math.round(secs || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/* Plan code carries its absolute file indentation; drop the common part for the narrow panel.
   Returns the text and how many characters were removed before each original index. */
function dedent(code) {
  const lines = String(code || '').split('\n');
  let common = Infinity;
  for (const l of lines) {
    if (!l.trim()) continue;
    common = Math.min(common, l.match(/^[ \t]*/)[0].length);
  }
  if (!isFinite(common) || common === 0) return { text: lines.join('\n'), map: (i) => i };
  // Per line: where it starts in the original, and how many characters earlier lines lost
  // (a blank line shorter than the common indent loses only its own length).
  const starts = [];
  const removedBefore = [];
  let pos = 0;
  let removed = 0;
  const out = lines.map((l) => {
    starts.push(pos);
    removedBefore.push(removed);
    const cut = Math.min(common, l.length);
    pos += l.length + 1;
    removed += cut;
    return l.slice(cut);
  });
  // Original index -> index in the dedented text.
  const map = (i) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= i) line++;
    const col = i - starts[line];
    return i - removedBefore[line] - Math.min(col, common, lines[line].length);
  };
  return { text: out.join('\n'), map };
}

/* Typed part in green, the next character highlighted (red on a mistake), the rest dimmed. */
function typedCodeHtml(code, progress, error) {
  const { text, map } = dedent(code);
  let k = map(Math.min(progress || 0, code.length));
  let n = k;
  while (n < text.length && /\s/.test(text[n])) n++;
  const next = n < text.length ? `<span class="next${error ? ' err' : ''}">${esc(text[n])}</span>` : '';
  return `<span class="typed">${esc(text.slice(0, k))}</span>${esc(text.slice(k, n))}${next}<span class="rest">${esc(text.slice(n + 1))}</span>`;
}

function percent() {
  const total = state.steps.length;
  if (state.phase === 'finished') return 100;
  if (state.phase !== 'in_progress' || !total) return null;
  return Math.floor((state.stepIdx / total) * 100);
}

/* ------------------------------------------------------------ skeleton ---- */

// The panel's colour themes (panel.css: html[data-theme]). "auto" (Match editor) is the calm IDE-native default;
// the other themes each have their own palette and animated sky scene (ghost.js, sky()).
const THEMES = [
  { id: 'auto', dot: 'linear-gradient(135deg, #27272a 50%, #f4f4f5 50%)' },
  { id: 'oled', dot: '#a1a1aa' },
  { id: 'cyberpunk', dot: '#00e5ff' },
  { id: 'light', dot: '#fbbf24' },
  { id: 'voltage', dot: 'linear-gradient(135deg, #fcee0c 50%, #03d8f3 50%)' },
  { id: 'paper', dot: '#e8b98a' },
  { id: 'aurora', dot: '#34d399' },
  { id: 'sakura', dot: '#f9a8d4' },
  { id: 'lofi', dot: '#c4b5fd' },
];
const SKIES = [
  { id: 'auto', dot: 'linear-gradient(135deg, #27272a 50%, #f4f4f5 50%)' },
  { id: 'none', dot: 'transparent;box-shadow:inset 0 0 0 1px var(--muted)' },
  { id: 'oled', dot: '#818cf8' },
  { id: 'cyberpunk', dot: '#00e5ff' },
  { id: 'light', dot: '#fbbf24' },
  { id: 'voltage', dot: 'linear-gradient(135deg, #fcee0c 50%, #03d8f3 50%)' },
  { id: 'paper', dot: '#e8b98a' },
  { id: 'aurora', dot: '#34d399' },
  { id: 'sakura', dot: '#f9a8d4' },
  { id: 'lofi', dot: '#c4b5fd' },
];
// A light theme gives every ghost a thin outline (its white body would disappear on the page).
const OUTLINES = { light: '#a1a1aa', paper: '#b9b2a2' };

const root = document.getElementById('root');
root.innerHTML = `
  <div id="banner"></div>
  <div class="header">
    <span class="title" id="title">${esc(STRINGS.title)}</span>
    <div class="icons">
      <button class="icon" data-a="prev" id="btnPrev" title="${esc(STRINGS.prevStep)}" hidden>${ICONS.prev}</button>
      <button class="icon" data-a="skip" id="btnSkip" hidden>${ICONS.skip}</button>
      <button class="icon" data-a="stop" id="btnStop" title="${esc(STRINGS.stop)}" hidden>${ICONS.stop}</button>
      <button class="icon chevron" data-a="details" id="btnDetails" title="${esc(STRINGS.details)}">${ICONS.chevron}</button>
      <button class="icon" data-a="settings" id="btnSettings" title="${esc(STRINGS.settings)}">${ICONS.gear}</button>
      <button class="icon" data-a="settings" id="btnBack" title="${esc(STRINGS.back)}" hidden>${ICONS.close}</button>
      <button class="icon" data-a="closeWindow" id="btnClose" title="${esc(STRINGS.close)}" hidden>${ICONS.close}</button>
    </div>
  </div>
  <div id="mainView">
    <div class="hero">
      <canvas class="scene" id="scene"></canvas>
      <div class="hero-left">
        <div class="pct empty" id="pct">0<small>%</small></div>
        <span class="wpm-badge" id="wpmBadge" hidden></span>
      </div>
      <div class="sky" id="sky"></div>
    </div>
    <div class="bar"><div id="bar"></div></div>
    <div class="line-row">
      <div class="line ellipsis" id="line"></div>
      <button class="mini-stats" id="miniStats" data-a="details" title="${esc(STRINGS.details)}" hidden></button>
    </div>
    <div class="seg" id="hintSeg">
      ${['line', 'word', 'off'].map((m) => `<button data-a="ghostMode" data-mode="${m}" title="${esc(STRINGS.hint[m])}">${esc(STRINGS.hintPick[m])}</button>`).join('')}
    </div>
    <section id="session"></section>
    <div id="copyTip" class="copy-tip" role="status"></div>
    <div id="lineExplain" role="status"></div>
    <section id="taskBox">
      <div class="composer" id="composer">
        <textarea id="task" rows="1" placeholder="${esc(STRINGS.taskPlaceholder)}"></textarea>
        <div class="composer-foot">
          <span class="composer-meta ellipsis" id="composerMeta"></span>
          <button class="composer-send" id="btnGenerate" data-a="generate" title="${esc(`${STRINGS.generate} (${STRINGS.ctrlEnter})`)}" aria-label="${esc(STRINGS.generate)}"><span>${esc(STRINGS.generateShort)}</span>${ICONS.send}</button>
        </div>
      </div>
    </section>
    <section id="details" hidden>
      <div class="details-inner">
        <div id="stats"></div>
        <div id="stepList"></div>
        <div id="mistakeList"></div>
        <div id="historyList"></div>
      </div>
    </section>
  </div>
  <section id="usage" hidden></section>
  <div id="settingsView" hidden>
    <div class="header side-head" id="sideHead">
      <span class="title" id="sideTitle"></span>
      <div class="icons"><button class="icon" data-a="settings" id="btnSideClose" title="${esc(STRINGS.close)}">${ICONS.close}</button></div>
    </div>
    <div class="tabs">
      ${['look', 'agents', 'editor'].map((t) => `<button class="tab" data-a="tab" data-tab="${t}" id="tab-${t}">${esc(STRINGS.tabs[t])}</button>`).join('')}
    </div>
    <div class="settings-body" id="settingsBody">
      <div class="pane" id="pane-look">
        <span class="label" id="lblTheme">${esc(STRINGS.themeSection)}</span>
        <div class="chips" id="themes"></div>
        <span class="label" id="lblSky">${esc(STRINGS.skySection)}</span>
        <div class="chips" id="skies"></div>
        <span class="label" id="lblGhost">${esc(STRINGS.ghostSection)}</span>
        <div class="skins" id="skins"></div>
      </div>
      <div class="pane" id="pane-agents">
        <span class="label" id="lblAgents">${esc(STRINGS.agentsSection)}</span>
        <div class="agents" id="agents"></div>
        <div class="agents-help" id="lblAgentsHelp">${esc(STRINGS.agentsHelp)}</div>
      </div>
      <div class="pane" id="pane-editor">
        <span class="label" id="lblLang">${esc(STRINGS.languageSection)}</span>
        <div class="pickrow" id="langRow">
          <select id="selLang">
            <option value="en"${lang === 'en' ? ' selected' : ''}>${esc(STRINGS.languageNames.en)}</option>
            <option value="tr"${lang === 'tr' ? ' selected' : ''}>${esc(STRINGS.languageNames.tr)}</option>
          </select>
        </div>
        <div class="row"><span class="label" id="lblApiKey">${esc(STRINGS.apiKey)}</span><span class="dim" id="keyState" style="font-size:9px"></span></div>
        <div class="keyrow">
          <input type="password" id="apiKey" placeholder="${esc(STRINGS.keyPlaceholder)}" autocomplete="off" spellcheck="false">
          <button class="link" data-a="saveKey" id="btnSaveKey">${esc(STRINGS.save)}</button>
        </div>
        <div class="agents-help" id="lblKeyHelp">${esc(STRINGS.keyHelp)}</div>
        <div id="modelBox" hidden>
          <div class="row"><span class="label" id="lblModel">${esc(STRINGS.model)}</span><span class="dim" id="modelState" style="font-size:9px"></span></div>
          <div class="pickrow"><select id="selModel"></select><select id="selEffort"></select></div>
          <div class="agents-help" id="lblModelHelp">${esc(STRINGS.modelHelp)}</div>
        </div>
        <span class="label" id="lblEditor">${esc(STRINGS.editorSection)}</span>
        <span class="label" id="lblTabAccept" style="margin-top:6px">${esc(STRINGS.tabAcceptSection)}</span>
        <div class="seg" id="tabAcceptSeg" role="radiogroup" aria-label="${esc(STRINGS.tabAcceptSection)}">
          ${['line', 'word', 'off'].map((m) => `<button data-a="tabAccept" data-mode="${m}">${esc(STRINGS.tabAcceptPick[m])}</button>`).join('')}
        </div>
        <div class="agents-help" id="lblTabAcceptHelp" style="margin-top:4px;margin-bottom:8px">${esc(STRINGS.tabAcceptHelp)}</div>
        <label class="check"><input type="checkbox" id="chkConflicting"><span id="lblConflicting">${esc(STRINGS.conflicting)}</span></label>
        <label class="check"><input type="checkbox" id="chkSaveAfterLine"><span id="lblSaveAfterLine">${esc(STRINGS.saveAfterEveryLine)}</span></label>
        <label class="check" id="rowStartup" hidden><input type="checkbox" id="chkStartup"><span id="lblStartup">${esc(STRINGS.openOnStartup)}</span></label>
        <label class="check" id="rowAutoUpdate" hidden><input type="checkbox" id="chkAutoUpdate"><span id="lblAutoUpdate">${esc(STRINGS.autoUpdate)}</span></label>
        <label class="check" id="rowRecall" hidden><input type="checkbox" id="chkRecall"><span id="lblRecall">${esc(STRINGS.recallMode)}</span></label>
        <label class="check" id="rowEditorGuide" hidden><input type="checkbox" id="chkEditorGuide"><span id="lblEditorGuide">${esc(STRINGS.editorGuide)}</span></label>
        <label class="check" id="rowShareMistakes" hidden><input type="checkbox" id="chkShareMistakes"><span id="lblShareMistakes">${esc(STRINGS.shareMistakes)}</span></label>
        <label class="check" id="rowOnTop" hidden><input type="checkbox" id="chkOnTop"><span id="lblOnTop">${esc(STRINGS.alwaysOnTop)}</span></label>
      </div>
    </div>
    <div class="settings-foot">
      <div id="lblSettingsFoot">${esc(STRINGS.settingsFoot)}</div>
      <div class="update-row">
        <button class="link" data-a="checkUpdates" id="btnCheckUpdates">${esc(STRINGS.checkUpdates)}</button>
        <span class="dim" id="updateState"></span>
        <button class="link strong" data-a="installUpdate" id="btnInstallUpdate" hidden>${esc(STRINGS.installUpdate)}</button>
        <button class="link strong" data-a="openUpdate" id="btnOpenUpdate" hidden>${esc(STRINGS.openUpdate)}</button>
      </div>
    </div>
  </div>
  <div class="footer" id="footer"><span id="mcp" class="ellipsis"></span><span id="hintMode"></span></div>`;

const $ = (id) => document.getElementById(id);
$('task').value = ui.task || '';

/* --------------------------------------------------------------- ghost ---- */

// The theme's scene fills the whole hero row, behind the big number; the mascot (ghost.js) walks left and right
// across the sky next to the number, in front of the scene.
const ghostCanvas = document.createElement('canvas');
ghostCanvas.className = 'ghost';
ghostCanvas.title = STRINGS.ghost;
$('sky').append(ghostCanvas);
const ghost = typeof Ghost !== 'undefined' ? Ghost.mount(ghostCanvas, 2, null, { wander: true }) : null;
const scene = typeof Ghost !== 'undefined' ? Ghost.mountSky($('scene'), 2) : null;
ghostCanvas.addEventListener('click', () => { if (ghost) ghost.poke(); });

/* -------------------------------------------------------------- themes ---- */

// The chosen theme comes with the "skins" message (settings.json, shared by all editors). The last one is kept in
// the panel's own state too, so a reopened panel starts in it instead of flashing the default.
const DEFAULT_THEME = 'auto';
let theme = DEFAULT_THEME;
let skyScene = 'auto'; // 'auto' (theme default), 'none', or one of Ghost.THEMES
let hostTheme = null; // Visual Studio's live VSColorTheme palette (PROTOCOL.md, "hostTheme")

const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;
const HOST_THEME_VARS = {
  bg: '--host-bg',
  card: '--host-card',
  cardOn: '--host-card-on',
  input: '--host-input',
  line: '--host-line',
  edge: '--host-edge',
  track: '--host-track',
  text: '--host-text',
  muted: '--host-muted',
  dim: '--host-dim',
  bright: '--host-bright',
  accent: '--host-accent',
  accentHover: '--host-accent-hover',
  onAccent: '--host-on-accent',
  focus: '--host-focus',
};

// "Match editor" follows the editor's live theme tokens: --vscode-* in Antigravity/VS Code/Cursor, and
// --host-* pushed by Visual Studio 2026 via VSColorTheme.
const editorColors = () => ['vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light']
  .find((c) => document.body.classList.contains(c)) || null;
const isHostLight = () => (hostTheme ? !!hostTheme.light : /light/.test(editorColors() || ''));

function applyHostTheme(palette) {
  if (!palette || typeof palette !== 'object') return;
  hostTheme = palette;
  const style = document.documentElement.style;
  for (const [k, cssVar] of Object.entries(HOST_THEME_VARS)) {
    const v = palette[k];
    if (typeof v === 'string' && SAFE_COLOR.test(v.trim())) style.setProperty(cssVar, v.trim());
  }
  applyTheme(theme);
}

if (typeof MutationObserver === 'function') {
  new MutationObserver(() => { if (theme === 'auto') applyTheme('auto'); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

function resolveSky() {
  if (skyScene === 'none') return null;
  if (skyScene && skyScene !== 'auto') return skyScene;
  return theme === 'auto' ? null : theme;
}

function syncSky() {
  const activeSky = resolveSky();
  document.documentElement.classList.toggle('has-sky', !!activeSky);
  if (scene) {
    if (scene.setActive) scene.setActive(!!activeSky);
    if (activeSky) scene.setTheme(activeSky);
  }
}

function applySky(id) {
  skyScene = SKIES.some((s) => s.id === id) ? id : 'auto';
  syncSky();
  if (ui.sky !== skyScene) { ui.sky = skyScene; saveUi(); }
  renderSkies();
}

function renderSkies() {
  $('skies').innerHTML = SKIES.map((s) => `<button class="chip${s.id === skyScene ? ' on' : ''}" data-a="sky" data-id="${s.id}">
    <i style="background:${s.dot}"></i>${esc(STRINGS.skyNames[s.id])}</button>`).join('');
}

function applyTheme(id) {
  theme = THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME;
  const native = theme === 'auto';
  const light = native ? isHostLight() : !!OUTLINES[theme];
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle('host-light', native && light);
  syncSky();
  if (ghost) {
    if (ghost.setScale) ghost.setScale(2);
    if (ghost.setWander) ghost.setWander(true);
  }
  if (typeof Ghost !== 'undefined') Ghost.setOutline(native ? (light ? '#a1a1aa' : null) : (OUTLINES[theme] || null));
  if (ghost && ghost.redraw) ghost.redraw();
  if (ui.theme !== theme) { ui.theme = theme; saveUi(); }
  renderThemes();
}

function renderThemes() {
  const supportsAuto = !!(editorColors() || hostTheme || theme === 'auto');
  $('themes').innerHTML = THEMES.filter((t) => t.id !== 'auto' || supportsAuto).map((t) => `<button class="chip${t.id === theme ? ' on' : ''}" data-a="theme" data-id="${t.id}">
    <i style="background:${t.dot}"></i>${esc(STRINGS.themeNames[t.id])}</button>`).join('');
}

applySky(ui.sky || 'auto');
applyTheme(ui.theme || DEFAULT_THEME);

/* --------------------------------------------------------------- skins ---- */

// From the "skins" message: [{ id, user, skin } | { id, user, error }]; files are parsed here (ghost.js).
let skinList = [];
let selectedSkin = 'classic';
let cardGhosts = []; // the ghosts running in the open settings' cards
let cardsShown = false;

function applyLang(id) {
  const next = id === 'tr' ? 'tr' : 'en';
  if (lang === next && STRINGS === LOCALES[next]) return;
  lang = next;
  STRINGS = LOCALES[lang];
  if (ui.lang !== lang) { ui.lang = lang; saveUi(); }
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang;
  const setText = (elId, text) => { const el = $(elId); if (el) el.textContent = text; };
  const setTitle = (elId, text) => { const el = $(elId); if (el) el.title = text; };
  setTitle('btnPrev', STRINGS.prevStep);
  setTitle('btnStop', STRINGS.stop);
  setTitle('btnDetails', STRINGS.details);
  setTitle('btnSettings', STRINGS.settings);
  setTitle('btnBack', STRINGS.back);
  setTitle('btnClose', STRINGS.close);
  setTitle('btnSideClose', STRINGS.close);
  setTitle('miniStats', STRINGS.details);
  setTitle('btnGenerate', `${STRINGS.generate} (${STRINGS.ctrlEnter})`);
  const genBtn = $('btnGenerate');
  if (genBtn) {
    genBtn.setAttribute('aria-label', STRINGS.generate);
    const sp = genBtn.querySelector('span');
    if (sp) sp.textContent = STRINGS.generateShort;
  }
  ghostCanvas.title = STRINGS.ghost;
  for (const b of $('hintSeg').children) {
    const m = b.dataset.mode;
    b.textContent = STRINGS.hintPick[m] || m;
    b.title = STRINGS.hint[m] || '';
  }
  for (const t of ['look', 'agents', 'editor']) setText(`tab-${t}`, STRINGS.tabs[t]);
  setText('lblTheme', STRINGS.themeSection);
  setText('lblSky', STRINGS.skySection);
  setText('lblGhost', STRINGS.ghostSection);
  setText('lblAgents', STRINGS.agentsSection);
  setText('lblAgentsHelp', STRINGS.agentsHelp);
  setText('lblLang', STRINGS.languageSection);
  setText('lblApiKey', STRINGS.apiKey);
  setText('btnSaveKey', STRINGS.save);
  setText('lblKeyHelp', STRINGS.keyHelp);
  setText('lblModel', STRINGS.model);
  setText('lblModelHelp', STRINGS.modelHelp);
  setText('lblEditor', STRINGS.editorSection);
  setText('lblTabAccept', STRINGS.tabAcceptSection);
  setText('lblTabAcceptHelp', STRINGS.tabAcceptHelp);
  const tabSeg = $('tabAcceptSeg');
  if (tabSeg) {
    tabSeg.setAttribute('aria-label', STRINGS.tabAcceptSection);
    for (const b of tabSeg.children) b.textContent = STRINGS.tabAcceptPick[b.dataset.mode] || b.dataset.mode;
  }
  setText('lblConflicting', STRINGS.conflicting);
  setText('lblSaveAfterLine', STRINGS.saveAfterEveryLine);
  setText('lblStartup', STRINGS.openOnStartup);
  setText('lblRecall', STRINGS.recallMode);
  setText('lblEditorGuide', STRINGS.editorGuide);
  setText('lblShareMistakes', STRINGS.shareMistakes);
  setText('lblOnTop', STRINGS.alwaysOnTop);
  setText('lblSettingsFoot', STRINGS.settingsFoot);
  setText('btnCheckUpdates', STRINGS.checkUpdates);
  setText('btnOpenUpdate', STRINGS.openUpdate);
  setText('btnInstallUpdate', STRINGS.installUpdate);
  renderUpdate();
  if ($('selLang')) $('selLang').value = lang;
  modelSig = ''; // refresh localized effort/model labels
  renderThemes();
  renderSkies();
  renderSkins(true);
  renderAgents();
  renderSession();
  renderStats();
  renderMistakes();
  renderHistory();
  renderUsage();
  renderChrome();
}

function readSkins(m) {
  skinList = (Array.isArray(m.skins) ? m.skins : []).filter((s) => s && typeof s.id === 'string').map((s) => {
    if (typeof s.text !== 'string') return { id: s.id, user: !!s.user, error: String(s.error || 'unreadable') };
    try {
      return { id: s.id, user: !!s.user, skin: Ghost.parseSkin(s.text) };
    } catch (err) {
      return { id: s.id, user: !!s.user, error: err.message };
    }
  });
  if (typeof m.selected === 'string') selectedSkin = m.selected;
  applySkin();
  applySky(typeof m.sky === 'string' ? m.sky : 'auto');
  applyTheme(typeof m.theme === 'string' ? m.theme : DEFAULT_THEME);
  if (m.lang === 'en' || m.lang === 'tr') applyLang(m.lang);
}

function applySkin() {
  const s = skinList.find((x) => x.id === selectedSkin && x.skin);
  if (ghost) ghost.setSkin(s ? s.skin : null);
}

/* The cards run only while the settings are open. */
function renderSkins(force) {
  const open = ui.settingsOpen && typeof Ghost !== 'undefined';
  if (!force && open === cardsShown) {
    if (open) for (const el of $('skins').querySelectorAll('.skin-card')) el.classList.toggle('on', el.dataset.id === selectedSkin);
    return;
  }
  cardGhosts.forEach((g) => g.stop());
  cardGhosts = [];
  cardsShown = open;
  const box = $('skins');
  box.innerHTML = '';
  if (!open) return;
  for (const s of skinList) {
    const card = document.createElement('button');
    card.className = `skin-card${s.id === selectedSkin ? ' on' : ''}`;
    card.dataset.a = 'skin';
    card.dataset.id = s.id;
    // A broken file gets a placeholder of the same size, so the grid rows stay even.
    const art = document.createElement(s.skin ? 'canvas' : 'div');
    const label = document.createElement('span');
    label.textContent = s.skin ? s.skin.name : s.id;
    card.append(art, label);
    if (s.user) card.append(Object.assign(document.createElement('small'), { textContent: STRINGS.yours }));
    if (s.skin) {
      // Static until hovered/focused: avoids running 30+ 20fps timers at once while settings are open.
      const g = Ghost.mount(art, 2, s.skin, { static: true });
      cardGhosts.push(g);
      card.addEventListener('mouseenter', () => { g.setAnimated(true); g.poke(); });
      card.addEventListener('mouseleave', () => g.setAnimated(false));
      card.addEventListener('focus', () => g.setAnimated(true));
      card.addEventListener('blur', () => g.setAnimated(false));
    } else {
      art.className = 'skin-ph';
      art.style.width = `${Ghost.W * 2}px`;
      art.style.height = `${Ghost.H * 2}px`;
      art.textContent = '⚠';
      card.disabled = true;
      card.classList.add('broken');
      card.title = STRINGS.skinError(s.error);
    }
    box.append(card);
  }
  const own = document.createElement('button');
  own.className = 'skin-card own';
  own.dataset.a = 'openSkinsFolder';
  own.title = STRINGS.yourOwnHint;
  own.innerHTML = `<b>+</b><span>${esc(STRINGS.yourOwn)}</span>`;
  box.append(own);
}

/* -------------------------------------------------------------- agents ---- */

// From the "agents" message: which coding agents have our server in their config (see PROTOCOL.md).
function renderAgents() {
  renderChrome(); // the Agents tab exists only while the host sends agents
  if (!agents) return;
  const list = Array.isArray(agents.agents) ? agents.agents : [];
  $('agents').innerHTML = list.filter((a) => a && typeof a.id === 'string').map((a) => {
    const st = STRINGS.agentState[a.state] ? a.state : 'off';
    const busy = agents.busy === a.id;
    const action = st === 'connected' ? 'disconnectAgent' : st === 'missing' ? null : 'connectAgent';
    const label = busy ? STRINGS.working : st === 'connected' ? STRINGS.disconnect : st === 'different' ? STRINGS.replace : STRINGS.connect;
    return `<div class="agent" title="${esc(a.file || '')}">
      <span class="dot agent-${st}"></span>
      <span class="grow"><span class="name">${esc(a.name || a.id)}</span>
        <small>${esc(STRINGS.agentState[st])}</small>
        ${a.error ? `<small class="agent-error">${esc(a.error)}</small>` : ''}</span>
      ${action ? `<button class="link${st === 'connected' ? '' : ' strong'}" data-a="${action}" data-id="${esc(a.id)}"${agents.busy ? ' disabled' : ''}>${esc(label)}</button>` : ''}
    </div>`;
  }).join('');
}

/**
 * Display name of the plan's source (state.agent): the agent's clientInfo title or name as the bridge passed it on.
 * Null for plans made inside the editor (Ctrl+Alt+G, "api"), opened from a plan file, or a practice.
 */
function agentName(agent) {
  if (typeof agent !== 'string' || !agent || agent === 'api' || agent === 'file' || agent === 'practice') return null;
  return STRINGS.agentNames[agent] || agent;
}

/* -------------------------------------------------------------- render ---- */

/* The line under the bar: where the session is, in a few words. */
function lineText(cur) {
  const s = state;
  if (s.phase === 'in_progress' && cur) return STRINGS.stepOf(s.stepIdx + 1, s.steps.length, STRINGS.kind[cur.kind] || cur.kind);
  return STRINGS.phase[s.phase] || '';
}

// The step's explanation: a long one is folded to two lines behind "More"; in a recall run (the plan is practised
// from memory) it stays hidden until the user asks "Why this step?". The choice lasts for the current step only.
function explanationHtml(cur) {
  const text = cur.explanation || defaultHelp(cur.kind);
  const key = `${state.stepIdx}:${state.summary || ''}`;
  const open = ui.whyFor === key;
  const recall = state.recall > 0;
  if (recall && !open) return `<button class="link why" data-a="why">${esc(STRINGS.why)}</button>`;
  const long = text.length > 90;
  return `<div class="explanation${long && !open ? ' clamp' : ''}">${esc(text)}</div>`
    + (recall || long ? `<button class="link why" data-a="why">${esc(open ? STRINGS.whyLess : STRINGS.whyMore)}</button>` : '');
}

const CONFETTI = ['#fcee0c', '#03d8f3', '#ff3b5c', '#a78bfa', '#4ade80', '#fb923c'];
let celebrated = ''; // the finished plan whose confetti already fell

// Live typing speed (WPM) tracker: counts active typing intervals (gaps <= 15s) across the current session.
const WPM_IDLE_MS = 15 * 1000;
let wpm = { planKey: '', lastAt: 0, activeMs: 0, chars: 0, stepIdx: -1, progress: 0, accepted: 0, finalWpm: null };

function updateWpm(s) {
  if (s.phase !== 'in_progress') {
    if (s.phase === 'finished') {
      const cur = currentWpm();
      if (cur != null) wpm.finalWpm = cur;
    } else {
      wpm = { planKey: '', lastAt: 0, activeMs: 0, chars: 0, stepIdx: -1, progress: 0, accepted: 0, finalWpm: null };
    }
    return;
  }
  const key = `${s.summary || ''}|${s.steps.length}`;
  const now = Date.now();
  if (wpm.planKey !== key) {
    wpm = { planKey: key, lastAt: 0, activeMs: 0, chars: 0, stepIdx: s.stepIdx, progress: s.progress || 0, accepted: s.accepted || 0, finalWpm: null };
    return;
  }
  const prog = s.progress || 0;
  // What Tab filled in is not typing speed.
  if (s.stepIdx === wpm.stepIdx && prog > wpm.progress && (s.accepted || 0) === wpm.accepted) {
    const delta = prog - wpm.progress;
    // Ignore large jumps from skipping a step
    if (delta <= 12) {
      if (wpm.lastAt && now - wpm.lastAt <= WPM_IDLE_MS) wpm.activeMs += now - wpm.lastAt;
      else if (!wpm.lastAt) wpm.activeMs += 400;
      wpm.chars += delta;
      wpm.lastAt = now;
    }
  }
  wpm.stepIdx = s.stepIdx;
  wpm.progress = prog;
  wpm.accepted = s.accepted || 0;
}

function currentWpm() {
  if (wpm.chars < 10 || wpm.activeMs < 2000) return null;
  const val = Math.round((wpm.chars / 5) / (wpm.activeMs / 60000));
  return Math.max(1, Math.min(300, val));
}

/** The card when a plan is done: the numbers, recall deltas vs previous run, confetti once, and "Again". */
function doneCard(s) {
  const r = s.result;
  const total = s.steps.length;
  const first = historyMsg && Array.isArray(historyMsg.plans) ? historyMsg.plans[0] : null;
  const again = first && first.here && first.outcome === 'finished' && first.summary === (s.summary || '') && first.steps === total;
  const key = `${s.summary || ''}:${r.secs}:${r.errors}`;
  const burst = celebrated !== key;
  celebrated = key;
  const streak = stats ? Math.max(0, Math.floor(stats.streak || 0)) : 0;
  const tile = (value, label) => `<div class="tile"><b>${esc(value)}</b><small>${esc(label)}</small></div>`;
  const speed = (typeof r.wpm === 'number' && r.wpm > 0) ? r.wpm : wpm.finalWpm;
  const speedTile = speed ? tile(speed, STRINGS.doneWpm) : '';

  let deltasHtml = '';
  if (r.prev && typeof r.prev === 'object') {
    const pills = [];
    if (speed && typeof r.prev.wpm === 'number' && r.prev.wpm > 0) {
      const d = speed - r.prev.wpm;
      const cls = d > 0 ? 'good' : d < 0 ? 'bad' : 'flat';
      pills.push(`<span class="delta-pill ${cls}">${d > 0 ? '▲ +' : d < 0 ? '▼ ' : ''}${d} WPM</span>`);
    }
    if (typeof r.prev.errors === 'number') {
      const d = r.errors - r.prev.errors;
      const cls = d < 0 ? 'good' : d > 0 ? 'bad' : 'flat';
      pills.push(`<span class="delta-pill ${cls}">${d < 0 ? '▼ ' : d > 0 ? '▲ +' : ''}${d} ${esc(STRINGS.doneMistakes)}</span>`);
    }
    if (typeof r.prev.secs === 'number') {
      const d = r.secs - r.prev.secs;
      const cls = d < 0 ? 'good' : d > 0 ? 'bad' : 'flat';
      const label = d === 0 ? '0s' : `${d < 0 ? '▼ -' : '▲ +'}${fmtDuration(Math.abs(d))}`;
      pills.push(`<span class="delta-pill ${cls}">${esc(label)}</span>`);
    }
    if (pills.length) {
      deltasHtml = `<div class="done-deltas"><span class="delta-label">${esc(STRINGS.deltaPrev)}</span>${pills.join('')}</div>`;
    }
  }

  return '<div class="done-card">'
    + (burst ? CONFETTI.concat(CONFETTI, CONFETTI).map((c, i) => `<i class="confetti" style="--x:${(i * 37) % 100}%;--d:${(i % 6) * 0.12}s;--c:${c};--r:${(i * 53) % 360}deg"></i>`).join('') : '')
    + `<div class="done-title">${esc(STRINGS.doneTitle)}</div>`
    + `<div class="tiles">${tile(fmtDuration(r.secs), STRINGS.doneTime)}${speedTile}${tile(r.errors, STRINGS.doneMistakes)}${tile(`${total - (r.skipped || 0)}/${total}`, STRINGS.doneSteps)}</div>`
    + deltasHtml
    + (streak ? `<div class="done-streak">${esc(STRINGS.streak(streak))}</div>` : '')
    + (again ? `<button class="link strong" data-a="replay" data-id="${esc(first.id)}" title="${esc(STRINGS.againHelp)}">${esc(STRINGS.again)}</button>` : '')
    + '</div>';
}

function renderSession() {
  const s = state;
  const cur = s.steps[s.stepIdx];
  const active = s.phase === 'in_progress' && cur;
  const pct = percent();

  // Number and bar share the phase's colour: green while typing, blue when finished, dim when idle.
  $('pct').className = `pct ${pct == null ? 'empty' : esc(s.phase)}`;
  $('pct').innerHTML = `${pct == null ? 0 : pct}<small>%</small>`;
  const liveWpm = active ? currentWpm() : null;
  $('wpmBadge').hidden = liveWpm == null;
  if (liveWpm != null) $('wpmBadge').textContent = `${liveWpm} WPM`;
  $('bar').className = esc(s.phase);
  $('bar').style.width = `${pct || 0}%`;
  $('line').textContent = lineText(cur);

  let h = '';
  if (active) {
    h += `<div class="step-title">${esc(cur.title)}</div>`;
    h += explanationHtml(cur);
    h += stepBody(cur);
    if (cur.kind === 'delete_code' && s.wrongPlace) h += `<div class="warn">⚠ ${esc(STRINGS.wrongPlace)}</div>`;
  }

  if (s.phase === 'finished' && s.result) h += doneCard(s);

  // Status row (the dot is the phase): what is being prepared, the plan's summary, who sent the plan.
  const statusText = s.phase === 'preparing' ? (s.prompt ? `“${s.prompt}”` : '')
    : s.phase === 'in_progress' || s.phase === 'finished' ? (s.summary || '') : '';
  const agent = s.phase === 'in_progress' || s.phase === 'finished' || s.phase === 'stopped' ? agentName(s.agent) : null;
  if (statusText || agent || s.phase === 'preparing' || (s.phase === 'stopped' && s.canResume)) {
    const hasResume = s.phase === 'stopped' && s.canResume && s.steps.length > 0 && s.stepIdx < s.steps.length;
    h += `<div class="status${hasResume ? ' status-stopped' : ''}"><span class="dot ${esc(s.phase)}"></span><span class="grow">`;
    if (statusText) h += `<span>${esc(statusText)}</span>`;
    if (s.phase === 'in_progress' && s.recall > 0) h += `<span class="via">${esc(STRINGS.recallRun(s.recall))}</span>`;
    if (agent) h += `<span class="via">${esc(s.phase === 'in_progress' ? STRINGS.connectedTo(agent) : STRINGS.planBy(agent))}</span>`;
    h += '</span>';
    if (s.phase === 'preparing') h += `<button class="link strong" data-a="cancel">${esc(STRINGS.cancel)}</button>`;
    if (hasResume) {
      h += `<button class="btn-resume" data-a="resume" title="${esc(STRINGS.resumeHelp)}">${esc(STRINGS.resumeStep(s.stepIdx + 1, s.steps.length))}</button>`;
    }
    h += '</div>';
  }

  $('session').innerHTML = h;
  // "More" only when the two lines really cut the explanation off.
  const folded = document.querySelector('#session .explanation.clamp');
  const more = folded && folded.nextElementSibling;
  if (more && more.dataset.a === 'why' && folded.scrollHeight <= folded.clientHeight + 1 && !(state.recall > 0)) { folded.classList.remove('clamp'); more.remove(); }
  renderLineExplain();
  renderStepList();
  renderChrome();
}

/** "Copied" for two seconds. Its own element, always there: a screen reader only announces changes of a known region. */
function showCopied(ok) {
  clearTimeout(copyTimer);
  const tip = $('copyTip');
  const text = ok ? STRINGS.copied : STRINGS.copyFailed;
  tip.textContent = tip.textContent === text ? `${text}\u00a0` : text; // the same words twice would not be announced
  reportHeight();
  copyTimer = setTimeout(() => { tip.textContent = ''; reportHeight(); }, 2000);
}

/** The answer to "Explain this line". Its own element: the session section is redrawn with every key. */
function renderLineExplain() {
  const m = lineExp;
  const html = !m ? '' : `<div class="line-explain"><div class="line-explain-head"><code class="ellipsis">${esc(m.line)}</code>`
    + `<button class="link" data-a="dismissLine">${esc(STRINGS.dismiss)}</button></div>`
    + `<div>${esc(m.status === 'loading' ? STRINGS.explaining : m.status === 'error' ? STRINGS.explainFailed(m.message) : m.text)}</div></div>`;
  if (html === lineExpHtml) return;
  lineExpHtml = html;
  $('lineExplain').innerHTML = html;
}

/* Details: every step of the plan, ticked off; clicking any step peeks at its explanation and code without changing active typing. */
function stepPreviewHtml(st) {
  const plain = st.kind === 'type' || st.kind === 'delete_code' ? dedent(st.code || '').text : st.kind === 'run' ? (st.code || '') : (st.file || '');
  const codeBlock = st.kind === 'type' || st.kind === 'delete_code'
    ? `<div class="code-body"><div class="code-gutter" aria-hidden="true">${lineNumbers(plain)}</div><pre class="code${st.kind === 'delete_code' ? ' del' : ''}">${esc(plain)}</pre></div>`
    : `<div class="code-body"><pre class="code">${esc(plain)}</pre></div>`;
  return `<div class="step-preview">
    ${st.explanation ? `<div class="preview-exp">${esc(st.explanation)}</div>` : ''}
    <div class="code-card">${codeHeaderHtml(st)}${codeBlock}</div>
  </div>`;
}

function renderStepList() {
  const s = state;
  if (!s.steps.length || s.phase === 'idle') { ui.previewStep = null; $('stepList').innerHTML = ''; return; }
  const pIdx = typeof ui.previewStep === 'number' && ui.previewStep >= 0 && ui.previewStep < s.steps.length ? ui.previewStep : null;
  $('stepList').innerHTML = `<div class="row metric-head"><span class="label">${esc(STRINGS.allSteps(s.steps.length))}</span><span class="dim" style="font-size:9px">${esc(STRINGS.stepPreviewHint)}</span></div>`
    + '<ol class="steps">' + s.steps.map((st, i) => {
      const isCur = i === s.stepIdx && s.phase === 'in_progress';
      const isOpen = pIdx === i;
      const cls = [st.skipped ? 'done skipped' : st.done ? 'done' : isCur ? 'current' : '', 'clickable', isOpen ? 'preview-open' : ''].filter(Boolean).join(' ');
      const mark = st.skipped ? '↷' : st.done ? '✓' : isCur ? '›' : '';
      return `<li class="${cls}"><button class="step-btn" data-a="previewStep" data-idx="${i}" aria-expanded="${isOpen ? 'true' : 'false'}"><span class="n">${i + 1}.</span><span class="mark">${mark}</span>
        <span class="grow ellipsis">${esc(st.title)}</span><span class="step-caret">${isOpen ? '▴' : '▾'}</span></button>${isOpen ? stepPreviewHtml(st) : ''}</li>`;
    }).join('') + '</ol>';
}

function sparklineHtml(daily) {
  if (!Array.isArray(daily) || !daily.length) return '';
  const max = Math.max(1, ...daily.map((d) => Number(d && d.chars) || 0));
  return '<div class="sparkline" aria-hidden="true">' + daily.map((d, idx) => {
    const chars = Math.max(0, Math.floor(Number(d && d.chars) || 0));
    const h = chars > 0 ? Math.max(18, Math.round((chars / max) * 100)) : 8;
    const isToday = idx === daily.length - 1;
    const acc = d && d.accuracy != null ? ` · ${d.accuracy}%` : '';
    const tip = `${d && d.day ? d.day : ''}: ${fmtNum(chars)} ${STRINGS.chars}${acc}`;
    return `<span class="spark-col" title="${esc(tip)}"><i class="spark-bar${chars === 0 ? ' zero' : ''}${isToday ? ' today' : ''}" style="height:${h}%"></i></span>`;
  }).join('') + '</div>';
}

/* Details: Bento 2-column cards for TODAY / 7 DAYS (with 7-day sparkline) + streak strip + collapsed mini pill strip. */
function renderStats() {
  const el = $('stats');
  const mini = $('miniStats');
  if (!stats || !stats.today || !stats.week) {
    el.innerHTML = '';
    mini.innerHTML = '';
    renderChrome();
    return;
  }
  const card = (label, t, color, extra = '') => {
    const acc = t.accuracy == null ? null : Math.max(0, Math.min(100, Number(t.accuracy) || 0));
    const sub = acc == null ? STRINGS.nothingTyped : STRINGS.activeSub(fmtDuration(t.activeSeconds));
    return `<div class="stat-card">
      <div class="stat-top"><span class="label">${esc(label)}</span>
        <span class="stat-acc${acc != null ? ` ${color}` : ''}">${acc != null ? `${acc}%` : '—'}</span></div>
      <div class="stat-big">${esc(fmtNum(t.chars))}<small>${esc(STRINGS.chars)}</small></div>
      ${extra || `<div class="thin"><div class="${color}" style="width:${acc || 0}%"></div></div>`}
      <div class="stat-sub" title="${esc(sub)}">${esc(sub)}</div>
    </div>`;
  };
  const n = Math.max(0, Math.floor(stats.streak || 0));
  const spark = sparklineHtml(stats.daily);
  el.innerHTML = `<div class="stats-grid">${card(STRINGS.today, stats.today, 'blue')}${card(STRINGS.week, stats.week, 'violet', spark)}</div>`
    + `<div class="stats-strip"><span class="streak-pill${n ? ' on' : ''}">${n ? '🔥 ' : ''}${esc(STRINGS.streak(n))}</span>`
    + `<span>${esc(STRINGS.weekFoot(stats.week))}</span></div>`;

  // Collapsed mini summary strip: shows today's activity if any, otherwise 7-day summary.
  const src = stats.today.chars > 0 ? { tag: STRINGS.todayShort, t: stats.today } : { tag: STRINGS.weekShort, t: stats.week };
  const pills = [];
  if (src.t.chars > 0) pills.push(`<span class="mini-pill">${esc(src.tag)} <b>${esc(fmtNum(src.t.chars))}</b> ${esc(STRINGS.chars)}</span>`);
  if (src.t.accuracy != null) pills.push(`<span class="mini-pill acc"><b>${esc(String(src.t.accuracy))}%</b> ${esc(STRINGS.accShort)}</span>`);
  if (n > 0) pills.push(`<span class="mini-pill streak">🔥 <b>${n}d</b></span>`);
  else if (stats.week.sessions > 0) pills.push(`<span class="mini-pill"><b>${esc(fmtNum(stats.week.sessions))}</b> ${esc(STRINGS.sessionsShort)}</span>`);
  mini.innerHTML = pills.join('');
  renderChrome();
}

const sessionBusy = () => state.phase === 'in_progress' || state.phase === 'preparing';

/* The lines the user mistyped most (the mistakes message) and the way to practise them. */
function renderMistakes() {
  const list = mistakesMsg && Array.isArray(mistakesMsg.lines) ? mistakesMsg.lines.filter((l) => l && typeof l.line === 'string') : [];
  const off = sessionBusy() ? ' disabled' : '';
  $('mistakeList').innerHTML = !list.length ? '' : `<div class="row metric-head"><span class="label">${esc(STRINGS.mistakesSection(fmtNum(mistakesMsg.total)))}</span>
      <span class="head-links"><button class="link" data-a="clearMistakes" title="${esc(STRINGS.forgetHelp)}"${off}>${esc(STRINGS.forget)}</button>
      <button class="link strong" data-a="practice" title="${esc(STRINGS.practiceHelp)}"${off}>${esc(STRINGS.practice)}</button></span></div>
    <ul class="history mistakes">${list.map((l) => `<li><span class="grow"><code class="ellipsis" title="${esc(l.line)}">${esc(l.line)}</code><small>${esc(l.file || '')}</small></span>
      <span class="times" title="${esc(STRINGS.mistakesCount(l.count))}">${esc(STRINGS.mistakesTimes(fmtNum(l.count)))}</span></li>`).join('')}</ul>`;
  renderChrome();
}

/* Recent plans (the history message): the newest few; "Again" starts one from the beginning when it is idle here. */
function renderHistory() {
  const list = historyMsg && Array.isArray(historyMsg.plans) ? historyMsg.plans.filter((p) => p && typeof p.id === 'string').slice(0, 8) : [];
  const busy = sessionBusy();
  const files = !!(hostInfo.features && hostInfo.features.planFiles);
  const off = busy ? ' disabled' : '';
  // Every row has the same buttons: their accessible names say which plan they are for.
  const named = (text, title) => `aria-label="${esc(title ? `${text}: ${title}` : text)}"`;
  const head = `<div class="row metric-head"><span class="label">${esc(STRINGS.historySection)}</span>${files
    ? `<span class="head-links"><button class="link" data-a="openPlanFile" title="${esc(STRINGS.openPlanFileHelp)}"${off}>${esc(STRINGS.openPlanFile)}</button></span>` : ''}</div>`;
  $('historyList').innerHTML = !list.length ? (files ? head : '') : `${head}<ul class="history">${list.map((p) => {
    const title = p.task || p.summary || '';
    const when = typeof p.at === 'number' && p.at > 0 ? fmtReset(p.at) : '';
    const canResume = p.here && p.outcome === 'stopped' && p.done > 0 && p.done < p.steps;
    return `<li><span class="mark ${p.outcome === 'finished' ? 'ok' : 'stop'}">${p.outcome === 'finished' ? '✓' : '■'}</span>
      <span class="grow"><span class="ellipsis h-title" title="${esc(title)}">${esc(title)}</span>
        <small>${esc(STRINGS.historyMeta(p, agentName(p.agent), when))}</small></span>
      ${files ? `<button class="link" data-a="sharePlan" data-id="${esc(p.id)}" title="${esc(STRINGS.shareHelp)}" ${named(STRINGS.share, title)}>${esc(STRINGS.share)}</button>` : ''}
      ${canResume ? `<button class="link resume-pill" data-a="resumePlan" data-id="${esc(p.id)}" title="${esc(STRINGS.resumeHelp)}" ${named(STRINGS.resume, title)}${off}>${esc(STRINGS.resume)}</button>` : ''}
      ${p.here ? `<button class="link strong" data-a="replay" data-id="${esc(p.id)}" title="${esc(STRINGS.againHelp)}" ${named(STRINGS.again, title)}${off}>${esc(STRINGS.again)}</button>` : ''}</li>`;
  }).join('')}</ul>`;
  renderChrome();
}

/*
 * Every window of an agent's usage entry: its own session and week, then those of its model groups (Antigravity).
 * key: session|week; group: the group's name or ''.
 */
function usageWindows(a) {
  const groups = a && Array.isArray(a.groups) ? a.groups.filter((g) => g && typeof g === 'object') : [];
  return [{ group: '', src: a || {} }, ...groups.map((g) => ({ group: String(g.name || ''), src: g }))]
    .flatMap(({ group, src }) => ['session', 'week'].map((key) => ({ key, group, w: src[key] })))
    .filter((x) => x.w && typeof x.w.used === 'number');
}

/* Plan limits (the usage message): one row per agent, a thin bar per window, red when nearly full. */
function renderUsage() {
  const list = usage && Array.isArray(usage.agents) ? usage.agents.filter((a) => a && typeof a.id === 'string') : [];
  const el = $('usage');
  if (!list.length) { el.innerHTML = ''; renderChrome(); return; }
  const scrolled = el.querySelector('.usage-body');
  const top = scrolled ? scrolled.scrollTop : 0;
  const when = (w) => (typeof w.resetsAt === 'number' ? fmtReset(w.resetsAt) : typeof w.resets === 'string' ? w.resets : '');
  const bar = ({ key, w }) => {
    const used = Math.max(0, Math.min(100, w.used));
    const level = used >= 90 ? 'red' : used >= 70 ? 'yellow' : 'good';
    const reset = when(w);
    const label = STRINGS.usageWindow[key];
    return `<div class="ubar"><div class="row metric-head"><span class="label ellipsis" title="${esc(label)}">${esc(label)}</span>
      <span class="metric-val">${esc(String(Math.round(used)))}%</span></div>
      <div class="thin"><div class="${level}" style="width:${used}%"></div></div>
      ${reset ? `<div class="sub">${esc(STRINGS.usageResets(reset))}</div>` : ''}</div>`;
  };
  const inUse = (g) => ['session', 'week'].some((key) => g[key] && typeof g[key].used === 'number' && g[key].used > 0);
  el.innerHTML = `<span class="label">${esc(STRINGS.usageSection)}</span><div class="usage-body">` + list.map((a) => {
    const all = usageWindows(a);
    const own = all.filter((x) => !x.group).map(bar).join('');
    const groups = (Array.isArray(a.groups) ? a.groups : []).filter((g) => g && typeof g === 'object');
    const blocks = groups.filter(inUse).map((g) => {
      const name = String(g.name || '');
      return `<div class="ugroup"><span class="label ellipsis" title="${esc(name)}">${esc(name)}</span>
        <div class="ubars">${all.filter((x) => x.group === name && x.w === g[x.key]).map(bar).join('')}</div></div>`;
    }).join('');
    const idle = groups.filter((g) => !inUse(g) && g.name && usageWindows({ groups: [g] }).length).map((g) => String(g.name));
    const note = a.error || (!all.length ? STRINGS.usageUnavailable : '');
    const dotCls = a.error ? 'err' : all.length ? 'ok' : '';
    return `<div class="usage-agent"><div class="row"><span class="usage-head"><i class="usage-dot ${dotCls}"></i><span class="name ellipsis">${esc(a.name || a.id)}</span></span>
      ${note ? `<small class="${a.error ? 'agent-error' : 'dim'}">${esc(note)}</small>` : ''}</div>
      ${own ? `<div class="ubars">${own}</div>` : ''}${blocks}
      ${idle.length ? `<div class="sub ugroup-idle">${esc(STRINGS.usageIdle(idle))}</div>` : ''}</div>`;
  }).join('') + '</div>';
  const body = el.querySelector('.usage-body');
  if (body) body.scrollTop = top;
  renderChrome();
}

/*
 * A window at USAGE_WARN_AT % or more: a yellow banner here, and usageWarning to the host (a notification while the
 * panel may be hidden). Once per window until it resets: the reset time is part of the remembered key.
 */
function warnUsage() {
  const list = usage && Array.isArray(usage.agents) ? usage.agents : [];
  const warned = ui.usageWarned && typeof ui.usageWarned === 'object' ? ui.usageWarned : {};
  let changed = false;
  for (const a of list) {
    for (const { key: win, group, w } of usageWindows(a)) {
      if (w.used < USAGE_WARN_AT) continue;
      const key = `${a.id}:${group ? `${group}:` : ''}${win}:${w.resetsAt || w.resets || ''}`;
      if (warned[key]) continue;
      warned[key] = Date.now();
      changed = true;
      const when = typeof w.resetsAt === 'number' ? fmtReset(w.resetsAt) : typeof w.resets === 'string' ? w.resets : '';
      const name = String(a.name || a.id);
      usageNotice = STRINGS.usageWarning(group ? `${name} (${group})` : name, win, Math.round(w.used), when);
      host.post({ type: 'usageWarning', message: usageNotice });
    }
  }
  if (!changed) return;
  // Keep the newest few keys: old windows have reset long ago.
  ui.usageWarned = Object.fromEntries(Object.entries(warned).sort((x, y) => y[1] - x[1]).slice(0, 20));
  saveUi();
  renderChrome();
}

/* A reset time from the epoch, localized month name ("6:10pm", "Oct 27, 8pm"). */
function fmtReset(ms) {
  const d = new Date(ms);
  const h = d.getHours() % 12 || 12;
  const time = `${h}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, '0')}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
  const months = STRINGS.months || LOCALES.en.months;
  const day = `${months[d.getMonth()]} ${d.getDate()}`;
  return d.toDateString() === new Date().toDateString() ? time : `${day}, ${time}`;
}

function defaultHelp(kind) {
  return { type: STRINGS.typeHelp, delete_code: STRINGS.deleteHelp, create_file: STRINGS.createHelp, delete_file: STRINGS.deleteFileHelp, run: STRINGS.runHelp }[kind] || '';
}

function lineNumbers(text) {
  const count = Math.max(1, String(text || '').split('\n').length);
  return Array.from({ length: count }, (_, i) => String(i + 1)).join('\n');
}

function codeHeaderHtml(cur) {
  const kindLabel = STRINGS.kind[cur.kind] || cur.kind;
  const fileLabel = cur.file || (cur.kind === 'run' ? '' : kindLabel);
  return `<div class="code-head"><span class="code-file ellipsis" title="${esc(fileLabel)}">${esc(fileLabel)}</span><span class="kind-pill ${esc(cur.kind)}">${esc(kindLabel)}</span></div>`;
}

function stepBody(cur) {
  if (cur.kind === 'type') {
    const plain = dedent(cur.code || '').text;
    return `<div class="code-card">${codeHeaderHtml(cur)}<div class="code-body"><div class="code-gutter" aria-hidden="true">${lineNumbers(plain)}</div><pre class="code${ui.hideCode ? ' hidden' : ''}">${typedCodeHtml(cur.code || '', state.progress, state.error)}</pre></div></div>
      <div class="links"><button class="link strong" data-a="focusEditor">${esc(STRINGS.backToEditor)}</button>
      <button class="link" data-a="toggleCode">${esc(ui.hideCode ? STRINGS.showCode : STRINGS.hideCode)}</button>
      <button class="link" data-a="explainLine">${esc(STRINGS.explainLine)}</button></div>`;
  }
  if (cur.kind === 'delete_code') {
    const plain = dedent(cur.code || '').text;
    return `<div class="code-card">${codeHeaderHtml(cur)}<div class="code-body"><div class="code-gutter" aria-hidden="true">${lineNumbers(plain)}</div><pre class="code del">${esc(plain)}</pre></div></div>
      <div class="links"><button class="link strong" data-a="focusEditor">${esc(STRINGS.backToEditor)}</button></div>`;
  }
  if (cur.kind === 'run') {
    return `<div class="code-card">${codeHeaderHtml(cur)}<div class="code-body"><pre class="code command">${esc(cur.code || '')}</pre></div></div>
      <div class="links"><button class="link" data-a="copyPath">${esc(STRINGS.copyCommand)}</button>
      ${hostInfo.features && hostInfo.features.terminal ? `<button class="link" data-a="openTerminal">${esc(STRINGS.openTerminal)}</button>` : ''}
      <button class="link strong" data-a="check">${esc(STRINGS.doneRan)}</button></div>`;
  }
  const create = cur.kind === 'create_file';
  return `<div class="code-card">${codeHeaderHtml(cur)}<div class="code-body"><pre class="code">${esc(cur.file || '')}</pre></div></div>
    <div class="links"><button class="link" data-a="copyPath">${esc(STRINGS.copyPath)}</button>
    ${!create && hostInfo.features && hostInfo.features.reveal ? `<button class="link" data-a="reveal">${esc(STRINGS.reveal)}</button>` : ''}
    <button class="link strong" data-a="check">${esc(create ? STRINGS.doneCreated : STRINGS.doneDeleted)}</button></div>`;
}

/* Everything outside the session section: updated in place so typing in the task box is never disturbed. */
/** Settings → Editor: the model Generate plan asks, and its effort (hosts that call the API themselves send "model"). */
function renderModels() {
  const has = typeof hostInfo.model === 'string';
  $('modelBox').hidden = !has;
  if (!has) return;
  if (!hostInfo.hasApiKey) { modelsAsked = false; modelList = null; modelsError = ''; }
  else if (!modelsAsked) { modelsAsked = true; host.post({ type: 'listModels' }); }
  let cur = hostInfo.model;
  const eff = hostInfo.effort || '';
  const list = modelList || [];
  // If the default (or empty) model is not available on this API key, automatically fall back to the newest available Sonnet (or first model).
  if (list.length > 0 && !list.some((x) => x.id === cur) && (!cur || cur === 'claude-sonnet-5-5')) {
    const pick = list.find((x) => /sonnet/i.test(x.id)) || list[0];
    cur = pick.id;
    hostInfo = Object.assign({}, hostInfo, { model: cur });
    host.post({ type: 'setModel', id: cur });
  }
  const hasCur = list.some((x) => x.id === cur);
  const missingLabel = list.length > 0 && cur ? `${cur} (${STRINGS.modelUnavailable})` : cur;
  const models = hasCur ? list : (cur ? [{ id: cur, name: missingLabel, efforts: [] }].concat(list) : list);
  const levels = (models.find((x) => x.id === cur) || {}).efforts || [];
  const sig = JSON.stringify([cur, eff, models, !!hostInfo.hasApiKey, modelsError, modelList === null, lang]);
  if (sig === modelSig) return; // an open drop-down stays open while other messages arrive
  modelSig = sig;
  $('selModel').innerHTML = models.map((x) => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  $('selModel').disabled = !modelList || !modelList.length;
  $('selEffort').innerHTML = ['', ...levels, ...(eff && !levels.includes(eff) ? [eff] : [])]
    .map((l) => `<option value="${esc(l)}"${l === eff ? ' selected' : ''}>${esc(l ? STRINGS.effortNames[l] || l : STRINGS.effortAuto)}</option>`).join('');
  $('selEffort').disabled = !levels.length;
  $('modelState').textContent = !hostInfo.hasApiKey ? STRINGS.modelNeedsKey
    : modelsError ? STRINGS.modelsFailed(modelsError) : modelList === null ? STRINGS.modelsLoading : '';
}

function renderUpdate() {
  const btn = $('btnCheckUpdates');
  const stateEl = $('updateState');
  const open = $('btnOpenUpdate');
  if (!btn || !stateEl || !open) return;
  $('btnInstallUpdate').hidden = updateBusy || !updateInfo || updateInfo.status !== 'available' || !updateInfo.canInstall;
  btn.disabled = updateBusy;
  btn.textContent = STRINGS.checkUpdates;
  open.textContent = STRINGS.openUpdate;
  if (updateBusy && (!updateInfo || updateInfo.status !== 'installing')) {
    stateEl.textContent = STRINGS.updateChecking;
    open.hidden = true;
    return;
  }
  if (!updateInfo) {
    stateEl.textContent = '';
    open.hidden = true;
    return;
  }
  if (updateInfo.status === 'installing') {
    stateEl.textContent = STRINGS.updateInstalling(updateInfo.latest || '?');
    open.hidden = true;
  } else if (updateInfo.status === 'installed') {
    stateEl.textContent = (hostInfo.name === 'visualstudio' ? STRINGS.updateInstallerOpen : STRINGS.updateInstalled)(updateInfo.latest || '?');
    open.hidden = !updateInfo.url;
  } else if (updateInfo.status === 'available') {
    stateEl.textContent = STRINGS.updateAvailable(updateInfo.latest || '?');
    open.hidden = !updateInfo.url;
  } else if (updateInfo.status === 'latest') {
    stateEl.textContent = STRINGS.updateLatest(updateInfo.latest || updateInfo.current || '?');
    open.hidden = true;
  } else {
    stateEl.textContent = STRINGS.updateFailed(updateInfo.message || 'error');
    open.hidden = !updateInfo.url;
  }
}

function renderChrome() {
  const s = state;
  const cur = s.steps[s.stepIdx];
  const active = s.phase === 'in_progress' && !!cur;
  const preparing = s.phase === 'preparing';
  const settings = !!ui.settingsOpen;
  // Where there is room (a window grows for it) the settings open as a column on the right of the main view,
  // otherwise as a page in its place.
  const side = settings && sideLayout();
  const page = settings && !side;
  document.documentElement.classList.toggle('side-open', side);

  // Main view or the settings page; session buttons only while there is something to act on.
  $('mainView').hidden = page;
  $('settingsView').hidden = !settings;
  $('sideHead').hidden = !side;
  $('sideTitle').textContent = STRINGS.settingsTitle(hostInfo.version);
  $('footer').hidden = page;
  $('usage').hidden = page || !$('usage').innerHTML;
  $('btnBack').hidden = !page;
  $('btnClose').hidden = page || !windowMode;
  $('title').textContent = page ? STRINGS.settingsTitle(hostInfo.version) : dockedMode ? '' : STRINGS.title;
  // Settings tabs; Agents only while the host sends agents.
  $('tab-agents').hidden = !agents;
  const tab = ui.tab === 'agents' && !agents ? 'look' : ui.tab || 'look';
  for (const t of ['look', 'agents', 'editor']) {
    $(`tab-${t}`).classList.toggle('on', t === tab);
    $(`pane-${t}`).hidden = t !== tab;
  }
  // Hint mode: the running session's, otherwise the one the next session starts in.
  const mode = active ? s.ghostMode : hostInfo.ghostMode || 'line';
  for (const b of $('hintSeg').children) b.classList.toggle('on', b.dataset.mode === mode);
  $('btnPrev').hidden = page || !active || s.stepIdx <= 0;
  $('btnSkip').hidden = page || !active;
  $('btnSkip').title = active ? STRINGS.skip[cur.kind] || '' : '';
  $('btnStop').hidden = page || (!active && !preparing);
  const hasDetails = !!$('stats').innerHTML || !!$('stepList').innerHTML || !!$('mistakeList').innerHTML || !!$('historyList').innerHTML;
  $('btnDetails').hidden = page || !hasDetails;
  const detailsOpen = ui.detailsOpen == null ? dockedMode : ui.detailsOpen;
  $('btnDetails').classList.toggle('on', detailsOpen);
  $('details').hidden = !hasDetails;
  $('details').classList.toggle('open', detailsOpen && hasDetails);
  $('miniStats').hidden = page || detailsOpen || !$('miniStats').innerHTML;
  $('btnSettings').hidden = page;
  $('btnSettings').classList.toggle('on', side);
  renderSkins(false);

  // The task box is for starting something new: hidden while a plan is prepared or typed.
  const taskVisible = !active && !preparing;
  $('taskBox').hidden = !taskVisible;
  const wasClosed = document.documentElement.classList.contains('details-closed');
  const nowClosed = (!detailsOpen || !hasDetails) && taskVisible;
  document.documentElement.classList.toggle('details-closed', nowClosed);
  if (wasClosed !== nowClosed) fitTask();
  const hasConnectedAgent = !!(agents && Array.isArray(agents.agents) && agents.agents.some((a) => a && a.state === 'connected'));
  const quietComposer = !hostInfo.hasApiKey && hasConnectedAgent;
  $('composer').classList.toggle('quiet', quietComposer);
  $('composer').classList.toggle('has-text', !!$('task').value.trim());
  $('task').placeholder = quietComposer ? STRINGS.taskPlaceholderAgent : STRINGS.taskPlaceholder;
  const metaText = hostInfo.hasApiKey && hostInfo.model
    ? hostInfo.model
    : quietComposer ? STRINGS.composerAgentMeta : STRINGS.composerApiMeta;
  $('composerMeta').textContent = metaText;

  const tabAccept = hostInfo.tabAccept || 'line';
  for (const b of $('tabAcceptSeg').children) b.classList.toggle('on', b.dataset.mode === tabAccept);
  $('chkConflicting').checked = !!hostInfo.disableConflicting;
  $('chkSaveAfterLine').checked = hostInfo.saveAfterEveryLine !== false;
  // Host options: a switch only for the ones the host sends.
  $('rowStartup').hidden = typeof hostInfo.openOnStartup !== 'boolean';
  $('chkStartup').checked = !!hostInfo.openOnStartup;
  $('rowAutoUpdate').hidden = typeof hostInfo.autoUpdate !== 'boolean';
  $('chkAutoUpdate').checked = !!hostInfo.autoUpdate;
  $('lblAutoUpdate').textContent = hostInfo.name === 'visualstudio' ? STRINGS.autoUpdateVs : STRINGS.autoUpdate;
  $('rowRecall').hidden = typeof hostInfo.recallMode !== 'boolean';
  $('chkRecall').checked = !!hostInfo.recallMode;
  $('rowEditorGuide').hidden = typeof hostInfo.editorGuide !== 'boolean';
  $('chkEditorGuide').checked = !!hostInfo.editorGuide;
  $('rowShareMistakes').hidden = typeof hostInfo.shareMistakes !== 'boolean';
  $('chkShareMistakes').checked = !!hostInfo.shareMistakes;
  $('rowOnTop').hidden = typeof hostInfo.alwaysOnTop !== 'boolean';
  $('chkOnTop').checked = !!hostInfo.alwaysOnTop;
  $('keyState').textContent = hostInfo.hasApiKey ? STRINGS.keySet : STRINGS.keyNotSet;
  renderModels();
  $('mcp').innerHTML = hostInfo.mcp
    ? `<span class="mcp-pill on" title="${esc(STRINGS.mcp(hostInfo.mcp))}"><i class="mcp-dot"></i>${esc(STRINGS.mcpConnected)}</span>`
    : `<span class="mcp-pill off" title="${esc(STRINGS.mcpOff)}"><i class="mcp-dot"></i>${esc(STRINGS.mcpOff)}</span>`;
  $('hintMode').innerHTML = active
    ? `<span class="hint-pill">${esc(STRINGS.hintBadge(STRINGS.hintShort[s.ghostMode] || ''))}</span>`
    : taskVisible && !page
      ? '<span class="kbd-group"><kbd class="kbd">Ctrl</kbd><span class="kbd-plus">+</span><kbd class="kbd">Enter</kbd></span>'
      : '';

  const notice = errorMessage || usageNotice;
  if (!notice && updateInfo && updateInfo.status === 'available' && updateInfo.canInstall && !updateBusy && updateInfo.latest !== updateDismissed) {
    $('banner').innerHTML = `<div class="banner notice"><span class="grow">${esc(STRINGS.updateBanner(updateInfo.latest))}</span>`
      + `<button class="link strong" data-a="installUpdate">${esc(STRINGS.installUpdate)}</button><button class="link" data-a="dismissUpdate">${esc(STRINGS.dismiss)}</button></div>`;
  } else if (!notice) {
    $('banner').innerHTML = '';
  } else if (errorMessage) {
    const extraDetails = errorDetails.length > 1
      ? `<ul class="banner-details">${errorDetails.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
      : '';
    const fix = errorReplayFix && errorReplayFix.canGitReset && errorReplayFix.id;
    const files = fix && Array.isArray(errorReplayFix.files) ? errorReplayFix.files : [];
    const fixHtml = fix
      ? `<div class="banner-actions"><button class="banner-btn" data-a="replayReset" data-id="${esc(errorReplayFix.id)}" title="${esc(files.length ? STRINGS.affectedFiles(files) : '')}">${esc(STRINGS.resetAndRetry)}</button>${files.length ? `<span class="banner-files ellipsis" title="${esc(files.join(', '))}">${esc(STRINGS.affectedFiles(files))}</span>` : ''}</div>`
      : '';
    $('banner').innerHTML = `<div class="banner"><div class="grow"><div>${esc(notice)}</div>${extraDetails}${fixHtml}</div><button class="link" data-a="dismiss">${esc(STRINGS.dismiss)}</button></div>`;
  } else {
    $('banner').innerHTML = `<div class="banner notice"><span class="grow">${esc(notice)}</span><button class="link" data-a="dismiss">${esc(STRINGS.dismiss)}</button></div>`;
  }
  reportHeight();
}

/* -------------------------------------------------------------- window ---- */

// features.window: the host shows the panel in its own small borderless window. The panel draws the card,
// moves the window from its header and keeps the window exactly as tall as the content.
let windowMode = false;
let lastSize = '';
const WINDOW_WIDTH = { main: 330, gap: 8, side: 360 }; // the main view, the gap and the settings column (panel.css: html.window)
const SIDE_MIN_VIEW = 640; // a docked view at least this wide shows the settings beside the main view

/** Settings beside the main view: always in a window (it grows to the right), in a docked view when it is wide. */
function sideLayout() {
  return windowMode || (dockedMode && window.innerWidth >= SIDE_MIN_VIEW);
}

function reportHeight() {
  if (!windowMode) return;
  const side = !$('settingsView').hidden;
  // The settings column is out of the flow: the window is as tall as the taller column.
  const box = root.getBoundingClientRect();
  const bottom = side ? Math.max(box.bottom, $('settingsView').getBoundingClientRect().bottom) : box.bottom;
  const height = Math.ceil(bottom - box.top);
  const width = side ? WINDOW_WIDTH.main + WINDOW_WIDTH.gap + WINDOW_WIDTH.side : WINDOW_WIDTH.main;
  // With the settings open the window is two cards: the main view keeps its own height, the column has its own.
  const mainHeight = side ? Math.ceil(box.bottom - box.top) : 0;
  const sideHeight = side ? Math.ceil($('settingsView').getBoundingClientRect().bottom - box.top) : 0;
  const size = `${width}x${height}x${mainHeight}x${sideHeight}`;
  if (size !== lastSize) {
    lastSize = size;
    host.post(side ? { type: 'resizeWindow', height, width, mainHeight, sideHeight } : { type: 'resizeWindow', height, width });
  }
}

// features.compact (or a window): the widget's compact look. Docked = compact in an editor's side bar (not a
// window): the panel fills the whole view.
let compactMode = false;
let dockedMode = false;
function enterCompactMode(docked) {
  if (compactMode) return;
  compactMode = true;
  dockedMode = !!docked;
  document.documentElement.classList.add('compact');
  if (docked) document.documentElement.classList.add('docked');
  fitTask();
  renderChrome();
}

function enterWindowMode() {
  if (windowMode) return;
  windowMode = true;
  enterCompactMode();
  document.documentElement.classList.add('window');
  renderChrome();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(reportHeight);
    observer.observe(root);
    observer.observe($('settingsView'));
  }
  fitTask();
  reportHeight();
}

document.querySelectorAll('.header').forEach((h) => h.addEventListener('mousedown', (e) => {
  if (windowMode && e.button === 0 && !e.target.closest('button')) { e.preventDefault(); host.post({ type: 'dragWindow' }); }
}));

// A docked view that gets wider or narrower than SIDE_MIN_VIEW moves the open settings between column and page.
let wasSide = false;
window.addEventListener('resize', () => {
  if (!dockedMode || sideLayout() === wasSide) return;
  wasSide = sideLayout();
  if (ui.settingsOpen) renderChrome();
});

/* -------------------------------------------------------------- events ---- */

function generate() {
  const task = $('task').value.trim();
  if (!task || state.phase === 'preparing') { $('task').focus(); return; }
  errorMessage = null;
  host.post({ type: 'generate', task });
  renderChrome();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const a = el.dataset.a;
  switch (a) {
    case 'settings': ui.settingsOpen = !ui.settingsOpen; saveUi(); renderChrome(); return;
    case 'why': { const k = `${state.stepIdx}:${state.summary || ''}`; ui.whyFor = ui.whyFor === k ? null : k; renderSession(); return; }
    case 'toggleCode': ui.hideCode = !ui.hideCode; saveUi(); renderSession(); return;
    case 'details': {
      const curOpen = ui.detailsOpen == null ? dockedMode : ui.detailsOpen;
      ui.detailsOpen = !curOpen;
      saveUi();
      renderChrome();
      return;
    }
    case 'dismiss': if (errorMessage) { errorMessage = null; errorDetails = []; errorReplayFix = null; } else usageNotice = null; renderChrome(); return;
    case 'generate': generate(); return;
    case 'ghostMode':
      host.post({ type: 'setGhostMode', mode: el.dataset.mode });
      hostInfo = Object.assign({}, hostInfo, { ghostMode: el.dataset.mode }); // until the host's answer
      if (state.phase === 'in_progress') state = Object.assign({}, state, { ghostMode: el.dataset.mode });
      renderChrome();
      return;
    case 'tabAccept':
      host.post({ type: 'setTabAccept', mode: el.dataset.mode });
      hostInfo = Object.assign({}, hostInfo, { tabAccept: el.dataset.mode });
      renderChrome();
      return;
    case 'tab': ui.tab = el.dataset.tab; saveUi(); renderChrome(); $('settingsBody').scrollTop = 0; return;
    case 'theme':
      applyTheme(el.dataset.id);
      host.post({ type: 'setTheme', id: theme });
      return;
    case 'sky':
      applySky(el.dataset.id);
      host.post({ type: 'setSky', id: skyScene });
      return;
    case 'skin':
      selectedSkin = el.dataset.id;
      applySkin();
      renderSkins(false);
      host.post({ type: 'setSkin', id: selectedSkin });
      return;
    case 'replay':
    case 'sharePlan':
      host.post({ type: a, id: el.dataset.id });
      return;
    case 'resumePlan':
      host.post({ type: 'resumePlan', id: el.dataset.id });
      return;
    case 'replayReset':
      host.post({ type: 'replayReset', id: el.dataset.id });
      return;
    case 'previewStep': {
      const idx = Number(el.dataset.idx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.steps.length) return;
      ui.previewStep = ui.previewStep === idx ? null : idx;
      renderStepList();
      reportHeight();
      return;
    }
    case 'connectAgent':
    case 'disconnectAgent':
      host.post({ type: a, id: el.dataset.id });
      agents = Object.assign({}, agents, { busy: el.dataset.id }); // until the host's answer
      renderAgents();
      return;
    case 'saveKey': {
      const input = $('apiKey');
      host.post({ type: 'saveApiKey', key: input.value.trim() });
      input.value = '';
      return;
    }
    case 'checkUpdates':
      if (updateBusy) return;
      updateBusy = true;
      updateInfo = null;
      renderUpdate();
      host.post({ type: 'checkUpdates' });
      return;
    case 'installUpdate':
      if (updateBusy) return;
      updateBusy = true;
      renderUpdate();
      renderChrome();
      host.post({ type: 'installUpdate' });
      return;
    case 'dismissUpdate': updateDismissed = updateInfo && updateInfo.latest; renderChrome(); return;
    case 'dismissLine': lineExp = null; renderLineExplain(); reportHeight(); return;
    case 'openUpdate':
      if (updateInfo && typeof updateInfo.url === 'string') host.post({ type: 'openUpdate', url: updateInfo.url });
      return;
    default: host.post({ type: a });
  }
});

$('selLang').addEventListener('change', (e) => {
  const next = e.target.value === 'tr' ? 'tr' : 'en';
  applyLang(next);
  host.post({ type: 'setLang', id: next });
});
$('chkConflicting').addEventListener('change', (e) => host.post({ type: 'setDisableConflicting', value: e.target.checked }));
$('chkSaveAfterLine').addEventListener('change', (e) => host.post({ type: 'setSaveAfterEveryLine', value: e.target.checked }));
$('selModel').addEventListener('change', (e) => {
  const id = e.target.value;
  const picked = (modelList || []).find((x) => x.id === id);
  let effort = hostInfo.effort || '';
  host.post({ type: 'setModel', id });
  if (effort && !(picked && picked.efforts.includes(effort))) { effort = ''; host.post({ type: 'setEffort', value: '' }); } // the new model does not take it
  hostInfo = Object.assign({}, hostInfo, { model: id, effort });
  renderModels();
});
$('selEffort').addEventListener('change', (e) => {
  host.post({ type: 'setEffort', value: e.target.value });
  hostInfo = Object.assign({}, hostInfo, { effort: e.target.value });
  renderModels();
});
$('chkRecall').addEventListener('change', (e) => host.post({ type: 'setRecallMode', value: e.target.checked }));
$('chkEditorGuide').addEventListener('change', (e) => host.post({ type: 'setEditorGuide', value: e.target.checked }));
$('chkShareMistakes').addEventListener('change', (e) => host.post({ type: 'setShareMistakes', value: e.target.checked }));
$('chkStartup').addEventListener('change', (e) => host.post({ type: 'setOpenOnStartup', value: e.target.checked }));
$('chkAutoUpdate').addEventListener('change', (e) => host.post({ type: 'setAutoUpdate', value: e.target.checked }));
$('chkOnTop').addEventListener('change', (e) => host.post({ type: 'setAlwaysOnTop', value: e.target.checked }));

/* The task box starts one line tall (24px, centered with the send button) and grows with the text (up to ~5 lines). */
function fitTask() {
  const t = $('task');
  if (!t.value || document.documentElement.classList.contains('details-closed')) {
    t.style.height = '';
    t.style.overflowY = 'hidden';
    return;
  }
  t.style.height = 'auto';
  const next = Math.min(Math.max(t.scrollHeight, 24), 110);
  t.style.height = `${next}px`;
  t.style.overflowY = t.scrollHeight > 110 ? 'auto' : 'hidden';
}

$('task').addEventListener('input', (e) => {
  ui.task = e.target.value;
  saveUi();
  $('composer').classList.toggle('has-text', !!e.target.value.trim());
  fitTask();
});
$('task').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); }
});

host.listen((m) => {
  if (!m || typeof m !== 'object') return;
  switch (m.type) {
    case 'host':
      hostInfo = Object.assign({}, hostInfo, m);
      if (m.hostTheme) applyHostTheme(m.hostTheme);
      if (hostInfo.features && hostInfo.features.window) enterWindowMode();
      else if (hostInfo.features && hostInfo.features.compact) enterCompactMode(true);
      if (historyMsg) renderHistory(); // features.planFiles
      renderChrome();
      break;
    case 'hostTheme':
      if (m.theme) applyHostTheme(m.theme);
      break;
    case 'models':
      modelList = Array.isArray(m.models)
        ? m.models.filter((x) => x && typeof x.id === 'string').map((x) => ({
          id: x.id,
          name: typeof x.name === 'string' && x.name ? x.name : x.id,
          efforts: Array.isArray(x.efforts) ? x.efforts.filter((e) => typeof e === 'string') : [],
        }))
        : [];
      modelsError = typeof m.error === 'string' ? m.error : '';
      renderChrome();
      break;
    case 'state': {
      const prevStep = state.stepIdx;
      const prevPhase = state.phase;
      state = Object.assign({ steps: [], stepIdx: 0, ghostMode: 'line', progress: 0, error: false, wrongPlace: false }, m);
      if (!Array.isArray(state.steps)) state.steps = [];
      if (state.phase === 'in_progress') { errorMessage = null; errorDetails = []; errorReplayFix = null; }
      if (state.stepIdx !== prevStep || state.phase !== prevPhase) ui.previewStep = null;
      if (state.phase !== 'in_progress' || (lineExp && lineExp.stepIdx !== state.stepIdx)) lineExp = null;
      updateWpm(state);
      if (ghost) ghost.observe(state);
      renderSession();
      if (historyMsg) renderHistory(); // Again is off during a session
      if (mistakesMsg) renderMistakes(); // and so is Practice
      break;
    }
    case 'lineExplanation':
      if (state.phase !== 'in_progress' || m.stepIdx !== state.stepIdx) break; // an answer for a step that is over
      lineExp = { stepIdx: m.stepIdx, status: m.status, line: String(m.line || ''), text: String(m.text || ''), message: String(m.message || '') };
      renderLineExplain();
      reportHeight();
      break;
    case 'stats':
      stats = m;
      renderStats();
      break;
    case 'skins':
      readSkins(m);
      renderSkins(true);
      break;
    case 'agents':
      agents = m;
      renderAgents();
      break;
    case 'mistakes':
      mistakesMsg = m;
      renderMistakes();
      break;
    case 'copied':
      showCopied(m.ok !== false);
      break;
    case 'history':
      historyMsg = m;
      renderHistory();
      break;
    case 'usage':
      usage = m;
      renderUsage();
      warnUsage();
      // The fullest limit sets the ghost's mood: tired near the end, spent when used up.
      if (ghost && ghost.setLimit) {
        const used = (Array.isArray(m.agents) ? m.agents : []).flatMap(usageWindows).map((x) => x.w.used);
        ghost.setLimit(used.length ? Math.max(...used) : 0);
      }
      break;
    case 'error':
      errorMessage = String(m.message || '');
      errorDetails = Array.isArray(m.details) ? m.details.map((d) => String(d || '')).filter(Boolean).slice(0, 4) : [];
      errorReplayFix = m.replayFix && typeof m.replayFix === 'object' && typeof m.replayFix.id === 'string'
        ? {
          id: m.replayFix.id,
          canGitReset: !!m.replayFix.canGitReset,
          files: Array.isArray(m.replayFix.files) ? m.replayFix.files.map(String) : [],
        }
        : null;
      renderChrome();
      break;
    case 'focusTask':
      if (ui.settingsOpen) { ui.settingsOpen = false; saveUi(); renderChrome(); }
      $('task').focus();
      $('task').select();
      break;
    case 'update':
      updateBusy = m.status === 'installing';
      updateInfo = {
        status: m.status,
        current: m.current,
        latest: m.latest,
        url: typeof m.url === 'string' ? m.url : null,
        message: typeof m.message === 'string' ? m.message : '',
        canInstall: m.canInstall === true,
      };
      renderUpdate();
      renderChrome();
      break;
  }
});

// Auto-hide scrollbars: reveal the slim thumb only while actively scrolling, then hide after 900 ms.
const scrollTimers = new WeakMap();
function markScrolling(target) {
  const el = target === document || target === window ? document.documentElement : target;
  if (!el || !el.classList) return;
  el.classList.add('is-scrolling');
  if (el === document.documentElement) document.body.classList.add('is-scrolling');
  clearTimeout(scrollTimers.get(el));
  scrollTimers.set(el, setTimeout(() => {
    el.classList.remove('is-scrolling');
    if (el === document.documentElement) document.body.classList.remove('is-scrolling');
  }, 900));
}
window.addEventListener('scroll', () => markScrolling(document.documentElement), { passive: true });
document.addEventListener('scroll', (e) => markScrolling(e.target), { capture: true, passive: true });
$('details').addEventListener('transitionend', () => reportHeight());

renderSession();
host.post({ type: 'ready' });
