/**
 * 23.12.2026 — UTS GECE EŞİTLEME (her gece 23:00, Europe/Istanbul)
 *
 * Amaç: UTS'deki sahiplik ile ürünün fiziksel yeri arasındaki farkı kendiliğinden kapatmak.
 *  1) Tüm şubelerin UTS'de "kabul bekleyen" (alma bekleyen) kayıtları otomatik KABUL edilir (ALMA)
 *     — Görkem kararı (23.12): hepsi, tedarikçi kayıtları dahil.
 *     Karekodu zaten Odoo'da (bir lotta) kayıtlı olanların ALMA kaydı "ürün girişi yapıldı" işaretlenir
 *     (ürün girişi bekleyenler listesini kirletmesin); olmayanlar ürün girişi için bekler.
 *  2) Bekleme listesindeki (transferde "ALMA yok" / UTS-H002 alan) her ürün için:
 *     - Fiziksel yeri Odoo stoğundan bulunur (satılmışsa satışın şubesi).
 *     - UTS'deki sahibi bulunur: önce gönderen şube, sonra diğer şubeler sırayla "VERME" denenir;
 *       kabul eden şube sahiptir ve ürün o anda fiziksel şubeye devredilmiş olur, ardından fiziksel
 *       şubede ALMA yapılır.
 *     - Satılmışsa ardından "tüketiciye verme" bildirimi yapılır.
 *     - Kimse veremezse ürün listede kalır (tedarikçi henüz göndermemiş olabilir); 30 denemeden sonra
 *       COZULEMEDI olur (raporda görünür, yine de her gece denenir).
 *  Stoka, Odoo'ya ve faturalara DOKUNMAZ; sadece UTS bildirimi yapar.
 */
import cron from 'node-cron';
import { prisma } from '../../database/prisma';
import { execute, ODOO_ALL_COMPANY_IDS } from '../odoo/odoo.service';
import { LOKASYON_ID_MAP } from '../odoo/odooLocations';
import { normalizeGs1Raw } from '../odoo/gs1-parser.util';
import {
  bekleyenAlmaTopluBildir,
  bildirimOlusturVeGonder,
  branchIdFromSubeKodu,
  esitlemeDb,
  resolveTransferKarsiTaraf,
  sorgulaAlmaBekleyenler,
  utsKarekodCoz,
  type UtsKalemInput,
} from './uts.service';

const CTX = { context: { active_test: false, allowed_company_ids: ODOO_ALL_COMPANY_IDS } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ara = async (m: string, d: unknown[], f: string[], lim = 0) => (await execute(m, 'search_read', [d], { fields: f, ...(lim ? { limit: lim } : {}), ...CTX })) as any[];
const anahtar = (u: string, s?: string | null, l?: string | null) => `${u}|${s ?? ''}|${l ?? ''}`;
const lokKod = (id: number) => Object.entries(LOKASYON_ID_MAP).find(([, v]) => v === id)?.[0];
const MAX_DENEME = 30;

let calisiyor = false;

type Ozet = {
  bekleyenAlmaBulunan: number;
  kabulEdilen: number;
  kabulHatali: number;
  listeIslenen: number;
  devredilen: number;
  tuketiciyeVerilen: number;
  tamamlanan: number;
  halaBekleyen: number;
  hatali: number;
};

/** Karekod kimliği (UNO+SNO/LNO) Odoo'da bir lotta kayıtlı mı? */
async function odooLotlariBul(uno: string, sno?: string | null, lno?: string | null) {
  const lots = await ara('stock.lot', [['x_uts_kodu', 'ilike', uno]], ['id', 'name', 'x_uts_kodu'], 200);
  return lots.filter((l) => {
    const raw = normalizeGs1Raw(String(l.x_uts_kodu ?? ''));
    return (!sno || raw.includes(`21${sno}`)) && (!lno || raw.includes(`10${lno}`));
  });
}

type FizikselYer =
  | { tip: 'STOK'; sube: string; lotAdi: string }
  | { tip: 'SATILDI'; sube: string; lotAdi: string; belgeNo: string; musteri: string | null }
  | { tip: 'BILINMIYOR'; neden: string };

async function fizikselYerBul(b: { lotId: number | null; lotAdi: string | null; uno: string; seriNo: string | null; lotNo: string | null }): Promise<FizikselYer> {
  let lotIds: number[] = b.lotId ? [b.lotId] : [];
  let lotAdi = b.lotAdi ?? '';
  if (!lotIds.length) {
    const l = await odooLotlariBul(b.uno, b.seriNo, b.lotNo);
    lotIds = l.map((x) => x.id);
    if (l[0]) lotAdi = l[0].name;
  }
  if (!lotIds.length) return { tip: 'BILINMIYOR', neden: 'Odoo\'da bu karekodlu lot yok' };
  if (!lotAdi) {
    const l = await ara('stock.lot', [['id', 'in', lotIds]], ['name'], 1);
    lotAdi = l[0]?.name ?? '';
  }
  const q = await ara('stock.quant', [['lot_id', 'in', lotIds], ['location_id.usage', '=', 'internal'], ['quantity', '>', 0]], ['location_id', 'quantity'], 5);
  for (const x of q) {
    const k = lokKod(x.location_id[0]);
    if (k) return { tip: 'STOK', sube: k, lotAdi };
  }
  if (lotAdi) {
    const items = await prisma.saleItem.findMany({ where: { lotNo: lotAdi, status: { not: 'VOID' } }, select: { saleId: true }, take: 10 });
    if (items.length) {
      const satislar = await prisma.sale.findMany({ where: { id: { in: items.map((x) => x.saleId) } }, orderBy: { createdAt: 'desc' }, take: 1 });
      const sl = satislar[0] as unknown as { id: string; referansNo?: string | null; branchId: string; customerId: string } | undefined;
      if (sl) {
        const br = await prisma.branch.findUnique({ where: { id: sl.branchId }, select: { code: true } });
        const cu = await prisma.customer.findUnique({ where: { id: sl.customerId }, select: { name: true } }).catch(() => null);
        if (br) return { tip: 'SATILDI', sube: br.code, lotAdi, belgeNo: sl.referansNo || `SATIS-${sl.id.slice(0, 10)}`, musteri: (cu as { name?: string } | null)?.name ?? null };
      }
    }
  }
  // 24.12.2026 — Programda satış kalemi lot adıyla eşleşmezse Odoo'da lotun müşteriye çıkış hareketine bakılır
  const ml = await ara('stock.move.line', [['lot_id', 'in', lotIds], ['state', '=', 'done']], ['location_id', 'location_dest_id', 'picking_id', 'date'], 50);
  const yerler = await ara('stock.location', [['id', 'in', [...new Set(ml.map((m) => m.location_dest_id[0]))]]], ['id', 'usage'], 50);
  const musteriYer = new Set(yerler.filter((y) => y.usage === 'customer').map((y) => y.id));
  const cikis = ml.filter((m) => musteriYer.has(m.location_dest_id[0])).sort((x, y) => String(y.date).localeCompare(String(x.date)))[0];
  if (cikis) {
    const sube = lokKod(cikis.location_id[0]);
    let belgeNo = '', musteri: string | null = null;
    if (cikis.picking_id) {
      const pk = await ara('stock.picking', [['id', '=', cikis.picking_id[0]]], ['origin', 'partner_id', 'sale_id'], 1);
      const saleId = pk[0]?.sale_id?.[0];
      musteri = pk[0]?.partner_id?.[1] ?? null;
      belgeNo = pk[0]?.origin ?? '';
      if (saleId) {
        const sl = await prisma.sale.findFirst({ where: { odooSaleOrderId: saleId } });
        if (sl) {
          const br = await prisma.branch.findUnique({ where: { id: sl.branchId }, select: { code: true } });
          const cu = await prisma.customer.findUnique({ where: { id: sl.customerId }, select: { name: true } }).catch(() => null);
          const ref = (sl as unknown as { referansNo?: string | null }).referansNo;
          if (br) return { tip: 'SATILDI', sube: br.code, lotAdi, belgeNo: ref || `SATIS-${sl.id.slice(0, 10)}`, musteri: (cu as { name?: string } | null)?.name ?? musteri };
        }
      }
    }
    if (sube) return { tip: 'SATILDI', sube, lotAdi, belgeNo: belgeNo || `ODOO-${cikis.picking_id?.[0] ?? ''}`, musteri };
  }
  const sonHareket = ml.sort((x, y) => String(y.date).localeCompare(String(x.date)))[0];
  return { tip: 'BILINMIYOR', neden: sonHareket ? `Stokta değil, satış bulunamadı (son hareket: ${sonHareket.location_id?.[1]} → ${sonHareket.location_dest_id?.[1]})` : 'Stokta değil, satış kaydı da bulunamadı' };
}

function h002mi(hata?: string | null): boolean {
  return !!hata && /UTS-H002|ALMA \(mal kabul\)/.test(hata);
}

export async function utsGeceEsitlemeCalistir(tetikleyen = 'CRON'): Promise<{ calismaId?: string; ozet?: Ozet; mesaj?: string }> {
  if (calisiyor) return { mesaj: 'Eşitleme zaten çalışıyor' };
  calisiyor = true;
  const satirlar: string[] = [];
  const s = (x: string) => { satirlar.push(x); };
  const ozet: Ozet = { bekleyenAlmaBulunan: 0, kabulEdilen: 0, kabulHatali: 0, listeIslenen: 0, devredilen: 0, tuketiciyeVerilen: 0, tamamlanan: 0, halaBekleyen: 0, hatali: 0 };
  const calisma = await esitlemeDb.utsEsitlemeCalisma.create({ data: { tetikleyen, ozet: {}, satirlar: [] } });
  try {
    const subeler = await prisma.utsSube.findMany({
      where: { aktif: true, token: { not: null } },
      include: { branch: { select: { code: true } } },
    });
    const kurumSube = new Map<string, string>();
    for (const x of subeler) if (x.kurumNo) kurumSube.set(String(x.kurumNo), x.branch.code);

    // ── 1) Bekleyen almaların hepsini kabul et ──
    const kabulEdilen = new Map<string, string>();
    for (const sb of subeler) {
      let bek: Awaited<ReturnType<typeof sorgulaAlmaBekleyenler>> = [];
      try {
        bek = await sorgulaAlmaBekleyenler({ token: sb.token!, ortam: sb.ortam });
      } catch (e) {
        s(`[${sb.branch.code}] bekleyen almalar alınamadı: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (!bek.length) continue;
      ozet.bekleyenAlmaBulunan += bek.length;
      const sonuc = await bekleyenAlmaTopluBildir({ subeKodu: sb.branch.code, satirlar: bek });
      for (let i = 0; i < sonuc.length; i++) {
        const r = sonuc[i];
        const b = bek[i];
        const gonderen = (b.gkk && kurumSube.get(String(b.gkk))) || b.gonderenKurum || String(b.gkk ?? '?');
        if (r.durum === 'GONDERILDI') {
          ozet.kabulEdilen++;
          kabulEdilen.set(anahtar(b.uno, b.sno, b.lno), sb.branch.code);
          // Karekodu zaten Odoo'da kayıtlıysa (ürün girişi yapılmış) "ürün girişi yapıldı" işaretle
          try {
            const icMi = !!(b.gkk && kurumSube.has(String(b.gkk)));
            const lots = icMi ? [1] : await odooLotlariBul(b.uno, b.sno, b.lno);
            if (lots.length && r.bildirimId) {
              await prisma.utsBildirim.update({ where: { id: r.bildirimId }, data: { urunGirisiYapildiMi: true, urunGirisiTarihi: new Date() } });
            }
          } catch { /* işaretleme kritik değil */ }
          s(`✓ KABUL [${sb.branch.code}] ← ${gonderen}: UNO=${b.uno} SNO=${b.sno ?? '-'} LNO=${b.lno ?? '-'}`);
        } else {
          ozet.kabulHatali++;
          s(`✗ KABUL EDİLEMEDİ [${sb.branch.code}] ← ${gonderen}: UNO=${b.uno} SNO=${b.sno ?? '-'} LNO=${b.lno ?? '-'} — ${String(r.hata ?? '').slice(0, 200)}`);
        }
      }
    }

    // ── 2) Bekleme listesi ──
    const liste = await esitlemeDb.utsEsitlemeBekleyen.findMany({ where: { durum: { in: ['BEKLIYOR', 'COZULEMEDI'] } }, orderBy: { createdAt: 'asc' } });
    const subeKodlari = subeler.map((x) => x.branch.code);
    for (const b of liste) {
      ozet.listeIslenen++;
      const etiket = `${b.lotAdi ?? b.transferRef ?? ''} UNO=${b.uno} SNO=${b.seriNo ?? '-'} LNO=${b.lotNo ?? '-'}`;
      const guncelle = async (data: Record<string, unknown>) => esitlemeDb.utsEsitlemeBekleyen.update({ where: { id: b.id }, data: { deneme: b.deneme + 1, sonDeneme: new Date(), ...data } });
      try {
        const fiz = await fizikselYerBul(b);
        if (fiz.tip === 'BILINMIYOR') {
          ozet.halaBekleyen++;
          await guncelle({ sonHata: fiz.neden, durum: b.deneme + 1 >= MAX_DENEME ? 'COZULEMEDI' : 'BEKLIYOR' });
          s(`… BEKLİYOR ${etiket}: ${fiz.neden}`);
          continue;
        }
        const hedef = fiz.sube;
        const kalem: UtsKalemInput = { barkod: b.uno, seriNo: b.seriNo, lotNo: b.lotNo, adet: 1 };
        const belgeNo = `ESITLEME-${String(b.id).slice(-10)}`;
        let sahip: string | null = kabulEdilen.get(anahtar(b.uno, b.seriNo, b.lotNo)) ?? null;
        let devirNotu = '';

        if (sahip !== hedef) {
          const adaylar = [...new Set([sahip, b.kaynakSube, ...subeKodlari].filter((x): x is string => !!x && x !== hedef))];
          const hedefKarsi = await resolveTransferKarsiTaraf(hedef);
          let digerHata: string | null = null;
          sahip = null;
          const hedefKurum = subeler.find((x) => x.branch.code === hedef)?.kurumNo ?? null;
          for (const c of adaylar) {
            const cId = await branchIdFromSubeKodu(c);
            if (!cId) continue;
            // Aynı UTS kurumuna (aynı firma hesabı) verme yapılamaz (UTS-H108) — atla
            const cKurum = subeler.find((x) => x.branch.code === c)?.kurumNo ?? null;
            if (hedefKurum && cKurum && String(hedefKurum) === String(cKurum)) continue;
            const r = await bildirimOlusturVeGonder({ tip: 'VERME', branchId: cId, kalemler: [kalem], karsiTaraf: hedefKarsi, belgeNo, hemenGonder: true, payloadExtra: { kaynak: 'GECE_ESITLEME', esitlemeId: b.id } });
            if (r.gonderildi) { sahip = c; break; }
            // Sahip olmayan şubenin H002'si beklenen; başka hata (token geçersiz, SKT vb.) not edilir, diğer şubelerle devam
            if (!h002mi(r.hata)) { digerHata = `${c}: ${String(r.hata ?? '').slice(0, 200)}`; continue; }
            // "bu şube sahibi değil" denemesi UTS'de iz bırakmaz; bildirim kuyruğunu kirletmesin
            if (r.bildirimId) await prisma.utsBildirim.delete({ where: { id: r.bildirimId } }).catch(() => undefined);
          }
          if (!sahip) {
            ozet.halaBekleyen++;
            if (digerHata) ozet.hatali++;
            await guncelle({ sonHata: digerHata ?? 'Hiçbir şube UTS\'de veremedi (tedarikçi henüz göndermemiş olabilir)', durum: b.deneme + 1 >= MAX_DENEME ? 'COZULEMEDI' : 'BEKLIYOR' });
            s(`… BEKLİYOR ${etiket} (fiziksel: ${hedef}) — ${digerHata ?? 'hiçbir şube veremedi'}`);
            continue;
          }
          // fiziksel şubede kabul
          const hId = await branchIdFromSubeKodu(hedef);
          const sahipKarsi = await resolveTransferKarsiTaraf(sahip);
          const alma = hId
            ? await bildirimOlusturVeGonder({ tip: 'ALMA', branchId: hId, kalemler: [kalem], karsiTaraf: sahipKarsi, belgeNo, hemenGonder: true, payloadExtra: { kaynak: 'GECE_ESITLEME', esitlemeId: b.id } })
            : { gonderildi: false, hata: `şube yok: ${hedef}`, bildirimId: '' };
          if (alma.gonderildi && alma.bildirimId) {
            await prisma.utsBildirim.update({ where: { id: alma.bildirimId }, data: { urunGirisiYapildiMi: true, urunGirisiTarihi: new Date() } });
          }
          ozet.devredilen++;
          devirNotu = `${sahip} → ${hedef}${alma.gonderildi ? ' (kabul edildi)' : ` (KABUL HATASI: ${String(alma.hata ?? '').slice(0, 120)} — gece bekleyen almalarda tekrar denenecek)`}`;
          s(`✓ DEVİR ${etiket}: ${devirNotu}`);
        }

        if (fiz.tip === 'SATILDI') {
          const zaten = await prisma.utsBildirim.findFirst({ where: { tip: 'TUKETICIYE_VERME', belgeNo: fiz.belgeNo, durum: 'GONDERILDI', kalemler: { some: { barkod: b.uno, seriNo: b.seriNo, lotNo: b.lotNo } } } });
          if (!zaten) {
            const hId = await branchIdFromSubeKodu(hedef);
            const r = hId
              ? await bildirimOlusturVeGonder({ tip: 'TUKETICIYE_VERME', branchId: hId, kalemler: [kalem], karsiTaraf: { ad: fiz.musteri }, belgeNo: fiz.belgeNo, hemenGonder: true, payloadExtra: { kaynak: 'GECE_ESITLEME', esitlemeId: b.id } })
              : { gonderildi: false, hata: `şube yok: ${hedef}` };
            if (!r.gonderildi) {
              ozet.hatali++; ozet.halaBekleyen++;
              await guncelle({ sonHata: `Tüketiciye verme: ${String(r.hata ?? '').slice(0, 300)}`, cozum: devirNotu || null });
              s(`✗ TÜKETİCİYE VERME OLMADI ${etiket} (${fiz.belgeNo}): ${String(r.hata ?? '').slice(0, 200)}`);
              continue;
            }
            ozet.tuketiciyeVerilen++;
            s(`✓ TÜKETİCİYE VERME ${etiket} (${hedef}, ${fiz.belgeNo})`);
          }
          ozet.tamamlanan++;
          await guncelle({ durum: 'SATILDI_TAMAM', sonHata: null, cozum: `${devirNotu || `UTS'de zaten ${hedef}`}; satış ${fiz.belgeNo}` });
          continue;
        }

        ozet.tamamlanan++;
        await guncelle({ durum: 'TAMAM', sonHata: null, cozum: devirNotu || `UTS'de ${hedef} kabul etti` });
      } catch (e) {
        ozet.hatali++; ozet.halaBekleyen++;
        const m = e instanceof Error ? e.message : String(e);
        await guncelle({ sonHata: m.slice(0, 500) }).catch(() => undefined);
        s(`✗ HATA ${etiket}: ${m.slice(0, 200)}`);
      }
    }
  } catch (e) {
    s(`GENEL HATA: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await esitlemeDb.utsEsitlemeCalisma.update({ where: { id: calisma.id }, data: { bitis: new Date(), ozet, satirlar } }).catch(() => undefined);
    calisiyor = false;
  }
  return { calismaId: calisma.id, ozet };
}

/** UTS Yönetimi > Gece Eşitleme sekmesi */
export async function utsEsitlemeRapor() {
  const [calismalar, liste] = await Promise.all([
    esitlemeDb.utsEsitlemeCalisma.findMany({ orderBy: { baslangic: 'desc' }, take: 30 }),
    esitlemeDb.utsEsitlemeBekleyen.findMany({ orderBy: [{ durum: 'asc' }, { createdAt: 'desc' }], take: 500 }),
  ]);
  return { calisiyor, calismalar, liste };
}

let cronBasladi = false;
export function startUtsGeceEsitlemeCron(): void {
  if (cronBasladi) return;
  cronBasladi = true;
  cron.schedule('0 23 * * *', () => {
    utsGeceEsitlemeCalistir('CRON')
      .then((r) => console.log(`[UtsGeceEsitleme] bitti: ${JSON.stringify(r.ozet ?? r.mesaj)}`))
      .catch((e) => console.error('[UtsGeceEsitleme] hata:', e?.message ?? e));
  }, { timezone: 'Europe/Istanbul' });
  console.log('UTS gece eşitleme cron başlatıldı (her gün 23:00)');
}
