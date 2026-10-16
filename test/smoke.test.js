'use strict';
const assert = require('assert');
const M = require('./mock');
const { Selection, fsFiles, docs, decorations, messages, commands, globalSettings, applyEdit, editorFor, openDoc, DECO } = M;
let lastRequest = null;
let plan = null;
global.fetch = async (_url, opts) => {
  lastRequest = JSON.parse(opts.body);
  return { ok: true, text: async () => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(plan) }] }) };
};

const store = new Map();
const ext = require('../src/extension');
ext.activate({
  globalStorageUri: { fsPath: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-') },
  subscriptions: [],
  secrets: { get: async () => 'key', store: async () => {} },
  globalState: { get: (k) => store.get(k), update: async (k, v) => { if (v === undefined) store.delete(k); else store.set(k, v); } },
});
Object.assign(DECO, { region: 1, ghost: 2, error: 3, hint: 4, del: 5 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deco = (doc, name) => decorations.get(`${doc.uri.path}#${DECO[name]}`) || [];
const ghostText = (doc) => { const g = deco(doc, 'ghost'); return g[0] ? g[0].renderOptions.after.contentText : ''; };
const cursor = () => M.getActive().document.offsetAt(M.getActive().selection.active);
async function type(str) {
  const doc = M.getActive().document;
  let off = cursor();
  for (const ch of str) {
    applyEdit(doc, off, off, ch);
    off++;
  }
  const p = doc.positionAt(off);
  M.getActive().selection = new Selection(p, p);
  M.listeners.sel.forEach((f) => f({ textEditor: M.getActive() }));
}

(async () => {
  /* ---------- Senaryo 1: çok dosyalı ---------- */
  M.config.bracketOrder = 'linear';
  fsFiles.set('/proj/src/app.js', "const { add } = require('./old');\nconsole.log(add(1, 2));\n");
  fsFiles.set('/proj/src/old.js', 'exports.add = (a, b) => a + b;\n');
  const app = openDoc('/proj/src/app.js');
  M.setActive(editorFor(app));

  plan = {
    summary: 'math.js oluşturup old.js yerine onu kullanacağız.',
    steps: [
      { kind: 'create_file', file: 'src/math.js', title: 'Dosya', explanation: '' },
      { kind: 'type', file: 'src/math.js', anchor: null, title: 'Fonksiyon', explanation: '', code: 'function add(a, b) {\n  return a + b;\n}' },
      { kind: 'type', file: 'src/math.js', anchor: null, title: 'Export', explanation: '', code: 'module.exports = { add };' },
      { kind: 'delete_code', file: null, title: 'Eski import', explanation: '', code: "const { add } = require('./old');" },
      { kind: 'type', file: null, anchor: null, title: 'Yeni import', explanation: '', code: "const { add } = require('./math');" },
      { kind: 'delete_file', file: 'src/old.js', title: 'Eskiyi sil', explanation: '' },
    ],
  };

  M.setInputs(['old.js yerine math.js kullan']);
  await commands['ghostCoder.start']();
  assert.ok(/src\/old\.js/.test(lastRequest.messages[0].content), 'proje dosya listesi gönderilmeli');

  // Adım 1: kullanıcı dosyayı oluşturana kadar bekler, kendisi oluşturmaz
  assert.ok(messages.some((m) => m.includes('Şu dosyayı oluştur: src/math.js')), messages.join(' | '));
  await sleep(1300);
  assert.ok(!fsFiles.has('/proj/src/math.js'), 'extension dosyayı kendisi oluşturmamalı');
  fsFiles.set('/proj/src/math.js', ''); // kullanıcı Explorer'dan oluşturdu
  await sleep(1300);

  // Adım 2: yeni dosyada
  const math = docs.get('/proj/src/math.js');
  assert.ok(math, 'yeni dosya açılmalı');
  assert.strictEqual(M.getActive().document, math);
  assert.strictEqual(ghostText(math), 'function add(a, b) {');
  await type('function add(a, b) {\n  return a + b;\n}');
  await sleep(600);
  // Adım 3: önceki kodun hemen altında
  assert.strictEqual(ghostText(math), 'module.exports = { add };');
  await type('module.exports = { add };');
  await sleep(600);
  assert.strictEqual(math.text, 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };');

  // Adım 4: app.js'de silinecek kod kırmızı işaretli
  assert.strictEqual(M.getActive().document, app);
  const del = deco(app, 'del');
  assert.strictEqual(del.length, 1, 'silinecek kod işaretlenmeli');
  assert.strictEqual(app.getText(del[0].range), "const { add } = require('./old');\n");
  // yanlış yeri sil: console.log satırından bir parça
  const before = app.text;
  const i = app.text.indexOf('add(1');
  applyEdit(app, i, i + 3, '');
  assert.ok(deco(app, 'hint')[0].renderOptions.after.contentText.includes('Ctrl+Z'), 'yanlış yer uyarısı');
  applyEdit(app, i, i, 'add'); // Ctrl+Z
  assert.strictEqual(app.text, before);
  assert.ok(deco(app, 'hint')[0].renderOptions.after.contentText.includes('Bu kısmı sil'), 'geri alınca uyarı kalkmalı');
  // doğru satırı sil (Ctrl+Shift+K gibi)
  const lineLen = app.lineAt(0).text.length + 1;
  applyEdit(app, 0, lineLen, '');
  await sleep(600);

  // Adım 5: silinen yere yaz
  assert.strictEqual(ghostText(app), "const { add } = require('./math');");
  assert.strictEqual(cursor(), 0);
  await type("const { add } = require('./math');");
  await sleep(600);
  assert.strictEqual(app.text, "const { add } = require('./math');\nconsole.log(add(1, 2));\n");

  // Adım 6: dosya silme kullanıcıya bırakılır
  assert.ok(messages.some((m) => m.includes('Şu dosyayı sil: src/old.js')));
  await sleep(1300);
  assert.ok(fsFiles.has('/proj/src/old.js'), 'extension dosyayı kendisi silmemeli');
  fsFiles.delete('/proj/src/old.js'); // kullanıcı sildi
  await sleep(1300);
  assert.ok(messages.some((m) => /tamamlandı/.test(m)), 'bitmeli: ' + messages.join(' | '));
  assert.strictEqual(globalSettings['editor.autoClosingBrackets'], undefined, 'ayarlar geri yüklenmeli');
  console.log('Senaryo 1 (çok dosya) geçti ✓');

  /* ---------- Senaryo 2: plan oluşturmayı unutursa + skip ---------- */
  messages.length = 0;
  plan = {
    summary: '',
    steps: [
      { kind: 'type', file: 'src/new.js', anchor: null, title: 'Yaz', explanation: '', code: 'const x = 1;' },
      { kind: 'delete_file', file: 'src/math.js', title: 'Sil', explanation: '' },
    ],
  };
  M.setActive(editorFor(app));
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  assert.ok(messages.some((m) => m.includes('Şu dosyayı oluştur: src/new.js')), 'eksik create adımı eklenmeli');
  await commands['ghostCoder.skipStep'](); // "benim yerime oluştur"
  await sleep(100);
  assert.ok(fsFiles.has('/proj/src/new.js'));
  const nw = docs.get('/proj/src/new.js');
  await type('const x = 2');
  assert.strictEqual(deco(nw, 'error').length, 1, 'yanlış rakam hata göstermeli');
  assert.ok(deco(nw, 'hint')[0].renderOptions.after.contentText.includes('beklenen: 1'));
  applyEdit(nw, nw.text.length - 1, nw.text.length, '1;');
  await sleep(600);
  await commands['ghostCoder.skipStep'](); // "silmeden geç"
  await sleep(100);
  assert.ok(fsFiles.has('/proj/src/math.js'), 'silmeden geç dosyayı silmemeli');
  assert.ok(messages.some((m) => /tamamlandı/.test(m)));
  console.log('Senaryo 2 (eksik create + atlama) geçti ✓');

  /* ---------- Senaryo 3: dıştan içe bracket yazımı ---------- */
  M.config.bracketOrder = 'outsideIn';
  messages.length = 0;
  fsFiles.set('/proj/src/c.js', 'async function main() {\n}\n');
  const c = openDoc('/proj/src/c.js');
  M.setActive(editorFor(c));
  M.getActive().selection = new Selection(c.positionAt(23), c.positionAt(23)); // "{" satırının sonu
  plan = { summary: '', steps: [{ kind: 'type', file: 'src/c.js', anchor: 'async function main() {', title: 'Çağrı', explanation: '', code: '  await foo(bar(x), y).then(() => {\n    done();\n  });' }] };
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  const ed = M.getActive();
  const at = () => c.offsetAt(ed.selection.active);
  const moveTo = (o) => { ed.selection = new Selection(c.positionAt(o), c.positionAt(o)); listenersSel(); };
  const listenersSel = () => M.listeners.sel.forEach((f) => f({ textEditor: ed }));
  const ghostAt = () => { const gg = deco(c, 'ghost')[0]; return gg ? [c.offsetAt(gg.range.start), gg.renderOptions.after.contentText] : [null, '']; };
  const navText = () => { const n = (decorations.get(`${c.uri.path}#6`) || [])[0]; return n ? n.renderOptions.after.contentText : ''; };

  assert.strictEqual(ghostAt()[1], 'await foo().then();', 'en dış yapı katlanmış gösterilmeli');
  await type('await foo()');
  // imleç ) sonrasında; ghost parantezin içinde, ipucu "içine gir"
  let open1 = c.text.indexOf('foo(') + 4;
  assert.strictEqual(ghostAt()[0], open1, 'ghost ( ile ) arasında olmalı');
  assert.strictEqual(ghostAt()[1], 'bar(), y');
  assert.strictEqual(navText(), '◂ içine gir (←)', 'imleç ) sonrasında: içine gir ipucu');
  moveTo(open1); // ← ile içeri girdi
  assert.strictEqual(navText(), '', 'doğru yerde ipucu yok');
  await type('bar()');
  assert.strictEqual(ghostAt()[1], 'x');
  moveTo(at() - 1);
  await type('x');
  assert.strictEqual(navText(), '▸ ilerle (→)', 'bar içi bitti: dışarı çık ipucu');
  moveTo(at() + 1); // → bar'dan çık
  await type(', y');
  moveTo(at() + 1); // → foo'dan çık
  assert.strictEqual(ghostAt()[1], '.then();');
  await type('.then()');
  moveTo(at() - 1);
  await type('() => {}');
  moveTo(at() - 1);
  // Enter: editör "{\n    \n  }" yapar
  const o = at();
  applyEdit(c, o, o, '\n    \n  ');
  moveTo(o + 5);
  assert.strictEqual(ghostAt()[1], 'done();', 'Enter sonrası ghost ortadaki satırda: ' + ghostAt()[1]);
  assert.strictEqual(ghostAt()[0], o + 5);
  await type('done();');
  // fonksiyon içi bitti: geriye ")" sonrası ";" kaldı
  const close = c.text.lastIndexOf('})') + 2;
  moveTo(close);
  assert.strictEqual(ghostAt()[1], ';');
  await type(';');
  await sleep(600);
  assert.ok(messages.some((m) => /tamamlandı/.test(m)), 'bitmeli: ' + messages.join(' | ') + '\n' + c.text);
  assert.strictEqual(c.text, 'async function main() {\n  await foo(bar(x), y).then(() => {\n    done();\n  });\n}\n');
  console.log('Senaryo 3 (dıştan içe) geçti ✓');

  /* ---------- Senaryo 4: dosya dışarıdan toplu değişirse oturum durur ---------- */
  messages.length = 0;
  fsFiles.set('/proj/src/d.js', 'a();\nb();\n');
  const d = openDoc('/proj/src/d.js');
  M.setActive(editorFor(d));
  plan = { summary: '', steps: [{ kind: 'type', file: 'src/d.js', anchor: 'b();', title: 'x', explanation: '', code: 'c();' }] };
  M.setInputs(['test']);
  await commands['ghostCoder.start']();
  await type('c'); // kullanıcı yazıyor: sorun yok
  assert.ok(!messages.some((m) => /dışından/.test(m)));
  applyEdit(d, 0, 0, 'x1();\nx2();\nx3();\n'); // agent dosyanın başına 3 satır ekledi
  await sleep(50);
  assert.ok(messages.some((m) => /Ghost dışından/.test(m)), 'oturum durmalı: ' + messages.join(' | '));
  assert.strictEqual((decorations.get(`/proj/src/d.js#${DECO.ghost}`) || []).length, 0, 'ghost temizlenmeli');
  console.log('Senaryo 4 (dış değişiklik) geçti ✓');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
