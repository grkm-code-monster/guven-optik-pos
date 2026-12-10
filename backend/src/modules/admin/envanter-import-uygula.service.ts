import { getCompanyIdFromLokasyon } from '../odoo/odooLocations';
import { varyantSatisFiyatiYaz } from '../odoo/odoo-varyant-fiyat.util';
import { execute } from '../odoo/odoo.service';
import {
  previewEnvanterImport,
  resolveLotForUtsCorrection,
  resolveVariantByOdooId,
  isModelRenkOlcuMuaf,
  turkceSadelestir,
  type ParsedEnvanterRow,
  sablonAdayiSec,
} from './envanter-import.service';
import {
  createEnvanterSablon,
  findTekVariantProductId,
  findVariantProductId,
  guncelleVaryantFiyatlari,
  importTekVaryantlarForTemplate,
  importVaryantlarForTemplate,
  varyantKey,
  type VaryantImportSatir,
} from './odoo-varyant-import.service';
import { applyStockAdjustmentForLot } from './stock-adjustment.service';
import { sablonAktifMi, stokGirilenleriAcikTut } from './stoklu-arsiv-koruma.service';
import {
  getOrCreateStockLot,
  rollbackCreatedLot,
} from './stock-lot.service';
import { resolveEnvanterLotFields } from '../odoo/gs1-parser.util';
import {
  formatCategoryCandidatesMessage,
  mapCategoryCandidates,
  OdooCategoryMatchError,
  type KategoriAdaySatir,
} from '../odoo/odoo-category.util';

export type EnvanterUygulaSatirSonuc = {
  satirNo: number;
  durum: 'BASARILI' | 'BASARISIZ';
  mesaj: string;
  olusturulanLotId?: number;
  olusturulanVaryantId?: number;
  kategoriAdaylari?: KategoriAdaySatir[];
};

export type EnvanterUygulaSonuc = {
  ozet: { basarili: number; basarisiz: number };
  satirlar: EnvanterUygulaSatirSonuc[];
};

function sablonAnahtar(kategori: string, urunAdi: string): string {
  return `${kategori.trim().toUpperCase()}::${urunAdi.trim().toUpperCase()}`;
}

/**
 * Excel import satırı için kendi depo takip numaramızı (Odoo Lot/Seri) üretir.
 * Faturayla giriş ekranındaki GRS-{tarih}-{...} mantığının Excel karşılığı —
 * UTS kodunun içindeki üretici seri numarasıyla HİÇBİR ilgisi yok.
 */
function otomatikLotNoUret(satirNo: number, aktarimKimligi: string): string {
  const now = new Date();
  const gun = String(now.getDate()).padStart(2, '0');
  const ay = String(now.getMonth() + 1).padStart(2, '0');
  const yil = now.getFullYear();
  const tarih = `${gun}${ay}${yil}`;
  const kimlik = (aktarimKimligi || '').trim() || String(Math.floor(1000 + Math.random() * 9000));
  return `GRS-${tarih}-EXC${kimlik}-${String(satirNo).padStart(3, '0')}`;
}

function resolveLotFieldsForImportRow(
  row: ParsedEnvanterRow,
  aktarimKimligi: string,
): { lotNo: string; utsKodu: string | undefined } {
  const otomatikLotNo = otomatikLotNoUret(row.satirNo, aktarimKimligi);
  const fields = resolveEnvanterLotFields(row.utsKodu, row.barkod, row.lotNo, otomatikLotNo);
  return { lotNo: fields.lotNo, utsKodu: fields.utsKodu };
}

async function applyLotUtsCorrectionRow(
  row: ParsedEnvanterRow,
): Promise<EnvanterUygulaSatirSonuc> {
  const resolved = await resolveLotForUtsCorrection(row.odooLotId!, row.odooVaryantId);
  if (!resolved.ok) {
    return { satirNo: row.satirNo, durum: 'BASARISIZ', mesaj: resolved.error };
  }

  if (row.odooVaryantId) {
    const variantCheck = await resolveVariantByOdooId(row.odooVaryantId, row.barkod);
    if (!variantCheck.ok) {
      return { satirNo: row.satirNo, durum: 'BASARISIZ', mesaj: variantCheck.error };
    }
  }

  const yeniUts = row.utsKodu.trim();
  if (resolved.utsDolu) {
    return {
      satirNo: row.satirNo,
      durum: 'BASARILI',
      mesaj: `UTS zaten dolu — lot #${resolved.lotId} değiştirilmedi`,
      olusturulanLotId: resolved.lotId,
      olusturulanVaryantId: resolved.variantId,
    };
  }

  if (!yeniUts) {
    return {
      satirNo: row.satirNo,
      durum: 'BASARILI',
      mesaj: `UTS boş — lot #${resolved.lotId} için yazılacak değer yok`,
      olusturulanLotId: resolved.lotId,
      olusturulanVaryantId: resolved.variantId,
    };
  }

  await execute(
    'stock.lot',
    'write',
    [[resolved.lotId], { x_uts_kodu: yeniUts }],
    {},
  );

  return {
    satirNo: row.satirNo,
    durum: 'BASARILI',
    mesaj: `UTS kodu lot #${resolved.lotId} (${resolved.lotNo}) üzerine yazıldı`,
    olusturulanLotId: resolved.lotId,
    olusturulanVaryantId: resolved.variantId,
  };
}

async function findTemplateId(
  urunAdi: string,
  kategori: string,
): Promise<number | null> {
  // 16.10.2026 — findTemplate() (önizleme) ile PARİTE: boşluk/Türkçe karakter
  // farkları (ör. "X BLACK OPTİK ÇERÇEVE" vs "XBLACK OPTİK ÇERÇEVE") yüzünden
  // birebir string eşitliği mevcut şablonu bulamıyor ve mükerrer şablon
  // açılıyordu. Artık turkceSadelestir ile normalize edilmiş isim (ve
  // boşluksuz hali) karşılaştırılıyor.
  //
  // 19.10.2026 — "DE VALENTINI OPTİK ÇERÇEVE" apply anında "Şablon
  // bulunamadı" veriyordu, önizleme ise aynı ismi doğru buluyordu. Kök
  // neden: arama terimi olarak İLK kelime kullanılıyordu ("DE"), ilike bu
  // 2 harfi Odoo'daki YÜZLERCE şablonun isminde bir yerde eşleştiriyor ve
  // search_read limit:100 olduğu için gerçek "DE VALENTINI" şablonu dönen
  // ilk 100 sonucun dışında kalıp kayboluyordu. Önizleme bunu es geçiyordu
  // çünkü önce loadOdooLookup'ın 5000 şablonluk toplu ön-yüklemesine
  // bakıyor (orada şablon mevcut), apply ise doğrudan bu dar canlı aramaya
  // güveniyordu. İlk düzeltme "en uzun kelimeyi" seçiyordu — ama bu da
  // kısa marka adlarında (ZEISS, POLICE, PRADA, RAYBAN, POLO MOON) geri
  // tepti: en uzun kelime markanın kendisi değil HER şablonda geçen
  // "ÇERÇEVE" oluyordu ve yine limit:100'ü dolduruyordu. İkinci düzeltme
  // (sadece marka kelimelerini, kategori kelimelerini çıkarıp) tek başına
  // marka adını ("ZEISS") aramaya çalıştı — ama ZEISS'in Odoo'da 1300+
  // CAM (lens) şablonu var; "ZEISS" ilike'ı bunların hepsini de
  // eşleştirip limit:100'ü yine dolduruyor, gerçek "ZEISS OPTİK ÇERÇEVE"
  // şablonu alfabetik sırada o 1300+ camın ortasında kalıp kaybolabiliyor.
  // Artık İSİMDEKİ TÜM kelimeler (kategori kelimeleri dahil: ZEISS +
  // OPTİK + ÇERÇEVE) ayrı ayrı ilike koşulu olarak VE (AND) ile
  // aranıyor — Odoo'da domain'de ardışık koşullar varsayılan olarak AND
  // birleşir. Bu, hem marka hem kategori kelimesini birlikte içeren
  // (yani sadece gerçek "ZEISS OPTİK ÇERÇEVE" gibi) şablonlara daraltıyor,
  // tek bir cam şablonu bile "ÇERÇEVE" kelimesini içermediği için elenir.
  const kelimeler = urunAdi.trim().split(/\s+/).filter(Boolean);
  const andKosullari = kelimeler.length
    ? kelimeler.map((k) => ['name', 'ilike', k] as [string, string, string])
    : [['name', 'ilike', urunAdi.trim()] as [string, string, string]];
  const templates = await execute(
    'product.template', 'search_read',
    [andKosullari],
    { fields: ['id', 'name', 'categ_id'], limit: 100, context: { active_test: false } },
  ) as { id: number; name: string; categ_id: [number, string] | false }[];

  const normKey = turkceSadelestir(urunAdi);
  const normKeyNoSpace = normKey.replace(/\s+/g, '');
  const exact = templates.filter((t) => {
    const tNorm = turkceSadelestir(t.name);
    return tNorm === normKey || tNorm.replace(/\s+/g, '') === normKeyNoSpace;
  });
  if (!exact.length) return null;
  if (exact.length === 1) return exact[0].id;

  // 09.11.2026 — önizleme ile aynı seçim: kategori birebir → içeren → en çok aktif varyantlı şablon.
  return sablonAdayiSec(
    exact.map((t) => ({ id: t.id, categName: t.categ_id ? t.categ_id[1] : '' })),
    kategori,
  );
}

async function aktifVaryantIdleri(tmplId: number): Promise<number[]> {
  try {
    return (await execute('product.product', 'search', [[['product_tmpl_id', '=', tmplId], ['active', '=', true]]], { limit: 0 })) as number[];
  } catch {
    return [];
  }
}

/** Önceden aktif olup Odoo'nun yeni varyant eklerken pasife aldığı varyantları geri aktif yapar. */
async function pasifeDusenleriGeriAl(oncekiAktifler: number[]): Promise<void> {
  if (!oncekiAktifler.length) return;
  try {
    const simdi = (await execute('product.product', 'read', [oncekiAktifler], { fields: ['id', 'active'], context: { active_test: false } })) as { id: number; active: boolean }[];
    const dusen = simdi.filter((v) => !v.active).map((v) => v.id);
    if (dusen.length) {
      await execute('product.product', 'write', [dusen, { active: true }]);
      console.log(`[envanter-import] Odoo'nun pasife aldığı ${dusen.length} varyant geri aktif yapıldı`);
    }
  } catch (e) {
    console.error('[envanter-import] pasife düşen varyantlar geri alınamadı:', e instanceof Error ? e.message : e);
  }
}

/** Stok girilen varyant pasifse aktif yapar (stoklu ürün satışta bulunabilsin). */
async function varyantlariAktifEt(ids: number[]): Promise<void> {
  if (!ids.length) return;
  try {
    const v = (await execute('product.product', 'read', [ids], { fields: ['id', 'active'], context: { active_test: false } })) as { id: number; active: boolean }[];
    const pasif = v.filter((x) => !x.active).map((x) => x.id);
    if (pasif.length) await execute('product.product', 'write', [pasif, { active: true }]);
  } catch (e) {
    console.error('[envanter-import] stoklu varyant aktif yapılamadı:', e instanceof Error ? e.message : e);
  }
}

async function urunTakipTuru(varyantId: number, cache: Map<number, string>): Promise<string> {
  const c = cache.get(varyantId);
  if (c) return c;
  const r = (await execute('product.product', 'read', [[varyantId]], { fields: ['tracking'], context: { active_test: false } })) as { tracking?: string }[];
  const t = String(r?.[0]?.tracking ?? 'none');
  cache.set(varyantId, t);
  return t;
}

export async function uygulaEnvanterImport(input: {
  lokasyonKodu: string;
  satirlar: ParsedEnvanterRow[];
  aktarimKimligi?: string;
  /** 07.12.2026 — Sipariş formu: sadece ürün kartı/varyant açılır, STOK GİRİLMEZ. Fiyat 0 ise yazılmaz. */
  sadeceKart?: boolean;
}): Promise<EnvanterUygulaSonuc> {
  const lokasyonKodu = String(input.lokasyonKodu ?? '').trim().toUpperCase();
  const companyId = getCompanyIdFromLokasyon(lokasyonKodu) ?? undefined;
  const aktarimKimligi = String(input.aktarimKimligi ?? '').trim();
  const takipCache = new Map<number, string>();

  const onizleme = await previewEnvanterImport(input.satirlar);
  const onizlemeBySatirNo = new Map(onizleme.satirlar.map((s) => [s.satirNo, s]));

  const sonuclar: EnvanterUygulaSatirSonuc[] = [];
  const islenenSatirNolar = new Set<number>();

  const sablonGruplari = new Map<string, ParsedEnvanterRow[]>();
  for (const row of input.satirlar) {
    const preview = onizlemeBySatirNo.get(row.satirNo);
    if (!preview || preview.durum === 'HATA') {
      sonuclar.push({
        satirNo: row.satirNo,
        durum: 'BASARISIZ',
        mesaj: preview?.mesaj ?? 'Satır önizlemede geçersiz',
      });
      islenenSatirNolar.add(row.satirNo);
      continue;
    }

    const key = sablonAnahtar(row.kategori, row.urunAdi);
    const list = sablonGruplari.get(key) ?? [];
    list.push(row);
    sablonGruplari.set(key, list);
  }

  for (const [, grupSatirlari] of sablonGruplari) {
    const ilk = grupSatirlari[0];
    let tmplId: number | null = null;
    let sablonHata: string | null = null;
    let sablonKategoriAdaylari: KategoriAdaySatir[] | undefined;

    const needsNewTemplate = grupSatirlari.some((r) => {
      const p = onizlemeBySatirNo.get(r.satirNo);
      return p?.durum === 'YENI_SABLON';
    });

    if (needsNewTemplate) {
      try {
        tmplId = await createEnvanterSablon({
          kategori: ilk.kategori,
          urunAdi: ilk.urunAdi,
          satisFiyati: ilk.satisFiyati,
          maliyetFiyati: ilk.maliyetFiyati,
          kdvOrani: ilk.kdvOrani,
        });
      } catch (e: unknown) {
        if (e instanceof OdooCategoryMatchError) {
          sablonKategoriAdaylari = mapCategoryCandidates(e.candidates);
          sablonHata = e.message + formatCategoryCandidatesMessage(e.candidates);
          console.error(
            '[envanter-import] Kategori belirsiz:',
            ilk.kategori,
            sablonKategoriAdaylari,
          );
        } else {
          sablonHata = e instanceof Error ? e.message : 'Şablon oluşturulamadı';
        }
      }
    } else {
      tmplId = await findTemplateId(ilk.urunAdi, ilk.kategori);
      if (!tmplId) {
        sablonHata = `Şablon bulunamadı: ${ilk.urunAdi}`;
      } else if (!(await sablonAktifMi(tmplId))) {
        // 25.11.2026 — Arşivli şablona ASLA varyant/stok yazılmaz.
        sablonHata = `"${ilk.urunAdi}" adında sadece ARŞİVLİ ürün kartı var (#${tmplId}). ` +
          'Stok girişi yapılmadı — önce kart arşivden çıkarılmalı (yöneticiye bildirin).';
        tmplId = null;
      }
    }

    if (sablonHata || !tmplId) {
      for (const row of grupSatirlari) {
        if (islenenSatirNolar.has(row.satirNo)) continue;
        sonuclar.push({
          satirNo: row.satirNo,
          durum: 'BASARISIZ',
          mesaj: sablonHata ?? 'Şablon oluşturulamadı',
          ...(sablonKategoriAdaylari?.length ? { kategoriAdaylari: sablonKategoriAdaylari } : {}),
        });
        islenenSatirNolar.add(row.satirNo);
      }
      continue;
    }

    // Cam / Lens gibi Model-Renk-Ölçü niteliği olmayan kategorilerde
    // attribute matrisine hiç girmiyoruz — her barkod doğrudan şablonun
    // tekil varyantına bağlanıyor.
    const muaf = isModelRenkOlcuMuaf(ilk.kategori);

    const importSatirlari: VaryantImportSatir[] = [];
    for (const row of grupSatirlari) {
      const preview = onizlemeBySatirNo.get(row.satirNo)!;
      if (preview.durum === 'YENI_SABLON' || preview.durum === 'YENI_VARYANT') {
        importSatirlari.push({
          index: row.satirNo,
          model: row.model,
          renk: row.renk,
          olcu: row.olcu,
          barkod: row.barkod,
          fiyat: row.satisFiyati,
        });
      }
    }

    const varyantIdCache = new Map<string, number>();

    // 09.11.2026 — KORUMA: Şablonda "(Çoklu)" nitelik satırları varsa, yeni varyant eklenince Odoo
    // şablonun 3 nitelikli (model/renk/ölçü) varyantlarını "eksik kombinasyon" sayıp PASİFE alıyor
    // (stoklu ürünler satış ekranında bulunamaz hale geliyordu — panayır aktarımında 59 varyant).
    // Yeni varyant eklemeden önce şablonun AKTİF varyantlarını not alıyor, sonra pasife düşenleri geri
    // aktif yapıyoruz.
    const oncekiAktifler = importSatirlari.length ? await aktifVaryantIdleri(tmplId) : [];

    if (importSatirlari.length) {
      try {
        const importSonuc = muaf
          ? await importTekVaryantlarForTemplate(
              tmplId,
              importSatirlari.map((s) => ({ index: s.index, barkod: s.barkod, fiyat: s.fiyat })),
            )
          : await importVaryantlarForTemplate(tmplId, importSatirlari);
        for (const [key, id] of importSonuc.varyantIdByKey) {
          varyantIdCache.set(key, id);
        }
        for (const h of importSonuc.hatalar) {
          if (islenenSatirNolar.has(h.index)) continue;
          sonuclar.push({
            satirNo: h.index,
            durum: 'BASARISIZ',
            mesaj: `Varyant oluşturulamadı: ${h.sebep}`,
          });
          islenenSatirNolar.add(h.index);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Varyant import hatası';
        for (const row of grupSatirlari) {
          if (islenenSatirNolar.has(row.satirNo)) continue;
          sonuclar.push({
            satirNo: row.satirNo,
            durum: 'BASARISIZ',
            mesaj: msg,
          });
          islenenSatirNolar.add(row.satirNo);
        }
        await pasifeDusenleriGeriAl(oncekiAktifler);
        continue;
      }
      await pasifeDusenleriGeriAl(oncekiAktifler);
    }

    const fiyatGuncellenen = new Set<number>();
    // Stok girilen varyant pasifse (ör. eski kayıt) satışta bulunabilsin diye grup sonunda aktif yapılır.
    const stokGirilenVaryantlar = new Set<number>();

    for (const row of grupSatirlari) {
      if (islenenSatirNolar.has(row.satirNo)) continue;

      if (row.odooLotId) {
        try {
          sonuclar.push(await applyLotUtsCorrectionRow(row));
        } catch (e: unknown) {
          sonuclar.push({
            satirNo: row.satirNo,
            durum: 'BASARISIZ',
            mesaj: e instanceof Error ? e.message : 'Lot UTS düzeltmesi başarısız',
          });
        }
        islenenSatirNolar.add(row.satirNo);
        continue;
      }

      const vKey = muaf ? row.barkod.trim() : varyantKey(row.model, row.renk, row.olcu);
      const preview = onizlemeBySatirNo.get(row.satirNo);
      // 16.10.2026 — önizleme barkod üzerinden KESİN bir varyant ID'si
      // bulduysa (resolvedVariantId) onu kullan; isim/ptav ile tekrar arama
      // YAPMA. Önceden burada findVariantProductId (model/renk/ölçü string
      // eşleşmesi) tekrar çağrılıyordu — önizlemede "mevcut varyant" denip
      // burada eşleşme bulunamayınca "Varyant ID çözülemedi" hatası ya da
      // (muaf kategorilerde barkod üzerinden farklı bir yoldan) yanlış
      // sonuç çıkabiliyordu (OTTO OPTİK ÇERÇEVE şikayeti).
      let varyantId = preview?.resolvedVariantId ?? varyantIdCache.get(vKey) ?? null;

      if (row.odooVaryantId) {
        const resolved = await resolveVariantByOdooId(row.odooVaryantId, row.barkod);
        if (!resolved.ok) {
          sonuclar.push({
            satirNo: row.satirNo,
            durum: 'BASARISIZ',
            mesaj: resolved.error,
          });
          islenenSatirNolar.add(row.satirNo);
          continue;
        }
        varyantId = resolved.variantId;
      } else if (!varyantId) {
        try {
          varyantId = muaf
            ? await findTekVariantProductId(tmplId, row.barkod)
            : await findVariantProductId(tmplId, row.model, row.renk, row.olcu);
        } catch {
          varyantId = null;
        }
      }

      if (!varyantId) {
        sonuclar.push({
          satirNo: row.satirNo,
          durum: 'BASARISIZ',
          mesaj: 'Varyant ID çözülemedi',
        });
        islenenSatirNolar.add(row.satirNo);
        continue;
      }

      if (input.sadeceKart) {
        // Stok yok: sadece kart. Fiyat/maliyet yalnız girildiyse (>0) yazılır; mevcut fiyat SIFIRLANMAZ.
        try {
          const yaz: Record<string, unknown> = {};
          if (Number(row.maliyetFiyati) > 0) yaz.standard_price = Number(row.maliyetFiyati);
          // Barkod: kartta barkod YOKSA yazılır; mevcut barkod asla değiştirilmez.
          if (row.barkod?.trim() && !/^\(?01\)?\d{14}\(?21\)?/.test(row.barkod.trim())) {
            const [mv] = (await execute('product.product', 'read', [[varyantId]], { fields: ['barcode'], context: { active_test: false } })) as { barcode: string | false }[];
            if (!mv?.barcode) yaz.barcode = row.barkod.trim();
          }
          if (Object.keys(yaz).length) await execute('product.product', 'write', [[varyantId], yaz]);
          // 10.12.2026 — satış fiyatı model bazında (şablondaki diğer modeller etkilenmez)
          if (Number(row.satisFiyati) > 0) await varyantSatisFiyatiYaz(varyantId, Number(row.satisFiyati));
          sonuclar.push({ satirNo: row.satirNo, durum: 'BASARILI', mesaj: 'Ürün kartı hazır (stok girilmedi)', olusturulanVaryantId: varyantId });
        } catch (e: unknown) {
          sonuclar.push({ satirNo: row.satirNo, durum: 'BASARISIZ', mesaj: e instanceof Error ? e.message : 'Kart güncellenemedi' });
        }
        islenenSatirNolar.add(row.satirNo);
        continue;
      }

      let lotId: number | null = null;
      let lotCreated = false;
      let tamamlananAdet = 0;

      try {
        const { lotNo, utsKodu } = resolveLotFieldsForImportRow(row, aktarimKimligi);
        // 09.11.2026 — SERİ takipli üründe (güneş gözlüğü/çerçeve) bir seri numarası (lot) yalnız 1 adet
        // taşıyabilir; Adet > 1 tek lota yazılınca Odoo "Seri numarası kullanılmaktadır" diye reddediyordu
        // (panayır envanteri: 108 satır). Artık seri takipli ve UTS'siz/lot ID'siz satırda Adet kadar
        // ayrı lot açılıyor ("<lotNo>-1", "-2", ...) ve her birine 1 adet yazılıyor.
        const takip = await urunTakipTuru(varyantId, takipCache);
        const parca = takip === 'serial' && row.adet > 1 && !utsKodu && !row.odooLotId && !row.lotNo ? Math.floor(row.adet) : 1;
        for (let k = 1; k <= parca; k++) {
          lotId = null;
          lotCreated = false;
          const lotResult = await getOrCreateStockLot(
            parca > 1 ? `${lotNo}-${k}` : lotNo,
            varyantId,
            companyId,
            row.barkod,
            utsKodu,
          );
          lotId = lotResult.lotId;
          lotCreated = lotResult.created;

          await applyStockAdjustmentForLot({
            productId: varyantId,
            locationCode: lokasyonKodu,
            lotId,
            qty: parca > 1 ? 1 : row.adet,
          });
          tamamlananAdet += parca > 1 ? 1 : row.adet;
        }

        stokGirilenVaryantlar.add(varyantId);
        if (!fiyatGuncellenen.has(varyantId)) {
          await guncelleVaryantFiyatlari(
            varyantId,
            row.satisFiyati,
            row.maliyetFiyati,
            row.barkod,
          );
          fiyatGuncellenen.add(varyantId);
        }

        sonuclar.push({
          satirNo: row.satirNo,
          durum: 'BASARILI',
          mesaj: tamamlananAdet > 1 ? `Stok ve ${tamamlananAdet} seri no oluşturuldu` : 'Stok ve lot oluşturuldu',
          olusturulanLotId: lotId ?? undefined,
          olusturulanVaryantId: varyantId,
        });
        islenenSatirNolar.add(row.satirNo);
      } catch (e: unknown) {
        const hata = e instanceof Error ? e.message : 'Satır işlenemedi';
        const msg = tamamlananAdet > 0 ? `${hata} (bu satırın ${tamamlananAdet}/${row.adet} adedi stoğa girdi, kalanı girmedi)` : hata;

        if (lotId != null && lotCreated) {
          try {
            await rollbackCreatedLot(lotId, companyId);
          } catch {
            // rollback best-effort
          }
        }

        sonuclar.push({
          satirNo: row.satirNo,
          durum: 'BASARISIZ',
          mesaj: msg,
          ...(lotId != null && !lotCreated ? { olusturulanLotId: lotId } : {}),
          olusturulanVaryantId: varyantId,
        });
        if (tamamlananAdet > 0) stokGirilenVaryantlar.add(varyantId);
        islenenSatirNolar.add(row.satirNo);
      }
    }
    // 25.11.2026 — stok girilen varyant/şablon arşivdeyse aç (boş ikizle yer
    // değiştirme dahil). Açılamayan varsa ilgili satırlara UYARI yazılır.
    try {
      const rapor = await stokGirilenleriAcikTut([...stokGirilenVaryantlar], `envanter-import ${lokasyonKodu} #${tmplId}`);
      if (rapor.cozulemeyen.length) {
        const liste = rapor.cozulemeyen.map((c) => `#${c.id} ${c.ad}: ${c.sebep}`).join(' | ');
        const uyari = ` — UYARI: stok girdi ama ürün ARŞİVDE kaldı, satış ekranında görünmeyebilir (${liste}). Yöneticiye bildirin.`;
        const grupNolar = new Set(grupSatirlari.map((r) => r.satirNo));
        for (const s of sonuclar) {
          if (grupNolar.has(s.satirNo) && s.durum === 'BASARILI') s.mesaj += uyari;
        }
      }
    } catch (e) {
      console.error('[envanter-import] stok girilenler açık tutulamadı:', e instanceof Error ? e.message : e);
      await varyantlariAktifEt([...stokGirilenVaryantlar]);
    }
  }

  sonuclar.sort((a, b) => a.satirNo - b.satirNo);

  return {
    ozet: {
      basarili: sonuclar.filter((s) => s.durum === 'BASARILI').length,
      basarisiz: sonuclar.filter((s) => s.durum === 'BASARISIZ').length,
    },
    satirlar: sonuclar,
  };
}
