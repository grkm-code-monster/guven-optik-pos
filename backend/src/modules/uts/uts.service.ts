import axios from 'axios';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { getSupplierInfo } from '../efatura/uyumsoft-efatura.service';
import { execute } from '../odoo/odoo.service';
import { gs1EnIyiCozum, isUtsSeriLotEksik, normalizeGs1Raw, parseGs1DataMatrix, utsAlanUzunlukHatasi } from '../odoo/gs1-parser.util';
import { getUtsKurumNo } from './uts-kurum.service';

export type UtsBildirimTip =
  | 'ALMA'
  | 'VERME'
  | 'TUKETICIYE_VERME'
  | 'TANIMSIZ_YERE_VERME'
  | 'TUKETICIDEN_IADE'
  | 'HEK_ZAYIAT';

export type UtsKalemInput = {
  barkod: string;
  seriNo?: string | null;
  lotNo?: string | null;
  adet?: number;
};

export function validateUtsKalemlerSeriLot(
  kalemler: Array<{ barkod: string; seriNo?: string | null; lotNo?: string | null }>,
): string | null {
  const eksik = kalemler
    .filter((k) => isUtsSeriLotEksik(k.seriNo, k.lotNo))
    .map((k) => k.barkod.trim() || '(barkodsuz)');
  if (eksik.length) {
    return `Şu kalemlerde ne Seri No ne de Lot No var, TİTCK kabul etmez: ${eksik.join(', ')}`;
  }
  for (const k of kalemler) {
    const uzunlukHata = utsAlanUzunlukHatasi(k.seriNo, k.lotNo);
    if (uzunlukHata) {
      const etiket = k.barkod.trim() || '(barkodsuz)';
      return `${etiket}: ${uzunlukHata}`;
    }
  }
  return null;
}

export type KarsiTaraf = {
  kurumNo?: string | null;
  vkn?: string | null;
  ad?: string | null;
};

export type BildirimOlusturInput = {
  tip: UtsBildirimTip;
  branchId: string;
  kalemler: UtsKalemInput[];
  karsiTaraf?: KarsiTaraf;
  belgeNo?: string;
  hemenGonder?: boolean;
  payloadExtra?: Record<string, unknown>;
};

const NG_VKN = process.env.UYUMSOFT_NG_VKN ?? '23819441406';

const SIRKET_DIS_FIRMA_TANIMLARI = [
  {
    sirketId: 'ng',
    ad: 'NG OPTİK',
    envKey: 'UYUMSOFT_NG_VKN',
    fallbackVkn: NG_VKN,
    referansSube: 'GVN2',
  },
  {
    sirketId: 'adese',
    ad: 'ADESE OPTİK',
    envKey: 'UYUMSOFT_ADESE_VKN',
    fallbackVkn: '0071251547',
    referansSube: 'GVN1',
  },
  {
    sirketId: 'potential',
    ad: 'POTANSİYEL OPTİK',
    envKey: 'UYUMSOFT_POTENTIAL_VKN',
    fallbackVkn: process.env.UYUMSOFT_POTENTIAL_VKN ?? NG_VKN,
    referansSube: 'GVN5',
  },
] as const;

async function sirketVknAl(sirketId: string, envKey: string, fallbackVkn: string): Promise<string> {
  const ayar = await prisma.sirketAyar.findUnique({
    where: { sirketId_anahtar: { sirketId, anahtar: 'sirket_vkn' } },
  });
  const envVkn = process.env[envKey]?.trim();
  return ayar?.deger?.trim() || envVkn || fallbackVkn;
}

/** NG/ADESE/POTENTIAL için UtsDisFirma kayıtları yoksa otomatik oluşturur (idempotent) */
export async function ensureUtsDisFirmaSirketlerSeed(): Promise<{ olusturulan: number }> {
  let olusturulan = 0;

  for (const tanim of SIRKET_DIS_FIRMA_TANIMLARI) {
    const mevcut = await prisma.utsDisFirma.findFirst({
      where: { ad: tanim.ad, aktif: true },
    });
    if (mevcut) continue;

    const supplier = await getSupplierInfo(tanim.referansSube);
    const vkn = supplier.vkn || await sirketVknAl(tanim.sirketId, tanim.envKey, tanim.fallbackVkn);
    const kurumNo = await getUtsKurumNo(tanim.referansSube);

    await prisma.utsDisFirma.create({
      data: {
        ad: tanim.ad,
        vkn,
        kurumNo: kurumNo ?? undefined,
        aktif: true,
        notlar: 'Transfer motoru otomatik seed (Faz 6)',
      },
    });
    olusturulan += 1;
  }

  return { olusturulan };
}

/**
 * UTS'nin bilinen ret kodlarını (MSJ[].KOD) personelin anlayacağı Türkçe bir
 * açıklamaya çevirir (14.10.2026 — GVN2 "eski stok" teşhisi sırasında
 * eklendi). Bilinmeyen kodlarda null döner, ham yanıt yine de ayrıca
 * gösterilir — hiçbir bilgi kaybolmaz, sadece bilinen durumlar için ek bir
 * açıklama satırı eklenir.
 */
export function aciklaUtsRetKodu(msj: Array<{ KOD?: string; MET?: string }> | undefined): string | null {
  if (!msj?.length) return null;
  const kodlar = msj.map((m) => m.KOD).filter(Boolean);
  if (kodlar.includes('UTS-H002')) {
    return 'Olası sebep: bu ürün için UTS\'de kayıtlı bir ALMA (mal kabul) bildirimi yok — eski/sisteme UTS takibi başlamadan önce girmiş stok olabilir. Yeni sisteme geçiş sürecinde bu normaldir; bu ürünü vermeden önce TİTCK\'in eski stok/ilk stok bildirimi sürecini uygulamanız gerekebilir.';
  }
  return null;
}

export async function gondermeBildiriminiYap(
  bildirim: {
    id: string;
    tip: string;
    payload: unknown;
    kalemler: Array<{ barkod: string; seriNo: string | null; lotNo: string | null; adet: number }>;
  },
  utsSube: { token: string; ortam: string },
): Promise<unknown[]> {
  const baseUrl = utsSube.ortam === 'test'
    ? 'https://utstest.saglik.gov.tr'
    : 'https://utsuygulama.saglik.gov.tr';

  const endpointMap: Record<string, string> = {
    ALMA: '/UTS/uh/rest/bildirim/alma/ekle',
    VERME: '/UTS/uh/rest/bildirim/verme/ekle',
    TUKETICIYE_VERME: '/UTS/uh/rest/bildirim/tuketiciyeVerme/ekle',
    TANIMSIZ_YERE_VERME: '/UTS/uh/rest/bildirim/utsdeTanimsizYereVerme/ekle',
    TUKETICIDEN_IADE: '/UTS/uh/rest/bildirim/tuketicidenIadeAlma/ekle',
    HEK_ZAYIAT: '/UTS/uh/rest/bildirim/hekZayiat/ekle',
  };

  const endpoint = endpointMap[bildirim.tip];
  if (!endpoint) throw new Error(`Bilinmeyen bildirim tipi: ${bildirim.tip}`);

  const seriLotHata = validateUtsKalemlerSeriLot(bildirim.kalemler);
  if (seriLotHata) throw new Error(seriLotHata);

  const payloadBase = typeof bildirim.payload === 'object' && bildirim.payload !== null
    ? { ...(bildirim.payload as Record<string, unknown>) }
    : {};

  // 23.12.2026 — Her kalem UTS'ye AYRI istek olarak gider. Önceden sadece İLK kalemin yanıtına
  // bakılıyordu: çok kalemli bildirimde 2.+ kalemin reddi görülmüyor (yanlışlıkla "GONDERILDI"),
  // ilk kalem reddedilince de diğer gönderilmiş kalemler "HATA" sayılıyordu. Artık her kalemin
  // sonucu payload.kalemSonuc'a yazılır; yeniden denemede başarılı kalemler tekrar gönderilmez.
  type KalemSonuc = { barkod: string; seriNo: string | null; lotNo: string | null; snc: string | null; hata: string | null };
  const oncekiSonuc = Array.isArray((payloadBase as { kalemSonuc?: unknown }).kalemSonuc)
    ? ((payloadBase as { kalemSonuc: KalemSonuc[] }).kalemSonuc)
    : [];
  delete (payloadBase as { kalemSonuc?: unknown }).kalemSonuc;
  // 24.12.2026 — Bekleyen almayı kabul ederken hangi VERME bildirimine karşılık geldiği (BID) gönderilir;
  // lot bazlı ürünlerde aynı lotun birden çok bildirimi varsa UTS "birden fazla bildirim bulundu" (UTS-H171) diyordu.
  const almaBid = (payloadBase as { utsAlmaBid?: unknown }).utsAlmaBid;
  delete (payloadBase as { utsAlmaBid?: unknown }).utsAlmaBid;
  if (bildirim.tip === 'ALMA' && typeof almaBid === 'string' && almaBid.trim()) (payloadBase as Record<string, unknown>).BID = almaBid.trim();
  const anahtarK = (k: { barkod: string; seriNo: string | null; lotNo: string | null }) => `${k.barkod}|${k.seriNo ?? ''}|${k.lotNo ?? ''}`;
  const zatenGitti = new Map(oncekiSonuc.filter((x) => x.snc).map((x) => [anahtarK(x), x]));

  const sonuclar: unknown[] = [];
  const kalemSonuc: KalemSonuc[] = [];
  for (const kalem of bildirim.kalemler) {
    const once = zatenGitti.get(anahtarK(kalem));
    if (once) { kalemSonuc.push(once); continue; }
    const body: Record<string, unknown> = { ...payloadBase };
    body.UNO = kalem.barkod;
    if (kalem.seriNo) body.SNO = kalem.seriNo;
    if (kalem.lotNo) body.LNO = kalem.lotNo;
    // Seri numarasız (lot bazlı, ör. cam/lens) kalemde UTS adet ister ("Adet bilgisi boş olamaz" UTS-H062)
    if (kalem.adet > 1 || !kalem.seriNo) body.ADT = Math.max(1, kalem.adet || 1);

    let data: unknown;
    try {
      const resp = await axios.post(
        `${baseUrl}${endpoint}`,
        body,
        { headers: { utsToken: utsSube.token, 'Content-Type': 'application/json' } },
      );
      data = resp.data;
    } catch (err) {
      data = { SNC: null, MSJ: [{ KOD: 'HTTP', MET: extractUtsHataDetay(err) }] };
    }
    // TANI (14.10.2026): ham request+response loglanır (portal ile karşılaştırma için).
    console.log(
      `[UTS ${bildirim.tip}] → ${baseUrl}${endpoint} body=${JSON.stringify(body)} ` +
      `resp=${JSON.stringify(data)}`,
    );
    sonuclar.push(data);
    const d = data as { SNC?: string; MSJ?: Array<{ KOD?: string; MET?: string }> } | undefined;
    const snc = d?.SNC || null;
    kalemSonuc.push({
      barkod: kalem.barkod,
      seriNo: kalem.seriNo,
      lotNo: kalem.lotNo,
      snc,
      hata: snc ? null : `${aciklaUtsRetKodu(d?.MSJ) ?? ''} ${JSON.stringify(d?.MSJ ?? data ?? null)}`.trim(),
    });
  }

  const basarili = kalemSonuc.filter((k) => k.snc);
  const hatali = kalemSonuc.filter((k) => !k.snc);
  const yeniPayload = { ...(bildirim.payload as Record<string, unknown> ?? {}), kalemSonuc } as Prisma.InputJsonValue;

  if (hatali.length) {
    const ozet = hatali.map((k) => `UNO=${k.barkod} SNO=${k.seriNo ?? '-'} LNO=${k.lotNo ?? '-'}: ${k.hata}`).join(' | ');
    const hataDetay = basarili.length
      ? `KISMİ: ${basarili.length}/${kalemSonuc.length} kalem gönderildi, ${hatali.length} kalem reddedildi — ${ozet}`
      : `UTS SNC üretmedi (olası ret) — ${ozet}`;
    await prisma.utsBildirim.update({
      where: { id: bildirim.id },
      data: { durum: basarili.length ? 'KISMI' : 'HATA', utsBildirimId: basarili[0]?.snc ?? null, hataDetay, payload: yeniPayload },
    });
    throw new Error(hataDetay);
  }

  await prisma.utsBildirim.update({
    where: { id: bildirim.id },
    data: {
      durum: 'GONDERILDI',
      utsBildirimId: basarili[0]?.snc ?? null,
      gonderimZamani: new Date(),
      hataDetay: null,
      payload: yeniPayload,
    },
  });
  return sonuclar;
}

/** Axios 400/401 vb. yanıtlarda TİTCK'in response body metnini döndürür */
export function extractUtsHataDetay(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    const data = err.response?.data;
    const bodyText = typeof data === 'string'
      ? data
      : data
        ? JSON.stringify(data)
        : undefined;
    return [
      status ? `HTTP ${status}` : undefined,
      bodyText,
      !bodyText ? err.message : undefined,
    ].filter(Boolean).join(' — ');
  }
  return err instanceof Error ? err.message : 'Bilinmeyen hata';
}

export async function bildirimOlusturVeGonder(
  input: BildirimOlusturInput,
): Promise<{ bildirimId: string; gonderildi: boolean; hata?: string }> {
  if (input.hemenGonder) {
    const seriLotHata = validateUtsKalemlerSeriLot(input.kalemler);
    if (seriLotHata) throw new Error(seriLotHata);
  }

  const payload: Prisma.InputJsonValue = {
    BNO: input.belgeNo ?? null,
    ...(input.payloadExtra ?? {}),
  };
  if (input.karsiTaraf?.kurumNo) {
    const kurumField = input.tip === 'ALMA' ? 'GKK' : 'KUN';
    (payload as Record<string, unknown>)[kurumField] = Number(input.karsiTaraf.kurumNo);
  }
  if (input.karsiTaraf?.vkn) {
    (payload as Record<string, unknown>).VKN = input.karsiTaraf.vkn;
  }

  const bildirim = await prisma.utsBildirim.create({
    data: {
      tip: input.tip,
      branchId: input.branchId,
      belgeNo: input.belgeNo,
      karsiKurumNo: input.karsiTaraf?.kurumNo ?? undefined,
      karsiVkn: input.karsiTaraf?.vkn ?? undefined,
      karsiAd: input.karsiTaraf?.ad ?? undefined,
      payload,
      durum: 'BEKLIYOR',
      kalemler: {
        create: input.kalemler.map((k) => ({
          barkod: k.barkod,
          seriNo: k.seriNo || null,
          lotNo: k.lotNo || null,
          adet: k.adet || 1,
        })),
      },
    },
    include: { kalemler: true },
  });

  if (!input.hemenGonder) {
    return { bildirimId: bildirim.id, gonderildi: false };
  }

  const utsSube = await prisma.utsSube.findUnique({ where: { branchId: input.branchId } });
  if (!utsSube?.token) {
    return {
      bildirimId: bildirim.id,
      gonderildi: false,
      hata: 'Bu şube için UTS token tanımlı değil',
    };
  }
  if (!utsSube.aktif) {
    return {
      bildirimId: bildirim.id,
      gonderildi: false,
      hata: 'Bu şube için UTS entegrasyonu pasif (UTS Yönetimi → Token Test Et)',
    };
  }

  try {
    await gondermeBildiriminiYap(bildirim, { token: utsSube.token, ortam: utsSube.ortam });
    return { bildirimId: bildirim.id, gonderildi: true };
  } catch (err) {
    const message = extractUtsHataDetay(err);
    await prisma.utsBildirim.update({
      where: { id: bildirim.id },
      data: { durum: 'HATA', hataDetay: message },
    });
    return { bildirimId: bildirim.id, gonderildi: false, hata: message };
  }
}

export async function branchIdFromSubeKodu(subeKodu: string): Promise<string | null> {
  const branch = await prisma.branch.findFirst({
    where: { code: { equals: subeKodu.trim(), mode: 'insensitive' } },
    select: { id: true },
  });
  return branch?.id ?? null;
}

/** Karşı şubenin UTS kurum no / VKN bilgisini çözer */
export async function resolveTransferKarsiTaraf(subeKodu: string): Promise<KarsiTaraf> {
  await ensureUtsDisFirmaSirketlerSeed();

  const kurumNo = await getUtsKurumNo(subeKodu);
  const supplier = await getSupplierInfo(subeKodu);

  if (kurumNo) {
    return { kurumNo, vkn: supplier.vkn, ad: supplier.unvan };
  }

  const disFirma = await prisma.utsDisFirma.findFirst({
    where: { vkn: supplier.vkn, aktif: true },
  });

  return {
    kurumNo: disFirma?.kurumNo ?? null,
    vkn: supplier.vkn,
    ad: disFirma?.ad ?? supplier.unvan,
  };
}

type TransferUtsKaynakKalem = {
  utsKodu?: string;
  utsFirmaKodu?: string;
  lotId?: number;
  miktar?: number;
};

/**
 * 23.12.2026 — Transfer UTS bildirimi için karekoddan TİTCK alanlarını çözer.
 * ÖNCEDEN: UNO olarak karekodun tamamı, SNO olarak bizim Odoo lot adımız (GRS-…) gidiyordu →
 * UTS "Tekil Ürün bulunamadı" / "Seri 20 karakterden uzun" ile reddediyordu (hiç başarılı olmadı).
 * ŞİMDİ: UNO = GTIN-14, LNO/SNO = karekodun KENDİ lot/seri bilgisi. Bizim lot adımız asla gönderilmez.
 * Ayraçsız karekodlarda (ör. cam: 01…17…10R32012128) lot/seri sınırı belirsiz olabildiği için önce
 * UTS'den daha önce ALMA ile kabul edilmiş kayıtlarda (doğru LNO/SNO) eşleşme aranır.
 */
export async function utsKarekodCoz(ham: string): Promise<{ uno: string; lotNo: string | null; seriNo: string | null; kaynak: string } | null> {
  const raw = normalizeGs1Raw(ham).replace(/^[^0-9]+/, '');
  const m = raw.match(/^01(\d{14})/);
  if (!m) return null;
  const uno = m[1];
  const gs1 = parseGs1DataMatrix(ham);

  // 1) Daha önce UTS'ye ALMA ile kabul edilmiş kayıtlar (TİTCK'in kendi lot/seri yazımı)
  const unoVaryant = [...new Set([uno, uno.replace(/^0+/, ''), gs1?.gtin13 ?? ''].filter(Boolean))];
  const adaylar = await prisma.utsBildirimKalem.findMany({
    where: { barkod: { in: unoVaryant }, bildirim: { tip: 'ALMA', durum: 'GONDERILDI' } },
    select: { lotNo: true, seriNo: true },
    take: 2000,
  });
  const uyan = adaylar
    .filter((a) => (a.lotNo || a.seriNo)
      && (!a.lotNo || raw.includes(`10${a.lotNo}`))
      && (!a.seriNo || raw.includes(`21${a.seriNo}`)))
    .sort((a, b) => ((b.lotNo ?? '').length + (b.seriNo ?? '').length) - ((a.lotNo ?? '').length + (a.seriNo ?? '').length));
  if (uyan.length) return { uno, lotNo: uyan[0].lotNo ?? null, seriNo: uyan[0].seriNo ?? null, kaynak: 'UTS_KABUL' };

  // 2) Karekodun tüm olası bölünüşleri içinden en makulü (geçerli tarih alanı en çok olan)
  const enIyi = gs1EnIyiCozum(ham);
  if (enIyi && (enIyi.lot || enIyi.serial)) return { uno, lotNo: enIyi.lot ?? null, seriNo: enIyi.serial ?? null, kaynak: 'KAREKOD' };

  // 3) Genel GS1 çözümleyici (standart dışı ek alanlı kodlar için)
  if (!gs1 || (!gs1.lot && !gs1.serial)) return null;
  return { uno, lotNo: gs1.lot ?? null, seriNo: gs1.serial ?? null, kaynak: 'KAREKOD' };
}

export async function transferKalemlerdenUtsKalemler(
  kalemler: TransferUtsKaynakKalem[],
  _odooCompanyId: number,
): Promise<UtsKalemInput[]> {
  const result: UtsKalemInput[] = [];

  for (const k of kalemler) {
    const ham = k.utsKodu?.trim();
    if (!ham) continue;

    const cozum = await utsKarekodCoz(ham);
    if (!cozum) {
      console.warn(`[UTS transfer] Karekod çözülemedi, atlandı: ${ham}`);
      continue;
    }

    const kalem: UtsKalemInput = {
      barkod: cozum.uno,
      lotNo: cozum.lotNo,
      seriNo: cozum.seriNo,
      adet: k.miktar && k.miktar > 0 ? Math.round(k.miktar) : 1,
    };

    if (isUtsSeriLotEksik(kalem.seriNo, kalem.lotNo)) {
      console.warn(`[UTS transfer] Seri ve lot ikisi de boş, atlandı: ${ham}`);
      continue;
    }

    result.push(kalem);
  }

  return result;
}

export async function transferUtsBildirimGonder(opts: {
  tip: 'VERME' | 'ALMA';
  transferRef: string;
  subeKodu: string;
  karsiSubeKodu: string;
  kalemler: TransferUtsKaynakKalem[];
  odooCompanyId: number;
}): Promise<{ basarili: boolean; bildirimId?: string; mesaj?: string }> {
  const branchId = await branchIdFromSubeKodu(opts.subeKodu);
  if (!branchId) {
    return { basarili: false, mesaj: `Şube bulunamadı: ${opts.subeKodu}` };
  }

  const mevcut = await prisma.utsBildirim.findFirst({
    where: { belgeNo: opts.transferRef, tip: opts.tip, branchId },
    orderBy: { createdAt: 'desc' },
  });
  if (mevcut?.durum === 'GONDERILDI') {
    return { basarili: true, bildirimId: mevcut.id, mesaj: 'Zaten gönderilmiş' };
  }

  const utsKalemler = await transferKalemlerdenUtsKalemler(opts.kalemler, opts.odooCompanyId);
  if (!utsKalemler.length) {
    return { basarili: false, mesaj: 'UTS kalemi oluşturulamadı' };
  }

  const karsiTaraf = await resolveTransferKarsiTaraf(opts.karsiSubeKodu);
  const sonuc = await bildirimOlusturVeGonder({
    tip: opts.tip,
    branchId,
    kalemler: utsKalemler,
    karsiTaraf,
    belgeNo: opts.transferRef,
    hemenGonder: true,
    payloadExtra: {
      transferRef: opts.transferRef,
      kaynak: 'TRANSFER_MOTOR',
      // Önceki deneme kısmen gittiyse, başarılı kalemler tekrar gönderilmesin
      ...(mevcut?.durum === 'KISMI' && Array.isArray((mevcut.payload as { kalemSonuc?: unknown } | null)?.kalemSonuc)
        ? { kalemSonuc: (mevcut.payload as { kalemSonuc: unknown[] }).kalemSonuc }
        : {}),
    },
  });

  if (sonuc.gonderildi) {
    return { basarili: true, bildirimId: sonuc.bildirimId, mesaj: `${opts.tip} gönderildi` };
  }

  // 23.12.2026 — "ALMA yok" (UTS-H002) reddedilen kalemler gece eşitleme bekleme listesine yazılır
  if (opts.tip === 'VERME') {
    try {
      await transferH002KalemleriniBeklet({
        bildirimId: sonuc.bildirimId,
        transferRef: opts.transferRef,
        kaynakSube: opts.subeKodu,
        hedefSube: opts.karsiSubeKodu,
        kalemler: opts.kalemler,
      });
    } catch (err) {
      console.warn('[UTS eşitleme] bekleme listesine yazılamadı:', err instanceof Error ? err.message : err);
    }
  }

  return {
    basarili: false,
    bildirimId: sonuc.bildirimId,
    mesaj: sonuc.hata ?? 'UTS bildirimi gönderilemedi',
  };
}

/** Yeni Prisma modelleri (gece eşitleme) — tipli istemci üretilene kadar gevşek erişim */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const esitlemeDb = prisma as unknown as { utsEsitlemeBekleyen: any; utsEsitlemeCalisma: any };

export type EsitlemeEkleInput = {
  transferRef?: string | null;
  lotId?: number | null;
  lotAdi?: string | null;
  utsKodu: string;
  uno: string;
  seriNo?: string | null;
  lotNo?: string | null;
  kaynakSube?: string | null;
  hedefSube?: string | null;
  neden?: string | null;
};

/** Gece eşitleme bekleme listesine ekler (aynı lot+kimlik zaten BEKLIYOR ise tekrar eklemez). */
export async function utsEsitlemeListesineEkle(items: EsitlemeEkleInput[]): Promise<number> {
  let eklenen = 0;
  for (const it of items) {
    const var_ = await esitlemeDb.utsEsitlemeBekleyen.findFirst({
      where: {
        uno: it.uno,
        seriNo: it.seriNo ?? null,
        lotNo: it.lotNo ?? null,
        lotId: it.lotId ?? null,
        durum: { in: ['BEKLIYOR', 'COZULEMEDI'] },
      },
    });
    if (var_) continue;
    await esitlemeDb.utsEsitlemeBekleyen.create({
      data: {
        transferRef: it.transferRef ?? null,
        lotId: it.lotId ?? null,
        lotAdi: it.lotAdi ?? null,
        utsKodu: it.utsKodu,
        uno: it.uno,
        seriNo: it.seriNo ?? null,
        lotNo: it.lotNo ?? null,
        kaynakSube: it.kaynakSube ?? null,
        hedefSube: it.hedefSube ?? null,
        neden: it.neden ?? 'UTS-H002 ALMA yok',
      },
    });
    eklenen++;
  }
  return eklenen;
}

async function transferH002KalemleriniBeklet(opts: {
  bildirimId: string;
  transferRef: string;
  kaynakSube: string;
  hedefSube: string;
  kalemler: TransferUtsKaynakKalem[];
}): Promise<void> {
  const b = await prisma.utsBildirim.findUnique({ where: { id: opts.bildirimId } });
  const ks = (b?.payload as { kalemSonuc?: Array<{ barkod: string; seriNo: string | null; lotNo: string | null; hata: string | null }> } | null)?.kalemSonuc;
  if (!Array.isArray(ks)) return;
  const h002 = ks.filter((k) => k.hata && /UTS-H002|ALMA \(mal kabul\)/.test(k.hata));
  if (!h002.length) return;
  const items: EsitlemeEkleInput[] = [];
  for (const k of opts.kalemler) {
    const ham = k.utsKodu?.trim();
    if (!ham) continue;
    const c = await utsKarekodCoz(ham);
    if (!c) continue;
    const eslesen = h002.find((h) => h.barkod === c.uno && (h.seriNo ?? null) === c.seriNo && (h.lotNo ?? null) === c.lotNo);
    if (!eslesen) continue;
    items.push({
      transferRef: opts.transferRef,
      lotId: k.lotId ?? null,
      utsKodu: ham,
      uno: c.uno,
      seriNo: c.seriNo,
      lotNo: c.lotNo,
      kaynakSube: opts.kaynakSube,
      hedefSube: opts.hedefSube,
    });
  }
  await utsEsitlemeListesineEkle(items);
}

function utsBaseUrl(ortam: string): string {
  return ortam === 'test'
    ? 'https://utstest.saglik.gov.tr'
    : 'https://utsuygulama.saglik.gov.tr';
}

function normalizeVkn(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 10 && digits.length <= 11) return digits;
  return null;
}

export type UtsBekleyenAlmaSatir = {
  uno: string;
  lno?: string;
  sno?: string;
  bno?: string;
  bid?: string;
  gkk?: number;
  adt?: number;
  urunTanimi?: string;
  gonderenKurum?: string;
  bildirimDurumu?: string;
  bildirimZamani?: string;
  vermeTarihi?: string;
};

export function sirketIdToReferansSube(sirketId: number): string {
  if (sirketId === 3) return 'GVN1';
  if (sirketId === 4) return 'GVN5';
  return 'GVN2';
}

function utsKayitAlani(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  return '';
}

function utsKayitSayi(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseUtsKabulEdilecekListe(data: unknown): { items: UtsBekleyenAlmaSatir[]; nextOff?: string } {
  if (!data || typeof data !== 'object') return { items: [] };
  const root = data as Record<string, unknown>;
  const snc = root.SNC;
  if (!snc || typeof snc !== 'object') return { items: [] };
  const sncObj = snc as Record<string, unknown>;
  const lstRaw = sncObj.LST ?? sncObj.Lst ?? sncObj.liste;
  const liste = Array.isArray(lstRaw) ? lstRaw : lstRaw ? [lstRaw] : [];
  const items = liste.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      uno: utsKayitAlani(r.UNO),
      lno: utsKayitAlani(r.LNO) || undefined,
      sno: utsKayitAlani(r.SNO) || undefined,
      bno: utsKayitAlani(r.BNO) || undefined,
      bid: utsKayitAlani(r.BID) || undefined,
      gkk: utsKayitSayi(r.GKK),
      adt: utsKayitSayi(r.ADT),
      urunTanimi: utsKayitAlani(r.MME) || undefined,
      gonderenKurum: utsKayitAlani(r.GKU) || undefined,
      bildirimDurumu: utsKayitAlani(r.BDR) || undefined,
      bildirimZamani: utsKayitAlani(r.BZA) || undefined,
      vermeTarihi: utsKayitAlani(r.GIT) || undefined,
    };
  }).filter((r) => r.uno);
  const nextOff = utsKayitAlani(sncObj.OFF ?? sncObj.off) || undefined;
  return { items, nextOff: nextOff || undefined };
}

export async function resolveUtsSubeForSubeKodu(subeKodu: string) {
  const branchId = await branchIdFromSubeKodu(subeKodu);
  if (!branchId) return null;
  return prisma.utsSube.findUnique({
    where: { branchId },
    include: { branch: { select: { code: true, name: true } } },
  });
}

/** TİTCK UTS — Bekleyen alma bildirimlerini sorgular (filtreler opsiyonel). */
export async function sorgulaAlmaBekleyenler(opts: {
  token: string;
  ortam: string;
  belgeNo?: string;
  gonderenKurumNo?: number;
  urunNumarasi?: string;
}): Promise<UtsBekleyenAlmaSatir[]> {
  const belgeNo = opts.belgeNo?.trim();
  const urunNumarasi = opts.urunNumarasi?.trim();
  const sendUnoToApi = !!(urunNumarasi && belgeNo && opts.gonderenKurumNo);

  const base = utsBaseUrl(opts.ortam);
  const headers = { utsToken: opts.token, 'Content-Type': 'application/json' };
  const url = `${base}/UTS/uh/rest/bildirim/alma/bekleyenler/sorgula/offset`;
  const all: UtsBekleyenAlmaSatir[] = [];
  let off: string | undefined;
  const adt = 100;

  for (let page = 0; page < 30; page++) {
    const body: Record<string, unknown> = { SAN: page, ADT: adt };
    if (belgeNo) body.BNO = belgeNo;
    if (opts.gonderenKurumNo) body.GKK = opts.gonderenKurumNo;
    if (sendUnoToApi && urunNumarasi) body.UNO = urunNumarasi;
    if (off) body.OFF = off;

    const resp = await axios.post(url, body, { headers, timeout: 30000 });
    const parsed = parseUtsKabulEdilecekListe(resp.data);
    if (!parsed.items.length) break;
    all.push(...parsed.items);
    if (!parsed.nextOff || parsed.items.length < adt) break;
    off = parsed.nextOff;
  }

  if (urunNumarasi && !sendUnoToApi) {
    return all.filter((r) => r.uno.trim() === urunNumarasi);
  }
  return all;
}

/** Geriye dönük uyumluluk — belge no ile bekleyen alma sorgusu. */
export async function sorgulaBelgeNoIleAlmaBekleyenler(opts: {
  token: string;
  ortam: string;
  belgeNo: string;
  gonderenKurumNo?: number;
}): Promise<UtsBekleyenAlmaSatir[]> {
  const belgeNo = opts.belgeNo.trim();
  if (!belgeNo) return [];
  return sorgulaAlmaBekleyenler({ ...opts, belgeNo });
}

export type BelgeUtsKaydi = {
  uno: string;
  lno?: string;
  sno?: string;
  urunTanimi?: string;
  /** BEKLEYEN: UTS'de alma bekliyor · KABUL: programda alma yapılmış, ürün girişi bekliyor */
  kaynak: 'BEKLEYEN' | 'KABUL';
  utsBildirimId?: string;
};

/**
 * 10.11.2026 — Ürün girişi "Belge No ile UTS'den Çek": önce UTS'de bekleyenler, sonra programda
 * KABUL EDİLMİŞ (alma bildirimi yapılmış) ama ürün girişi yapılmamış kayıtlar. Önceden sadece UTS
 * bekleyenlerine bakılıyordu; alma yapılınca kayıt o listeden çıktığı için "bulunamadı" deniyordu.
 * Bulunamazsa: başka şubelerde (program kayıtları + diğer şubelerin UTS hesapları) aranır ve bu
 * şubede girişi bekleyen diğer kabul edilmiş belgeler listelenir.
 */
export async function belgeIcinUtsKayitlari(opts: { subeKodu: string; belgeNo: string; gonderenKurumNo?: number }): Promise<{
  kayitlar: BelgeUtsKaydi[];
  baskaSubede: { subeKodu: string; adet: number; kaynak: 'BEKLEYEN' | 'KABUL' }[];
  digerKabuller: { belgeNo: string; karsiAd: string; adet: number; tarih: string | null }[];
  utsHata?: string;
}> {
  const belgeNo = opts.belgeNo.trim();
  const branchId = await branchIdFromSubeKodu(opts.subeKodu);
  const utsSube = await resolveUtsSubeForSubeKodu(opts.subeKodu);
  const kayitlar: BelgeUtsKaydi[] = [];
  const anahtar = (u: string, l?: string, sn?: string) => `${u.replace(/^0+/, '')}|${l ?? ''}|${sn ?? ''}`;
  const gorulen = new Set<string>();
  let utsHata: string | undefined;

  if (utsSube?.token?.trim() && utsSube.aktif) {
    try {
      const bek = await sorgulaBelgeNoIleAlmaBekleyenler({ token: utsSube.token, ortam: utsSube.ortam, belgeNo, gonderenKurumNo: opts.gonderenKurumNo });
      for (const r of bek) {
        const k = anahtar(r.uno, r.lno, r.sno);
        if (gorulen.has(k)) continue;
        gorulen.add(k);
        kayitlar.push({ uno: r.uno, lno: r.lno, sno: r.sno, urunTanimi: r.urunTanimi, kaynak: 'BEKLEYEN' });
      }
    } catch (err) {
      utsHata = extractUtsHataDetay(err);
    }
  }

  if (branchId) {
    const kabul = await prisma.utsBildirim.findMany({
      where: { tip: 'ALMA', durum: 'GONDERILDI', urunGirisiYapildiMi: false, branchId, belgeNo },
      include: { kalemler: true },
      orderBy: { gonderimZamani: 'asc' },
    });
    for (const b of kabul) {
      const p = (b.payload ?? {}) as Record<string, unknown>;
      const urunTanimi = typeof p.urunTanimi === 'string' ? p.urunTanimi : typeof p.MME === 'string' ? p.MME : undefined;
      for (const k of b.kalemler) {
        const key = anahtar(k.barkod, k.lotNo ?? undefined, k.seriNo ?? undefined);
        if (gorulen.has(key)) continue;
        gorulen.add(key);
        kayitlar.push({ uno: k.barkod, lno: k.lotNo ?? undefined, sno: k.seriNo ?? undefined, urunTanimi, kaynak: 'KABUL', utsBildirimId: b.id });
      }
    }
  }

  const baskaSubede: { subeKodu: string; adet: number; kaynak: 'BEKLEYEN' | 'KABUL' }[] = [];
  const digerKabuller: { belgeNo: string; karsiAd: string; adet: number; tarih: string | null }[] = [];
  if (!kayitlar.length) {
    const digerKabul = await prisma.utsBildirim.findMany({
      where: { tip: 'ALMA', durum: 'GONDERILDI', urunGirisiYapildiMi: false, belgeNo, ...(branchId ? { NOT: { branchId } } : {}) },
      include: { branch: { select: { code: true } }, kalemler: true },
    });
    const kabulSayac = new Map<string, number>();
    for (const b of digerKabul) kabulSayac.set(b.branch.code, (kabulSayac.get(b.branch.code) ?? 0) + b.kalemler.length);
    for (const [subeKodu, adet] of kabulSayac) baskaSubede.push({ subeKodu, adet, kaynak: 'KABUL' });

    const digerSubeler = await prisma.utsSube.findMany({
      where: { aktif: true, NOT: { token: null } },
      include: { branch: { select: { code: true, id: true } } },
    });
    const sorgulananToken = new Set<string>([utsSube?.token ?? '']);
    for (const ds of digerSubeler) {
      const token = ds.token?.trim();
      if (!token || sorgulananToken.has(token)) continue;
      sorgulananToken.add(token);
      try {
        const l = await sorgulaBelgeNoIleAlmaBekleyenler({ token, ortam: ds.ortam, belgeNo });
        if (l.length) baskaSubede.push({ subeKodu: ds.branch.code, adet: l.length, kaynak: 'BEKLEYEN' });
      } catch {
        // geçersiz/eski token — atla
      }
    }

    if (branchId) {
      const bekleyenBelgeler = await prisma.utsBildirim.findMany({
        where: { tip: 'ALMA', durum: 'GONDERILDI', urunGirisiYapildiMi: false, branchId },
        include: { kalemler: true },
        orderBy: { gonderimZamani: 'desc' },
        take: 500,
      });
      const grup = new Map<string, { belgeNo: string; karsiAd: string; adet: number; tarih: string | null }>();
      for (const b of bekleyenBelgeler) {
        const k = b.belgeNo ?? '(belgesiz)';
        const g = grup.get(k) ?? { belgeNo: k, karsiAd: b.karsiAd ?? '', adet: 0, tarih: b.gonderimZamani ? b.gonderimZamani.toISOString() : null };
        g.adet += b.kalemler.length;
        grup.set(k, g);
      }
      digerKabuller.push(...grup.values());
    }
  }

  return { kayitlar, baskaSubede, digerKabuller, ...(utsHata ? { utsHata } : {}) };
}

/** 10.11.2026 — Bir belgenin girişi yapılmamış KABUL kayıtlarını "ürün girişi yapıldı" işaretler (elle girilmişse). */
export async function belgeUrunGirisiYapildiIsaretle(opts: { subeKodu: string; belgeNo: string }): Promise<number> {
  const branchId = await branchIdFromSubeKodu(opts.subeKodu);
  if (!branchId) return 0;
  const r = await prisma.utsBildirim.updateMany({
    where: { tip: 'ALMA', durum: 'GONDERILDI', urunGirisiYapildiMi: false, branchId, belgeNo: opts.belgeNo.trim() },
    data: { urunGirisiYapildiMi: true, urunGirisiTarihi: new Date() },
  });
  return r.count;
}

/** TİTCK UTS — Bekleyen verme bildirimini "Almak İstemiyorum" olarak işaretler. */
export async function almakIstemiyorumOlarakIsaretle(opts: {
  token: string;
  ortam: string;
  bid: string;
}): Promise<unknown> {
  const bid = opts.bid.trim();
  if (!bid) throw new Error('BID zorunlu');

  const base = utsBaseUrl(opts.ortam);
  const resp = await axios.post(
    `${base}/UTS/uh/rest/almakIstemiyorum/almakIstemiyorumOlarakIsaretle`,
    { BID: bid },
    { headers: { utsToken: opts.token, 'Content-Type': 'application/json' }, timeout: 30000 },
  );
  return resp.data;
}

export async function resolveBranchVknForUtsTest(branch: {
  code: string;
  vkn?: string | null;
}): Promise<string> {
  const branchVkn = branch.vkn ? normalizeVkn(branch.vkn) : null;
  if (branchVkn) return branchVkn;

  const info = await getSupplierInfo(branch.code);
  const vkn = normalizeVkn(info.vkn);
  if (vkn) return vkn;

  throw new Error('Token test için geçerli VKN bulunamadı (şube veya şirket VKN tanımlayın)');
}

function isUtsTokenAuthFailure(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  if (err.response?.status === 401) return true;
  const data = err.response?.data;
  const text = typeof data === 'string' ? data : JSON.stringify(data ?? '');
  return /NOT_A_VALID_TOKEN|PERSISTENTLY_INVALIDATED_SESSION|INVALID.*TOKEN|unauthorized/i.test(text);
}

export async function testUtsSubeToken(branchId: string): Promise<{ success: boolean; mesaj: string }> {
  const utsSube = await prisma.utsSube.findUnique({
    where: { branchId },
    include: { branch: { select: { code: true, vkn: true } } },
  });
  if (!utsSube?.token?.trim()) {
    return { success: false, mesaj: 'Token tanımlı değil' };
  }

  let vkn: string;
  try {
    vkn = await resolveBranchVknForUtsTest(utsSube.branch);
  } catch (err) {
    return {
      success: false,
      mesaj: err instanceof Error ? err.message : 'VKN bulunamadı',
    };
  }

  try {
    await axios.post(
      `${utsBaseUrl(utsSube.ortam)}/UTS/rest/kurum/firmaSorgula`,
      { VRG: vkn },
      {
        headers: { utsToken: utsSube.token, 'Content-Type': 'application/json' },
        timeout: 15000,
      },
    );
    await prisma.utsSube.update({
      where: { branchId },
      data: { sonKontrol: new Date(), aktif: true },
    });
    return { success: true, mesaj: 'Token geçerli' };
  } catch (err) {
    const tokenInvalid = isUtsTokenAuthFailure(err);
    await prisma.utsSube.update({
      where: { branchId },
      data: {
        sonKontrol: new Date(),
        ...(tokenInvalid ? { aktif: false } : {}),
      },
    }).catch(() => {});

    if (tokenInvalid) {
      return { success: false, mesaj: 'Token geçersiz veya oturum sonlandırılmış' };
    }
    return { success: false, mesaj: `Token testi tamamlanamadı (${extractUtsHataDetay(err)})` };
  }
}

export type BekleyenAlmaSatirInput = {
  uno: string;
  sno?: string;
  lno?: string;
  bno?: string;
  gkk?: number;
  adt?: number;
  gonderenKurum?: string;
  bid?: string;
};

export type BekleyenAlmaTopluSonuc = {
  uno: string;
  durum: 'GONDERILDI' | 'HATA';
  hata?: string;
  bildirimId?: string;
};

export async function bekleyenAlmaTopluBildir(opts: {
  subeKodu: string;
  satirlar: BekleyenAlmaSatirInput[];
}): Promise<BekleyenAlmaTopluSonuc[]> {
  const branchId = await branchIdFromSubeKodu(opts.subeKodu);
  if (!branchId) throw new Error(`Şube bulunamadı: ${opts.subeKodu}`);

  const sonuclar: BekleyenAlmaTopluSonuc[] = [];
  for (const satir of opts.satirlar) {
    const kalem = {
      barkod: satir.uno,
      seriNo: satir.sno ?? '',
      lotNo: satir.lno ?? '',
      adet: satir.adt ?? 1,
    };
    const validasyon = validateUtsKalemlerSeriLot([kalem]);
    if (validasyon) {
      sonuclar.push({ uno: satir.uno, durum: 'HATA', hata: validasyon });
      continue;
    }
    try {
      const sonuc = await bildirimOlusturVeGonder({
        tip: 'ALMA',
        branchId,
        belgeNo: satir.bno ?? '',
        karsiTaraf: {
          kurumNo: satir.gkk ? String(satir.gkk) : null,
          ad: satir.gonderenKurum ?? null,
        },
        hemenGonder: true,
        kalemler: [kalem],
        payloadExtra: {
          utsAlmaBid: satir.bid ?? null,
          kaynak: 'BEKLEYEN_ALMA',
          // 10.11.2026 — ürün girişinde dioptri ile otomatik eşleştirme için UTS ürün tanımı saklanır
          urunTanimi: (satir as { urunTanimi?: string }).urunTanimi ?? null,
        },
      });
      sonuclar.push({
        uno: satir.uno,
        durum: sonuc.gonderildi ? 'GONDERILDI' : 'HATA',
        hata: sonuc.hata,
        bildirimId: sonuc.bildirimId,
      });
    } catch (err) {
      sonuclar.push({
        uno: satir.uno,
        durum: 'HATA',
        hata: extractUtsHataDetay(err),
      });
    }
  }
  return sonuclar;
}

export async function markUtsUrunGirisiTamamlandi(opts: {
  barkod: string;
  seriNo?: string | null;
  lotNo?: string | null;
  utsBildirimId?: string | null;
}): Promise<number> {
  if (opts.utsBildirimId) {
    const mevcut = await prisma.utsBildirim.findUnique({ where: { id: opts.utsBildirimId } });
    if (mevcut && !mevcut.urunGirisiYapildiMi) {
      await prisma.utsBildirim.update({
        where: { id: opts.utsBildirimId },
        data: { urunGirisiYapildiMi: true, urunGirisiTarihi: new Date() },
      });
      return 1;
    }
    return 0;
  }

  const barkod = String(opts.barkod ?? '').trim();
  if (!barkod) return 0;

  const seri = String(opts.seriNo ?? '').trim() || null;
  const lot = String(opts.lotNo ?? '').trim() || null;

  const adaylar = await prisma.utsBildirim.findMany({
    where: {
      tip: 'ALMA',
      durum: 'GONDERILDI',
      urunGirisiYapildiMi: false,
      kalemler: { some: { barkod } },
    },
    include: { kalemler: true },
    orderBy: { gonderimZamani: 'desc' },
    take: 20,
  });

  let guncellenen = 0;
  for (const bildirim of adaylar) {
    const eslesen = bildirim.kalemler.some((k) => {
      if (k.barkod !== barkod) return false;
      if (seri && k.seriNo && k.seriNo !== seri) return false;
      if (lot && k.lotNo && k.lotNo !== lot) return false;
      return true;
    });
    if (!eslesen) continue;
    await prisma.utsBildirim.update({
      where: { id: bildirim.id },
      data: { urunGirisiYapildiMi: true, urunGirisiTarihi: new Date() },
    });
    guncellenen += 1;
  }
  return guncellenen;
}

const URUN_GIRISI_BEKLEME_GUN = 3;

export async function urunGirisiBekleyenSayac(): Promise<number> {
  const esik = new Date(Date.now() - URUN_GIRISI_BEKLEME_GUN * 86400000);
  return prisma.utsBildirim.count({
    where: {
      tip: 'ALMA',
      durum: 'GONDERILDI',
      urunGirisiYapildiMi: false,
      gonderimZamani: { lte: esik },
    },
  });
}

export async function listUrunGirisiBekleyenler(limit = 50) {
  const esik = new Date(Date.now() - URUN_GIRISI_BEKLEME_GUN * 86400000);
  return prisma.utsBildirim.findMany({
    where: {
      tip: 'ALMA',
      durum: 'GONDERILDI',
      urunGirisiYapildiMi: false,
      gonderimZamani: { lte: esik },
    },
    include: {
      branch: { select: { name: true, code: true } },
      kalemler: true,
    },
    orderBy: { gonderimZamani: 'asc' },
    take: limit,
  });
}

export async function listGonderilenUtsBildirimler(opts?: { days?: number; limit?: number }) {
  const days = opts?.days && opts.days > 0 ? opts.days : 30;
  const limit = Math.min(opts?.limit && opts.limit > 0 ? opts.limit : 100, 500);
  const since = new Date(Date.now() - days * 86400000);
  const where = { durum: 'GONDERILDI' as const, gonderimZamani: { gte: since } };
  const [data, count] = await Promise.all([
    prisma.utsBildirim.findMany({
      where,
      include: {
        branch: { select: { name: true, code: true } },
        kalemler: true,
      },
      orderBy: { gonderimZamani: 'desc' },
      take: limit,
    }),
    prisma.utsBildirim.count({ where }),
  ]);
  return { data, count, days };
}
