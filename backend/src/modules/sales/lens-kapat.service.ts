/**
 * 15.12.2026 — Lens / solüsyon kalemlerinde "stoksuz satış" kapatma.
 *
 * Stoksuz satılan lot takipli ürün, satış tamamlanırken Odoo'da "STOKSUZ-<belge>-<hareket>" adlı yer tutucu
 * lotla teslim edilir ve mağaza stoğu eksiye düşer (odoo-delivery.util zorlaTeslimEt).
 *  - stoksuzLotlariKapat: o satıştaki ürünün STOKSUZ lotlarının mağazadaki eksi stoğunu +envanter girişiyle 0'a çeker
 *    ("ürün gerçekten vardı, müşteriye verildi").
 *  - eskiLensKapat: 'Kime?' listesinde bekleyen (PENDING, lotsuz) lens/solüsyon kalemini kapatır:
 *    eksi stok sıfırlanır + kalem DELIVERED. uygula=false → sadece plan.
 *  - stoksuzKaynakUygula: satış tamamlanınca kasada verilen cevaba göre (FIRMA → ORDERED, MAGAZA → stok sıfırla + DELIVERED).
 * Kullanıcı kararları (15.12.2026): eksi stok +1 envanter girişiyle sıfırlanır; soru lens ve solüsyonda sorulur.
 */
import { ItemStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { execute } from '../odoo/odoo.service';
import { getCompanyIdFromBranchCode, LOKASYON_ID_MAP } from '../odoo/odooLocations';
import { applyStockAdjustment } from '../admin/stock-adjustment.service';
import { loadOdooCategoryPaths } from '../reports/report.service';

export type StoksuzLotPlan = { lotId: number; lotAdi: string; quantId: number; miktar: number; lokasyon: string };

const LENS_SOLUSYON_RE = /^ALL \/ (LENS|SOLÜSYON)\b/;

async function lensSolusyonMu(odooCategoryId: number | null): Promise<boolean> {
  if (odooCategoryId == null) return false;
  const yollar = await loadOdooCategoryPaths([odooCategoryId]);
  return LENS_SOLUSYON_RE.test((yollar.get(odooCategoryId) ?? '').toLocaleUpperCase('tr-TR'));
}

/** Satıştaki ürünün STOKSUZ lotları ve mağazadaki eksi stokları. Teslimat bitmemişse hata. */
export async function stoksuzLotlari(odooSaleOrderId: number, odooProductId: number, companyId: number, branchCode: string): Promise<StoksuzLotPlan[]> {
  const lokId = LOKASYON_ID_MAP[branchCode];
  if (!lokId) throw new Error(`${branchCode} lokasyonu tanımsız`);
  const pickings = (await execute('stock.picking', 'search_read', [[['sale_id', '=', odooSaleOrderId]]], { fields: ['id', 'name', 'state'] }, companyId)) as any[];
  if (!pickings.length) throw new Error('Odoo teslimatı bulunamadı');
  const bitmemis = pickings.filter((p) => !['done', 'cancel'].includes(p.state));
  if (bitmemis.length) throw new Error(`Odoo teslimatı tamamlanmamış (${bitmemis.map((p) => p.name).join(', ')}) — önce Satış Müdahale'den teslim edin`);
  const ml = (await execute('stock.move.line', 'search_read',
    [[['picking_id', 'in', pickings.map((p) => p.id)], ['product_id', '=', odooProductId], ['state', '=', 'done'], ['lot_id', '!=', false]]],
    { fields: ['lot_id'] }, companyId)) as any[];
  const lotlar = ml.map((m) => ({ id: m.lot_id[0] as number, ad: String(m.lot_id[1]) })).filter((l) => l.ad.startsWith('STOKSUZ-'));
  if (!lotlar.length) return [];
  const qs = (await execute('stock.quant', 'search_read',
    [[['lot_id', 'in', lotlar.map((l) => l.id)], ['location_id', '=', lokId], ['quantity', '<', 0]]],
    { fields: ['id', 'lot_id', 'quantity', 'location_id'] }, companyId)) as any[];
  return qs.map((q) => ({ lotId: q.lot_id[0], lotAdi: String(q.lot_id[1]), quantId: q.id, miktar: Number(q.quantity), lokasyon: String(q.location_id[1]) }));
}

async function eksiyiSifirla(plan: StoksuzLotPlan[], productId: number, branchCode: string) {
  for (const p of plan) await applyStockAdjustment({ productId, locationCode: branchCode, qty: 0, quantId: p.quantId });
}

export type KapatSonuc = { saleItemId: string; urun: string; musteri: string | null; satis: string | null; durum: 'TAMAM' | 'PLAN' | 'ATLANDI'; mesaj: string; stok: StoksuzLotPlan[] };

/** 'Kime?' listesindeki eski lens/solüsyon kalemlerini kapat. */
export async function eskiLensKapat(ids: string[], uygula: boolean, userId: string): Promise<KapatSonuc[]> {
  const sonuc: KapatSonuc[] = [];
  const kodlar = new Map((await prisma.branch.findMany({ select: { id: true, code: true } })).map((b) => [b.id, b.code]));
  for (const ham of [...new Set(ids)]) {
    const id = ham.startsWith('kalem:') ? ham.slice(6) : ham;
    const it = await prisma.saleItem.findUnique({
      where: { id },
      select: {
        id: true, status: true, lotNo: true, qty: true, odooProductId: true, odooProductName: true, odooCategoryId: true,
        sale: { select: { referansNo: true, status: true, branchId: true, odooSaleOrderId: true, customer: { select: { name: true } } } },
      },
    });
    const temel = { saleItemId: id, urun: it?.odooProductName ?? '?', musteri: it?.sale.customer?.name ?? null, satis: it?.sale.referansNo ?? null, stok: [] as StoksuzLotPlan[] };
    const atla = (mesaj: string) => sonuc.push({ ...temel, durum: 'ATLANDI', mesaj });
    if (!it) { atla('kalem bulunamadı'); continue; }
    if (it.status !== ItemStatus.PENDING && it.status !== ItemStatus.ORDERED) { atla(`kalem zaten "${it.status}" durumunda`); continue; }
    if (['DRAFT', 'VOID'].includes(String(it.sale.status))) { atla('satış taslak / iptal'); continue; }
    if (!(await lensSolusyonMu(it.odooCategoryId))) { atla('lens / solüsyon kalemi değil'); continue; }
    const kod = kodlar.get(it.sale.branchId) ?? '';
    const pid = Number(it.odooProductId);
    let plan: StoksuzLotPlan[] = [];
    if (it.sale.odooSaleOrderId && Number.isFinite(pid) && pid > 0) {
      try { plan = await stoksuzLotlari(it.sale.odooSaleOrderId, pid, getCompanyIdFromBranchCode(kod), kod); }
      catch (e) { atla(e instanceof Error ? e.message : String(e)); continue; }
    }
    const stokYazi = plan.length ? `${kod} eksi stok ${plan.map((p) => `${p.lotAdi} (${p.miktar})`).join(', ')} → +envanter girişiyle 0` : 'eksi stok yok (stoktan teslim edilmiş) — sadece teslim edildi yapılır';
    if (!uygula) { sonuc.push({ ...temel, durum: 'PLAN', mesaj: stokYazi, stok: plan }); continue; }
    try {
      if (plan.length) await eksiyiSifirla(plan, pid, kod);
      await prisma.$transaction([
        prisma.saleItem.update({ where: { id }, data: { status: ItemStatus.DELIVERED, deliveryDate: new Date() } }),
        prisma.auditLog.create({ data: { userId, action: 'LENS_ESKI_KAPAT', entity: 'SaleItem', entityId: id, payload: { satis: it.sale.referansNo, urun: it.odooProductName, stok: plan } as any } }),
      ]);
      sonuc.push({ ...temel, durum: 'TAMAM', mesaj: stokYazi, stok: plan });
    } catch (e) {
      atla(`HATA: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return sonuc;
}

/**
 * Satış tamamlanıp Odoo teslimatı yapıldıktan sonra: kasada "Firmadan sipariş mi?" cevabı verilmiş kalemler.
 * FIRMA → ORDERED ('Kime?' listesinde görünür). MAGAZA → STOKSUZ eksi stok sıfırlanır + DELIVERED.
 * Hata satışı durdurmaz; uyarı metni döner.
 */
export async function stoksuzKaynakUygula(saleId: string, odooSaleOrderId: number, companyId: number, branchCode: string): Promise<string[]> {
  const uyarilar: string[] = [];
  const kalemler = await (prisma.saleItem as any).findMany({
    where: { saleId, status: ItemStatus.PENDING, stoksuzKaynak: { in: ['FIRMA', 'MAGAZA'] } },
    select: { id: true, odooProductId: true, odooProductName: true, stoksuzKaynak: true },
  }) as Array<{ id: string; odooProductId: string | null; odooProductName: string | null; stoksuzKaynak: string }>;
  for (const k of kalemler) {
    try {
      if (k.stoksuzKaynak === 'FIRMA') {
        await prisma.saleItem.update({ where: { id: k.id }, data: { status: ItemStatus.ORDERED } });
        continue;
      }
      const pid = Number(k.odooProductId);
      if (Number.isFinite(pid) && pid > 0) {
        const plan = await stoksuzLotlari(odooSaleOrderId, pid, companyId, branchCode);
        if (plan.length) await eksiyiSifirla(plan, pid, branchCode);
      }
      await prisma.saleItem.update({ where: { id: k.id }, data: { status: ItemStatus.DELIVERED, deliveryDate: new Date() } });
    } catch (e) {
      uyarilar.push(`${k.odooProductName ?? 'kalem'}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return uyarilar;
}
