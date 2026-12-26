/**
 * Güven Asistan — KULLANIM KILAVUZU (05.12.2026)
 *
 * Asistan SADECE bu kılavuzdaki bilgilere dayanarak cevap verir.
 * Bir ekran değiştiğinde ilgili bölüm AYNI patch ile güncellenmelidir.
 *
 * yollar : bölümün ait olduğu ekran adresleri (kullanıcı o ekrandaysa bölüm "açık ekran" sayılır)
 * roller : bölümü görebilecek roller (boşsa herkes)
 */

export type KilavuzRol =
  | 'SALES_STAFF'
  | 'STORE_MANAGER'
  | 'WAREHOUSE_MANAGER'
  | 'REGIONAL_MANAGER'
  | 'ACCOUNTANT'
  | 'ADMIN'
  | 'WORKSHOP_STAFF';

export interface KilavuzBolum {
  id: string;
  baslik: string;
  yollar: string[];
  roller?: KilavuzRol[];
  icerik: string;
}

const MUDUR_VE_UST: KilavuzRol[] = ['STORE_MANAGER', 'REGIONAL_MANAGER', 'ADMIN'];
const YONETIM: KilavuzRol[] = ['ADMIN', 'WAREHOUSE_MANAGER', 'REGIONAL_MANAGER', 'ACCOUNTANT'];

export const KILAVUZ: KilavuzBolum[] = [
  {
    id: 'genel',
    baslik: 'Genel: giriş, menü, roller',
    yollar: ['/login'],
    icerik: `
- Giriş: Kullanıcı adı ve şifre ile girilir. Şifre art arda yanlış girilirse hesap 5 dakika kilitlenir.
- PDKS uyarısı: "Patron PDKS'te bugün giriş kaydınız bulunamadı" çıkarsa, devam edilebilir ya da "Hayır, Çıkış" seçilir. Kayıt sorunu için yöneticiye haber verilir.
- Sol menü (mağaza ekranı): Kontrol Paneli, Satışlar (+ Yeni Satış, Müşteri Satış Detayları, Müşteriler), Transferler, Hazır Raporlarım, Günlük Kasa Raporu, Masraflar, Açık Hesap, Teslimat, Atölye (yetkiliyse), Garanti & İade, E-Ticaret (müdür/yönetici), Stok Sorgula. En altta "Çıkış Yap".
- Sağ alttaki "?" butonu bu asistanı açar.
- Roller: Satış personeli (kasiyer) satış yapar, kendi şubesini görür. Şube müdürü ayrıca vardiya açar, transfer kabul eder, kasa düzeltmesi ve e-ticaret yapar. Depo müdürü ve yönetim, Yönetim Paneli'ni (/admin) kullanır.
- Şubeler (aktif): ANA DEPO, GVN1, GVN2, GVN3, GVN6, GVN9, GUVENP2 (Panayır). Şirketler: ADESE (GVN1, GVN3, GVN6, GVN9, GVNP) ve NG (GVN2, ANA DEPO, GUVENP2).`,
  },
  {
    id: 'vardiya',
    baslik: 'Vardiya açma',
    yollar: ['/shift/open'],
    icerik: `
- Satış yapabilmek için şubede vardiya AÇIK olmalı. Kapalıysa Yeni Satış ekranında "Açık vardiya bulunamadı. Lütfen önce vardiya açın." yazar ve "Vardiya Aç →" butonu çıkar.
- Vardiyayı sadece Şube Müdürü ve Yönetici açabilir. Satış personeli açamaz; "Vardiya açık değil" uyarısında müdüre haber verir.
- Adımlar (müdür): 1) "Vardiya Aç" ekranına girin. 2) "Açılış Kasası (TL)" alanına kasadaki nakit tutarı yazın. 3) İsterseniz not yazın. 4) "Vardiyayı Aç" butonuna basın.`,
  },
  {
    id: 'kontrol-paneli',
    baslik: 'Kontrol Paneli (ana sayfa)',
    yollar: ['/'],
    icerik: `
- Rolünüze göre farklı görünür. Satış personeli: kendi satışları, prim durumu, "Bugün ne yapmalıyım?" görev listesi (laboratuvara gönderilmeyenler, yarım kalan satışlar, teslime hazır olup müşterisi aranmayanlar, vadesi gelen açık hesaplar).
- Şube müdürü: mağaza özeti, personel performansı, aylık hedef ilerlemesi, günlük durum notu ve "📧 E-posta Gönder" ile günlük durum raporu, gün sonu kontrol listesi, "Görevli Ata".
- Kasa hareketi (müdür): "Kasa Hareketi" ile kasaya Nakit Giriş, Nakit Çıkış, Avans veya Bankaya Nakit Yatırma kaydı girilir. Tür, Tutar ve Açıklama yazılıp "Kaydet"e basılır.
- Tarih filtreleri: Bugün, Bu hafta, Bu ay, Bu yıl, Özel aralık. "Excel dışa aktar" ve "PDF al" ile çıktı alınır.`,
  },
  {
    id: 'satis',
    baslik: 'Yeni satış yapma (adım adım)',
    yollar: ['/sales/new'],
    icerik: `
Yeni satış ekranı üstte adımlardan oluşur: Müşteri → Ürünler → Fiyat → Ödeme → Ölçüler → Temin → Onay. Sağda her zaman "Özet" (müşteri, reçete, ödeme tipi, kampanya, toplamlar) görünür.
Ön koşul: Vardiya açık olmalı.
1) Müşteri:
   - "Telefon / Ad ara" kutusuna en az 3 karakter yazın. Bulunursa seçin.
   - Bulunamazsa "Hızlı Müşteri Oluştur": Ad Soyad ve Telefon zorunlu (TC, doğum tarihi, e-posta, adres isteğe bağlı). KVK onayı istenir.
   - Eski sistemde (Siber Optik) kaydı varsa "📜 SİBER OPTİK ARŞİVİ" çıkar; "Mevcut kayda bağla" ile eski geçmiş bağlanır.
   - Reçete: "REÇETE GEÇMİŞİ"nden "Bu reçeteyi kullan" ya da "+ Yeni Reçete Ekle" (gözlük: Daimi/Yakın SPH-CYL-AKS-ADD-PD) / "+ Lens Reçetesi Ekle". E-reçeteli satışta E-Reçete Numarası, Tarih, Hastane, Doktor, Tanı zorunludur.
   - "Satışa Devam Et →".
2) Ürünler (Kalemler):
   - "+ Kalem Ekle" → "Adım 1 — Ürün tipi seç": "👓 Kendi Çerçevesi → Cam Ekle" (müşteri kendi çerçevesini getirdiyse), "🔍 Ürün Ara → Çerçeve Seç", "🕶 Sadece Çerçeve (Cam Yok)".
   - Ürün arama: Barkod, UTS kodu, Lot/Seri veya Ürün adı ile; barkod okuyucu ya da kamera kullanılabilir. "Sadece bu mağazada stokta olanlar" kutusu ile süzülür.
   - Cam eklerken: kategori ağacından seçilir (Progresif, Tek Odaklı, Kişiye Özel, Stok Cam, Güneş Camları…). Reçete varsa "✦ Reçeteye göre öneri göster" uygun stok camları listeler.
   - Çerçeveye cam eklemek için kalemdeki "+ Cam Ekle". İki cam eklenince sistem "Bu cam … ile aynı gözlüğe mi ait?" diye sorar: "Evet, eşle" ya da "Hayır, ayrı gözlük / tek cam".
   - Cama renklendirme, ayna kaplama, prizma, odak kaydırma, inceltme için kalemdeki "🎨 Özel İşlem". Hazır güneş camı için ilgili ekran açılır (Hammadde, Özellik, Renk, Baz, Kaplama seçilir).
   - Kalemde Adet, Birim Fiyat, İndirim (₺ Tutar ya da % Oran), KDV oranı düzenlenebilir; "Düzenle" / "Sil". Personel alışverişinde "Personel Fiyatı Uygula".
3) Fiyat:
   - Ödeme tipi: Normal, SGK, Vakıf Ödemesi, Özel Sigorta.
   - SGK: "SGK Hakkı Var — kapsam seç" → kapsam (Daimi/Yakın cam, çok odaklı, çerçeve; çerçeve menşei Yerli/İthal) → "Hesapla". İstenirse SGK hakkı elle girilir.
   - Kampanya: "Kampanya ekle" → tanımlı kampanyalardan seçin. "Kasa İndirimi": indirim tutarını yazın, sistem satırlara dağıtır. "HEDİYE ÇEKİ": çek kodu + tutar.
   - "Ödemeye Geç →".
4) Ödeme:
   - "Ödeme Ekle": Tür (Nakit, Kredi Kartı, Havale, Açık Hesap) + Tutar. Kredi kartında Banka, POS ve Taksit seçilir; Havalede hangi bankaya yatırıldığı yazılır.
   - Birden fazla ödeme eklenebilir (örn. bir kısmı nakit, kalanı kart). "Kalan" sıfır olana kadar ödeme ekleyin; ödenmeyen kısım için "Açık Hesap" seçilir.
   - Resmi fatura isteniyorsa "✅ Resmi e-Fatura Kesilsin" işaretlenir.
5) Ölçüler (sadece cam/lens varsa):
   - Her cam için "Ölçüm" girilir: sağ/sol göz aktif, montaj yüksekliği (RPH/LPH), çap, vertex, pantoskopik açı, çerçeve bombe açısı, çerçeve ölçüleri (A, B, DBL, ED). "⚡ Standart Doldur" boş alanları standart değerlerle doldurur. Özel baz, prizma, odak kaydırma, engraving isteğe bağlı. "Kaydet" → "✓ Ölçüm girildi" → "Onaya Geç →".
6) Temin (Stok & Temin Durumu):
   - Sistem ürünlerin stokta olup olmadığına bakar. Mağazada yoksa "📍 Transfer kaynağı seçin" ile başka şubeden getirtilir ya da tedarikçiden sipariş verilir ("✅ Sipariş verildi — tedarikçiden gelecek"). "❌ Hiçbir lokasyonda stokta yok" görülebilir. "Onaya Devam →".
7) Onay: "Ödeme planı hazır. Satışı kesinleştirmek için onaylayın." → onaylayın.
Satış sonrası ekran ("Satış Tamamlandı!"):
   - Satış belgesi ve e-fatura durumu görünür.
   - Cam/lens varsa "Atölye Şubesi" seçilip laboratuvara gönderilir; "Tahmini Teslim Tarihi" ve not yazılır.
   - "🪪 Kart Bas": Garanti / Reçete Kartı basar.
   - "Yeni Satış" ile yeni satışa geçilir.
Sık sorunlar: "Ödeme planı eksik" → Ödeme adımında kalan sıfırlanmadı. "Onay için önce ödeme adımını tamamlayın" → önce Ödeme adımını bitirin. Yarım kalan satış "Satışlar" listesinde "Taslak (Yarım Kalan)" olarak durur, "Devam Et" ile kaldığı yerden sürer.`,
  },
  {
    id: 'stok-cam',
    baslik: 'Stok cam (Org Et, Plus, Prime, ZEISS) nasıl bulunur — EN SIK SORULAN',
    yollar: ['/sales/new'],
    icerik: `
Stok camların adı şöyledir: "Org Et 1.56 -0075 -0050" → Org Et (cam türü), 1.56 (incelik/indis), -0075 (SPH -0.75), -0050 (CYL -0.50).
Adımlar:
1) Yeni satışta "Ürünler" adımında çerçeve kalemindeki "+ Cam Ekle"ye basın. Müşteri kendi çerçevesini getirdiyse "+ Kalem Ekle" → "👓 Kendi Çerçevesi → Cam Ekle".
2) Kategori seçin: "Stok Cam" → "Beyaz" ya da "Fotokromik" → grup:
   - "Standart": Org Et 1.56, Org Et 1.61, Org Et 1.67 (fotokromikte Org Et 1.56).
   - "Plus": Plus 1.56 Blue, Plus 1.57 Kırılmaz (fotokromikte Plus 1.56 Fotokromik).
   - "Prime": Prime 4/2 %25, ZEISS 1.56 DVP, ZEISS 1.56 Blue.
3) Arama kutusuna numarayı 4 HANELİ yazın (nokta, virgül ve artı işareti YOK):
   - SPH -0.75 → -0075 · SPH -2.00 → -0200 · SPH +1.25 → 0125 · SPH 0 → 0000
   - CYL her zaman eksi yazılır: CYL -0.50 → -0050 · silindir yoksa -0000
   - Örnek: SPH -0.75 CYL -0.50 için "-0075 -0050" yazın. İnceliği de belirtmek için "1.61 -0075 -0050".
   - İKİ numara yazarsanız (SPH CYL) sadece o cam gelir: "-0200 0000" → yalnız -2.00 / 0.00 (+2.00 ya da başka silindir gelmez). "0000" ile "-0000" aynıdır.
   - TEK numara yazarsanız ("0200") SPH'de ya da CYL'de 2.00 olan bütün camlar, bütün cam türlerinden gelir (Org, Org Et, Blue…). İşaretli yazarsanız ("-0200") sadece eksiler gelir.
   - Başına cam türünü yazarsanız ("1.56 Blue -0200 0000") sadece o türün camları gelir.
4) Kolay yol: Müşteriye reçete girildiyse cam ekranında "✦ Reçeteye göre öneri göster"e basın. Sistem sağ ve sol göz için uygun stok camları kendisi bulur (artı silindirli reçetenin karşılığını da arar).
Bulamıyorsanız:
- "-0.75" ya da "-0,75" gibi noktalı/virgüllü yazmayın; "-0075" yazın. "+" işareti koymayın.
- Doğru kategoride olduğunuzu kontrol edin: beyaz cam "Beyaz" altında, fotokromik cam "Fotokromik" altında.
- Doğru incelik (1.56 / 1.61 / 1.67) ve doğru grup (Standart / Plus / Prime) seçili mi bakın.
- Yine çıkmıyorsa o numara katalogda tanımlı olmayabilir; yöneticiye bildirin.`,
  },
  {
    id: 'satislar',
    baslik: 'Satışlar listesi ve satış detayı',
    yollar: ['/sales'],
    icerik: `
- "Satışlar" ekranında arama kutusuna müşteri adı, telefon, referans no veya ID yazılır. Durum filtresi: Tamamlandı, Ödendi, Taslak (Yarım Kalan), Bekliyor, Kısmi, İptal.
- Satırda "Detay" satışı açar; taslak satışlarda "Devam Et" satışa kaldığı yerden devam ettirir. "Ürün Sayısı" iptal edilen kalemleri saymaz.
- Satış detayında: kalemler, finansal özet (SGK/vakıf katkısı dahil), ödemeler, reçete ve montaj ölçüleri, belgeler (satış belgesi ve resmi e-fatura PDF'i).
- Detaydaki işlemler (yetkiye göre görünür):
  - "Durum Değiştir": tüm kalemlere uygulanır (Laboratuvara Gönderildi, Hazır, Teslim Edildi…).
  - Satış Temsilcisi "Düzelt": satışı yapan personeli değiştirir.
  - "KDV Düzeltme": doğru KDV oranı ve en az 5 karakter sebep yazılır.
  - "Reçete Düzeltme": onaydan sonra fark edilen SPH/CYL/AKS/ADD hatası düzeltilir.
  - "Açık Hesap Ödeme" → "Ödeme Gir": kalan borç için tahsilat (tutar, tür, banka/POS).
  - "Satışı İptal Et": geri alınamaz; en az 5 karakter iptal nedeni yazılır ve yetkili onayı gerekir.`,
  },
  {
    id: 'musteriler',
    baslik: 'Müşteriler, müşteri bilgisi/isim değiştirme ve Müşteri Satış Detayları',
    yollar: ['/musteriler', '/musteri-satis-detaylari'],
    icerik: `
- "Müşteriler": ad, telefon veya TC ile (en az 3 karakter) arayın. "Satışları Gör" müşterinin satışlarını açar.
- MÜŞTERİ BİLGİSİ DEĞİŞTİRME (isim/ad soyad düzeltme, soyadı değişikliği, telefon, TC, doğum tarihi, e-posta, adres, not) — iki yoldan yapılır:
  A) "Müşteriler" ekranından:
   1. Sol menüde "Satışlar" altındaki "Müşteriler"e girin.
   2. Arama kutusuna müşterinin adını, telefonunu veya TC'sini yazın (en az 3 karakter).
   3. Müşteri kartında "Düzenle"ye basın.
   4. Değiştirmek istediğiniz alanı düzeltin: Ad Soyad*, Telefon*, TC Kimlik No, Doğum Tarihi, E-posta, Not (* zorunlu).
   5. "Kaydet"e basın. Vazgeçmek için "İptal".
  B) Satış yaparken (Yeni Satış → "Müşteri" adımı):
   1. Müşteriyi arayıp seçin.
   2. Müşteri bilgilerinin altındaki "Bilgileri Güncelle"ye basın.
   3. Açılan pencerede Ad Soyad*, Telefon*, TC Kimlik, Doğum Tarihi, E-posta, Adres, İl, İlçe, Not alanlarını düzeltin.
   4. "Kaydet"e basın.
  - Telefon değiştirildiyse yanındaki "KVK Sorgula" ile KVK onayı yeniden alınır.
  - Değişiklik müşteri kartına yazılır; programdaki satışlarında yeni bilgi görünür. Kesilmiş e-fatura/e-arşiv belgeleri değişmez.
  - Aynı kişinin iki ayrı kartı varsa (mükerrer kayıt) kartları personel birleştiremez; yöneticiye bildirin.
- "Müşteri Satış Detayları": tüm şubelerde satış kalemlerini arar (örn. Varilux, 1.67, lot no). Filtreler: Hepsi, Firmaya siparişi olanlar, Firma ürün adı eksik olanlar. "⬇ Excel" ile dışa aktarılır.`,
  },
  {
    id: 'transfer',
    baslik: 'Transferler (gönderme ve kabul)',
    yollar: ['/transferler', '/admin/depo'],
    icerik: `
"Transferler" sayfasında iki sekme var: "+ Yeni Transfer" ve "Gelen & Giden".
Transfer gönderme (+ Yeni Transfer):
 1) "Çıkış Lokasyonu" (ürünün çıktığı yer) ve "Giriş Lokasyonu" (gideceği yer) seçin. İkisi aynı olamaz.
 2) "Ürün Ekle" ile ürünü barkod, UTS kodu, lot/seri, iç referans veya ürün adıyla bulun. Lot takipli üründe stokta olan lot seçilir ("Bu ürün lot/seri takipli, transfer için lot seçilmeli").
 3) Gerekirse not yazın, transferi gönderin.
 - Aynı şirket içindeki transferler KDV'siz, şirketler arası (ADESE ↔ NG) transferlerde fatura kesilir; bunu sistem kendisi yapar.
 - ANA DEPO'dan çıkan transferler ve GVN2'den çıkan, tamamı cam/lens olan transferler mağazada kabul beklemeden doğrudan stoğa girer.
Kabul (Gelen & Giden):
 - Sekmeler: "Kabul bekleyenler (sayı)", "Kabul edilenler" (son 14 gün), "Gönderdiklerim".
 - Kartta "Kimden: (şube) · X ürün", tarih, gönderen personel ve ürün listesi yazar. 2 günden uzun bekleyenlerde "X gündür kabul bekliyor" uyarısı çıkar.
 - Tek transfer: karttaki "Kabul et". Hepsi: üstteki "✓ Hepsini kabul et" → "Hepsi mağazaya ulaştı mı?" → "Evet, … transferi kabul et". Kabulden sonra etiket basma penceresi açılır.
 - Kabulü sadece Şube Müdürü ve Yönetici yapabilir; personel "Kabul işlemini mağaza müdürü yapabilir" uyarısını görür.
 - Ürün eksik/kırık geldiyse kabul etmeden "Sorun bildir" ile not yazılıp "Sorunu gönder"e basılır.
 - "📦 Kutu çıktısı" transferin kutu etiketini basar.
 - "Bu transferde eksik ürün var" hatası: gönderilen ürün sayısı eksik; yöneticiye bildirilir.
Yönetim Paneli → Depo Yönetimi'nde de aynı kabul ekranı vardır; orada şube seçilebilir, e-Fatura/e-İrsaliye/ÜTS durumları görünür.`,
  },
  {
    id: 'kasa-raporu',
    baslik: 'Günlük Kasa Raporu',
    yollar: ['/reports'],
    icerik: `
- "Günlük Kasa Raporu": "Tarih" seçip "Rapor Getir"e basın. Satış (net ciro, komisyon), Kasa, Ödeme Dağılımı (Nakit, Kart brüt/net, KDV) ve Banka Kırılımı (banka, taksit, brüt, net) görünür. "Excel İndir" ile çıktı alınır.`,
  },
  {
    id: 'raporlarim',
    baslik: 'Hazır Raporlarım',
    yollar: ['/raporlarim'],
    icerik: `
- Size tanımlanan rapor şablonları listelenir: "PDF İndir", "Excel İndir", "E-posta Gönder".
- İhtiyacınız olan rapor yoksa "Yeni Rapor Talep Et" ile ihtiyacınızı (en az 5 karakter) yazıp gönderin.`,
  },
  {
    id: 'masraflar',
    baslik: 'Masraflar ve kasa bakiye düzeltme',
    yollar: ['/masraflar'],
    icerik: `
- Masraf girişi: Kategori seçin, Tutar (TL) yazın, Tedarikçi / Kişi arayın (bulunamazsa serbest metin yazılabilir), açıklama yazıp kaydedin. Masraf kasadan nakit çıkışı olarak düşer.
- "Kasa Bakiye Düzeltme (sadece müdür)": devreden bakiyeyi düzeltmek için gün seçilir; Nakit, Kart, KDV, Komisyon, Ciro, Vakıf, SGK, Açık Hesap alanlarından en az birine tutar ve açıklama yazılır. Geçmiş düzeltmeler altta listelenir.`,
  },
  {
    id: 'acik-hesap',
    baslik: 'Açık Hesap (veresiye tahsilatı)',
    yollar: ['/acik-hesap'],
    icerik: `
- Üstte toplam açık bakiye ve "Açık hesaplı müşteriler" listesi görünür. Müşteri isim veya telefonla (en az 3 karakter) aranır.
- Satış bazında tahsilat: müşteriyi açın → satırdaki "Ödeme Gir" → ödeme tutarı, tür (Nakit/Kart/Havale), kartta Banka-POS-Taksit, havalede banka → "Kaydet".
- "💰 Toplu Ödeme Gir": toplam tutar girilir, sistem en eski borçtan başlayarak satışlara dağıtır (FIFO önerisi); dağıtım toplamı girilen tutara eşit olmalıdır.
- Sistemde satışı olmayan eski (kağıt üstü) borç tahsilatı: "1. Müşteri Seç" (yoksa "+ Yeni Müşteri Kaydı Aç") → "2. Tahsilat Bilgisi" (Tutar, Ödeme türü, Banka/POS/Taksit, Açıklama). Son manuel tahsilatlar altta listelenir.`,
  },
  {
    id: 'teslimat',
    baslik: 'Teslimat (sipariş, laboratuvar, teslim)',
    yollar: ['/teslimat'],
    icerik: `
- Sekmeler: "Satış Teslimat", "Kargo Tara", "Özel Sipariş Teslim".
- Satış Teslimat: durumlar "🔵 Sipariş Verildi", "🟡 Laboratuvarda", "🟢 Hazır", "Teslim Edildi". Üstte bekleyen, laboratuvardaki ve teslime hazır sayıları yazar. Müşteri gözlüğü aldığında "Teslim Et".
- Cam/lens laboratuvara gönderilmemişse "Laboratuvara Gönder" → hangi atölyeye gönderileceği seçilir.
- Kargo Tara: tedarikçiden gelen koliyi "Barkod okutun…" kutusuna okutun; kodlar kaydedilir ve sipariş "teslim alındı" olur.
- Teslim edilen kalemler ana listede görünmez, durum filtresinden bakılır.`,
  },
  {
    id: 'atolye',
    baslik: 'Atölye',
    yollar: ['/atolye'],
    roller: ['WORKSHOP_STAFF', 'STORE_MANAGER', 'WAREHOUSE_MANAGER', 'ADMIN'],
    icerik: `
- Laboratuvara gönderilen siparişler "📥 Gelen Siparişler" sekmesinde listelenir; işlenip hazır olanlar satış ekibine bildirilir. "✅ Bugün Tamamlanan" bugün bitenleri gösterir.
- Sorun olursa "⚠️ Sorun Bildir": sorun türü (Cam kırıldı, Çerçeve kırıldı, Ölçüm kaydırması…) ve not. Başka lokasyonda stok varsa kaynak seçilerek yeniden temin istenir.`,
  },
  {
    id: 'garanti',
    baslik: 'Garanti & İade',
    yollar: ['/garanti', '/admin/garanti'],
    icerik: `
Yeni garanti/iade kaydı:
 1) "Adım 1 — Müşteri ara": telefon veya müşteri adı → "Ara".
 2) "Adım 2 — Satış seç": müşterinin tamamlanmış satışı.
 3) "Adım 3 — Kalem seç": ilgili ürün (lot/seri, barkod, UTS görünür).
 4) "Adım 4 — Garanti formu": Kayıt türü (Tamir, Değişim, İade), Beklenen sonuç (Yeni ürün, Parça/tamir, Puan yükleme, Para iadesi, Belirsiz), Sorun açıklaması → "Kaydı oluştur".
 - Oluşan "Takip Numarası" ile kayıt izlenir; "📄 PDF" ile belge basılır.
- Başka optikten alınmış ürün için "Dış Müşteri Kaydı": Ad Soyad*, Telefon*, Ürün Adı/Marka/Model*, alındığı yer, sorun.
- Listede durum/kategori filtresi vardır; kayıtta "Durum güncelle", operasyon notu ve iletişim notları eklenir.`,
  },
  {
    id: 'eticaret',
    baslik: 'E-Ticaret',
    yollar: ['/eticaret'],
    roller: MUDUR_VE_UST,
    icerik: `
- Şubeye düşen e-ticaret siparişleri listelenir (Aktif/Hazırlanacak, Tümü). Durumlar: Yeni, Şube Seçiliyor, Hazırlanıyor, Kargoya Verildi, Stok Yok, Hata.
- Sipariş hazırlanınca "📦 Kargo Çıktısı" ve "🧾 E-Fatura" basılır; "Kargoya Ver" → kargo takip numarası (isteğe bağlı) → onay.`,
  },
  {
    id: 'stok-sorgula',
    baslik: 'Stok Sorgula',
    yollar: ['/stok-sorgula'],
    icerik: `
- "ARAMA" kutusuna ürün adı, renk, barkod, UTS, lot no yazın ya da "MODEL ARA" ile model kodu (örn. MU2237) arayın.
- "ŞUBE / LOKASYON" ve "KATEGORİ" ile süzün; "Sadece stokta olanlar", "Rezerve dahil et" seçenekleri vardır. "Filtreleri Temizle" sıfırlar.
- Sonuçta model, renk, nitelik, barkod ve şube şube stok görünür; okutulan lot/karekod "★" ile işaretlenir.`,
  },
  {
    id: 'etiket',
    baslik: 'Etiket basma',
    yollar: ['/admin/etiket-merkezi'],
    icerik: `
- Transfer kabulünden sonra "Etiket Basmak İster misiniz?" penceresi açılır: basılacak ürünleri ve adetleri seçip basın. Yazıcı yoksa "Ham Kodu İndir (.txt)".
- Fiyatı değişen ürünlerin etiketleri "Fiyat değişen ürünler" listesinden ("Etiket basılması gereken fiyat değişiklikleri") seçilip basılır.
- Yönetim Paneli → Etiket Merkezi: "okut" modunda ürünün UTS karekodu okutulup etiketi basılır; filtre modunda şube/kategoriye göre toplu etiket basılır. Aynı UTS birden fazla lotta kayıtlıysa seçili konumda stokta olan lot alınır.`,
  },
  {
    id: 'sayim',
    baslik: 'Sayım',
    yollar: ['/admin/depo'],
    roller: YONETIM,
    icerik: `
- Yönetim Paneli → Depo Yönetimi → Sayım: şube seçilir, ürünler lot lot listelenir. Arama ve "Sadece farklılar" filtresi vardır.
- "Sayılan" sütununa sayılan adet yazılır; boş bırakılan satır stoğu sıfırlamaz. Kaydetmeden önce onay sorulur.
- Excel ile sayım ve envanter yükleme işleri Stok Yönetimi'ndeki "Excel envanter yükleme" ile yapılır (yönetici).
- Satış fiyatı MODEL bazındadır: bir kartın (varyantın) fiyatı değiştirilince aynı modelin bütün renk/ölçüleri bu fiyatı alır; aynı üründeki başka modeller etkilenmez. Fiyatlar KDV dahildir.
- Modellere farklı fiyat verilmiş üründe ana satırdan (şablondan) tek fiyat yazılamaz; fiyat ürünü açıp kart satırından değiştirilir. Toplu fiyatta yüzde/sabit artış kullanılabilir.`,
  },
  {
    id: 'siparis-yonetimi',
    baslik: 'Sipariş Yönetimi · Sipariş Formu (yeni ürün kartı açma)',
    yollar: ['/admin/siparis-yonetimi'],
    roller: ['ADMIN', 'WAREHOUSE_MANAGER'],
    icerik: `
Yönetim Paneli → DEPO → "Sipariş Yönetimi". Firmaya verilecek siparişin formu burada hazırlanır. BU EKRANDA STOK GİRİLMEZ; stok, fatura gelince Ürün Girişi'nde girilir.
"Sipariş Formu" sekmesi:
1) "Teslim yeri" (ANA DEPO, GVN1…), "Firma (cari)": firma adını ya da VKN'yi yazın, carilerden seçin. Cari yoksa listedeki "+ Yeni cari aç" ile açılır (VKN vb. isteğe bağlı). "Beklenen tarih" ve "Not" isteğe bağlı.
2) Barkod okutun: sistemde varsa ürün direkt forma eklenir (aynı ürün tekrar okutulursa adet artar).
3) Yoksa "+ Ürün tanımla" (5 adım, her adımda "← Geri" ile bir önceki seçime dönülür):
   - 1 · Marka: yazın, listeden seçin. Gerçekten yeni markaysa "+ Yeni marka" ve kategori seçilir.
   - 2 · Model: model numarasını yazın (örn. 145). Aynı modelin farklı yazımları (145OO, OKK145OO, OKK145) "benzer model var" diye gösterilir; aynı modelse listeden seçin. Yoksa "+ Hiçbiri değil, yeni model".
   - 3 · Renk: mevcut renkler listelenir; yoksa "+ Yeni renk" (C01/C0001 → C1, Üst Grup hariç).
   - 4 · Ölçü: mevcut ölçüler; yoksa yeni ölçü (ilk sayı, örn. 51).
   - 5 · Barkod (başka ürüne aitse sistem durdurur; yoksa "Otomatik barkod": tarih + sıra no, örn. 20261207000001), adet, fiyat. Fiyat ZORUNLU DEĞİL.
   - Renk/ölçü belli değilse "Eksik bilgiyle forma ekle" denebilir; satır "Bilgi eksik" kalır.
4) Listede yeni ürün satırlarının model/renk/ölçü/barkod/adet/fiyat alanları düzeltilebilir; ✕ satırı çıkarır.
5) "Formu kaydet": bilgisi tam (marka, model, renk, ölçü, barkod) yeni ürünlerin kartı HEMEN açılır ("✓ Kart açıldı"). Eksikler "Bilgi eksik" kalır; tamamlayıp tekrar kaydedin. Mevcut kartların fiyatı bu ekrandan değişmez.
6) "Firmaya iletildi" ile durum işaretlenir; "İptal et" ile iptal edilir.
"Siparişler" sekmesi: tüm sipariş formları (firma ziyareti siparişleri dahil) durumlarıyla listelenir; "Aç / düzenle" ile forma dönülür. Gelen/İptal olanlar değiştirilemez.
- Form sayfa kapansa da kaybolmaz (aynı bilgisayarda taslak tutulur).
- Fatura gelince: Depo → Ürün Girişi'nde satırlar adımında mavi "📦 Bu firmadan beklenen sipariş formları" kutusu çıkar (seçilen carinin açık formları üstte). "Faturayla eşleştir" faturadaki satırları formdaki ürünlerle (aynı ürün kartı / barkod) bağlar ve faturada olmayan kalemleri söyler. Tek satır için satırda "📦 Form?" deyip kutudan kalemi seçin. Giriş tamamlanınca gelen adet forma işlenir; hepsi gelince form "Geldi" olur.`,
  },
  {
    id: 'yonetim-paneli',
    baslik: 'Yönetim Paneli (genel bakış)',
    yollar: ['/admin'],
    roller: YONETIM,
    icerik: `
Menü başlıkları:
- MAĞAZA YÖNETİMİ: Tanımlamalar (kullanıcılar, şubeler, komisyon), Kampanyalar.
- DEPO: Depo Yönetimi (transfer, kabul, sayım, gelen faturalar), Stok Yönetimi (Excel envanter yükleme, stok düzenleme), Etiket Merkezi, Ürün Yapılandırma, Garanti & İade, UTS Yönetimi.
- SATIŞLAR: Satış Yönetimi (tüm şubeler).
- MUHASEBE & FİNANS: Muhasebe, Finans Yönetimi, İK & Prim.
- PATRON PANELİ, RAPOR MOTORU (Hazır Raporlar, Rapor Matrisi), SİSTEM (Sunucu Güncelle).
- Gelen faturalar: Depo Yönetimi'nde "Kalan yeni faturaları da çek" ile Uyumsoft'tan gelen e-faturalar çekilir; ürün girişi faturalı giriş ile yapılır.
- Bu ekranların ayrıntılı adımları kılavuzda yoksa asistan "bu konuda kılavuzda bilgi yok, yöneticinize sorun" der.`,
  },
];

/** Ekran adresinden okunur ekran adı */
export function ekranAdi(yol: string): string {
  const y = (yol || '').split('?')[0];
  const tablo: [string, string][] = [
    ['/sales/new', 'Yeni Satış'],
    ['/sales/', 'Satış Detayı'],
    ['/sales', 'Satışlar'],
    ['/musteri-satis-detaylari', 'Müşteri Satış Detayları'],
    ['/musteriler', 'Müşteriler'],
    ['/transferler', 'Transferler'],
    ['/raporlarim', 'Hazır Raporlarım'],
    ['/reports', 'Günlük Kasa Raporu'],
    ['/masraflar', 'Masraflar'],
    ['/acik-hesap', 'Açık Hesap'],
    ['/teslimat', 'Teslimat'],
    ['/atolye', 'Atölye'],
    ['/garanti', 'Garanti & İade'],
    ['/eticaret', 'E-Ticaret'],
    ['/stok-sorgula', 'Stok Sorgula'],
    ['/shift/open', 'Vardiya Aç'],
    ['/admin/depo', 'Yönetim Paneli → Depo Yönetimi'],
    ['/admin/siparis-yonetimi', 'Yönetim Paneli → Sipariş Yönetimi'],
    ['/admin/stok-yonetimi', 'Yönetim Paneli → Stok Yönetimi'],
    ['/admin/etiket-merkezi', 'Yönetim Paneli → Etiket Merkezi'],
    ['/admin/garanti', 'Yönetim Paneli → Garanti & İade'],
    ['/admin', 'Yönetim Paneli'],
    ['/', 'Kontrol Paneli'],
  ];
  for (const [onek, ad] of tablo) {
    if (onek === '/' ? y === '/' : y.startsWith(onek)) return ad;
  }
  return y || 'bilinmiyor';
}

function bolumEslesir(b: KilavuzBolum, yol: string): boolean {
  const y = (yol || '').split('?')[0];
  return b.yollar.some((p) => (p === '/' ? y === '/' : y.startsWith(p)));
}

/** Rol için görünür bölümler; açık ekranın bölümleri başta */
export function kilavuzMetni(rol: string, yol: string): { acikEkran: string; metin: string } {
  const gorunur = KILAVUZ.filter((b) => !b.roller || b.roller.includes(rol as KilavuzRol));
  const acik = gorunur.filter((b) => bolumEslesir(b, yol) && b.id !== 'genel' && b.id !== 'yonetim-paneli');
  const diger = gorunur.filter((b) => !acik.includes(b));
  const yaz = (b: KilavuzBolum) => `### ${b.baslik}\n${b.icerik.trim()}`;
  return {
    acikEkran: ekranAdi(yol),
    metin: [
      acik.length ? `## AÇIK EKRANIN KILAVUZU\n${acik.map(yaz).join('\n\n')}` : '',
      `## DİĞER EKRANLAR\n${diger.map(yaz).join('\n\n')}`,
    ].filter(Boolean).join('\n\n'),
  };
}
