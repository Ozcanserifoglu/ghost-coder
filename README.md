# Ghost Coder

AI çözümü bulur, kodu **sen yazarsın.**

Cursor Agent'a normal şekilde yazarsın, agent çözümü hazırlayıp bir geliştiricinin yazacağı sıraya göre küçük adımlara böler (önce import, sonra fonksiyon iskeleti, sonra gövde...). Editörde sıradaki kod soluk ghost text olarak görünür; sen yazdıkça ilerler. Yanlış bir şey yazarsan anında kırmızıyla işaretlenir ve ne beklendiği gösterilir. Yan panelde her adımın açıklaması ve AI'ın yazdığı kodun tamamı durur.

## Kurulum

1. `ghost-coder-0.4.1.vsix` dosyasını indir.
2. Cursor'da `Ctrl+Shift+P` (Mac: `Cmd+Shift+P`) → **Extensions: Install from VSIX...** → dosyayı seç.
   (Alternatif: dosyayı Extensions paneline sürükle bırak.)
3. Cursor'u yeniden yükle: `Ctrl+Shift+P` → **Developer: Reload Window**.
4. Sağ alttaki durum çubuğunda **👁 Ghost Agent** yazısını görmelisin. Bu, agent modunun açık olduğu anlamına gelir.

API anahtarı gerekmez: çözümü Cursor'un kendi agent'ı (seçtiğin model) bulur.

## Kullanım (Cursor Agent ile)

1. Cursor'un chat panelini aç, modu **Agent** yap.
2. Normal şekilde ne istediğini yaz: "bu listeyi tarihe göre sıralayan bir fonksiyon ekle".
3. Agent her zamanki gibi dosyaları okuyup çözümü bulur, ama dosyalara dokunmaz. Planı `ghost_coder_start` aracıyla Ghost Coder'a gönderir (ilk seferde araç çağrısı için onay isteyebilir).
4. Editör açılır, sıradaki kod ghost text olarak görünür. Sen yazarsın.
5. Bitince agent'a "bitti" de. Agent durumu kontrol edip testleri/build'i çalıştırabilir ve düzeltme gerekiyorsa yeni bir plan gönderir.

Agent'ın normal şekilde (dosyaları kendisi düzenleyerek) çalışmasını istediğinde durum çubuğundaki **Ghost Agent** yazısına tıkla, mod kapanır. Tekrar tıklayınca açılır.

Agent'ın gönderdiği plan önce gerçek dosyalara karşı kontrol edilir (silinecek kod gerçekten var mı, çapa satırı bulunuyor mu, dosya var mı...). Hata varsa plan sana gelmeden agent'a geri döner ve agent düzeltip tekrar gönderir.

## Kullanım (agent olmadan, kendi API anahtarınla)

`Ctrl+Alt+G` (Mac: `Cmd+Alt+G`) → ne istediğini yaz. İlk seferde Anthropic API anahtarı sorar (console.anthropic.com). Bu yol Cursor dışında, normal VS Code'da da çalışır.

## Kısayollar

| Kısayol | İş |
|---|---|
| `Ctrl+Alt+G` | API anahtarıyla yeni oturum başlat |
| `Ctrl+Alt+.` | Takıldın mı? Bu adımı senin yerine yapar (dosya silme hariç) |
| `Ctrl+Alt+H` | İpucu modu: satır → kelime → kapalı |

Durum çubuğundaki `Ghost 2/5 · %40` yazısına tıklayınca panel açılır. Panelde **Kodu gizle** dersen kod bulanıklaşır (üstüne gelince görünür), kendini test etmek için iyi.

## Adım türleri — hepsini sen yaparsın

| Adım | Ne görürsün | Sen ne yaparsın |
|---|---|---|
| ✍️ Kod yaz | Ghost text | Kodu yazarsın |
| ✂️ Kod sil | Silinecek kod kırmızı ve üstü çizili | Seçip silersin (ör. `Ctrl+Shift+K`). Kırmızının dışında bir şey değiştirirsen uyarı çıkar, `Ctrl+Z` ile geri alınca kalkar |
| 📄 Dosya oluştur | Bildirim + panelde dosya yolu | Explorer'dan oluşturursun. "Yolu kopyala" deyip New File'a yapıştırabilirsin, klasör yoksa o da oluşur |
| 🗑️ Dosya sil | Bildirim + panelde dosya yolu | Explorer'dan silersin |

- Mevcut kodu **değiştirmek** = önce eski satırları sil, sonra yenisini aynı yere yaz. Silme biter bitmez imleç o boşluğa geçer.
- Extension adımı kendisi algılar: dosyayı oluşturduğunda/sildiğinde ya da kırmızı kod tamamen gidince bir sonraki adıma geçer. Algılamazsa "Oluşturdum / Sildim" butonu var.
- Takılırsan `Ctrl+Alt+.`: kod yazma/silme ve dosya oluşturmayı senin yerine yapar. **Dosya silmeyi asla senin yerine yapmaz**, sadece adımı atlar.
- AI'a projedeki dosya listesi ve açık sekmelerin içeriği de gönderilir, böylece diğer dosyalara dokunan çözümler üretebilir.

## Bracket'lar: dıştan içe yazım

Ghost, kodu deneyimli birinin yazdığı sırayla gösterir: önce en dıştaki yapı, sonra içi.

`await foo(bar(x), y).then(() => { done(); });` için:

1. Ghost: `await foo().then();` → `await foo()` yazarsın
2. `←` ile parantezin içine girersin → ghost: `bar(), y` → `bar()` yazarsın
3. `←` ile içine gir → `x` → `→` ile çık → `, y` → `→` ile çık
4. `.then()` → içine gir → `() => {}` → `{}` içine gir, **Enter** → `done();`

İmleç yanlış yerdeyse yanında **◂ içine gir (←)** ya da **▸ ilerle (→)** yazar. Parantezi kapatıp içine girmeden dışarı yazmaya devam edersen hata olarak işaretlenir.

Soldan sağa düz yazmak da her zaman kabul edilir. Ghost'un düz sırayla göstermesini istersen ayarlardan `ghostCoder.bracketOrder` → `linear`.

## Eşleştirme kuralları

- Girinti, boşluk ve satır sonu farkları sorun değil (`a+b` = `a + b`).
- İki kelime arasındaki boşluk zorunlu: `returnx` hata, `return x` doğru.
- Diğer her karakter birebir aynı olmalı.

## Bilinmesi gerekenler

- **Cursor Tab ve öneri penceresi oturum boyunca otomatik kapanır.** Yazdığın dosyanın dili için Cursor Tab kapatılır (`cursor.cpp.disabledLanguages` ayarı) ve editörün IntelliSense penceresi gizlenir. Oturum bitince ya da durdurulunca ayarların aynen eski haline döner.
- Oturum boyunca otomatik parantez/tırnak kapatma ve inline öneriler geçici olarak kapatılır, bitince eski haline döner (`ghostCoder.disableConflictingFeatures` ile kapatılabilir). Editör oturum ortasında çökerse bir sonraki açılışta otomatik geri yüklenir.
- Dosya oluşturma/silme için Cursor'da bir proje klasörü açık olmalı. Tek dosya açıkken o dosyanın klasörü kök kabul edilir.
- Dosya yeniden adlandırma ayrı bir adım değil: gerekirse "yeni dosya oluştur + yaz + eskisini sil" olarak planlanır.
- Model ayarı: `ghostCoder.model` (varsayılan `claude-sonnet-5-5`).

## Sorun giderme

- **Agent hâlâ dosyaları kendisi düzenliyor:** `Ctrl+Shift+P` → **Ghost Coder: Agent kuralını bu projeye yaz**. Bu, kuralı `.cursor/rules/ghost-coder.mdc` olarak projeye ekler. Ayrıca Cursor Settings → Rules bölümünde kuralın göründüğünü kontrol et. Gerekirse mesajına "ghost coder ile yaptır" ekle.
- **Agent aracı göremiyor:** Cursor Settings → MCP (Tools) bölümünde `ghostcoder` sunucusunun açık olduğunu kontrol et ve pencereyi yeniden yükle. Çok eski bir Cursor sürümündeysen extension `~/.cursor/mcp.json` dosyasına eklemeyi teklif eder.
- **Birden fazla Cursor penceresi açıksa** her pencere kendi bağlantısını kurar; plan normalde agent'a yazdığın pencerede açılmalı. Başka pencerede açılırsa şimdilik tek pencereyle çalış.
- Extension'ı kaldırmadan önce Ghost Agent modunu kapat ki proje kural dosyası (yazdıysan) silinsin.
- **"Needs authentication / Authenticate" görüyorsan:** 0.3.0 sürümündeki bir hataydı, 0.3.1'de düzeldi. Cursor Settings → MCP'de eski `ghost-coder` kaydı kaldıysa kapat/sil; yeni kaydın adı `ghostcoder`.
- **Teşhis için:** `View → Output` panelinde sağ üstteki listeden **Ghost Coder**'ı seç. Cursor'un sunucuya ne gönderdiği ve agent'ın planının neden reddedildiği orada yazar.
- **Yarıda agent'a devretmek:** Ghost Agent modunu kapatırsan açık oturum da kapanır. Oturum açıkken dosya Ghost dışından toplu olarak değişirse (ör. agent düzenlediyse) oturum kendini durdurur, böylece yanlış işaretleme kalmaz. Elle durdurmak için: **Ghost Coder: Durdur**.
