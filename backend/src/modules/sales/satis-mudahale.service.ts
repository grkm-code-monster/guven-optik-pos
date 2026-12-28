/**
 * 27.11.2026 — Müdahale Paneli Faz 1 (sadece ADMIN): onaylanmış satışta ÖDEME ve TARİH düzeltme.
 *
 * Her işlem iki adımlıdır:
 *   1) plan (önizleme) — hiçbir şey yazmaz; ne değişeceğini, uyarıları ve ENGELLERİ döner.
 *   2) uygula — planı YENİDEN hesaplar, engel varsa durur. Önce Odoo, sonra POS (tek DB işlemi).
 *      Odoo adımlarından biri ya da POS işlemi hata verirse yapılan Odoo adımları geri alınır.
 *
 * Kurallar:
 *   - Ekim ve öncesi (2026-11-01 öncesi) tarihlere dokunulmaz (eski ya da yeni tarih).
 *   - İleri tarih yazılmaz.
 *   - Satışın toplamı DEĞİŞMEZ: bir ödeme, tutarları toplamı aynı olan 1–4 yeni ödemeye çevrilir (bölme).
 *   - Nakit: kasa beklentisi Payment(CASH).createdAt'in düştüğü vardiyadan hesaplanır. Kapanmış vardiyada
 *     OTOMATİK kapatma ise sayım/kapanış tutarı farkla birlikte kaydırılır (fark 0 kalır); elle sayılmış
 *     vardiyada sayım korunur, FARK değişir (uyarı verilir).
 *   - Odoo: eski tahsilat SİLİNMEZ, İPTAL edilir; yenisi faturanın şirketinde açılıp faturaya bağlanır.
 *   - Tarih: e-fatura gönderilmişse Odoo fatura tarihi DEĞİŞMEZ (resmi belge). Yıl değiştirilemez.
 *   - Her uygulama AuditLog'a (entity Sale) eski/yeni hâlleriyle yazılır.
 */
import { CashMovementType, PaymentType, Prisma, ShiftStatus, SaleStatus, type Shift } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { execute, ODOO_ALL_COMPANY_IDS } from '../odoo/odoo.service';
import { faturaAlacakHesabi, faturaSirketi, odooTahsilatOlustur, odooTahsilatiFaturayaBagla, tahsilatYevmiyesi } from '../odoo/odoo-tahsilat';
import { calculateCommission } from '../payments/commission.service';
import { parseGs1DataMatrix, utsKosullari, veyaDomain } from '../odoo/gs1-parser.util';
import { validateSalePickingsFromBranch, zorlaTeslimEt } from '../odoo/odoo-delivery.util';
import { resolvePosLineTax } from '../odoo/odoo-tax.util';
import { calcInclusiveLineAmounts } from './sale-tax.util';

// ───────────────────────── yardımcılar ─────────────────────────

export const KILIT_GUN = '2026-11-01';
const DUZELTILEBILIR: PaymentType[] = [PaymentType.CASH, PaymentType.CARD, PaymentType.TRANSFER, PaymentType.OPEN_ACCOUNT, PaymentType.SGK, PaymentType.VAKIF];
export const TUR_AD: Record<string, string> = {
  CASH: 'Nakit', CARD: 'Kart', TRANSFER: 'Havale', OPEN_ACCOUNT: 'Açık hesap', SGK: 'SGK', VAKIF: 'Vakıf/Kurum', ETICARET: 'E-ticaret', CIRO_DUZELTME: 'Ciro düzeltme',
};
const TUR_RE: Record<string, RegExp> = {
  CASH: /POS (OPEN_ACCOUNT )?CASH\b/i,
  CARD: /POS (OPEN_ACCOUNT )?CARD\b/i,
  TRANSFER: /POS (OPEN_ACCOUNT )?(TRANSFER|HAVALE)\b/i,
  SGK: /POS SGK\b/i,
  VAKIF: /POS VAKIF\b/i,
};
const TUM = { context: { allowed_company_ids: ODOO_ALL_COMPANY_IDS } };
const sirketCtx = (cid: number) => ({ context: { allowed_company_ids: [cid], company_id: cid } });

const gunTR = (d: Date) => new Date(d.getTime() + 3 * 3600e3).toISOString().slice(0, 10);
const saatTR = (d: Date) => new Date(d.getTime() + 3 * 3600e3).toISOString().slice(11, 19);
const trAn = (gun: string, saat: string) => new Date(`${gun}T${saat.length === 5 ? saat + ':00' : saat}+03:00`);
const trYaz = (d: Date) => `${gunTR(d).split('-').reverse().join('.')} ${saatTR(d).slice(0, 5)}`;
const tl = (n: number) => `${n.toLocaleString('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} TL`;
const yuvarla = (n: number) => Math.round(n * 100) / 100;
const bugunTR = () => gunTR(new Date());

export function mudahaleHatasi(message: string) {
  const err = new Error(message) as Error & { code: string };
  err.code = 'MUDAHALE_HATASI';
  return err;
}

/** XML-RPC: Odoo bazı metotlarda None döner → "cannot marshal None" işlem yapıldıktan SONRA gelir. */
async function cagir(model: string, method: string, args: unknown[], kw: Record<string, unknown>) {
  try {
    return await execute(model, method, args as any[], kw);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/marshal None/i.test(m)) return null;
    throw new Error(`Odoo ${model}.${method}: ${m.replace(/^.*fault:\s*/i, '').slice(0, 200)}`);
  }
}

type OdooTahsilat = { id: number; name: string; date: string; amount: number; ref: string; company_id: [number, string]; journal_id: [number, string] | false };
type OdooFatura = { id: number; name: string; state: string; payment_state: string; amount_residual: number; move_type: string; invoice_date: string | false; company_id: [number, string] };

async function odooBilgi(sale: { id: string; odooSaleOrderId: number | null }) {
  if (!sale.odooSaleOrderId) return { so: null, fatura: null as OdooFatura | null, tahsilatlar: [] as OdooTahsilat[] };
  const [so] = (await execute('sale.order', 'read', [[sale.odooSaleOrderId], ['name', 'invoice_ids', 'partner_id', 'date_order', 'company_id']], TUM)) as any[];
  let fatura: OdooFatura | null = null;
  if (so?.invoice_ids?.length) {
    const fl = (await execute('account.move', 'read', [so.invoice_ids, ['name', 'state', 'payment_state', 'amount_residual', 'move_type', 'invoice_date', 'company_id']], TUM)) as OdooFatura[];
    fatura = fl.find((i) => i.move_type === 'out_invoice' && i.state === 'posted') ?? null;
  }
  const tahsilatlar = (await execute('account.payment', 'search_read', [[['ref', 'ilike', sale.id], ['state', '=', 'posted']]], {
    fields: ['id', 'name', 'date', 'amount', 'journal_id', 'ref', 'company_id'],
    ...TUM,
  })) as OdooTahsilat[];
  return { so: so ?? null, fatura, tahsilatlar };
}

/** POS ödemesine karşılık gelen Odoo tahsilatı: tür + tutar eşleşir, tarihi en yakın olan. */
function tahsilatEslestir(list: OdooTahsilat[], tur: string, tutar: number, gun: string, kullanilan: Set<number>) {
  const re = TUR_RE[tur];
  if (!re) return null;
  const aday = list
    .filter((p) => !kullanilan.has(p.id) && re.test(String(p.ref)) && Math.abs(Number(p.amount) - tutar) < 0.005)
    .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(gun)) - Math.abs(Date.parse(b.date) - Date.parse(gun)));
  return aday[0] ?? null;
}

/** Şubede o anı kapsayan (aynı gün açılmış) vardiya; yoksa o gün açılmış ilk vardiya ve saati pencereye çekilmiş an. */
async function vardiyaBul(branchId: string, an: Date): Promise<{ shift: Shift; an: Date } | null> {
  const gun = gunTR(an);
  const bas = trAn(gun, '00:00:00');
  const son = new Date(bas.getTime() + 24 * 3600e3);
  const kapsayan = await prisma.shift.findFirst({
    where: { branchId, openedAt: { gte: bas, lte: an }, OR: [{ closedAt: null }, { closedAt: { gte: an } }] },
    orderBy: { openedAt: 'desc' },
  });
  if (kapsayan) return { shift: kapsayan, an };
  const gunun = await prisma.shift.findFirst({ where: { branchId, openedAt: { gte: bas, lt: son } }, orderBy: { openedAt: 'asc' } });
  if (!gunun) return null;
  let t = an;
  if (t <= gunun.openedAt) t = new Date(gunun.openedAt.getTime() + 60e3);
  if (gunun.closedAt && t >= gunun.closedAt) t = new Date(Math.max(gunun.openedAt.getTime() + 1e3, gunun.closedAt.getTime() - 60e3));
  return { shift: gunun, an: t };
}

const otomatikMi = (s: Shift) => String(s.diffReason ?? '').startsWith('OTOMATİK KAPATMA');

type VardiyaEtki = { shift: Shift; delta: number };

function vardiyaEtkiEkle(m: Map<string, VardiyaEtki>, shift: Shift, delta: number) {
  const e = m.get(shift.id) ?? { shift, delta: 0 };
  e.delta = yuvarla(e.delta + delta);
  m.set(shift.id, e);
}

function vardiyaSatirlari(m: Map<string, VardiyaEtki>, uyarilar: string[]): string[] {
  const out: string[] = [];
  for (const { shift, delta } of m.values()) {
    if (!delta) continue;
    const ad = `${trYaz(shift.openedAt).slice(0, 10)} kasası`;
    if (shift.status !== ShiftStatus.CLOSED) {
      out.push(`${ad} (açık): beklenen nakit ${delta > 0 ? '+' : ''}${tl(delta)}`);
    } else if (otomatikMi(shift)) {
      out.push(`${ad} (otomatik kapanmış): sayım ${tl(Number(shift.physicalCash ?? 0))} → ${tl(yuvarla(Number(shift.physicalCash ?? 0) + delta))}, fark 0 kalır`);
    } else {
      const yeniFark = yuvarla(Number(shift.diff ?? 0) - delta);
      out.push(`${ad} (elle sayılmış): sayım ${tl(Number(shift.physicalCash ?? 0))} aynı kalır, fark ${tl(Number(shift.diff ?? 0))} → ${tl(yeniFark)}`);
      uyarilar.push(`${ad} elle sayılarak kapatılmış: sayım değişmez, kasa farkı ${tl(Number(shift.diff ?? 0))} → ${tl(yeniFark)} olur.`);
    }
  }
  return out;
}

async function vardiyalariUygula(tx: Prisma.TransactionClient, m: Map<string, VardiyaEtki>) {
  for (const { shift, delta } of m.values()) {
    if (!delta || shift.status !== ShiftStatus.CLOSED) continue;
    const g = await tx.shift.findUniqueOrThrow({ where: { id: shift.id } });
    if (otomatikMi(g)) {
      await tx.shift.update({
        where: { id: g.id },
        data: {
          physicalCash: g.physicalCash != null ? new Prisma.Decimal(yuvarla(Number(g.physicalCash) + delta)) : g.physicalCash,
          closeCash: g.closeCash != null ? new Prisma.Decimal(yuvarla(Number(g.closeCash) + delta)) : g.closeCash,
        },
      });
    } else {
      await tx.shift.update({ where: { id: g.id }, data: { diff: new Prisma.Decimal(yuvarla(Number(g.diff ?? 0) - delta)) } });
    }
  }
}

async function satisGetir(saleId: string) {
  const sale = await prisma.sale.findUnique({ where: { id: saleId }, include: { payments: true, customer: true } });
  if (!sale) throw mudahaleHatasi('Satış bulunamadı.');
  return sale;
}

function durumKontrol(status: SaleStatus, engeller: string[]) {
  if (status === SaleStatus.DRAFT) engeller.push('Satış taslak — onaylanmış satış değil (taslak, satış ekranından düzenlenir).');
  if (status === SaleStatus.VOID) engeller.push('Satış iptal edilmiş.');
}

export type PlanSonuc = { satirlar: string[]; uyarilar: string[]; engeller: string[] };

// ───────────────────────── ÖDEME DÜZELT ─────────────────────────

export type YeniOdemeGirdi = {
  tur: PaymentType;
  tutar: number;
  tarih: string; // YYYY-MM-DD
  bankId?: string | null;
  posDeviceId?: string | null;
  taksit?: number | null;
};

type OdemeIc = {
  tur: PaymentType; tutar: number; an: Date; bankId: string | null; bankAd: string | null; posDeviceId: string | null; taksit: number | null;
  komisyonOran: number | null; komisyonTutar: number | null; net: number; shift: Shift | null;
};

async function odemePlanla(saleId: string, paymentId: string, yeniler: YeniOdemeGirdi[]) {
  const satirlar: string[] = [];
  const uyarilar: string[] = [];
  const engeller: string[] = [];
  const sale = await satisGetir(saleId);
  durumKontrol(sale.status, engeller);
  const pay = sale.payments.find((p) => p.id === paymentId);
  if (!pay) throw mudahaleHatasi('Ödeme bu satışta bulunamadı.');
  if (!DUZELTILEBILIR.includes(pay.paymentType)) engeller.push(`${TUR_AD[pay.paymentType] ?? pay.paymentType} ödemesi buradan düzeltilemez.`);
  const eskiTutar = Number(pay.grossAmount);
  const eskiGun = gunTR(pay.createdAt);
  if (eskiGun < KILIT_GUN) engeller.push(`Ödeme ${trYaz(pay.createdAt)} tarihli — Ekim ve öncesine dokunulmaz.`);

  if (!yeniler.length || yeniler.length > 4) engeller.push('1 ile 4 arasında yeni ödeme satırı girin.');
  const toplam = yuvarla(yeniler.reduce((s, y) => s + Number(y.tutar), 0));
  if (Math.abs(toplam - eskiTutar) > 0.005) engeller.push(`Yeni ödemelerin toplamı (${tl(toplam)}) eski ödemeye (${tl(eskiTutar)}) eşit olmalı — satış toplamı değişmez.`);

  if (pay.paymentType === PaymentType.OPEN_ACCOUNT) {
    const sonradan = sale.payments.filter((x) => x.id !== pay.id && x.acikHesapTahsilati); // 26.12.2026 — açık hesap tahsilatı işaretliler (saat sırasına bakılmaz)
    if (sonradan.length) engeller.push(`Bu açık hesaba sonradan ${sonradan.length} tahsilat girilmiş (${sonradan.map((x) => `${TUR_AD[x.paymentType]} ${tl(Number(x.grossAmount))}`).join(', ')}) — çift ödeme olmaması için önce o tahsilatları düzeltin.`);
  }
  const tahsilatSube = pay.tahsilatBranchId ?? sale.branchId;
  const bankalar = await prisma.bank.findMany({ include: { posDevices: true } });
  const ic: OdemeIc[] = [];
  const bugun = bugunTR();
  for (const [i, y] of yeniler.entries()) {
    const no = yeniler.length > 1 ? `${i + 1}. satır: ` : '';
    const tutar = yuvarla(Number(y.tutar));
    if (!(tutar > 0)) { engeller.push(`${no}tutar 0'dan büyük olmalı.`); continue; }
    if (!DUZELTILEBILIR.includes(y.tur)) { engeller.push(`${no}geçersiz ödeme türü.`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(y.tarih)) { engeller.push(`${no}tarih geçersiz.`); continue; }
    if (y.tarih < KILIT_GUN) engeller.push(`${no}Ekim ve öncesine tarih yazılamaz.`);
    if (y.tarih > bugun) engeller.push(`${no}ileri tarih yazılamaz.`);
    let an = trAn(y.tarih, saatTR(pay.createdAt));
    let bankId: string | null = null; let bankAd: string | null = null; let posDeviceId: string | null = null; let taksit: number | null = null;
    let komisyonOran: number | null = null; let komisyonTutar: number | null = null; let net = tutar;
    if (y.tur === PaymentType.CARD || y.tur === PaymentType.TRANSFER) {
      const b = bankalar.find((x) => x.id === y.bankId);
      if (!b) { engeller.push(`${no}banka seçin.`); continue; }
      bankId = b.id; bankAd = b.name;
    }
    if (y.tur === PaymentType.CARD) {
      const b = bankalar.find((x) => x.id === bankId)!;
      const cihaz = b.posDevices.find((d) => d.id === y.posDeviceId);
      if (!cihaz) { engeller.push(`${no}${b.name} için POS cihazı seçin.`); continue; }
      posDeviceId = cihaz.id;
      taksit = Math.max(1, Math.floor(Number(y.taksit ?? 1)));
      try {
        const c = await calculateCommission(b.id, taksit, String(tutar), an);
        komisyonOran = Number(c.commissionRate); komisyonTutar = Number(c.commissionAmount); net = Number(c.netAmount);
      } catch {
        engeller.push(`${no}${b.name} ${taksit} taksit için ${y.tarih} tarihinde geçerli komisyon oranı tanımlı değil.`);
        continue;
      }
    }
    let shift: Shift | null = null;
    if (y.tur === PaymentType.CASH) {
      const v = await vardiyaBul(tahsilatSube, an);
      if (!v) { engeller.push(`${no}${y.tarih.split('-').reverse().join('.')} günü bu şubede kasa (vardiya) açılmamış — nakit yazılamaz.`); continue; }
      shift = v.shift;
      if (v.an.getTime() !== an.getTime()) uyarilar.push(`${no}nakit saati o günün kasa saatlerine çekildi: ${trYaz(v.an)}.`);
      an = v.an;
    }
    ic.push({ tur: y.tur, tutar, an, bankId, bankAd, posDeviceId, taksit, komisyonOran, komisyonTutar, net, shift });
  }

  // Kasa etkisi
  const vardiya = new Map<string, VardiyaEtki>();
  let silinecekHareket: { id: string; description: string } | null = null;
  if (pay.paymentType === PaymentType.CASH) {
    const v = await vardiyaBul(tahsilatSube, pay.createdAt);
    if (v && v.an.getTime() === pay.createdAt.getTime()) vardiyaEtkiEkle(vardiya, v.shift, -eskiTutar);
    else uyarilar.push('Eski nakit ödemenin düştüğü kasa bulunamadı — eski kasa rakamlarına dokunulmayacak.');
    const hareketler = await prisma.cashMovement.findMany({
      where: {
        type: CashMovementType.CASH_IN,
        OR: [
          { description: `SALE_CASH_PAYMENT:${saleId}` },
          { AND: [{ description: { startsWith: 'OPEN_ACCOUNT_PAYMENT:' } }, { description: { contains: `:${saleId}:` } }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    const h = hareketler.find((x) => Math.abs(Number(x.amount) - eskiTutar) < 0.005);
    if (h) silinecekHareket = { id: h.id, description: h.description };
  }
  for (const y of ic) if (y.tur === PaymentType.CASH && y.shift) vardiyaEtkiEkle(vardiya, y.shift, y.tutar);

  // Odoo
  const odoo = await odooBilgi(sale);
  let eskiOdoo: OdooTahsilat | null = null;
  const yeniOdooTutar = yuvarla(ic.filter((y) => y.tur !== PaymentType.OPEN_ACCOUNT).reduce((s, y) => s + y.tutar, 0));
  if (pay.paymentType !== PaymentType.OPEN_ACCOUNT) eskiOdoo = tahsilatEslestir(odoo.tahsilatlar, pay.paymentType, eskiTutar, eskiGun, new Set());

  // ── özet satırları
  satirlar.push(`Satış ${sale.referansNo ?? sale.id} — ${sale.customer.name} — ${trYaz(sale.createdAt)} — toplam ${tl(Number(sale.netTotal))}`);
  satirlar.push(`ESKİ: ${TUR_AD[pay.paymentType]} ${tl(eskiTutar)} — ${trYaz(pay.createdAt)}${pay.installment ? ` — ${pay.installment} taksit` : ''}`);
  for (const y of ic) {
    satirlar.push(`YENİ: ${TUR_AD[y.tur]} ${tl(y.tutar)} — ${trYaz(y.an)}${y.bankAd ? ` — ${y.bankAd}` : ''}${y.taksit ? ` — ${y.taksit} taksit` : ''}${y.komisyonOran != null ? ` — komisyon %${(y.komisyonOran * 100).toFixed(2)} = ${tl(y.komisyonTutar ?? 0)}, net ${tl(y.net)}` : ''}`);
  }
  if (silinecekHareket) satirlar.push(`Kasa hareketi: ${tl(eskiTutar)} nakit girişi silinir.`);
  const yeniNakitSay = ic.filter((y) => y.tur === PaymentType.CASH).length;
  if (yeniNakitSay) satirlar.push(`Kasa hareketi: ${yeniNakitSay} nakit girişi eklenir.`);
  satirlar.push(...vardiyaSatirlari(vardiya, uyarilar));

  if (!odoo.so) {
    uyarilar.push("Satış Odoo'ya gönderilmemiş — sadece POS kaydı düzeltilir.");
  } else if (!odoo.fatura) {
    uyarilar.push("Odoo'da onaylı fatura yok — Odoo tahsilatlarına dokunulmaz, sadece POS kaydı düzeltilir.");
  } else {
    satirlar.push(`Odoo fatura: ${odoo.fatura.name} (${odoo.fatura.payment_state}, kalan ${tl(Number(odoo.fatura.amount_residual))})`);
    if (eskiOdoo) satirlar.push(`Odoo: ${eskiOdoo.name} (${eskiOdoo.date}, ${tl(Number(eskiOdoo.amount))}) İPTAL edilir (silinmez).`);
    else if (pay.paymentType !== PaymentType.OPEN_ACCOUNT) {
      if (Number(odoo.fatura.amount_residual) + 0.005 < yeniOdooTutar) engeller.push(`Odoo'da bu ödemenin tahsilatı bulunamadı ve fatura açık bakiyesi (${tl(Number(odoo.fatura.amount_residual))}) yeni tahsilatlara yetmiyor — çift tahsilat olmasın diye durduruldu.`);
      else uyarilar.push("Odoo'da bu ödemenin tahsilatı bulunamadı — sadece yeni tahsilat açılacak.");
    }
    if (pay.paymentType === PaymentType.OPEN_ACCOUNT && Number(odoo.fatura.amount_residual) + 0.005 < yeniOdooTutar) {
      engeller.push(`Fatura açık bakiyesi (${tl(Number(odoo.fatura.amount_residual))}) yeni tahsilatlara (${tl(yeniOdooTutar)}) yetmiyor.`);
    }
    for (const y of ic) {
      if (y.tur === PaymentType.OPEN_ACCOUNT) satirlar.push(`Odoo: açık hesap ${tl(y.tutar)} faturada açık bakiye olarak kalır.`);
      else satirlar.push(`Odoo: yeni ${TUR_AD[y.tur]} tahsilatı ${tl(y.tutar)} (${gunTR(y.an)}) açılır ve faturaya bağlanır.`);
    }
  }
  if (sale.eFaturaDurum === 'GONDERILDI') uyarilar.push('E-fatura gönderilmiş — ödeme düzeltmesi e-faturayı etkilemez.');

  return { satirlar, uyarilar, engeller, sale, pay, ic, vardiya, silinecekHareket, odoo, eskiOdoo };
}

export async function odemeDuzeltPlan(saleId: string, paymentId: string, yeniler: YeniOdemeGirdi[]): Promise<PlanSonuc> {
  const p = await odemePlanla(saleId, paymentId, yeniler);
  return { satirlar: p.satirlar, uyarilar: p.uyarilar, engeller: p.engeller };
}

async function odooEskiyiGeriAl(eski: OdooTahsilat, faturaId: number | null) {
  const ctx = sirketCtx(eski.company_id[0]);
  await cagir('account.payment', 'action_draft', [[eski.id]], ctx);
  await cagir('account.payment', 'action_post', [[eski.id]], ctx);
  if (faturaId) await odooTahsilatiFaturayaBagla(eski.id, faturaId, eski.company_id[0]);
}

async function odooTahsilatIptal(id: number, cid: number) {
  const ctx = sirketCtx(cid);
  await cagir('account.payment', 'action_draft', [[id]], ctx);
  await cagir('account.payment', 'action_cancel', [[id]], ctx);
}

export async function odemeDuzeltUygula(saleId: string, paymentId: string, yeniler: YeniOdemeGirdi[], sebep: string, userId: string) {
  const p = await odemePlanla(saleId, paymentId, yeniler);
  if (p.engeller.length) throw mudahaleHatasi(`Uygulanamaz: ${p.engeller.join(' | ')}`);
  const { sale, pay, ic, odoo, eskiOdoo } = p;
  const odooYapilan: string[] = [];
  const yeniOdoo: Array<{ id: number; cid: number }> = [];
  let eskiIptal = false;

  const odooGeriAl = async () => {
    const notlar: string[] = [];
    for (const y of yeniOdoo) {
      try { await odooTahsilatIptal(y.id, y.cid); notlar.push(`yeni tahsilat #${y.id} iptal edildi`); }
      catch (e) { notlar.push(`yeni tahsilat #${y.id} İPTAL EDİLEMEDİ: ${(e as Error).message}`); }
    }
    if (eskiIptal && eskiOdoo) {
      try { await odooEskiyiGeriAl(eskiOdoo, odoo.fatura?.id ?? null); notlar.push(`${eskiOdoo.name} geri onaylandı`); }
      catch (e) { notlar.push(`${eskiOdoo.name} GERİ ALINAMADI: ${(e as Error).message}`); }
    }
    return notlar.join('; ');
  };

  // 1) Odoo
  if (odoo.fatura) {
    try {
      if (eskiOdoo) {
        await odooTahsilatIptal(eskiOdoo.id, eskiOdoo.company_id[0]);
        eskiIptal = true;
        odooYapilan.push(`${eskiOdoo.name} iptal edildi`);
      }
      const sirket = await faturaSirketi(odoo.fatura.id);
      const alacak = await faturaAlacakHesabi(odoo.fatura.id);
      for (const y of ic) {
        if (y.tur === PaymentType.OPEN_ACCOUNT) continue;
        const yev = await tahsilatYevmiyesi(sirket, y.tur);
        const refTur = y.tur === PaymentType.TRANSFER ? 'HAVALE' : y.tur;
        const id = await odooTahsilatOlustur({
          companyId: yev.companyId, journalId: yev.journalId, partnerId: odoo.so.partner_id[0], amount: y.tutar, date: gunTR(y.an),
          alacakHesapId: yev.yedek ? null : alacak,
          ref: `POS ${refTur}${y.bankAd ? ' ' + y.bankAd : ''} - ${saleId} (düzeltme ${pay.paymentType}→${y.tur})`,
        });
        yeniOdoo.push({ id, cid: yev.companyId });
        const b = await odooTahsilatiFaturayaBagla(id, odoo.fatura.id, yev.companyId);
        if (!b.ok) throw new Error(`yeni tahsilat #${id} faturaya bağlanamadı: ${b.hata}`);
        odooYapilan.push(`yeni ${TUR_AD[y.tur]} tahsilatı #${id} faturaya bağlandı`);
      }
    } catch (e) {
      const geri = await odooGeriAl();
      throw mudahaleHatasi(`Odoo adımı başarısız, hiçbir şey değiştirilmedi: ${(e as Error).message}${geri ? ` (geri alma: ${geri})` : ''}`);
    }
  }

  // 2) POS — tek işlem
  try {
    await prisma.$transaction(async (tx) => {
      const [ilk, ...diger] = ic;
      const veri = (y: OdemeIc) => ({
        paymentType: y.tur,
        bankId: y.bankId,
        posDeviceId: y.posDeviceId,
        installment: y.taksit,
        grossAmount: new Prisma.Decimal(y.tutar),
        commissionRate: y.komisyonOran != null ? new Prisma.Decimal(y.komisyonOran) : null,
        commissionAmount: y.komisyonTutar != null ? new Prisma.Decimal(y.komisyonTutar) : null,
        netAmount: new Prisma.Decimal(y.net),
        createdAt: y.an,
      });
      const not = `${gunTR(new Date())} düzeltme: ${TUR_AD[pay.paymentType]} ${tl(Number(pay.grossAmount))} ${trYaz(pay.createdAt)} → ${ic.map((y) => `${TUR_AD[y.tur]} ${tl(y.tutar)}`).join(' + ')} (${sebep})`.slice(0, 500);
      await tx.payment.update({ where: { id: pay.id }, data: { ...veri(ilk), aciklama: `${pay.aciklama ? pay.aciklama + ' | ' : ''}${not}`.slice(0, 1000) } });
      const yeniIdler: string[] = [pay.id];
      for (const y of diger) {
        const r = await tx.payment.create({
          data: { saleId, ...veri(y), aciklama: not, createdByUserId: userId, tahsilatBranchId: pay.tahsilatBranchId, acikHesapTahsilati: pay.acikHesapTahsilati && y.tur !== PaymentType.OPEN_ACCOUNT },
        });
        yeniIdler.push(r.id);
      }
      if (p.silinecekHareket) await tx.cashMovement.delete({ where: { id: p.silinecekHareket.id } });
      const onek = p.silinecekHareket?.description.startsWith('OPEN_ACCOUNT_PAYMENT:') ? p.silinecekHareket.description : `SALE_CASH_PAYMENT:${saleId}`;
      for (const y of ic) {
        if (y.tur !== PaymentType.CASH || !y.shift) continue;
        await tx.cashMovement.create({
          data: { branchId: y.shift.branchId, shiftId: y.shift.id, userId: sale.userId, type: CashMovementType.CASH_IN, amount: new Prisma.Decimal(y.tutar), description: onek, createdAt: y.an },
        });
      }
      await vardiyalariUygula(tx, p.vardiya);
      // SGK / Vakıf toplamları satış başlığında da tutuluyor
      const sonOdemeler = await tx.payment.findMany({ where: { saleId } });
      const sgk = yuvarla(sonOdemeler.filter((x) => x.paymentType === PaymentType.SGK).reduce((s, x) => s + Number(x.grossAmount), 0));
      const vakif = yuvarla(sonOdemeler.filter((x) => x.paymentType === PaymentType.VAKIF).reduce((s, x) => s + Number(x.grossAmount), 0));
      await tx.sale.update({
        where: { id: saleId },
        data: { sgkAmount: sgk > 0 ? new Prisma.Decimal(sgk) : null, prescriptionAmount: vakif > 0 ? new Prisma.Decimal(vakif) : null },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'MUDAHALE_ODEME',
          entity: 'Sale',
          entityId: saleId,
          payload: {
            saleId, sebep,
            eski: JSON.parse(JSON.stringify(pay)),
            eskiSatis: { sgkAmount: sale.sgkAmount?.toString() ?? null, prescriptionAmount: sale.prescriptionAmount?.toString() ?? null },
            yeni: ic.map((y, i) => ({ paymentId: yeniIdler[i], tur: y.tur, tutar: y.tutar, tarih: y.an.toISOString(), bankId: y.bankId, posDeviceId: y.posDeviceId, taksit: y.taksit })),
            silinenKasaHareketi: p.silinecekHareket,
            vardiya: [...p.vardiya.values()].map((v) => ({ shiftId: v.shift.id, delta: v.delta, otomatik: otomatikMi(v.shift), eskiSayim: v.shift.physicalCash?.toString() ?? null, eskiFark: v.shift.diff?.toString() ?? null })),
            odoo: { eskiIptal: eskiOdoo?.id ?? null, yeni: yeniOdoo.map((y) => y.id) },
            ozet: p.satirlar,
          },
        },
      });
    });
  } catch (e) {
    const geri = await odooGeriAl();
    throw mudahaleHatasi(`POS kaydı yazılamadı, hiçbir şey değiştirilmedi: ${(e as Error).message}${geri ? ` (Odoo geri alma: ${geri})` : ''}`);
  }
  return { ok: true, satirlar: p.satirlar, uyarilar: p.uyarilar, odoo: odooYapilan };
}

/**
 * 28.12.2026 — Odoo indirimi yüzde olarak 2 hane saklar (%11,11). 700/6300 gibi tam bölünmeyen indirimlerde satır
 * kuruşlarca fazla çıkıyordu (Almina Argun: 5.600 yerine 5.600,08). Yüzde, satırı kuruşu kuruşuna veriyorsa yüzde
 * gönderilir; vermiyorsa satır İNDİRİMSİZ net birim fiyatla yazılır (indirim %0).
 */
export function odooIndirim(priceUnit: number, qty: number, brutPos: number, indirimPos: number): { priceUnit: number; discountPct: number } {
  if (!(indirimPos > 0.004) || !(brutPos > 0)) return { priceUnit, discountPct: 0 };
  const oran = Math.min(1, indirimPos / brutPos);
  const pct = Math.round(oran * 10000) / 100;
  const hedef = yuvarla(priceUnit * qty * (1 - oran));
  if (Math.abs(yuvarla(priceUnit * qty * (1 - pct / 100)) - hedef) < 0.005) return { priceUnit, discountPct: pct };
  return { priceUnit: Math.round(priceUnit * (1 - oran) * 100) / 100, discountPct: 0 };
}

// ───────────────────────── TARİH DÜZELT ─────────────────────────

export type TarihGirdi = { tarih: string; saat?: string | null; odemeIdler: string[] };

async function tarihPlanla(saleId: string, g: TarihGirdi) {
  const satirlar: string[] = [];
  const uyarilar: string[] = [];
  const engeller: string[] = [];
  const sale = await satisGetir(saleId);
  durumKontrol(sale.status, engeller);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(g.tarih)) throw mudahaleHatasi('Tarih geçersiz.');
  if (g.saat && !/^\d{2}:\d{2}$/.test(g.saat)) throw mudahaleHatasi('Saat SS:DD biçiminde olmalı.');
  const eskiGun = gunTR(sale.createdAt);
  if (eskiGun < KILIT_GUN) engeller.push(`Satış ${trYaz(sale.createdAt)} tarihli — Ekim ve öncesine dokunulmaz.`);
  if (g.tarih < KILIT_GUN) engeller.push('Ekim ve öncesine tarih yazılamaz.');
  if (g.tarih > bugunTR()) engeller.push('İleri tarih yazılamaz.');
  if (g.tarih.slice(0, 4) !== eskiGun.slice(0, 4)) engeller.push('Yıl değiştirilemez (Odoo belge numaraları yıllık).');
  const yeniAn = trAn(g.tarih, g.saat ?? saatTR(sale.createdAt));
  if (yeniAn.getTime() === sale.createdAt.getTime()) engeller.push('Yeni tarih/saat eskisiyle aynı.');

  // taşınacak ödemeler
  const secilen = sale.payments.filter((p) => g.odemeIdler.includes(p.id));
  if (secilen.length !== g.odemeIdler.length) throw mudahaleHatasi('Seçilen ödemelerden biri bu satışa ait değil.');
  // 26.12.2026 — satışta (kasada) AYNI ANDA alınan ödemeler (peşinat + açık hesap + SGK…) birlikte taşınır ve
  // aynı saate yazılır. Önceden sadece seçilen taşınıyordu; nakit kasa saatine çekilince açık hesaptan sonraya
  // düşüyor, açık hesap da kasa raporunun dışında kalıyordu (GVNS-20261216-GVN6-00003).
  const secilenAnlar = new Set(secilen.map((p) => p.createdAt.getTime()));
  const tasinan = sale.payments.filter((p) => g.odemeIdler.includes(p.id) || (!p.acikHesapTahsilati && secilenAnlar.has(p.createdAt.getTime())));
  const eklenen = tasinan.filter((p) => !g.odemeIdler.includes(p.id));
  if (eklenen.length) uyarilar.push(`Satışta birlikte alındığı için bunlar da taşınır: ${eklenen.map((p) => `${TUR_AD[p.paymentType]} ${tl(Number(p.grossAmount))}`).join(', ')}`);
  for (const p of tasinan) if (gunTR(p.createdAt) < KILIT_GUN) engeller.push(`${TUR_AD[p.paymentType]} ${tl(Number(p.grossAmount))} ödemesi Ekim ve öncesinde — taşınamaz.`);

  // vardiya: satışın yeni gününde şubede açılmış kasa
  const v = await vardiyaBul(sale.branchId, yeniAn);
  const nakitVar = tasinan.some((p) => p.paymentType === PaymentType.CASH);
  if (!v && nakitVar) engeller.push(`${g.tarih.split('-').reverse().join('.')} günü bu şubede kasa açılmamış — nakit ödeme o güne taşınamaz.`);
  if (!v && !nakitVar) uyarilar.push('Yeni günde bu şubede kasa açılmamış — satış eski kasada (vardiyada) kalır, sadece tarih değişir.');

  const vardiya = new Map<string, VardiyaEtki>();
  const odemeler: Array<{ pay: (typeof tasinan)[number]; an: Date; shift: Shift | null; eskiShift: Shift | null }> = [];
  for (const p of tasinan) {
    let an = trAn(g.tarih, saatTR(p.createdAt));
    let shift: Shift | null = null; let eskiShift: Shift | null = null;
    if (p.paymentType === PaymentType.CASH) {
      const sube = p.tahsilatBranchId ?? sale.branchId;
      const ev = await vardiyaBul(sube, p.createdAt);
      if (ev && ev.an.getTime() === p.createdAt.getTime()) { eskiShift = ev.shift; vardiyaEtkiEkle(vardiya, ev.shift, -Number(p.grossAmount)); }
      const yv = await vardiyaBul(sube, an);
      if (yv) { shift = yv.shift; an = yv.an; vardiyaEtkiEkle(vardiya, yv.shift, Number(p.grossAmount)); }
      else engeller.push(`Nakit ${tl(Number(p.grossAmount))} ödemesinin şubesinde ${g.tarih.split('-').reverse().join('.')} günü kasa açılmamış — taşınamaz.`);
    }
    odemeler.push({ pay: p, an, shift, eskiShift });
  }
  // 26.12.2026 — aynı anda alınmış ödemeler yeni yerinde de aynı anda olsun: nakdin kasa saatine çekilmiş anı esas alınır
  for (const o of odemeler) {
    const nakit = odemeler.find((x) => x.pay.paymentType === PaymentType.CASH && x.pay.createdAt.getTime() === o.pay.createdAt.getTime());
    if (nakit && o !== nakit) o.an = nakit.an;
  }
  const hareketler = nakitVar
    ? await prisma.cashMovement.findMany({ where: { description: `SALE_CASH_PAYMENT:${saleId}`, type: CashMovementType.CASH_IN } })
    : [];

  // Odoo
  const odoo = await odooBilgi(sale);
  const kullanilan = new Set<number>();
  const odooTasinan: Array<{ t: OdooTahsilat; yeniGun: string }> = [];
  for (const o of odemeler) {
    if (o.pay.paymentType === PaymentType.OPEN_ACCOUNT) continue;
    const t = tahsilatEslestir(odoo.tahsilatlar, o.pay.paymentType, Number(o.pay.grossAmount), gunTR(o.pay.createdAt), kullanilan);
    if (!t) { if (odoo.fatura) uyarilar.push(`${TUR_AD[o.pay.paymentType]} ${tl(Number(o.pay.grossAmount))} için Odoo tahsilatı bulunamadı — Odoo'da tarihi değişmez.`); continue; }
    kullanilan.add(t.id);
    if (t.date !== gunTR(o.an)) odooTasinan.push({ t, yeniGun: gunTR(o.an) });
  }
  const efaturaGitti = sale.eFaturaDurum === 'GONDERILDI';
  const faturaDegisir = !!odoo.fatura && !efaturaGitti && odoo.fatura.invoice_date !== g.tarih;

  satirlar.push(`Satış ${sale.referansNo ?? sale.id} — ${sale.customer.name}`);
  satirlar.push(`Satış tarihi: ${trYaz(sale.createdAt)} → ${trYaz(yeniAn)}`);
  if (v && v.shift.id !== sale.shiftId) satirlar.push(`Satış ${trYaz(v.shift.openedAt).slice(0, 10)} kasasına (vardiyasına) taşınır.`);
  for (const o of odemeler) satirlar.push(`Ödeme: ${TUR_AD[o.pay.paymentType]} ${tl(Number(o.pay.grossAmount))} ${trYaz(o.pay.createdAt)} → ${trYaz(o.an)}`);
  const kalan = sale.payments.filter((p) => !tasinan.includes(p));
  for (const p of kalan) satirlar.push(`Değişmez: ${TUR_AD[p.paymentType]} ${tl(Number(p.grossAmount))} ${trYaz(p.createdAt)}`);
  satirlar.push(...vardiyaSatirlari(vardiya, uyarilar));
  if (odoo.so) satirlar.push(`Odoo sipariş ${odoo.so.name}: tarih ${String(odoo.so.date_order).slice(0, 10)} → ${g.tarih}`);
  if (odoo.fatura) {
    if (efaturaGitti) uyarilar.push(`E-fatura gönderilmiş — Odoo fatura tarihi (${odoo.fatura.invoice_date || '-'}) resmi belge olduğu için DEĞİŞMEZ.`);
    else if (faturaDegisir) satirlar.push(`Odoo fatura ${odoo.fatura.name}: tarih ${odoo.fatura.invoice_date || '-'} → ${g.tarih} (taslağa alınıp yeniden onaylanır, tahsilatlar yeniden bağlanır)`);
  }
  for (const o of odooTasinan) satirlar.push(`Odoo tahsilat ${o.t.name}: tarih ${o.t.date} → ${o.yeniGun}`);
  if (!odoo.so) uyarilar.push("Satış Odoo'ya gönderilmemiş — sadece POS kaydı değişir.");
  uyarilar.push('Satışın referans numarası (GVNS-…) ve stok çıkış tarihi değişmez.');

  return { satirlar, uyarilar, engeller, sale, yeniAn, v, odemeler, hareketler, vardiya, odoo, odooTasinan, faturaDegisir };
}

export async function tarihDuzeltPlan(saleId: string, g: TarihGirdi): Promise<PlanSonuc> {
  const p = await tarihPlanla(saleId, g);
  return { satirlar: p.satirlar, uyarilar: p.uyarilar, engeller: p.engeller };
}

async function odooTahsilatTarihi(t: OdooTahsilat, gun: string) {
  const ctx = sirketCtx(t.company_id[0]);
  await cagir('account.payment', 'action_draft', [[t.id]], ctx);
  await cagir('account.payment', 'write', [[t.id], { date: gun }], ctx);
  await cagir('account.payment', 'action_post', [[t.id]], ctx);
}

async function odooFaturaTarihi(f: OdooFatura, gun: string) {
  const ctx = sirketCtx(f.company_id[0]);
  await cagir('account.move', 'button_draft', [[f.id]], ctx);
  await cagir('account.move', 'write', [[f.id], { invoice_date: gun, date: gun }], ctx);
  await cagir('account.move', 'action_post', [[f.id]], ctx);
}

async function tumTahsilatlariBagla(saleId: string, f: OdooFatura) {
  const list = (await execute('account.payment', 'search_read', [[['ref', 'ilike', saleId], ['state', '=', 'posted']]], { fields: ['id', 'company_id'], ...TUM })) as Array<{ id: number; company_id: [number, string] }>;
  const hatalar: string[] = [];
  for (const t of list) {
    const b = await odooTahsilatiFaturayaBagla(t.id, f.id, t.company_id[0]);
    if (!b.ok && !/zaten ödenmiş|alacak satırı yok/i.test(String(b.hata))) hatalar.push(`#${t.id}: ${b.hata}`);
  }
  return hatalar;
}

export async function tarihDuzeltUygula(saleId: string, g: TarihGirdi, sebep: string, userId: string) {
  const p = await tarihPlanla(saleId, g);
  if (p.engeller.length) throw mudahaleHatasi(`Uygulanamaz: ${p.engeller.join(' | ')}`);
  const { sale, odoo } = p;
  const yapilan: string[] = [];
  const geriAdim: Array<() => Promise<void>> = [];
  const odooGeriAl = async () => {
    const notlar: string[] = [];
    for (const f of geriAdim.reverse()) {
      try { await f(); } catch (e) { notlar.push((e as Error).message); }
    }
    if (odoo.fatura && (p.faturaDegisir || p.odooTasinan.length)) {
      try { const h = await tumTahsilatlariBagla(saleId, odoo.fatura); notlar.push(...h); } catch (e) { notlar.push((e as Error).message); }
    }
    return notlar.length ? `geri alma notları: ${notlar.join('; ')}` : 'Odoo eski hâline döndürüldü';
  };

  // 1) Odoo
  if (odoo.so) {
    try {
      const soCid = odoo.so.company_id?.[0] ?? 1;
      const eskiDate = String(odoo.so.date_order);
      const yeniDate = p.yeniAn.toISOString().slice(0, 19).replace('T', ' ');
      await cagir('sale.order', 'write', [[odoo.so.id], { date_order: yeniDate }], sirketCtx(soCid));
      geriAdim.push(async () => { await cagir('sale.order', 'write', [[odoo.so.id], { date_order: eskiDate }], sirketCtx(soCid)); });
      yapilan.push(`sipariş ${odoo.so.name} tarihi güncellendi`);
      for (const o of p.odooTasinan) {
        await odooTahsilatTarihi(o.t, o.yeniGun);
        geriAdim.push(async () => { await odooTahsilatTarihi(o.t, o.t.date); });
        yapilan.push(`tahsilat ${o.t.name} tarihi ${o.yeniGun}`);
      }
      if (p.faturaDegisir && odoo.fatura) {
        const eskiF = odoo.fatura.invoice_date || gunTR(sale.createdAt);
        await odooFaturaTarihi(odoo.fatura, g.tarih);
        geriAdim.push(async () => { await odooFaturaTarihi(odoo.fatura!, eskiF); });
        yapilan.push(`fatura ${odoo.fatura.name} tarihi ${g.tarih}`);
      }
      if (odoo.fatura && (p.faturaDegisir || p.odooTasinan.length)) {
        const h = await tumTahsilatlariBagla(saleId, odoo.fatura);
        if (h.length) throw new Error(`tahsilatlar faturaya yeniden bağlanamadı: ${h.join('; ')}`);
        yapilan.push('tahsilatlar faturaya yeniden bağlandı');
      }
    } catch (e) {
      const geri = await odooGeriAl();
      throw mudahaleHatasi(`Odoo adımı başarısız, POS'a dokunulmadı: ${(e as Error).message} (${geri})`);
    }
  }

  // 2) POS
  try {
    await prisma.$transaction(async (tx) => {
      await tx.sale.update({ where: { id: saleId }, data: { createdAt: p.yeniAn, ...(p.v ? { shiftId: p.v.shift.id } : {}) } });
      const kullanilanHareket = new Set<string>();
      for (const o of p.odemeler) {
        await tx.payment.update({ where: { id: o.pay.id }, data: { createdAt: o.an } });
        if (o.pay.paymentType === PaymentType.CASH && o.shift) {
          const h = p.hareketler.find((x) => !kullanilanHareket.has(x.id) && Math.abs(Number(x.amount) - Number(o.pay.grossAmount)) < 0.005);
          if (h) {
            kullanilanHareket.add(h.id);
            await tx.cashMovement.update({ where: { id: h.id }, data: { shiftId: o.shift.id, branchId: o.shift.branchId, createdAt: o.an } });
          }
        }
      }
      await vardiyalariUygula(tx, p.vardiya);
      await tx.auditLog.create({
        data: {
          userId,
          action: 'MUDAHALE_TARIH',
          entity: 'Sale',
          entityId: saleId,
          payload: {
            saleId, sebep,
            eski: { createdAt: sale.createdAt.toISOString(), shiftId: sale.shiftId, odemeler: p.odemeler.map((o) => ({ id: o.pay.id, createdAt: o.pay.createdAt.toISOString() })) },
            yeni: { createdAt: p.yeniAn.toISOString(), shiftId: p.v?.shift.id ?? sale.shiftId, odemeler: p.odemeler.map((o) => ({ id: o.pay.id, createdAt: o.an.toISOString() })) },
            vardiya: [...p.vardiya.values()].map((v) => ({ shiftId: v.shift.id, delta: v.delta, otomatik: otomatikMi(v.shift), eskiSayim: v.shift.physicalCash?.toString() ?? null, eskiFark: v.shift.diff?.toString() ?? null })),
            odoo: { so: odoo.so?.id ?? null, eskiSoTarih: odoo.so?.date_order ?? null, fatura: p.faturaDegisir ? { id: odoo.fatura?.id, eski: odoo.fatura?.invoice_date } : null, tahsilatlar: p.odooTasinan.map((o) => ({ id: o.t.id, eski: o.t.date, yeni: o.yeniGun })) },
            ozet: p.satirlar,
          },
        },
      });
    });
  } catch (e) {
    const geri = odoo.so ? await odooGeriAl() : '';
    throw mudahaleHatasi(`POS kaydı yazılamadı, hiçbir şey değiştirilmedi: ${(e as Error).message}${geri ? ` (${geri})` : ''}`);
  }
  return { ok: true, satirlar: p.satirlar, uyarilar: p.uyarilar, odoo: yapilan };
}

// ───────────────────────── DÜZELTME GEÇMİŞİ ─────────────────────────

const GECMIS_AD: Record<string, string> = {
  MUDAHALE_ODEME: 'Ödeme düzeltme',
  MUDAHALE_TARIH: 'Tarih düzeltme',
  ODEME_DUZELT: 'Ödeme düzeltme (script)',
  SALE_REASSIGN_USER: 'Temsilci değişikliği',
  SALE_ITEM_KDV_DUZELT: 'KDV düzeltme',
  SALE_ITEM_FIYAT_DUZELT: 'Brüt tutar düzeltme',
  SALE_ITEM_RECETE_DUZELT: 'Reçete düzeltme',
  ODOO_TAHSILAT_BAGLANAMADI: 'Odoo tahsilatı faturaya bağlanamadı',
  MUDAHALE_LOT: 'Lot / UTS düzeltme',
  MUDAHALE_FIYAT: 'Fiyat / indirim / KDV düzeltme',
  MUDAHALE_KALEM: 'Kalem ekle / çıkar / değiştir',
  MUDAHALE_KALEM_YARIM: 'Kalem düzeltme YARIM KALDI',
  MUDAHALE_DEGISIM: 'Çerçeve değişimi (script)',
};

export async function duzeltmeGecmisi(saleId: string) {
  const loglar = await prisma.auditLog.findMany({
    where: { OR: [{ entityId: saleId }, { payload: { path: ['saleId'], equals: saleId } }] },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const userIds = [...new Set(loglar.map((l) => l.userId))];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
  return loglar.map((l) => {
    const pl = (l.payload ?? {}) as Record<string, any>;
    return {
      id: l.id,
      tarih: l.createdAt,
      islem: GECMIS_AD[l.action] ?? l.action,
      kullanici: users.find((u) => u.id === l.userId)?.name ?? (l.userId === 'SISTEM' ? 'Sistem' : l.userId),
      sebep: pl.sebep ?? pl.not ?? null,
      ozet: Array.isArray(pl.ozet) ? (pl.ozet as string[]) : null,
    };
  });
}

// ───────────────────────── LOT / UTS DÜZELT (Faz 2a) ─────────────────────────
//
// Satışta yanlış lot okutulmuş / Odoo serbest bir lot ya da "STOKSUZ-…" yer tutucu seçmişse: teslimatın
// (done) hareket satırındaki lot doğru lotla değiştirilir. Odoo 17 bitmiş satırda lot değişince stoğu
// kendisi düzeltir (eski lot şubeye +, yeni lot şubeden −); uygulamada bu ayrıca ölçülüp doğrulanır,
// stok kıpırdamadıysa lot eski hâline döndürülür ve iş durdurulur.
// NOT: POS satışında UTS "tüketiciye verme" bildirimi otomatik gönderilmiyor (sadece özel sipariş
// tesliminde) — bu yüzden lot düzeltmesi UTS'ye bir şey göndermez; elle yapılmış bildirim varsa uyarır.

type SatisMl = {
  id: number; lotId: number | null; lotAdi: string; utsKodu: string | null; qty: number; productId: number; productAdi: string;
  pickingId: number; pickingAdi: string; locationId: number; locationAdi: string; companyId: number;
};

async function satisHareketSatirlari(odooSaleOrderId: number | null): Promise<SatisMl[]> {
  if (!odooSaleOrderId) return [];
  const [so] = (await execute('sale.order', 'read', [[odooSaleOrderId], ['picking_ids']], TUM)) as any[];
  if (!so?.picking_ids?.length) return [];
  const pks = ((await execute('stock.picking', 'read', [so.picking_ids, ['name', 'state', 'picking_type_code', 'location_id', 'company_id', 'move_line_ids']], TUM)) as any[])
    .filter((p) => p.state === 'done' && p.picking_type_code === 'outgoing');
  const mlIds = pks.flatMap((p) => p.move_line_ids);
  if (!mlIds.length) return [];
  const mls = (await execute('stock.move.line', 'read', [mlIds, ['lot_id', 'quantity', 'product_id', 'location_id', 'picking_id']], TUM)) as any[];
  const lotIds = [...new Set(mls.filter((m) => m.lot_id).map((m) => m.lot_id[0]))];
  const lotlar = lotIds.length ? ((await execute('stock.lot', 'read', [lotIds, ['x_uts_kodu']], TUM)) as any[]) : [];
  return mls.map((m) => {
    const pk = pks.find((p) => p.id === m.picking_id[0]);
    const lt = m.lot_id ? lotlar.find((l) => l.id === m.lot_id[0]) : null;
    return {
      id: m.id, lotId: m.lot_id ? m.lot_id[0] : null, lotAdi: m.lot_id ? m.lot_id[1] : '-', utsKodu: lt?.x_uts_kodu || null,
      qty: Number(m.quantity), productId: m.product_id[0], productAdi: m.product_id[1],
      pickingId: pk?.id, pickingAdi: pk?.name, locationId: m.location_id[0], locationAdi: m.location_id[1], companyId: pk?.company_id?.[0] ?? 1,
    };
  });
}

async function lotStoklari(lotIds: number[]) {
  if (!lotIds.length) return [] as Array<{ lotId: number; locationId: number; locationAdi: string; qty: number }>;
  const qs = (await execute('stock.quant', 'search_read', [[['lot_id', 'in', lotIds], ['location_id.usage', '=', 'internal']]], { fields: ['lot_id', 'location_id', 'quantity'], ...TUM })) as any[];
  return qs.filter((q) => Math.abs(Number(q.quantity)) > 0.0001).map((q) => ({ lotId: q.lot_id[0], locationId: q.location_id[0], locationAdi: q.location_id[1], qty: Number(q.quantity) }));
}

async function lotKonumStok(lotId: number, locationId: number) {
  const qs = (await execute('stock.quant', 'search_read', [[['lot_id', '=', lotId], ['location_id', '=', locationId]]], { fields: ['quantity'], ...TUM })) as any[];
  return yuvarla(qs.reduce((s, q) => s + Number(q.quantity), 0));
}

async function kalemGetir(saleId: string, itemId: string) {
  const item = await prisma.saleItem.findUnique({ where: { id: itemId } });
  if (!item || item.saleId !== saleId) throw mudahaleHatasi('Kalem bu satışta bulunamadı.');
  if (!item.odooProductId) throw mudahaleHatasi("Bu kalemin Odoo ürünü yok (hizmet/özel kalem) — lotu olmaz.");
  return { item, productId: parseInt(item.odooProductId, 10) };
}

/** Kalemin satıldığı hareket satırları + aranan koda uyan, AYNI ürüne ait lot adayları (stoklarıyla). */
export async function lotAra(saleId: string, itemId: string, q: string) {
  const sale = await satisGetir(saleId);
  const { productId } = await kalemGetir(saleId, itemId);
  const tumMl = await satisHareketSatirlari(sale.odooSaleOrderId);
  const satirlar = tumMl.filter((m) => m.productId === productId);
  const kod = q.trim();
  let adaylar: Array<{ id: number; name: string; utsKodu: string | null; companyId: number | null; stoklar: Array<{ locationAdi: string; qty: number }> }> = [];
  if (kod.length >= 2) {
    const terimler = new Set<string>([kod]);
    const gs1 = parseGs1DataMatrix(kod);
    if (gs1?.lot) terimler.add(gs1.lot);
    if (gs1?.serial) terimler.add(gs1.serial);
    const or: unknown[] = [];
    for (const t of terimler) or.push(['name', 'ilike', t], ...utsKosullari(t));
    const dom = [['product_id', '=', productId], ...Array(or.length - 1).fill('|'), ...or];
    const lotlar = (await execute('stock.lot', 'search_read', [dom], { fields: ['id', 'name', 'x_uts_kodu', 'company_id'], limit: 20, ...TUM })) as any[];
    const st = await lotStoklari(lotlar.map((l) => l.id));
    adaylar = lotlar.map((l) => ({
      id: l.id, name: l.name, utsKodu: l.x_uts_kodu || null, companyId: l.company_id ? l.company_id[0] : null,
      stoklar: st.filter((s) => s.lotId === l.id).map((s) => ({ locationAdi: s.locationAdi, qty: s.qty })),
    }));
  }
  return {
    satirlar: satirlar.map((m) => ({ mlId: m.id, lotAdi: m.lotAdi, utsKodu: m.utsKodu, qty: m.qty, pickingAdi: m.pickingAdi, locationAdi: m.locationAdi })),
    adaylar,
    not: !satirlar.length ? "Bu kalemin Odoo'da tamamlanmış teslimat satırı yok — lot düzeltilemez." : (kod.length >= 2 && !adaylar.length ? 'Bu ürüne ait böyle bir lot/UTS bulunamadı. Okutulan ürün başka model/renk/ölçü ise bu "kalem değiştirme"dir (Faz 2b).' : null),
  };
}

export type LotGirdi = { itemId: string; mlId: number; lotId: number };

async function lotPlanla(saleId: string, g: LotGirdi) {
  const satirlar: string[] = [];
  const uyarilar: string[] = [];
  const engeller: string[] = [];
  const sale = await satisGetir(saleId);
  durumKontrol(sale.status, engeller);
  if (gunTR(sale.createdAt) < KILIT_GUN) engeller.push(`Satış ${trYaz(sale.createdAt)} tarihli — Ekim ve öncesine dokunulmaz.`);
  const { item, productId } = await kalemGetir(saleId, g.itemId);
  const ml = (await satisHareketSatirlari(sale.odooSaleOrderId)).find((m) => m.id === g.mlId);
  if (!ml || ml.productId !== productId) throw mudahaleHatasi('Seçilen teslimat satırı bu kaleme ait değil.');
  const [lot] = (await execute('stock.lot', 'read', [[g.lotId], ['name', 'product_id', 'company_id', 'x_uts_kodu']], TUM)) as any[];
  if (!lot) throw mudahaleHatasi('Lot bulunamadı.');
  if (lot.product_id?.[0] !== productId) engeller.push('Seçilen lot başka bir ürüne ait.');
  if (lot.company_id && lot.company_id[0] !== ml.companyId) engeller.push(`Seçilen lot başka şirkette (${lot.company_id[1]}) — bu teslimatın şirketinde değil.`);
  if (ml.lotId === lot.id) engeller.push('Satırda zaten bu lot var.');

  const yeniStok = await lotKonumStok(lot.id, ml.locationId);
  const tum = await lotStoklari([lot.id]);
  satirlar.push(`Satış ${sale.referansNo ?? sale.id} — ${sale.customer.name}`);
  satirlar.push(`Kalem: ${ml.productAdi} (${ml.qty} adet) — teslimat ${ml.pickingAdi}, ${ml.locationAdi}`);
  satirlar.push(`ESKİ lot: ${ml.lotAdi}${ml.utsKodu ? ` (UTS ${ml.utsKodu})` : ''} → şube stoğuna +${ml.qty} geri döner`);
  satirlar.push(`YENİ lot: ${lot.name}${lot.x_uts_kodu ? ` (UTS ${lot.x_uts_kodu})` : ''} → şube stoğundan −${ml.qty} (şimdi ${yeniStok}, sonra ${yuvarla(yeniStok - ml.qty)})`);
  if (ml.lotAdi.startsWith('STOKSUZ-')) satirlar.push('Eski lot satış anında açılmış yer tutucu (STOKSUZ) — eksi stoğu sıfırlanır.');
  if (yeniStok < ml.qty) {
    const baska = tum.filter((s) => s.locationId !== ml.locationId && s.qty > 0);
    uyarilar.push(`Yeni lot bu şubede stokta görünmüyor (${yeniStok}) — eksiye düşer.${baska.length ? ` Stokta olduğu yer: ${baska.map((s) => `${s.locationAdi} ${s.qty}`).join(', ')} (önce transfer gerekebilir).` : ''}`);
  }
  if (item.lotNo && item.lotNo !== ml.lotAdi && item.lotNo !== ml.utsKodu) uyarilar.push(`POS kalemindeki lot (${item.lotNo}) Odoo satırındakiyle (${ml.lotAdi}) zaten farklıydı.`);
  satirlar.push(`POS kalemindeki lot: ${item.lotNo ?? '-'} → ${lot.name}`);
  const uts = sale.referansNo ? await prisma.utsBildirim.findFirst({ where: { tip: 'TUKETICIYE_VERME', belgeNo: sale.referansNo, durum: 'GONDERILDI' } }) : null;
  if (uts) uyarilar.push(`Bu satış için UTS'ye elle "tüketiciye verme" bildirimi gönderilmiş (${uts.utsBildirimId ?? uts.id}) — UTS Yönetimi'nden eski bildirimi iptal edip doğru lotla yeniden bildirin.`);
  return { satirlar, uyarilar, engeller, sale, item, ml, lot, yeniStok };
}

export async function lotDuzeltPlan(saleId: string, g: LotGirdi): Promise<PlanSonuc> {
  const p = await lotPlanla(saleId, g);
  return { satirlar: p.satirlar, uyarilar: p.uyarilar, engeller: p.engeller };
}

export async function lotDuzeltUygula(saleId: string, g: LotGirdi, sebep: string, userId: string) {
  const p = await lotPlanla(saleId, g);
  if (p.engeller.length) throw mudahaleHatasi(`Uygulanamaz: ${p.engeller.join(' | ')}`);
  const { ml, lot, item } = p;
  const kw = { context: { allowed_company_ids: [ml.companyId, ...ODOO_ALL_COMPANY_IDS.filter((c) => c !== ml.companyId)], company_id: ml.companyId } };
  const eskiStokOnce = ml.lotId ? await lotKonumStok(ml.lotId, ml.locationId) : null;
  const yeniStokOnce = await lotKonumStok(lot.id, ml.locationId);
  const geriYaz = async () => { await cagir('stock.move.line', 'write', [[ml.id], { lot_id: ml.lotId }], kw); };

  try {
    await cagir('stock.move.line', 'write', [[ml.id], { lot_id: lot.id }], kw);
  } catch (e) {
    throw mudahaleHatasi(`Odoo lotu değiştirmedi, hiçbir şey yazılmadı: ${(e as Error).message}`);
  }
  // doğrulama: satır yeni lotta mı, stok gerçekten kaydı mı?
  const [son] = (await execute('stock.move.line', 'read', [[ml.id], ['lot_id']], TUM)) as any[];
  const yeniStokSonra = await lotKonumStok(lot.id, ml.locationId);
  const eskiStokSonra = ml.lotId ? await lotKonumStok(ml.lotId, ml.locationId) : null;
  const satirTamam = son?.lot_id?.[0] === lot.id;
  const stokTamam = Math.abs(yeniStokSonra - (yeniStokOnce - ml.qty)) < 0.001 && (eskiStokOnce == null || Math.abs((eskiStokSonra ?? 0) - (eskiStokOnce + ml.qty)) < 0.001);
  if (!satirTamam || !stokTamam) {
    let geri = '';
    try { await geriYaz(); geri = 'lot eski hâline döndürüldü'; } catch (e) { geri = `ESKİ HÂLİNE DÖNDÜRÜLEMEDİ: ${(e as Error).message}`; }
    throw mudahaleHatasi(`Odoo stoğu beklendiği gibi güncellemedi (yeni lot ${yeniStokOnce}→${yeniStokSonra}, eski lot ${eskiStokOnce ?? '-'}→${eskiStokSonra ?? '-'}) — ${geri}. Bana bildirin.`);
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.saleItem.update({ where: { id: item.id }, data: { lotNo: lot.name } });
      await tx.auditLog.create({
        data: {
          userId, action: 'MUDAHALE_LOT', entity: 'Sale', entityId: saleId,
          payload: {
            saleId, sebep, itemId: item.id, eskiPosLot: item.lotNo,
            odoo: { mlId: ml.id, eskiLotId: ml.lotId, eskiLot: ml.lotAdi, yeniLotId: lot.id, yeniLot: lot.name, lokasyon: ml.locationAdi, adet: ml.qty, stok: { eskiOnce: eskiStokOnce, eskiSonra: eskiStokSonra, yeniOnce: yeniStokOnce, yeniSonra: yeniStokSonra } },
            ozet: p.satirlar,
          },
        },
      });
    });
  } catch (e) {
    let geri = '';
    try { await geriYaz(); geri = "Odoo'da lot eski hâline döndürüldü"; } catch (e2) { geri = `Odoo GERİ ALINAMADI: ${(e2 as Error).message}`; }
    throw mudahaleHatasi(`POS kaydı yazılamadı: ${(e as Error).message} (${geri})`);
  }
  return { ok: true, satirlar: p.satirlar, uyarilar: p.uyarilar, odoo: [`teslimat satırı ${lot.name} lotuna çevrildi, stok doğrulandı`] };
}

// ───────────────────────── FİYAT / İNDİRİM / KDV DÜZELT (Faz 2b-1) ─────────────────────────
//
// E-fatura GÖNDERİLMEMİŞ satışta kalemlerin birim fiyatı, indirimi ve KDV oranı düzeltilir:
//   POS kalemleri + satış toplamı, Odoo sipariş satırı ve fatura (taslağa → satır → yeniden onay).
// Toplam değişirse fark AYNI işlemde kapatılır: artışta yeni ödeme satırı (ya da açık hesap),
// azalışta seçilen ödeme o kadar düşürülür. Ödeme toplamı = satış toplamı her zaman korunur.
// E-fatura gönderilmişse resmi belge değişmez → engel (Faz 3: iptal + yeniden giriş).

export type FiyatKalemGirdi = { itemId: string; unitPrice: number; discount: number; taxRate: number };
export type FiyatGirdi = {
  kalemler: FiyatKalemGirdi[];
  farkEkle?: YeniOdemeGirdi | null;
  farkAzaltPaymentId?: string | null;
  /** 26.12.2026 — satış toplamı düşerken: fark zaten hiç alınmamıştı (satışta ödemeler satış tutarından eksik girilmiş,
   *  indirim kayda geçmemiş). Ödemelere dokunulmaz; sadece ödemeler o kadar eksikse kabul edilir. */
  farkAlinmadi?: boolean;
  /** 28.12.2026 — POS'ta değişiklik yok; sadece Odoo sipariş/fatura satırlarını POS tutarlarına eşitle (kuruş farkı onarımı) */
  odooEsitle?: boolean;
};

type OdooSoSatir = { id: number; product_id: [number, string]; price_unit: number; discount: number; tax_id: number[]; product_uom_qty: number; price_total: number; invoice_lines: number[] };
type OdooFaturaSatir = { id: number; sale_line_ids: number[]; price_unit: number; discount: number; tax_ids: number[]; quantity: number };

/** Tek yeni ödeme satırını doğrular / hazırlar (Faz 1'deki kurallarla aynı). */
async function yeniOdemeHazirla(sale: { branchId: string }, y: YeniOdemeGirdi, saat: string, engeller: string[], uyarilar: string[]): Promise<OdemeIc | null> {
  const tutar = yuvarla(Number(y.tutar));
  if (!(tutar > 0)) { engeller.push('Fark ödemesi tutarı 0 olamaz.'); return null; }
  if (!DUZELTILEBILIR.includes(y.tur)) { engeller.push('Fark ödemesi türü geçersiz.'); return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(y.tarih)) { engeller.push('Fark ödemesi tarihi geçersiz.'); return null; }
  if (y.tarih < KILIT_GUN) engeller.push('Ekim ve öncesine tarih yazılamaz.');
  if (y.tarih > bugunTR()) engeller.push('İleri tarih yazılamaz.');
  let an = trAn(y.tarih, saat);
  let bankId: string | null = null; let bankAd: string | null = null; let posDeviceId: string | null = null; let taksit: number | null = null;
  let komisyonOran: number | null = null; let komisyonTutar: number | null = null; let net = tutar;
  if (y.tur === PaymentType.CARD || y.tur === PaymentType.TRANSFER) {
    const b = await prisma.bank.findUnique({ where: { id: String(y.bankId ?? '') }, include: { posDevices: true } });
    if (!b) { engeller.push('Fark ödemesi için banka seçin.'); return null; }
    bankId = b.id; bankAd = b.name;
    if (y.tur === PaymentType.CARD) {
      const cihaz = b.posDevices.find((d) => d.id === y.posDeviceId);
      if (!cihaz) { engeller.push(`${b.name} için POS cihazı seçin.`); return null; }
      posDeviceId = cihaz.id;
      taksit = Math.max(1, Math.floor(Number(y.taksit ?? 1)));
      try {
        const c = await calculateCommission(b.id, taksit, String(tutar), an);
        komisyonOran = Number(c.commissionRate); komisyonTutar = Number(c.commissionAmount); net = Number(c.netAmount);
      } catch {
        engeller.push(`${b.name} ${taksit} taksit için ${y.tarih} tarihinde komisyon oranı tanımlı değil.`);
        return null;
      }
    }
  }
  let shift: Shift | null = null;
  if (y.tur === PaymentType.CASH) {
    const v = await vardiyaBul(sale.branchId, an);
    if (!v) { engeller.push(`${y.tarih.split('-').reverse().join('.')} günü bu şubede kasa açılmamış — nakit yazılamaz.`); return null; }
    if (v.an.getTime() !== an.getTime()) uyarilar.push(`Nakit saati kasa saatlerine çekildi: ${trYaz(v.an)}.`);
    shift = v.shift; an = v.an;
  }
  return { tur: y.tur, tutar, an, bankId, bankAd, posDeviceId, taksit, komisyonOran, komisyonTutar, net, shift };
}

async function fiyatPlanla(saleId: string, g: FiyatGirdi) {
  const satirlar: string[] = [];
  const uyarilar: string[] = [];
  const engeller: string[] = [];
  const sale = await satisGetir(saleId);
  durumKontrol(sale.status, engeller);
  if (gunTR(sale.createdAt) < KILIT_GUN) engeller.push(`Satış ${trYaz(sale.createdAt)} tarihli — Ekim ve öncesine dokunulmaz.`);
  if (sale.eFaturaDurum === 'GONDERILDI') engeller.push("E-fatura gönderilmiş — resmi belge değişmez. Sadece POS kaydını düzeltmek için kalemdeki 'KDV Düzelt / Brüt Tutar Düzelt'i, resmi düzeltme için iptal + yeniden giriş (Faz 3) kullanın.");
  if (!g.kalemler.length) throw mudahaleHatasi('Değişen kalem yok.');

  const items = await prisma.saleItem.findMany({ where: { saleId, status: { not: 'VOID' } }, include: { product: { select: { name: true } } } });
  type Degisim = { item: (typeof items)[number]; ad: string; eski: { unitPrice: number; discount: number; taxRate: number; lineTotal: number; taxAmount: number }; yeni: { unitPrice: number; discount: number; taxRate: number; lineTotal: number; taxAmount: number } };
  const degisimler: Degisim[] = [];
  for (const k of g.kalemler) {
    const it = items.find((x) => x.id === k.itemId);
    if (!it) throw mudahaleHatasi('Kalem bu satışta bulunamadı.');
    const ad = it.odooProductName ?? it.product?.name ?? 'Ürün';
    const up = yuvarla(Number(k.unitPrice)); const dc = yuvarla(Number(k.discount)); const tr = Number(k.taxRate);
    if (!(up >= 0)) engeller.push(`${ad}: birim fiyat geçersiz.`);
    if (!(dc >= 0) || dc > up * it.qty + 0.005) engeller.push(`${ad}: indirim 0 ile satır tutarı arasında olmalı.`);
    if (![0, 1, 8, 10, 18, 20].includes(tr)) engeller.push(`${ad}: KDV oranı %0, %1, %10 ya da %20 olmalı.`);
    const { taxAmount, lineTotal } = calcInclusiveLineAmounts({ unitPrice: up, qty: it.qty, discount: dc, taxRate: tr });
    const eski = { unitPrice: Number(it.unitPrice), discount: Number(it.discount), taxRate: Number(it.taxRate ?? 0), lineTotal: Number(it.lineTotal), taxAmount: Number(it.taxAmount) };
    const yeni = { unitPrice: up, discount: dc, taxRate: tr, lineTotal: yuvarla(Number(lineTotal)), taxAmount: yuvarla(Number(taxAmount)) };
    if (!g.odooEsitle && eski.unitPrice === yeni.unitPrice && Math.abs(eski.discount - yeni.discount) < 0.005 && eski.taxRate === yeni.taxRate) continue;
    degisimler.push({ item: it, ad, eski, yeni });
  }
  if (!degisimler.length) engeller.push('Hiçbir kalemde değişiklik yok.');
  if (g.odooEsitle && degisimler.some((d) => Math.abs(d.yeni.lineTotal - d.eski.lineTotal) > 0.005)) engeller.push('Odoo eşitlemede POS tutarları değişmemeli.');
  if (g.odooEsitle) uyarilar.push('POS tutarları aynı kalır; sadece Odoo sipariş/fatura satırları POS tutarlarına eşitlenir.');

  const eskiToplam = Number(sale.netTotal);
  const fark = yuvarla(degisimler.reduce((s, d) => s + (d.yeni.lineTotal - d.eski.lineTotal), 0));
  const yeniToplam = yuvarla(eskiToplam + fark);

  satirlar.push(`Satış ${sale.referansNo ?? sale.id} — ${sale.customer.name}`);
  for (const d of degisimler) {
    const parca: string[] = [];
    if (d.eski.unitPrice !== d.yeni.unitPrice) parca.push(`fiyat ${tl(d.eski.unitPrice)} → ${tl(d.yeni.unitPrice)}`);
    if (Math.abs(d.eski.discount - d.yeni.discount) >= 0.005) parca.push(`indirim ${tl(d.eski.discount)} → ${tl(d.yeni.discount)}`);
    if (d.eski.taxRate !== d.yeni.taxRate) parca.push(`KDV %${d.eski.taxRate} → %${d.yeni.taxRate}`);
    satirlar.push(`${d.ad} (${d.item.qty} adet): ${parca.join(', ')} — satır ${tl(d.eski.lineTotal)} → ${tl(d.yeni.lineTotal)}`);
  }
  satirlar.push(`Satış toplamı: ${tl(eskiToplam)} → ${tl(yeniToplam)}${fark ? ` (${fark > 0 ? '+' : ''}${tl(fark)})` : ''}`);

  // ── fark ödemesi
  const vardiya = new Map<string, VardiyaEtki>();
  let ekle: OdemeIc | null = null;
  let azalt: { pay: (typeof sale.payments)[number]; yeniTutar: number; odoo: OdooTahsilat | null; hareket: { id: string; amount: number } | null; yeniNet: number; yeniKomTutar: number | null } | null = null;
  if (fark > 0.005) {
    if (!g.farkEkle) engeller.push(`Toplam ${tl(fark)} arttı — farkın nasıl ödendiğini seçin (yeni ödeme ya da açık hesap).`);
    else {
      if (Math.abs(Number(g.farkEkle.tutar) - fark) > 0.005) engeller.push(`Fark ödemesi ${tl(fark)} olmalı.`);
      ekle = await yeniOdemeHazirla(sale, { ...g.farkEkle, tutar: fark }, saatTR(new Date()), engeller, uyarilar);
      if (ekle) {
        satirlar.push(`YENİ ödeme: ${TUR_AD[ekle.tur]} ${tl(ekle.tutar)} — ${trYaz(ekle.an)}${ekle.bankAd ? ` — ${ekle.bankAd}` : ''}${ekle.taksit ? ` — ${ekle.taksit} taksit` : ''}`);
        if (ekle.shift) vardiyaEtkiEkle(vardiya, ekle.shift, ekle.tutar);
      }
    }
  } else if (fark < -0.005 && g.farkAlinmadi) {
    // Satışta alınanlar: Açık Hesap tahsilatları hariç tüm ödemeler (açık hesap = müşterinin borcu, satışı karşılar)
    const satistaAlinan = yuvarla(sale.payments.filter((p) => !p.acikHesapTahsilati).reduce((a, p) => a + Number(p.grossAmount), 0));
    const eksik = yuvarla(eskiToplam - satistaAlinan);
    if (eksik + 0.005 < -fark) engeller.push(`Satışta alınan ödemeler (${tl(satistaAlinan)}) satış tutarından sadece ${tl(Math.max(0, eksik))} eksik — ${tl(-fark)} "alınmamıştı" denemez; düşülecek ödemeyi seçin.`);
    else {
      satirlar.push(`Ödemelere dokunulmaz: satışta alınan ${tl(satistaAlinan)}, satış ${tl(eskiToplam)} → ${tl(-fark)} hiç alınmamıştı (kayda geçmemiş indirim).`);
      if (eksik - -fark > 0.005) uyarilar.push(`Düzeltmeden sonra da ${tl(yuvarla(eksik + fark))} eksik kalır.`);
    }
  } else if (fark < -0.005) {
    const pay = sale.payments.find((p) => p.id === g.farkAzaltPaymentId);
    if (!pay) engeller.push(`Toplam ${tl(-fark)} azaldı — hangi ödemeden düşüleceğini seçin.`);
    else if (!DUZELTILEBILIR.includes(pay.paymentType)) engeller.push(`${TUR_AD[pay.paymentType]} ödemesinden düşülemez.`);
    else if (Number(pay.grossAmount) + fark < -0.005) engeller.push(`Seçilen ödeme (${tl(Number(pay.grossAmount))}) farktan (${tl(-fark)}) küçük.`);
    else if (gunTR(pay.createdAt) < KILIT_GUN) engeller.push('Seçilen ödeme Ekim ve öncesinde — dokunulmaz.');
    else {
      const yeniTutar = yuvarla(Number(pay.grossAmount) + fark);
      let yeniNet = yeniTutar; let yeniKomTutar: number | null = null;
      if (pay.paymentType === PaymentType.CARD && pay.commissionRate != null) {
        yeniKomTutar = yuvarla(yeniTutar * Number(pay.commissionRate)); yeniNet = yuvarla(yeniTutar - yeniKomTutar);
      }
      let hareket: { id: string; amount: number } | null = null;
      if (pay.paymentType === PaymentType.CASH) {
        const v = await vardiyaBul(pay.tahsilatBranchId ?? sale.branchId, pay.createdAt);
        if (v && v.an.getTime() === pay.createdAt.getTime()) vardiyaEtkiEkle(vardiya, v.shift, fark);
        const h = await prisma.cashMovement.findFirst({ where: { type: CashMovementType.CASH_IN, description: `SALE_CASH_PAYMENT:${saleId}`, amount: pay.grossAmount } });
        if (h) hareket = { id: h.id, amount: Number(h.amount) };
      }
      azalt = { pay, yeniTutar, odoo: null, hareket, yeniNet, yeniKomTutar };
      satirlar.push(`Ödeme düşülür: ${TUR_AD[pay.paymentType]} ${tl(Number(pay.grossAmount))} (${trYaz(pay.createdAt)}) → ${tl(yeniTutar)}${yeniTutar === 0 ? ' (ödeme satırı silinir)' : ''}`);
    }
  }
  satirlar.push(...vardiyaSatirlari(vardiya, uyarilar));

  // ── Odoo
  const odoo = await odooBilgi(sale);
  const eslesme: Array<{ d: Degisim; so: OdooSoSatir | null; fs: OdooFaturaSatir | null; taxId: number | null; priceUnit: number; discountPct: number }> = [];
  if (odoo.so) {
    const soCid = odoo.so.company_id?.[0] ?? 1;
    const [soTam] = (await execute('sale.order', 'read', [[odoo.so.id], ['order_line', 'state', 'locked']], TUM)) as any[];
    if (soTam?.locked) satirlar.push(`Odoo sipariş ${odoo.so.name} kilitli — işlem için kilidi açılır, bitince yeniden kilitlenir.`);
    const soSatirlar = (await execute('sale.order.line', 'read', [soTam.order_line, ['product_id', 'price_unit', 'discount', 'tax_id', 'product_uom_qty', 'price_total', 'invoice_lines', 'display_type']], TUM)) as Array<OdooSoSatir & { display_type: string | false }>;
    const faturaSatirlar = odoo.fatura
      ? ((await execute('account.move.line', 'search_read', [[['move_id', '=', odoo.fatura.id], ['display_type', '=', 'product']]], { fields: ['sale_line_ids', 'price_unit', 'discount', 'tax_ids', 'quantity'], ...TUM })) as OdooFaturaSatir[])
      : [];
    const kullanilan = new Set<number>();
    for (const d of degisimler) {
      const pid = d.item.odooProductId ? parseInt(d.item.odooProductId, 10) : null;
      const aday = soSatirlar
        .filter((s) => !s.display_type && pid && s.product_id?.[0] === pid && !kullanilan.has(s.id) && s.product_uom_qty === d.item.qty)
        .sort((a, b) => Math.abs(a.price_total - d.eski.lineTotal) - Math.abs(b.price_total - d.eski.lineTotal))[0] ?? null;
      if (!aday) {
        if (pid) engeller.push(`${d.ad}: Odoo siparişinde karşılık gelen satır bulunamadı — güvenli eşleşme yok.`);
        else uyarilar.push(`${d.ad}: Odoo'ya gönderilmemiş kalem — sadece POS'ta düzelir.`);
        eslesme.push({ d, so: null, fs: null, taxId: null, priceUnit: 0, discountPct: 0 });
        continue;
      }
      kullanilan.add(aday.id);
      if (Math.abs(aday.price_total - d.eski.lineTotal) > 0.05) uyarilar.push(`${d.ad}: Odoo satır toplamı (${tl(aday.price_total)}) POS'takinden (${tl(d.eski.lineTotal)}) zaten farklıydı — düzeltmeyle POS değerine eşitlenir.`);
      const fs = faturaSatirlar.find((f) => f.sale_line_ids?.includes(aday.id)) ?? null;
      if (odoo.fatura && !fs) engeller.push(`${d.ad}: faturada karşılık gelen satır bulunamadı.`);
      const t = await resolvePosLineTax({ companyId: soCid, taxRate: d.yeni.taxRate, unitPriceInclusive: d.yeni.unitPrice });
      const brut = d.yeni.unitPrice * d.item.qty;
      eslesme.push({ d, so: aday, fs, taxId: t.taxId, ...odooIndirim(t.priceUnit, d.item.qty, brut, d.yeni.discount) });
    }
    satirlar.push(`Odoo sipariş ${odoo.so.name}: ${eslesme.filter((e) => e.so).length} satır güncellenir.`);
    if (odoo.fatura) satirlar.push(`Odoo fatura ${odoo.fatura.name}: taslağa alınır, satırlar güncellenir, yeniden onaylanır, tahsilatlar yeniden bağlanır.`);
    else uyarilar.push("Odoo'da onaylı fatura yok — sadece sipariş satırları güncellenir.");
    if (azalt && azalt.pay.paymentType !== PaymentType.OPEN_ACCOUNT && odoo.fatura) {
      azalt.odoo = tahsilatEslestir(odoo.tahsilatlar, azalt.pay.paymentType, Number(azalt.pay.grossAmount), gunTR(azalt.pay.createdAt), new Set());
      if (azalt.odoo) satirlar.push(`Odoo tahsilat ${azalt.odoo.name} iptal edilir${azalt.yeniTutar > 0 ? `, yerine ${tl(azalt.yeniTutar)} açılır` : ''}.`);
      else engeller.push("Düşülecek ödemenin Odoo tahsilatı bulunamadı — fatura fazla ödenmiş kalmasın diye durduruldu.");
    }
    if (ekle && ekle.tur !== PaymentType.OPEN_ACCOUNT && odoo.fatura) satirlar.push(`Odoo: yeni ${TUR_AD[ekle.tur]} tahsilatı ${tl(ekle.tutar)} açılır.`);
  } else {
    uyarilar.push("Satış Odoo'ya gönderilmemiş — sadece POS kaydı düzeltilir.");
  }
  if (sale.eFaturaDurum && sale.eFaturaDurum !== 'GONDERILDI') uyarilar.push(`E-fatura durumu ${sale.eFaturaDurum} — gönderildiğinde düzeltilmiş POS tutarlarıyla gider.`);

  return { satirlar, uyarilar, engeller, sale, degisimler, fark, yeniToplam, ekle, azalt, vardiya, odoo, eslesme };
}

export async function fiyatDuzeltPlan(saleId: string, g: FiyatGirdi): Promise<PlanSonuc> {
  const p = await fiyatPlanla(saleId, g);
  return { satirlar: p.satirlar, uyarilar: p.uyarilar, engeller: p.engeller };
}

/** Odoo siparişi kilitliyse kilidini açar; açtıysa true döner (iş bitince siparisKilitle çağrılmalı). */
async function siparisKilidiAc(soId: number, cid: number) {
  const [so] = (await execute('sale.order', 'read', [[soId], ['locked']], TUM)) as any[];
  if (!so?.locked) return false;
  await cagir('sale.order', 'action_unlock', [[soId]], sirketCtx(cid));
  return true;
}
async function siparisKilitle(soId: number, cid: number) {
  await cagir('sale.order', 'action_lock', [[soId]], sirketCtx(cid));
}

async function faturaSatirlariYaz(f: OdooFatura, yazilacak: Array<{ fsId: number; vals: Record<string, unknown> }>) {
  const ctx = sirketCtx(f.company_id[0]);
  await cagir('account.move', 'button_draft', [[f.id]], ctx);
  if (yazilacak.length) await cagir('account.move', 'write', [[f.id], { invoice_line_ids: yazilacak.map((y) => [1, y.fsId, y.vals]) }], ctx);
  await cagir('account.move', 'action_post', [[f.id]], ctx);
}

export async function fiyatDuzeltUygula(saleId: string, g: FiyatGirdi, sebep: string, userId: string) {
  const p = await fiyatPlanla(saleId, g);
  if (p.engeller.length) throw mudahaleHatasi(`Uygulanamaz: ${p.engeller.join(' | ')}`);
  const { sale, odoo, eslesme, ekle, azalt } = p;
  const yapilan: string[] = [];
  const geriAdim: Array<() => Promise<void>> = [];
  const soCid = odoo.so?.company_id?.[0] ?? 1;

  const odooGeriAl = async () => {
    const notlar: string[] = [];
    for (const f of [...geriAdim].reverse()) {
      try { await f(); } catch (e) { notlar.push((e as Error).message); }
    }
    if (odoo.fatura) { try { notlar.push(...(await tumTahsilatlariBagla(saleId, odoo.fatura))); } catch (e) { notlar.push((e as Error).message); } }
    return notlar.length ? `geri alma notları: ${notlar.join('; ')}` : 'Odoo eski hâline döndürüldü';
  };

  let kilitliydi = false;
  if (odoo.so) {
    let kilitAcildi = false;
    try {
      kilitAcildi = await siparisKilidiAc(odoo.so.id, soCid);
      kilitliydi = kilitAcildi;
      if (kilitAcildi) geriAdim.push(async () => { await siparisKilitle(odoo.so.id, soCid); });
      const soYaz = eslesme.filter((e) => e.so);
      // 1) sipariş satırları
      for (const e of soYaz) {
        await cagir('sale.order.line', 'write', [[e.so!.id], { price_unit: e.priceUnit, discount: e.discountPct, ...(e.taxId ? { tax_id: [[6, 0, [e.taxId]]] } : {}) }], sirketCtx(soCid));
        const eski = e.so!;
        geriAdim.push(async () => { await cagir('sale.order.line', 'write', [[eski.id], { price_unit: eski.price_unit, discount: eski.discount, tax_id: [[6, 0, eski.tax_id]] }], sirketCtx(soCid)); });
      }
      if (soYaz.length) yapilan.push(`sipariş ${odoo.so.name}: ${soYaz.length} satır güncellendi`);
      // 2) fatura
      if (odoo.fatura) {
        const f = odoo.fatura;
        const once = (await execute('account.move', 'read', [[f.id], ['amount_total']], TUM)) as any[];
        await faturaSatirlariYaz(f, soYaz.filter((e) => e.fs).map((e) => ({ fsId: e.fs!.id, vals: { price_unit: e.priceUnit, discount: e.discountPct, ...(e.taxId ? { tax_ids: [[6, 0, [e.taxId]]] } : {}) } })));
        geriAdim.push(async () => {
          await faturaSatirlariYaz(f, soYaz.filter((e) => e.fs).map((e) => ({ fsId: e.fs!.id, vals: { price_unit: e.fs!.price_unit, discount: e.fs!.discount, tax_ids: [[6, 0, e.fs!.tax_ids]] } })));
        });
        const [son] = (await execute('account.move', 'read', [[f.id], ['amount_total', 'state']], TUM)) as any[];
        // Beklenen fark Odoo'nun ESKİ satır toplamından hesaplanır (POS'tan değil): Odoo satırı POS'tan
        // kuruşlarca farklıysa (plan uyarısı "zaten farklıydı"), düzeltme onu da POS değerine eşitler.
        const beklenen = yuvarla(Number(once[0]?.amount_total ?? 0) + soYaz.filter((e) => e.fs).reduce((s, e) => s + (e.d.yeni.lineTotal - Number(e.so!.price_total)), 0));
        if (son?.state !== 'posted') throw new Error('fatura yeniden onaylanamadı');
        // Odoo indirim yüzdesi 2 hanelidir → büyük tutarlarda kuruş düzeyinde yuvarlama payı
        const tolerans = 0.05 + soYaz.filter((e) => e.fs).reduce((s, e) => s + e.d.yeni.unitPrice * e.d.item.qty * 0.00005, 0);
        if (Math.abs(Number(son.amount_total) - beklenen) > tolerans) throw new Error(`fatura toplamı beklenen ${beklenen}, Odoo ${son.amount_total} — tutmadı`);
        yapilan.push(`fatura ${f.name}: yeni toplam ${son.amount_total}`);
      }
      // 3) fark tahsilatları
      if (odoo.fatura) {
        const sirket = await faturaSirketi(odoo.fatura.id);
        const alacak = await faturaAlacakHesabi(odoo.fatura.id);
        const ac = async (tur: PaymentType, tutar: number, gun: string, bankAd: string | null, not: string) => {
          const yev = await tahsilatYevmiyesi(sirket, tur);
          const refTur = tur === PaymentType.TRANSFER ? 'HAVALE' : tur;
          const id = await odooTahsilatOlustur({ companyId: yev.companyId, journalId: yev.journalId, partnerId: odoo.so.partner_id[0], amount: tutar, date: gun, alacakHesapId: yev.yedek ? null : alacak, ref: `POS ${refTur}${bankAd ? ' ' + bankAd : ''} - ${saleId} (${not})` });
          geriAdim.push(async () => { await odooTahsilatIptal(id, yev.companyId); });
          return id;
        };
        if (azalt?.odoo) {
          const eo = azalt.odoo;
          await odooTahsilatIptal(eo.id, eo.company_id[0]);
          geriAdim.push(async () => { await odooEskiyiGeriAl(eo, null); });
          yapilan.push(`${eo.name} iptal edildi`);
          if (azalt.yeniTutar > 0) {
            const bankAd = azalt.pay.bankId ? (await prisma.bank.findUnique({ where: { id: azalt.pay.bankId } }))?.name ?? null : null;
            const id = await ac(azalt.pay.paymentType, azalt.yeniTutar, eo.date, bankAd, 'fiyat düzeltme, düşürüldü');
            yapilan.push(`yerine ${tl(azalt.yeniTutar)} tahsilat #${id}`);
          }
        }
        if (ekle && ekle.tur !== PaymentType.OPEN_ACCOUNT) {
          const id = await ac(ekle.tur, ekle.tutar, gunTR(ekle.an), ekle.bankAd, 'fiyat düzeltme farkı');
          yapilan.push(`fark tahsilatı #${id}`);
        }
        const h = await tumTahsilatlariBagla(saleId, odoo.fatura);
        if (h.length) throw new Error(`tahsilatlar faturaya bağlanamadı: ${h.join('; ')}`);
        yapilan.push('tahsilatlar faturaya bağlandı');
      }
      if (kilitAcildi) { await siparisKilitle(odoo.so.id, soCid); kilitAcildi = false; }
    } catch (e) {
      const geri = await odooGeriAl();
      throw mudahaleHatasi(`Odoo adımı başarısız, POS'a dokunulmadı: ${(e as Error).message} (${geri})`);
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      for (const d of p.degisimler) {
        await tx.saleItem.update({
          where: { id: d.item.id },
          data: {
            unitPrice: new Prisma.Decimal(d.yeni.unitPrice), discount: new Prisma.Decimal(d.yeni.discount), taxRate: new Prisma.Decimal(d.yeni.taxRate),
            taxAmount: new Prisma.Decimal(d.yeni.taxAmount), lineTotal: new Prisma.Decimal(d.yeni.lineTotal),
          },
        });
      }
      const tum = await tx.saleItem.findMany({ where: { saleId, status: { not: 'VOID' } } });
      let gross = new Prisma.Decimal(0); let disc = new Prisma.Decimal(0); let tax = new Prisma.Decimal(0);
      for (const k of tum) { gross = gross.plus(k.unitPrice.times(k.qty)); disc = disc.plus(k.discount); tax = tax.plus(k.taxAmount); }
      await tx.sale.update({ where: { id: saleId }, data: { grossTotal: gross, discountTotal: disc, netTotal: gross.minus(disc), taxTotal: tax } });
      const not = `${gunTR(new Date())} fiyat düzeltme (${sebep})`.slice(0, 300);
      if (ekle) {
        await tx.payment.create({
          data: {
            saleId, paymentType: ekle.tur, bankId: ekle.bankId, posDeviceId: ekle.posDeviceId, installment: ekle.taksit,
            grossAmount: new Prisma.Decimal(ekle.tutar), commissionRate: ekle.komisyonOran != null ? new Prisma.Decimal(ekle.komisyonOran) : null,
            commissionAmount: ekle.komisyonTutar != null ? new Prisma.Decimal(ekle.komisyonTutar) : null, netAmount: new Prisma.Decimal(ekle.net),
            createdAt: ekle.an, aciklama: not, createdByUserId: userId,
          },
        });
        if (ekle.tur === PaymentType.CASH && ekle.shift) {
          await tx.cashMovement.create({ data: { branchId: ekle.shift.branchId, shiftId: ekle.shift.id, userId: sale.userId, type: CashMovementType.CASH_IN, amount: new Prisma.Decimal(ekle.tutar), description: `SALE_CASH_PAYMENT:${saleId}`, createdAt: ekle.an } });
        }
      }
      if (azalt) {
        if (azalt.yeniTutar > 0) {
          await tx.payment.update({
            where: { id: azalt.pay.id },
            data: {
              grossAmount: new Prisma.Decimal(azalt.yeniTutar), netAmount: new Prisma.Decimal(azalt.yeniNet),
              ...(azalt.yeniKomTutar != null ? { commissionAmount: new Prisma.Decimal(azalt.yeniKomTutar) } : {}),
              aciklama: `${azalt.pay.aciklama ? azalt.pay.aciklama + ' | ' : ''}${not}: ${tl(Number(azalt.pay.grossAmount))} → ${tl(azalt.yeniTutar)}`.slice(0, 1000),
            },
          });
        } else {
          await tx.payment.delete({ where: { id: azalt.pay.id } });
        }
        if (azalt.hareket) {
          if (azalt.yeniTutar > 0) await tx.cashMovement.update({ where: { id: azalt.hareket.id }, data: { amount: new Prisma.Decimal(azalt.yeniTutar) } });
          else await tx.cashMovement.delete({ where: { id: azalt.hareket.id } });
        }
      }
      await vardiyalariUygula(tx, p.vardiya);
      const sonOdemeler = await tx.payment.findMany({ where: { saleId } });
      const sgk = yuvarla(sonOdemeler.filter((x) => x.paymentType === PaymentType.SGK).reduce((s, x) => s + Number(x.grossAmount), 0));
      const vakif = yuvarla(sonOdemeler.filter((x) => x.paymentType === PaymentType.VAKIF).reduce((s, x) => s + Number(x.grossAmount), 0));
      await tx.sale.update({ where: { id: saleId }, data: { sgkAmount: sgk > 0 ? new Prisma.Decimal(sgk) : null, prescriptionAmount: vakif > 0 ? new Prisma.Decimal(vakif) : null } });
      await tx.auditLog.create({
        data: {
          userId, action: 'MUDAHALE_FIYAT', entity: 'Sale', entityId: saleId,
          payload: {
            saleId, sebep, fark: p.fark,
            kalemler: p.degisimler.map((d) => ({ itemId: d.item.id, ad: d.ad, eski: d.eski, yeni: d.yeni })),
            eskiToplam: { gross: sale.grossTotal.toString(), discount: sale.discountTotal.toString(), net: sale.netTotal.toString(), tax: sale.taxTotal.toString() },
            farkEkle: ekle ? { tur: ekle.tur, tutar: ekle.tutar, tarih: ekle.an.toISOString(), bankId: ekle.bankId, taksit: ekle.taksit } : null,
            farkAzalt: azalt ? { eski: JSON.parse(JSON.stringify(azalt.pay)), yeniTutar: azalt.yeniTutar, odooIptal: azalt.odoo?.id ?? null } : null,
            odoo: { soSatirlari: eslesme.filter((e) => e.so).map((e) => ({ id: e.so!.id, eski: { price_unit: e.so!.price_unit, discount: e.so!.discount, tax_id: e.so!.tax_id }, faturaSatir: e.fs ? { id: e.fs.id, price_unit: e.fs.price_unit, discount: e.fs.discount, tax_ids: e.fs.tax_ids } : null })) },
            ozet: p.satirlar,
          },
        },
      });
    });
  } catch (e) {
    if (kilitliydi && odoo.so) { try { await siparisKilidiAc(odoo.so.id, soCid); } catch { /* geri almada raporlanır */ } }
    const geri = odoo.so ? await odooGeriAl() : '';
    throw mudahaleHatasi(`POS kaydı yazılamadı, hiçbir şey değiştirilmedi: ${(e as Error).message}${geri ? ` (${geri})` : ''}`);
  }
  return { ok: true, satirlar: p.satirlar, uyarilar: p.uyarilar, odoo: yapilan };
}

// ───────────────────────── KALEM EKLE / ÇIKAR / DEĞİŞTİR (Faz 2b-2) ─────────────────────────
//
// E-fatura GÖNDERİLMEMİŞ satışta (27.11 Hamide Yıldırım XBLACK→HAWK düzeltmesindeki adımların genel hâli):
//   ÇIKAR    : ürün Odoo'da iade alınır (teslimattan iade, şube stoğuna döner), sipariş satırı 0, fatura satırı silinir, POS kalemi İPTAL.
//   DEĞİŞTİR : eski ürün iade + yeni ürün şubeden teslim; fatura satırının ürünü/fiyatı değişir; POS kalemi yeni ürün olur.
//   EKLE     : yeni ürün siparişe eklenir, şubeden teslim edilir, faturaya satır eklenir, POS'a kalem eklenir.
// Toplam değişirse fark AYNI işlemde kapatılır (Faz 2b-1 ile aynı: yeni ödeme ya da seçilen ödemeden düşme).
// Kilitli sipariş otomatik açılır/kapanır. Stok hareketi (iade/teslim) yapıldıktan sonra bir adım hata verirse
// otomatik GERİ ALINMAZ (iade/teslim geri alınması yeni stok hareketi demektir): iş durur, ne yapıldığı geçmişe
// "YARIM" olarak yazılır ve ekranda gösterilir.

export type KalemIslem =
  | { tip: 'CIKAR'; itemId: string }
  | { tip: 'DEGISTIR'; itemId: string; productId: number; lotId?: number | null; unitPrice: number; discount: number; taxRate: number }
  | { tip: 'EKLE'; productId: number; lotId?: number | null; unitPrice: number; discount: number; taxRate: number; qty?: number };
export type KalemGirdi = { islemler: KalemIslem[]; farkEkle?: YeniOdemeGirdi | null; farkAzaltPaymentId?: string | null; farkAlinmadi?: boolean };

const posAd = (dn: string) => { const m = String(dn).match(/^(.*?)\s*\((.*)\)\s*$/); return m ? [m[1].trim(), ...m[2].split(',').map((x) => x.trim())].join(' / ') : String(dn); };

/** Satış ekranında ürün arama: barkod / ürün kodu / ad / lot / UTS → aktif varyantlar ve şubedeki lotları. */
export async function urunAra(saleId: string, q: string) {
  const sale = await satisGetir(saleId);
  const kod = q.trim();
  if (kod.length < 2) return { urunler: [] };
  const branch = await prisma.branch.findUnique({ where: { id: sale.branchId } });
  const terim = new Set<string>([kod]);
  const gs1 = parseGs1DataMatrix(kod);
  if (gs1?.gtin13) { terim.add(gs1.gtin13); terim.add('0' + gs1.gtin13); }
  if (gs1?.lot) terim.add(gs1.lot);
  const pids = new Set<number>();
  for (const t of terim) {
    const ps = (await execute('product.product', 'search', [['|', '|', ['barcode', '=', t], ['default_code', '=', t], ['name', 'ilike', t]]], { limit: 15, ...TUM })) as number[];
    ps.forEach((x) => pids.add(x));
    const ls = (await execute('stock.lot', 'search_read', [veyaDomain([['name', '=', t], ...utsKosullari(t, '=')])], { fields: ['product_id'], limit: 10, ...TUM })) as any[];
    ls.forEach((l) => l.product_id && pids.add(l.product_id[0]));
  }
  const ids = [...pids].slice(0, 15);
  if (!ids.length) return { urunler: [] };
  const ps = (await execute('product.product', 'read', [ids, ['display_name', 'barcode', 'lst_price', 'active', 'tracking']], TUM)) as any[];
  const qs = branch?.odooLocationId
    ? ((await execute('stock.quant', 'search_read', [[['product_id', 'in', ids], ['location_id', '=', branch.odooLocationId], ['quantity', '>', 0]]], { fields: ['product_id', 'lot_id', 'quantity'], ...TUM })) as any[])
    : [];
  return {
    urunler: ps.filter((p) => p.active).map((p) => ({
      id: p.id, ad: p.display_name, barkod: p.barcode || null, fiyat: Number(p.lst_price) || 0,
      lotlar: qs.filter((x) => x.product_id[0] === p.id && x.lot_id).map((x) => ({ id: x.lot_id[0], ad: x.lot_id[1], adet: x.quantity })),
      subeStok: qs.filter((x) => x.product_id[0] === p.id).reduce((s, x) => s + Number(x.quantity), 0),
    })),
  };
}

/** Bitmiş teslimattan TEK ürünün iadesi (to_refund): verilen lotla şube stoğuna geri alınır.
 *  01.12.2026: Aynı üründen siparişte birden fazla satır varsa (ör. sağ/sol aynı cam) iade sihirbazında
 *  o ürünün birden fazla satırı çıkar — SADECE BİR satır (lotu tutan, yoksa ilki) 1 adet iade edilir.
 *  Plan beklenmedikse oluşan iade taslağı İPTAL edilir (stok hareketi olmadan), sonra hata verilir. */
async function teslimattanIade(pickingId: number, cid: number, productId: number, lotAd: string | null, adet = 1) {
  const kw = { context: { allowed_company_ids: [cid, ...ODOO_ALL_COMPANY_IDS.filter((c) => c !== cid)], company_id: cid, active_id: pickingId, active_ids: [pickingId], active_model: 'stock.picking' } };
  const wid = Number(await cagir('stock.return.picking', 'create', [{ picking_id: pickingId }], kw));
  const [w] = (await execute('stock.return.picking', 'read', [[wid], ['product_return_moves']], kw)) as any[];
  const sat = (await execute('stock.return.picking.line', 'read', [w.product_return_moves, ['product_id', 'move_id']], kw)) as any[];
  const aday = sat.filter((x) => x.product_id[0] === productId);
  if (!aday.length) throw new Error(`iade sihirbazında ürün #${productId} yok`);
  let secilen = aday[0];
  if (aday.length > 1 && lotAd) {
    const mids = aday.map((x) => x.move_id?.[0]).filter(Boolean);
    const ml = mids.length ? ((await execute('stock.move.line', 'search_read', [[['move_id', 'in', mids], ['lot_id', '!=', false]]], { fields: ['move_id', 'lot_id'], ...TUM })) as any[]) : [];
    const lotMove = ml.find((l) => l.lot_id[1] === lotAd)?.move_id?.[0];
    secilen = aday.find((x) => x.move_id?.[0] === lotMove) ?? aday[0];
  }
  for (const x of sat) await cagir('stock.return.picking.line', 'write', [[x.id], { quantity: x.id === secilen.id ? adet : 0, to_refund: true }], kw);
  const r = (await cagir('stock.return.picking', 'create_returns', [[wid]], kw)) as any;
  const yeni = Number(r?.res_id);
  if (!yeni) throw new Error('iade teslimatı oluşmadı');
  const iptal = async (neden: string) => {
    let not = 'iade taslağı İPTAL edildi';
    try { await cagir('stock.picking', 'action_cancel', [[yeni]], kw); } catch { not = `iade #${yeni} taslak kaldı — elle iptal edin`; }
    return new Error(`${neden} (${not})`);
  };
  const lotlar = lotAd ? [{ productId, lotNo: lotAd, qty: adet }] : [];
  const on = await zorlaTeslimEt(yeni, cid, lotlar, false);
  const st = on.plan.flatMap((k) => k.satirlar);
  const top = st.reduce((a, k) => a + k.qty, 0);
  if (!st.length || Math.abs(top - adet) > 0.001) throw await iptal(`iade teslimatında ${st.length} satır / ${top} adet çıktı, ${adet} bekleniyordu`);
  if (lotAd && st.some((x) => x.kaynak !== 'POS' || x.lotAdi !== lotAd)) throw await iptal(`iade teslimatında lot ${lotAd} bulunamadı (plan: ${st.map((x) => `${x.lotAdi} ${x.kaynak}`).join(', ')})`);
  await zorlaTeslimEt(yeni, cid, lotlar, true);
  const [p] = (await execute('stock.picking', 'read', [[yeni], ['name', 'state']], TUM)) as any[];
  if (p?.state !== 'done') throw new Error(`iade teslimatı tamamlanmadı (${p?.name} ${p?.state})`);
  return p.name as string;
}

async function kalemPlanla(saleId: string, g: KalemGirdi) {
  const satirlar: string[] = [];
  const uyarilar: string[] = [];
  const engeller: string[] = [];
  const sale = await satisGetir(saleId);
  durumKontrol(sale.status, engeller);
  if (gunTR(sale.createdAt) < KILIT_GUN) engeller.push(`Satış ${trYaz(sale.createdAt)} tarihli — Ekim ve öncesine dokunulmaz.`);
  if (sale.eFaturaDurum === 'GONDERILDI') engeller.push('E-fatura gönderilmiş — resmi belge değişmez. Kalem değişikliği için iptal + yeniden giriş (Faz 3) gerekir.');
  if (!g.islemler.length || g.islemler.length > 5) throw mudahaleHatasi('1 ile 5 arasında kalem işlemi girin.');
  const branch = await prisma.branch.findUnique({ where: { id: sale.branchId } });
  const items = await prisma.saleItem.findMany({ where: { saleId, status: { not: 'VOID' } }, include: { product: { select: { name: true } } } });
  const odoo = await odooBilgi(sale);
  if (!odoo.so) engeller.push("Satış Odoo'ya gönderilmemiş — kalem değişikliği bu ekrandan yapılamaz.");
  const soCid = odoo.so?.company_id?.[0] ?? 1;
  const soSatir = odoo.so ? ((await execute('sale.order.line', 'read', [((await execute('sale.order', 'read', [[odoo.so.id], ['order_line']], TUM)) as any[])[0].order_line, ['product_id', 'product_uom_qty', 'qty_delivered', 'price_unit', 'discount', 'tax_id', 'price_total', 'display_type']], TUM)) as any[]) : [];
  const faturaSatir = odoo.fatura ? ((await execute('account.move.line', 'search_read', [[['move_id', '=', odoo.fatura.id], ['display_type', '=', 'product']]], { fields: ['sale_line_ids', 'price_unit', 'discount', 'tax_ids', 'quantity', 'price_total'], ...TUM })) as any[]) : [];
  const mls = await satisHareketSatirlari(sale.odooSaleOrderId);
  const acikTeslimat = odoo.so ? ((await execute('stock.picking', 'search_count', [[['sale_id', '=', odoo.so.id], ['state', 'not in', ['done', 'cancel']]]], TUM)) as number) : 0;
  if (acikTeslimat) engeller.push(`Odoo siparişinde bitmemiş ${acikTeslimat} teslimat var — önce o tamamlanmalı.`);
  if (!branch?.odooLocationId) engeller.push('Şubenin Odoo stok yeri tanımlı değil.');

  type Eski = { item: (typeof items)[number]; ad: string; soLine: any | null; fs: any | null; mls: SatisMl[]; productId: number | null };
  type Yeni = { qty: number; productId: number; ad: string; posAd: string; categId: number | null; lotId: number | null; lotAd: string | null; unitPrice: number; discount: number; taxRate: number; lineTotal: number; taxAmount: number; taxId: number | null; priceUnit: number; discountPct: number };
  const kullanilanSo = new Set<number>(); const kullanilanMl = new Set<number>();
  const adimlar: Array<{ tip: KalemIslem['tip']; eski?: Eski; yeni?: Yeni }> = [];
  let fark = 0;
  for (const [i, is] of g.islemler.entries()) {
    const no = `${i + 1}. işlem: `;
    let eski: Eski | undefined; let yeni: Yeni | undefined;
    if (is.tip === 'CIKAR' || is.tip === 'DEGISTIR') {
      const it = items.find((x) => x.id === is.itemId);
      if (!it) throw mudahaleHatasi(`${no}kalem bu satışta yok.`);
      const ad = it.odooProductName ?? it.product?.name ?? 'Ürün';
      const pid = it.odooProductId ? parseInt(it.odooProductId, 10) : null;
      if (!(it.qty >= 1 && it.qty <= 10)) engeller.push(`${no}${ad} ${it.qty} adet — bu ekran 1–10 adetlik kalemleri değiştirir.`);
      let soLine: any = null; let fs: any = null; const mlsSec: SatisMl[] = [];
      if (pid && odoo.so) {
        soLine = soSatir.filter((l) => !l.display_type && l.product_id?.[0] === pid && !kullanilanSo.has(l.id) && l.product_uom_qty === it.qty)
          .sort((a, b) => Math.abs(a.price_total - Number(it.lineTotal)) - Math.abs(b.price_total - Number(it.lineTotal)))[0] ?? null;
        if (!soLine) engeller.push(`${no}${ad}: Odoo siparişinde karşılık gelen satır yok.`);
        else {
          kullanilanSo.add(soLine.id);
          if (odoo.fatura) { fs = faturaSatir.find((f) => f.sale_line_ids?.includes(soLine.id)) ?? null; if (!fs) engeller.push(`${no}${ad}: faturada satırı yok.`); }
          // 02.12.2026 — çok adetli kalem: kalemin lotunu tutan satır(lar) önce, toplam adet kalem adedine ulaşana kadar
          const aday = mls.filter((m) => m.productId === pid && !kullanilanMl.has(m.id))
            .sort((a, b) => Number(b.lotAdi === it.lotNo || (!!it.lotNo && b.utsKodu === it.lotNo)) - Number(a.lotAdi === it.lotNo || (!!it.lotNo && a.utsKodu === it.lotNo)));
          let kalan = soLine.qty_delivered > 0 ? Math.min(it.qty, soLine.qty_delivered) : 0;
          for (const m of aday) { if (kalan <= 0.001) break; if (m.qty > kalan + 0.001) continue; mlsSec.push(m); kullanilanMl.add(m.id); kalan -= m.qty; }
          if (soLine.qty_delivered > 0 && (kalan > 0.001 || !mlsSec.length)) engeller.push(`${no}${ad}: teslim edilen ${soLine.qty_delivered} adedin teslimat satırları eşleşmedi.`);
        }
      } else if (!pid) uyarilar.push(`${no}${ad}: Odoo ürünü olmayan kalem — sadece POS'ta değişir.`);
      eski = { item: it, ad, soLine, fs, mls: mlsSec, productId: pid };
      fark -= Number(it.lineTotal);
      if (it.status === 'IN_LAB' || it.status === 'ORDERED') uyarilar.push(`${no}${ad} kalemi "${it.status === 'IN_LAB' ? 'atölyede' : 'siparişte'}" — bağlı cam/atölye kaydı varsa elle kontrol edin.`);
    }
    if (is.tip === 'DEGISTIR' || is.tip === 'EKLE') {
      const [p] = (await execute('product.product', 'read', [[is.productId], ['display_name', 'active', 'categ_id', 'tracking', 'company_id']], TUM)) as any[];
      if (!p?.active) { engeller.push(`${no}seçilen ürün bulunamadı ya da arşivde.`); continue; }
      const up = yuvarla(Number(is.unitPrice)); const dc = yuvarla(Number(is.discount)); const tr = Number(is.taxRate);
      // DEĞİŞTİR: adet eski kalemle aynı kalır; EKLE: girilen adet (varsayılan 1)
      const yq = is.tip === 'DEGISTIR' ? (eski?.item.qty ?? 1) : Math.round(Number(is.qty ?? 1));
      if (!(yq >= 1 && yq <= 10)) engeller.push(`${no}adet 1–10 olmalı.`);
      if (!(up >= 0) || !(dc >= 0) || dc > up * yq + 0.005) engeller.push(`${no}fiyat/indirim geçersiz.`);
      if (![0, 1, 10, 20].includes(tr)) engeller.push(`${no}KDV %0, %1, %10 ya da %20 olmalı.`);
      let lotAd: string | null = null;
      if (is.lotId) {
        const [l] = (await execute('stock.lot', 'read', [[is.lotId], ['name', 'product_id']], TUM)) as any[];
        if (!l || l.product_id?.[0] !== is.productId) engeller.push(`${no}seçilen lot bu ürüne ait değil.`);
        else lotAd = l.name;
      }
      const stok = branch?.odooLocationId ? ((await execute('stock.quant', 'search_read', [[['product_id', '=', is.productId], ['location_id', '=', branch.odooLocationId], ...(is.lotId ? [['lot_id', '=', is.lotId]] : [])]], { fields: ['quantity'], ...TUM })) as any[]).reduce((s, x) => s + Number(x.quantity), 0) : 0;
      if (stok < yq) uyarilar.push(`${no}${p.display_name}${lotAd ? ` (lot ${lotAd})` : ''} şubede ${yq} adet stok görünmüyor (${stok}) — teslimatta eksiye düşer.`);
      if (yq > 1 && p.tracking === 'serial' && lotAd) uyarilar.push(`${no}seri takipli üründe ${yq} adet için tek lot seçildi — Odoo kalanı şubedeki serbest serilerden düşer.`);
      if (p.tracking !== 'none' && !lotAd) uyarilar.push(`${no}lot seçilmedi — Odoo şubedeki serbest bir lotu düşer.`);
      const { taxAmount, lineTotal } = calcInclusiveLineAmounts({ unitPrice: up, qty: yq, discount: dc, taxRate: tr });
      const t = await resolvePosLineTax({ companyId: soCid, taxRate: tr, unitPriceInclusive: up });
      yeni = { qty: yq, productId: is.productId, ad: p.display_name, posAd: posAd(p.display_name), categId: p.categ_id ? p.categ_id[0] : null, lotId: is.lotId ?? null, lotAd, unitPrice: up, discount: dc, taxRate: tr,
        lineTotal: yuvarla(Number(lineTotal)), taxAmount: yuvarla(Number(taxAmount)), taxId: t.taxId, ...odooIndirim(t.priceUnit, yq, up * yq, dc) };
      fark += yeni.lineTotal;
    }
    adimlar.push({ tip: is.tip, eski, yeni });
  }
  fark = yuvarla(fark);
  const eskiToplam = Number(sale.netTotal);

  satirlar.push(`Satış ${sale.referansNo ?? sale.id} — ${sale.customer.name}`);
  for (const a of adimlar) {
    const iadeYaz = (e: Eski) => e.mls.map((m) => `${m.lotAdi}${m.qty !== 1 ? ` ×${m.qty}` : ''}`).join(', ');
    const adetYaz = (q: number) => (q !== 1 ? ` ×${q} adet` : '');
    if (a.tip === 'CIKAR') satirlar.push(`ÇIKAR: ${a.eski!.ad}${adetYaz(a.eski!.item.qty)} (${tl(Number(a.eski!.item.lineTotal))})${a.eski!.mls.length ? ` — lot ${iadeYaz(a.eski!)} iade alınır, ${a.eski!.mls[0].locationAdi} stoğuna döner` : ''}`);
    if (a.tip === 'DEGISTIR') satirlar.push(`DEĞİŞTİR: ${a.eski!.ad}${adetYaz(a.eski!.item.qty)} (${tl(Number(a.eski!.item.lineTotal))})${a.eski!.mls.length ? ` [lot ${iadeYaz(a.eski!)} iade]` : ''} → ${a.yeni!.posAd}${adetYaz(a.yeni!.qty)} (${tl(a.yeni!.lineTotal)})${a.yeni!.lotAd ? ` [lot ${a.yeni!.lotAd} teslim]` : ''}`);
    if (a.tip === 'EKLE') satirlar.push(`EKLE: ${a.yeni!.posAd}${adetYaz(a.yeni!.qty)} — birim ${tl(a.yeni!.unitPrice)}, indirim ${tl(a.yeni!.discount)}, KDV %${a.yeni!.taxRate} → ${tl(a.yeni!.lineTotal)}${a.yeni!.lotAd ? ` [lot ${a.yeni!.lotAd}]` : ''}`);
  }
  satirlar.push(`Satış toplamı: ${tl(eskiToplam)} → ${tl(yuvarla(eskiToplam + fark))}${fark ? ` (${fark > 0 ? '+' : ''}${tl(fark)})` : ''}`);

  // ── fark (Faz 2b-1 ile aynı kurallar)
  const vardiya = new Map<string, VardiyaEtki>();
  let ekle: OdemeIc | null = null;
  let azalt: { pay: (typeof sale.payments)[number]; yeniTutar: number; odoo: OdooTahsilat | null; hareket: { id: string; amount: number } | null; yeniNet: number; yeniKomTutar: number | null } | null = null;
  if (fark > 0.005) {
    if (!g.farkEkle) engeller.push(`Toplam ${tl(fark)} artıyor — farkın nasıl ödendiğini seçin.`);
    else {
      ekle = await yeniOdemeHazirla(sale, { ...g.farkEkle, tutar: fark }, saatTR(new Date()), engeller, uyarilar);
      if (ekle) { satirlar.push(`YENİ ödeme: ${TUR_AD[ekle.tur]} ${tl(ekle.tutar)} — ${trYaz(ekle.an)}${ekle.bankAd ? ` — ${ekle.bankAd}` : ''}`); if (ekle.shift) vardiyaEtkiEkle(vardiya, ekle.shift, ekle.tutar); }
    }
  } else if (fark < -0.005 && g.farkAlinmadi) {
    // Satışta alınanlar: Açık Hesap tahsilatları hariç tüm ödemeler (açık hesap = müşterinin borcu, satışı karşılar)
    const satistaAlinan = yuvarla(sale.payments.filter((p) => !p.acikHesapTahsilati).reduce((a, p) => a + Number(p.grossAmount), 0));
    const eksik = yuvarla(eskiToplam - satistaAlinan);
    if (eksik + 0.005 < -fark) engeller.push(`Satışta alınan ödemeler (${tl(satistaAlinan)}) satış tutarından sadece ${tl(Math.max(0, eksik))} eksik — ${tl(-fark)} "alınmamıştı" denemez; düşülecek ödemeyi seçin.`);
    else {
      satirlar.push(`Ödemelere dokunulmaz: satışta alınan ${tl(satistaAlinan)}, satış ${tl(eskiToplam)} → ${tl(-fark)} hiç alınmamıştı (kayda geçmemiş indirim).`);
      if (eksik - -fark > 0.005) uyarilar.push(`Düzeltmeden sonra da ${tl(yuvarla(eksik + fark))} eksik kalır.`);
    }
  } else if (fark < -0.005) {
    const pay = sale.payments.find((p) => p.id === g.farkAzaltPaymentId);
    if (!pay) engeller.push(`Toplam ${tl(-fark)} azalıyor — hangi ödemeden düşüleceğini seçin.`);
    else if (!DUZELTILEBILIR.includes(pay.paymentType)) engeller.push(`${TUR_AD[pay.paymentType]} ödemesinden düşülemez.`);
    else if (Number(pay.grossAmount) + fark < -0.005) engeller.push(`Seçilen ödeme (${tl(Number(pay.grossAmount))}) farktan küçük.`);
    else if (gunTR(pay.createdAt) < KILIT_GUN) engeller.push('Seçilen ödeme Ekim ve öncesinde — dokunulmaz.');
    else {
      const yeniTutar = yuvarla(Number(pay.grossAmount) + fark);
      let yeniNet = yeniTutar; let yeniKomTutar: number | null = null;
      if (pay.paymentType === PaymentType.CARD && pay.commissionRate != null) { yeniKomTutar = yuvarla(yeniTutar * Number(pay.commissionRate)); yeniNet = yuvarla(yeniTutar - yeniKomTutar); }
      let hareket: { id: string; amount: number } | null = null;
      if (pay.paymentType === PaymentType.CASH) {
        const v = await vardiyaBul(pay.tahsilatBranchId ?? sale.branchId, pay.createdAt);
        if (v && v.an.getTime() === pay.createdAt.getTime()) vardiyaEtkiEkle(vardiya, v.shift, fark);
        const h = await prisma.cashMovement.findFirst({ where: { type: CashMovementType.CASH_IN, description: `SALE_CASH_PAYMENT:${saleId}`, amount: pay.grossAmount } });
        if (h) hareket = { id: h.id, amount: Number(h.amount) };
      }
      let eo: OdooTahsilat | null = null;
      if (pay.paymentType !== PaymentType.OPEN_ACCOUNT && odoo.fatura) {
        eo = tahsilatEslestir(odoo.tahsilatlar, pay.paymentType, Number(pay.grossAmount), gunTR(pay.createdAt), new Set());
        if (!eo) engeller.push("Düşülecek ödemenin Odoo tahsilatı bulunamadı.");
      }
      azalt = { pay, yeniTutar, odoo: eo, hareket, yeniNet, yeniKomTutar };
      satirlar.push(`Ödeme düşülür: ${TUR_AD[pay.paymentType]} ${tl(Number(pay.grossAmount))} → ${tl(yeniTutar)}${yeniTutar === 0 ? ' (satır silinir)' : ''}`);
    }
  }
  satirlar.push(...vardiyaSatirlari(vardiya, uyarilar));
  if (odoo.so) {
    const [so] = (await execute('sale.order', 'read', [[odoo.so.id], ['locked']], TUM)) as any[];
    satirlar.push(`Odoo ${odoo.so.name}${so?.locked ? ' (kilitli — açılıp yeniden kilitlenir)' : ''}: eski satırlar 0 adet, yeni satırlar eklenir; iade ve teslimatlar ${branch?.name ?? 'şube'} stoğundan.`);
    if (odoo.fatura) satirlar.push(`Odoo fatura ${odoo.fatura.name}: taslağa → satırlar güncellenir → yeniden onay → tahsilatlar bağlanır.`);
  }
  uyarilar.push('İade/teslim yapıldıktan sonra bir adım hata verirse otomatik geri alınmaz; ekranda ne yapıldığı yazar ve geçmişe "YARIM" olarak kaydedilir.');
  return { satirlar, uyarilar, engeller, sale, branch, odoo, soCid, adimlar, fark, ekle, azalt, vardiya };
}

export async function kalemDuzeltPlan(saleId: string, g: KalemGirdi): Promise<PlanSonuc> {
  const p = await kalemPlanla(saleId, g);
  return { satirlar: p.satirlar, uyarilar: p.uyarilar, engeller: p.engeller };
}

export async function kalemDuzeltUygula(saleId: string, g: KalemGirdi, sebep: string, userId: string) {
  const p = await kalemPlanla(saleId, g);
  if (p.engeller.length) throw mudahaleHatasi(`Uygulanamaz: ${p.engeller.join(' | ')}`);
  const { sale, odoo, soCid, adimlar, ekle, azalt, branch } = p;
  const yapilan: string[] = [];
  const teslimLot = new Map<number, string>(); // adım index → teslim edilen lot adı
  const yeniSoSatir = new Map<number, number>();
  let kilitAcildi = false;
  const yarimKaydet = async (hata: string) => {
    try {
      await prisma.auditLog.create({ data: { userId, action: 'MUDAHALE_KALEM_YARIM', entity: 'Sale', entityId: saleId, payload: { saleId, sebep, hata, yapilan, ozet: p.satirlar } } });
    } catch { /* ekranda zaten yazıyor */ }
  };
  try {
    if (odoo.so) {
      kilitAcildi = await siparisKilidiAc(odoo.so.id, soCid);
      if (kilitAcildi) yapilan.push('sipariş kilidi açıldı');
      // 1) iadeler
      for (const a of adimlar) {
        for (const pk of a.eski?.mls ?? []) {
          const ad = await teslimattanIade(pk.pickingId, pk.companyId, pk.productId, pk.lotId ? pk.lotAdi : null, pk.qty);
          yapilan.push(`${a.eski!.ad}${pk.qty !== 1 ? ` ×${pk.qty}` : ''} iade alındı (${ad})`);
        }
      }
      // 2) eski satırlar 0
      for (const a of adimlar) if (a.eski?.soLine) { await cagir('sale.order.line', 'write', [[a.eski.soLine.id], { product_uom_qty: 0 }], sirketCtx(soCid)); }
      // 3) yeni satırlar
      for (const [i, a] of adimlar.entries()) {
        if (!a.yeni) continue;
        const y = a.yeni;
        const id = Number(await cagir('sale.order.line', 'create', [{ order_id: odoo.so.id, product_id: y.productId, product_uom_qty: y.qty, price_unit: y.priceUnit, discount: y.discountPct, ...(y.taxId ? { tax_id: [[6, 0, [y.taxId]]] } : {}) }], sirketCtx(soCid)));
        yeniSoSatir.set(i, id);
      }
      if (yeniSoSatir.size) yapilan.push(`${yeniSoSatir.size} yeni sipariş satırı`);
      // 4) yeni ürünlerin teslimi (sadece bu yeni ürünler bekliyor olmalı)
      if (yeniSoSatir.size) {
        const acik = (await execute('stock.picking', 'search_read', [[['sale_id', '=', odoo.so.id], ['state', 'not in', ['done', 'cancel']]]], { fields: ['id', 'move_ids'], ...TUM })) as any[];
        const mv = acik.length ? ((await execute('stock.move', 'read', [acik.flatMap((x) => x.move_ids), ['product_id']], TUM)) as any[]) : [];
        const bekl = adimlar.filter((a) => a.yeni).map((a) => a.yeni!.productId).sort().join(',');
        if (mv.map((m) => m.product_id[0]).sort().join(',') !== bekl) throw new Error(`teslimatta beklenmeyen hareket var (${mv.map((m) => m.product_id[1]).join(', ') || 'yok'})`);
        const lotlar = adimlar.filter((a) => a.yeni?.lotAd).map((a) => ({ productId: a.yeni!.productId, lotNo: a.yeni!.lotAd, qty: a.yeni!.qty }));
        const t = await validateSalePickingsFromBranch(odoo.so.id, branch!.odooLocationId!, soCid, lotlar);
        if (!t.ok) throw new Error(`teslimat: ${t.errors.join('; ')}`);
        if (t.stoksuz.length) yapilan.push(`UYARI eksiye düştü: ${t.stoksuz.join('; ')}`);
        const sonMl = await satisHareketSatirlari(odoo.so.id);
        for (const [i, a] of adimlar.entries()) if (a.yeni) { const ms = sonMl.filter((x) => x.productId === a.yeni!.productId); let k = a.yeni.qty; const sec: string[] = []; for (const m of [...ms].reverse()) { if (k <= 0.001) break; if (!sec.includes(m.lotAdi)) sec.push(m.lotAdi); k -= m.qty; } if (sec.length) teslimLot.set(i, sec.join(', ')); }
        yapilan.push('yeni ürünler teslim edildi');
      }
      // 5) fatura
      if (odoo.fatura) {
        const f = odoo.fatura;
        const [once] = (await execute('account.move', 'read', [[f.id], ['amount_total']], TUM)) as any[];
        const komut: unknown[] = [];
        let odooFark = 0;
        for (const [i, a] of adimlar.entries()) {
          if (a.tip === 'CIKAR' && a.eski?.fs) { komut.push([2, a.eski.fs.id]); odooFark -= Number(a.eski.fs.price_total); }
          if (a.tip === 'DEGISTIR' && a.yeni) {
            const vals = { product_id: a.yeni.productId, name: a.yeni.ad, quantity: a.yeni.qty, price_unit: a.yeni.priceUnit, discount: a.yeni.discountPct, ...(a.yeni.taxId ? { tax_ids: [[6, 0, [a.yeni.taxId]]] } : {}), sale_line_ids: [[6, 0, [yeniSoSatir.get(i)]]] };
            if (a.eski?.fs) { komut.push([1, a.eski.fs.id, vals]); odooFark -= Number(a.eski.fs.price_total); } else komut.push([0, 0, vals]);
            odooFark += a.yeni.lineTotal;
          }
          if (a.tip === 'EKLE' && a.yeni) {
            komut.push([0, 0, { product_id: a.yeni.productId, name: a.yeni.ad, quantity: a.yeni.qty, price_unit: a.yeni.priceUnit, discount: a.yeni.discountPct, ...(a.yeni.taxId ? { tax_ids: [[6, 0, [a.yeni.taxId]]] } : {}), sale_line_ids: [[6, 0, [yeniSoSatir.get(i)]]] }]);
            odooFark += a.yeni.lineTotal;
          }
        }
        await cagir('account.move', 'button_draft', [[f.id]], sirketCtx(f.company_id[0]));
        if (komut.length) await cagir('account.move', 'write', [[f.id], { invoice_line_ids: komut }], sirketCtx(f.company_id[0]));
        await cagir('account.move', 'action_post', [[f.id]], sirketCtx(f.company_id[0]));
        const [son] = (await execute('account.move', 'read', [[f.id], ['state', 'amount_total']], TUM)) as any[];
        const beklenen = yuvarla(Number(once.amount_total) + odooFark);
        const tolerans = 0.05 + adimlar.reduce((s, a) => s + (a.yeni ? a.yeni.unitPrice * a.yeni.qty * 0.00005 : 0), 0);
        if (son.state !== 'posted') throw new Error('fatura yeniden onaylanamadı (taslakta kaldı)');
        if (Math.abs(Number(son.amount_total) - beklenen) > tolerans) throw new Error(`fatura toplamı beklenen ${beklenen}, Odoo ${son.amount_total}`);
        yapilan.push(`fatura ${f.name} yeni toplam ${son.amount_total}`);
        // fark tahsilatları
        const sirket = await faturaSirketi(f.id); const alacak = await faturaAlacakHesabi(f.id);
        const ac = async (tur: PaymentType, tutar: number, gun: string, bankAd: string | null, not: string) => {
          const yev = await tahsilatYevmiyesi(sirket, tur);
          return odooTahsilatOlustur({ companyId: yev.companyId, journalId: yev.journalId, partnerId: odoo.so.partner_id[0], amount: tutar, date: gun, alacakHesapId: yev.yedek ? null : alacak, ref: `POS ${tur === PaymentType.TRANSFER ? 'HAVALE' : tur}${bankAd ? ' ' + bankAd : ''} - ${saleId} (${not})` });
        };
        if (azalt?.odoo) {
          await odooTahsilatIptal(azalt.odoo.id, azalt.odoo.company_id[0]);
          yapilan.push(`${azalt.odoo.name} iptal`);
          if (azalt.yeniTutar > 0) { const bankAd = azalt.pay.bankId ? (await prisma.bank.findUnique({ where: { id: azalt.pay.bankId } }))?.name ?? null : null; const id = await ac(azalt.pay.paymentType, azalt.yeniTutar, azalt.odoo.date, bankAd, 'kalem düzeltme, düşürüldü'); yapilan.push(`yerine #${id}`); }
        }
        if (ekle && ekle.tur !== PaymentType.OPEN_ACCOUNT) { const id = await ac(ekle.tur, ekle.tutar, gunTR(ekle.an), ekle.bankAd, 'kalem düzeltme farkı'); yapilan.push(`fark tahsilatı #${id}`); }
        const h = await tumTahsilatlariBagla(saleId, f);
        if (h.length) yapilan.push(`UYARI bağlanamayan tahsilat: ${h.join('; ')}`);
      }
      if (kilitAcildi) { await siparisKilitle(odoo.so.id, soCid); kilitAcildi = false; yapilan.push('sipariş yeniden kilitlendi'); }
    }
  } catch (e) {
    if (kilitAcildi && odoo.so) { try { await siparisKilitle(odoo.so.id, soCid); yapilan.push('sipariş yeniden kilitlendi'); } catch { yapilan.push('sipariş KİLİTLENEMEDİ'); } }
    const m = (e as Error).message;
    await yarimKaydet(m);
    throw mudahaleHatasi(yapilan.length
      ? `YARIM KALDI — Odoo adımı başarısız: ${m}. Yapılanlar: ${yapilan.join(' | ')}. POS'a dokunulmadı. Bu ekranı kapatıp bana bildirin.`
      : `Odoo adımı başarısız, hiçbir şey değiştirilmedi: ${m}`);
  }

  // POS
  try {
    const placeholder = await prisma.product.findFirst({ where: { name: '__ODOO_PLACEHOLDER__' } });
    await prisma.$transaction(async (tx) => {
      const ornekDurum = (await tx.saleItem.findFirst({ where: { saleId, status: { not: 'VOID' } } }))?.status ?? 'DELIVERED';
      for (const [i, a] of adimlar.entries()) {
        if (a.tip === 'CIKAR') await tx.saleItem.update({ where: { id: a.eski!.item.id }, data: { status: 'VOID' } });
        const y = a.yeni;
        if (!y) continue;
        const veri = {
          odooProductId: String(y.productId), odooProductName: y.posAd, odooCategoryId: y.categId, lotNo: teslimLot.get(i) ?? y.lotAd,
          unitPrice: new Prisma.Decimal(y.unitPrice), discount: new Prisma.Decimal(y.discount), taxRate: new Prisma.Decimal(y.taxRate),
          taxAmount: new Prisma.Decimal(y.taxAmount), lineTotal: new Prisma.Decimal(y.lineTotal),
        };
        if (a.tip === 'DEGISTIR') await tx.saleItem.update({ where: { id: a.eski!.item.id }, data: { ...veri, ...(placeholder ? { productId: placeholder.id } : {}) } });
        if (a.tip === 'EKLE') {
          if (!placeholder) throw new Error('Odoo yer tutucu ürünü bulunamadı');
          await tx.saleItem.create({ data: { saleId, productId: placeholder.id, qty: y.qty, status: ornekDurum === 'VOID' ? 'DELIVERED' : ornekDurum, ...veri } });
        }
      }
      const tum = await tx.saleItem.findMany({ where: { saleId, status: { not: 'VOID' } } });
      let gross = new Prisma.Decimal(0); let disc = new Prisma.Decimal(0); let tax = new Prisma.Decimal(0);
      for (const k of tum) { gross = gross.plus(k.unitPrice.times(k.qty)); disc = disc.plus(k.discount); tax = tax.plus(k.taxAmount); }
      await tx.sale.update({ where: { id: saleId }, data: { grossTotal: gross, discountTotal: disc, netTotal: gross.minus(disc), taxTotal: tax } });
      const not = `${gunTR(new Date())} kalem düzeltme (${sebep})`.slice(0, 300);
      if (ekle) {
        await tx.payment.create({ data: { saleId, paymentType: ekle.tur, bankId: ekle.bankId, posDeviceId: ekle.posDeviceId, installment: ekle.taksit, grossAmount: new Prisma.Decimal(ekle.tutar), commissionRate: ekle.komisyonOran != null ? new Prisma.Decimal(ekle.komisyonOran) : null, commissionAmount: ekle.komisyonTutar != null ? new Prisma.Decimal(ekle.komisyonTutar) : null, netAmount: new Prisma.Decimal(ekle.net), createdAt: ekle.an, aciklama: not, createdByUserId: userId } });
        if (ekle.tur === PaymentType.CASH && ekle.shift) await tx.cashMovement.create({ data: { branchId: ekle.shift.branchId, shiftId: ekle.shift.id, userId: sale.userId, type: CashMovementType.CASH_IN, amount: new Prisma.Decimal(ekle.tutar), description: `SALE_CASH_PAYMENT:${saleId}`, createdAt: ekle.an } });
      }
      if (azalt) {
        if (azalt.yeniTutar > 0) await tx.payment.update({ where: { id: azalt.pay.id }, data: { grossAmount: new Prisma.Decimal(azalt.yeniTutar), netAmount: new Prisma.Decimal(azalt.yeniNet), ...(azalt.yeniKomTutar != null ? { commissionAmount: new Prisma.Decimal(azalt.yeniKomTutar) } : {}), aciklama: `${azalt.pay.aciklama ? azalt.pay.aciklama + ' | ' : ''}${not}`.slice(0, 1000) } });
        else await tx.payment.delete({ where: { id: azalt.pay.id } });
        if (azalt.hareket) { if (azalt.yeniTutar > 0) await tx.cashMovement.update({ where: { id: azalt.hareket.id }, data: { amount: new Prisma.Decimal(azalt.yeniTutar) } }); else await tx.cashMovement.delete({ where: { id: azalt.hareket.id } }); }
      }
      await vardiyalariUygula(tx, p.vardiya);
      const son = await tx.payment.findMany({ where: { saleId } });
      const sgk = yuvarla(son.filter((x) => x.paymentType === PaymentType.SGK).reduce((s, x) => s + Number(x.grossAmount), 0));
      const vakif = yuvarla(son.filter((x) => x.paymentType === PaymentType.VAKIF).reduce((s, x) => s + Number(x.grossAmount), 0));
      await tx.sale.update({ where: { id: saleId }, data: { sgkAmount: sgk > 0 ? new Prisma.Decimal(sgk) : null, prescriptionAmount: vakif > 0 ? new Prisma.Decimal(vakif) : null } });
      await tx.auditLog.create({ data: { userId, action: 'MUDAHALE_KALEM', entity: 'Sale', entityId: saleId, payload: {
        saleId, sebep, fark: p.fark, odoo: yapilan,
        islemler: adimlar.map((a, i) => ({ tip: a.tip, eski: a.eski ? { itemId: a.eski.item.id, ad: a.eski.ad, odooProductId: a.eski.item.odooProductId, lotNo: a.eski.item.lotNo, unitPrice: a.eski.item.unitPrice.toString(), discount: a.eski.item.discount.toString(), lineTotal: a.eski.item.lineTotal.toString(), qty: a.eski.item.qty, iadeLot: a.eski.mls.map((m) => m.lotAdi).join(', ') || null } : null, yeni: a.yeni ? { qty: a.yeni.qty, productId: a.yeni.productId, ad: a.yeni.posAd, lot: teslimLot.get(i) ?? a.yeni.lotAd, lineTotal: a.yeni.lineTotal, soSatir: yeniSoSatir.get(i) ?? null } : null })),
        eskiToplam: { gross: sale.grossTotal.toString(), discount: sale.discountTotal.toString(), net: sale.netTotal.toString(), tax: sale.taxTotal.toString() },
        ozet: p.satirlar,
      } } });
    });
  } catch (e) {
    await yarimKaydet(`POS yazılamadı: ${(e as Error).message}`);
    throw mudahaleHatasi(`Odoo tamamlandı ama POS kaydı yazılamadı: ${(e as Error).message}. Yapılanlar: ${yapilan.join(' | ')}. Bana bildirin.`);
  }
  return { ok: true, satirlar: p.satirlar, uyarilar: p.uyarilar, odoo: yapilan };
}
