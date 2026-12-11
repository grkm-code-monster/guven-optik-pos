/**
 * 11.12.2026 — Müdür raporu: Personel Net Ciro (KDV + kart POS komisyonu + SGK/Vakıf hariç).
 *
 * Kontrol Paneli → Raporlar → "Personel Net Ciro" alt sekmesi.
 * Personel → ürün ana grubu → alt grup kırılımı. Tek mağaza (müdür kendi şubesi; bölge müdürü/admin seçer).
 *
 * Hangi satışlar: Kontrol Paneli ile AYNI — status PAID, satış tarihi aralıkta, iptal kalemler hariç.
 * Satırlar (kalem bazında):
 *   ciro      = kalem tutarı (KDV dahil, iskonto düşülmüş — SaleItem.lineTotal)
 *   kdv       = kalemin KDV'si (SaleItem.taxAmount)
 *   komisyon  = satışın SATIŞ GÜNÜ alınan kart ödemelerinin POS komisyonu; satıştaki kalemlere tutar oranında dağıtılır.
 *               Sonradan (başka gün) kartla tahsil edilen açık hesabın komisyonu DÜŞÜLMEZ (kullanıcı kararı 11.12).
 *   sgk       = satışın SGK + Vakıf katkısı (Sale.sgkAmount + Sale.prescriptionAmount); kalemlere tutar oranında dağıtılır.
 *   net       = ciro − kdv − komisyon − sgk
 * Maliyet bilgisi YOK.
 */
import ExcelJS from 'exceljs';
import { ItemStatus, PaymentType, SaleStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { kategoriAltKirilimTespit } from '../../utils/kategoriTespit';
import { loadOdooCategoryPaths, resolveItemKategori, type DashboardKategori } from './report.service';

const TZ = 'Europe/Istanbul';
const trGun = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: TZ });

const KATEGORI_ADI: Record<DashboardKategori, string> = {
  OPTIK_CERCEVE: 'Optik çerçeve',
  GUNES_GOZLUGU: 'Güneş gözlüğü',
  CAM: 'Cam',
  LENS: 'Lens',
  SOLUSYON: 'Solüsyon',
  AKSESUAR: 'Aksesuar',
  DIGER: 'Diğer',
};
const KATEGORI_SIRA: DashboardKategori[] = ['OPTIK_CERCEVE', 'GUNES_GOZLUGU', 'CAM', 'LENS', 'SOLUSYON', 'AKSESUAR', 'DIGER'];

export type NetCiroTutarlar = { adet: number; ciro: number; kdv: number; komisyon: number; sgk: number; net: number };
export type NetCiroAlt = NetCiroTutarlar & { ad: string };
export type NetCiroGrup = NetCiroTutarlar & { kategori: DashboardKategori; ad: string; altlar: NetCiroAlt[] };
export type NetCiroPersonel = NetCiroTutarlar & { userId: string; ad: string; satisAdedi: number; gruplar: NetCiroGrup[] };
export type PersonelNetCiroRapor = {
  sube: { id: string; kod: string; ad: string };
  baslangic: string;
  bitis: string;
  satisAdedi: number;
  toplam: NetCiroTutarlar;
  personeller: NetCiroPersonel[];
};

const bos = (): NetCiroTutarlar => ({ adet: 0, ciro: 0, kdv: 0, komisyon: 0, sgk: 0, net: 0 });
function ekle(h: NetCiroTutarlar, x: NetCiroTutarlar) {
  h.adet += x.adet;
  h.ciro += x.ciro;
  h.kdv += x.kdv;
  h.komisyon += x.komisyon;
  h.sgk += x.sgk;
  h.net += x.net;
}
const r2 = (n: number) => Math.round(n * 100) / 100;
function yuvarla<T extends NetCiroTutarlar>(x: T): T {
  return { ...x, ciro: r2(x.ciro), kdv: r2(x.kdv), komisyon: r2(x.komisyon), sgk: r2(x.sgk), net: r2(x.net) };
}

/** Kontrol Paneli /reports/range ile aynı gün sınırları (sunucu saat dilimi Europe/Istanbul). */
function gunSinirlari(startDate: Date, endDate: Date) {
  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

export async function getPersonelNetCiro(branchId: string, startDate: Date, endDate: Date, bas: string, bit: string): Promise<PersonelNetCiroRapor> {
  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, code: true, name: true } });
  if (!branch) throw Object.assign(new Error('Şube bulunamadı.'), { code: 'BRANCH_NOT_FOUND' });
  const { start, end } = gunSinirlari(startDate, endDate);

  const satislar = await prisma.sale.findMany({
    where: { branchId, status: SaleStatus.PAID, createdAt: { gte: start, lte: end } },
    select: {
      id: true,
      createdAt: true,
      userId: true,
      sgkAmount: true,
      prescriptionAmount: true,
      user: { select: { name: true } },
      items: {
        where: { status: { not: ItemStatus.VOID } },
        select: {
          qty: true,
          taxAmount: true,
          lineTotal: true,
          odooCategoryId: true,
          odooProductName: true,
          product: { select: { category: true, name: true } },
        },
      },
      payments: { where: { paymentType: PaymentType.CARD }, select: { createdAt: true, commissionAmount: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  const yollar = await loadOdooCategoryPaths(satislar.flatMap((s) => s.items.map((i) => i.odooCategoryId)));

  type PAcc = { ad: string; satisAdedi: number; t: NetCiroTutarlar; gruplar: Map<DashboardKategori, { t: NetCiroTutarlar; altlar: Map<string, NetCiroTutarlar> }> };
  const pMap = new Map<string, PAcc>();
  const toplam = bos();

  for (const s of satislar) {
    const satisGunu = trGun(s.createdAt);
    const komisyon = s.payments
      .filter((p) => trGun(p.createdAt) === satisGunu)
      .reduce((a, p) => a + Number(p.commissionAmount ?? 0), 0);
    const sgk = Number(s.sgkAmount ?? 0) + Number(s.prescriptionAmount ?? 0);
    const kalemToplam = s.items.reduce((a, i) => a + Number(i.lineTotal), 0);

    let p = pMap.get(s.userId);
    if (!p) {
      p = { ad: s.user?.name ?? '—', satisAdedi: 0, t: bos(), gruplar: new Map() };
      pMap.set(s.userId, p);
    }
    p.satisAdedi += 1;

    for (const i of s.items) {
      const ciro = Number(i.lineTotal);
      // Pay: kalem tutarı / satış kalem toplamı. Toplam 0 ise (hepsi 0 TL) eşit paylaştır.
      const pay = kalemToplam !== 0 ? ciro / kalemToplam : 1 / s.items.length;
      const kdv = Number(i.taxAmount);
      const kom = komisyon * pay;
      const sg = sgk * pay;
      const satir: NetCiroTutarlar = { adet: i.qty ?? 1, ciro, kdv, komisyon: kom, sgk: sg, net: ciro - kdv - kom - sg };

      const kat = resolveItemKategori(i as never, yollar);
      let alt = 'Diğer';
      if (i.odooCategoryId != null) {
        const yol = yollar.get(i.odooCategoryId);
        if (yol) alt = kategoriAltKirilimTespit(yol).altKategori ?? 'Diğer';
      }
      let g = p.gruplar.get(kat);
      if (!g) {
        g = { t: bos(), altlar: new Map() };
        p.gruplar.set(kat, g);
      }
      let a = g.altlar.get(alt);
      if (!a) {
        a = bos();
        g.altlar.set(alt, a);
      }
      ekle(a, satir);
      ekle(g.t, satir);
      ekle(p.t, satir);
      ekle(toplam, satir);
    }
  }

  const personeller: NetCiroPersonel[] = [...pMap.entries()]
    .map(([userId, p]) => ({
      ...yuvarla(p.t),
      userId,
      ad: p.ad,
      satisAdedi: p.satisAdedi,
      gruplar: KATEGORI_SIRA.filter((k) => p.gruplar.has(k)).map((k) => {
        const g = p.gruplar.get(k)!;
        return {
          ...yuvarla(g.t),
          kategori: k,
          ad: KATEGORI_ADI[k],
          altlar: [...g.altlar.entries()].map(([ad, t]) => ({ ...yuvarla(t), ad })).sort((x, y) => y.net - x.net),
        };
      }),
    }))
    .sort((x, y) => y.net - x.net);

  return {
    sube: { id: branch.id, kod: branch.code, ad: branch.name },
    baslangic: bas,
    bitis: bit,
    satisAdedi: satislar.length,
    toplam: yuvarla(toplam),
    personeller,
  };
}

export async function personelNetCiroExcel(r: PersonelNetCiroRapor): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Personel Net Ciro');
  ws.addRow([`Personel Net Ciro — ${r.sube.kod} ${r.sube.ad} — ${r.baslangic} / ${r.bitis}`]).font = { bold: true, size: 13 };
  ws.addRow(['Net ciro = Ciro (KDV dahil) − KDV − Kart POS komisyonu (satış günü) − SGK/Vakıf katkısı']).font = { italic: true, color: { argb: 'FF6B7280' } };
  ws.addRow([]);
  const baslik = ws.addRow(['Personel', 'Ana grup', 'Alt grup', 'Satış adedi', 'Ürün adedi', 'Ciro (KDV dahil)', 'KDV', 'Kart komisyonu', 'SGK / Vakıf', 'Net ciro']);
  baslik.font = { bold: true };
  baslik.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
  const tutar = (t: NetCiroTutarlar) => [t.adet, t.ciro, t.kdv, t.komisyon, t.sgk, t.net];
  for (const p of r.personeller) {
    const row = ws.addRow([p.ad, '', '', p.satisAdedi, ...tutar(p)]);
    row.font = { bold: true };
    for (const g of p.gruplar) {
      ws.addRow(['', g.ad, '', '', ...tutar(g)]).font = { bold: true, color: { argb: 'FF374151' } };
      for (const a of g.altlar) ws.addRow(['', '', a.ad, '', ...tutar(a)]);
    }
  }
  const top = ws.addRow(['TOPLAM', '', '', r.satisAdedi, ...tutar(r.toplam)]);
  top.font = { bold: true };
  top.border = { top: { style: 'thin' } };
  ws.columns.forEach((c, i) => {
    c.width = i < 3 ? 22 : 16;
    if (i >= 5) c.numFmt = '#,##0.00';
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
