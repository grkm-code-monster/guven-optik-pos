/**
 * 15.12.2026 — Servis Kaydı 2b: arızalı ESKİ ürünün (gözlük) stok ve ÜTS hareketleri.
 *
 * Kullanıcı kararları (15.12.2026):
 *  - Her mağazanın kendi GARANTİ deposu: Odoo'da "<GVNx>-GARANTI" adlı, TRANSIT türünde lokasyon (şirketin depo
 *    görünümü altında). Transit olduğu için Stok Durumu / Stok Kontrol / etiket / sayım ekranlarında görünmez ve
 *    stok değerine girmez (müşteriden geri gelen arızalı ürün zaten satılmış maldır). Lokasyonlar ayrı komutla açılır.
 *  - Sistemde kartı olan ürün karttan / barkod / ÜTS ile seçilir → Odoo stok hareketi yapılır.
 *    Kaydı yeni sisteme hiç girilmemiş ürün ELLE yazılır (marka/model/renk/ölçü/ÜTS) → stok hareketi yok, sadece takip + ÜTS.
 *  - ÜTS bildirimleri butona basınca otomatik gider; hata olursa kayıtta uyarı kalır (işlemi durdurmaz).
 *
 * İşlemler (sırayla):
 *  MUSTERIDEN_ALINDI   Müşteriler → <şube>-GARANTI (giriş)       · ÜTS: tüketiciden iade alma
 *  FIRMAYA_GONDERILDI  <şube>-GARANTI → Tedarikçiler (çıkış)      · ÜTS: firmaya verme (firmanın ÜTS kurum no'su varsa)
 *  MUSTERIYE_IADE      (firma reddetti) GARANTI → Müşteriler       · ÜTS: tüketiciye verme
 *                      firmaya gönderilmişse önce Tedarikçiler → GARANTI (geri geliş) yapılır.
 */
import { Role } from '@prisma/client'
import { prisma } from '../../database/prisma'
import type { JwtPayload } from '../auth/auth.types'
import { execute, ODOO_ALL_COMPANY_IDS } from '../odoo/odoo.service'
import { getCompanyIdFromBranchCode, LOKASYON_ID_MAP } from '../odoo/odooLocations'
import { allCompaniesValidateKwargs } from '../odoo/odoo-delivery.util'
import { parseGs1DataMatrix, utsKosullari, veyaDomain } from '../odoo/gs1-parser.util'
import { bildirimOlusturVeGonder } from '../uts/uts.service'
import { WarrantyError } from './warranty.service'

const db = prisma as any
const TUM = { context: { allowed_company_ids: [...ODOO_ALL_COMPANY_IDS], active_test: false } }
const MERKEZ: Role[] = [Role.ADMIN, Role.WAREHOUSE_MANAGER, Role.REGIONAL_MANAGER]
const merkezMi = (u: JwtPayload) => MERKEZ.includes(u.role)
const MUSTERILER = 5 // Partners/Customers
const TEDARIKCILER = 4 // Partners/Vendors

export const ESKI_ISLEMLER = ['MUSTERIDEN_ALINDI', 'FIRMAYA_GONDERILDI', 'MUSTERIYE_IADE'] as const
export type EskiIslem = (typeof ESKI_ISLEMLER)[number]

export type EskiHareket = { islem: EskiIslem | 'FIRMADAN_GERI'; at: string; userAdi: string | null; odoo: string | null; uts: string | null; hata: string | null }

const m2o = (v: unknown): number | null => (Array.isArray(v) ? Number(v[0]) : typeof v === 'number' ? v : null)

/** "<GVNx>-GARANTI" transit lokasyonu (ayrı komutla açılır) */
export async function garantiLokasyonu(subeKodu: string): Promise<{ id: number; companyId: number }> {
  const companyId = getCompanyIdFromBranchCode(subeKodu)
  const r = (await execute('stock.location', 'search_read', [[['name', '=', `${subeKodu}-GARANTI`], ['usage', '=', 'transit'], ['active', '=', true]]], { fields: ['id', 'company_id'], limit: 1, ...TUM })) as any[]
  if (!r.length) throw new WarrantyError(400, `${subeKodu} için GARANTİ deposu henüz açılmamış (merkeze bildirin).`, 'GARANTI_DEPO_YOK')
  return { id: r[0].id, companyId: m2o(r[0].company_id) ?? companyId }
}

/** Eski ürün seçimi için arama: barkod / ÜTS karekodu / ürün adı / iç kod */
export async function eskiUrunAra(q: string) {
  const k = String(q ?? '').trim()
  if (k.length < 3) return []
  const gs1 = parseGs1DataMatrix(k)
  const sonuc = new Map<string, { productId: number; ad: string; barkod: string | null; lotId: number | null; lotAdi: string | null; uts: string | null }>()
  const lots = (await execute('stock.lot', 'search_read', [veyaDomain([['name', '=', k], ...utsKosullari(k, '=')])], { fields: ['id', 'name', 'product_id', 'x_uts_kodu'], limit: 5, ...TUM })) as any[]
  for (const l of lots) {
    const pid = m2o(l.product_id)
    if (pid) sonuc.set(`${pid}|${l.id}`, { productId: pid, ad: String(l.product_id[1]), barkod: null, lotId: l.id, lotAdi: l.name, uts: l.x_uts_kodu || null })
  }
  const terimler = gs1?.gtin13 ? [gs1.gtin13, gs1.gtin14] : [k]
  const dom = veyaDomain(terimler.flatMap((t) => [['barcode', '=', t], ['default_code', '=', t]]).concat(gs1 ? [] : [['name', 'ilike', k]]))
  const ps = (await execute('product.product', 'search_read', [dom], { fields: ['id', 'display_name', 'barcode'], limit: 15, ...TUM })) as any[]
  for (const p of ps) if (![...sonuc.values()].some((x) => x.productId === p.id)) sonuc.set(`${p.id}|`, { productId: p.id, ad: p.display_name, barkod: p.barcode || null, lotId: null, lotAdi: null, uts: gs1 ? k : null })
  return [...sonuc.values()].slice(0, 15)
}

/** Satış kaleminden: o satışla müşteriye teslim edilen lot */
async function satisLotu(saleItemId: string | null): Promise<{ productId: number; lotId: number | null; ad: string; uts: string | null } | null> {
  if (!saleItemId) return null
  const it = await prisma.saleItem.findUnique({ where: { id: saleItemId }, select: { odooProductId: true, odooProductName: true, lotNo: true, sale: { select: { odooSaleOrderId: true, branchId: true } } } })
  const pid = Number(it?.odooProductId)
  if (!it || !Number.isFinite(pid) || pid <= 0) return null
  let lot: any = null
  if (it.sale.odooSaleOrderId) {
    const ml = (await execute('stock.move.line', 'search_read', [[['picking_id.sale_id', '=', it.sale.odooSaleOrderId], ['product_id', '=', pid], ['state', '=', 'done'], ['lot_id', '!=', false]]], { fields: ['lot_id'], limit: 1, ...TUM })) as any[]
    if (ml[0]) lot = (await execute('stock.lot', 'read', [[m2o(ml[0].lot_id)]], { fields: ['id', 'name', 'x_uts_kodu'], ...TUM }))[0]
  }
  if (!lot && it.lotNo) lot = ((await execute('stock.lot', 'search_read', [[['product_id', '=', pid], '|', ['name', '=', it.lotNo], ['x_uts_kodu', '=', it.lotNo]]], { fields: ['id', 'name', 'x_uts_kodu'], limit: 1, ...TUM })) as any[])[0]
  return { productId: pid, lotId: lot?.id ?? null, ad: it.odooProductName ?? 'Ürün', uts: lot?.x_uts_kodu || null }
}

/** Tek kalem Odoo hareketi: depo giriş (incoming) ya da çıkış (outgoing) tipiyle, lotlu ise lotla; zorla tamamlanır */
async function odooHareket(g: { companyId: number; kaynak: number; hedef: number; tur: 'incoming' | 'outgoing'; productId: number; lotId: number | null; ref: string }): Promise<string> {
  const { companyId: cid } = g
  const kw = allCompaniesValidateKwargs(cid)
  const wh = ((await execute('stock.warehouse', 'search_read', [[['company_id', '=', cid]]], { fields: ['id', 'in_type_id', 'out_type_id'], limit: 1 }, cid)) as any[])[0]
  if (!wh) throw new Error('şirketin deposu bulunamadı')
  const [prod] = (await execute('product.product', 'read', [[g.productId]], { fields: ['uom_id', 'tracking', 'display_name'], ...TUM })) as any[]
  if (!prod) throw new Error(`ürün #${g.productId} bulunamadı`)
  if (prod.tracking !== 'none' && !g.lotId) throw new Error('lot takipli ürünün lotu belirlenemedi')
  const pickingId = Number(await execute('stock.picking', 'create', [{
    picking_type_id: m2o(g.tur === 'incoming' ? wh.in_type_id : wh.out_type_id),
    location_id: g.kaynak, location_dest_id: g.hedef, origin: g.ref, company_id: cid,
    move_ids: [[0, 0, { name: g.ref, product_id: g.productId, product_uom_qty: 1, product_uom: m2o(prod.uom_id), location_id: g.kaynak, location_dest_id: g.hedef, company_id: cid }]],
  }], kw, cid))
  await execute('stock.picking', 'action_confirm', [[pickingId]], kw, cid)
  const [pk] = (await execute('stock.picking', 'read', [[pickingId]], { fields: ['name', 'move_ids'] }, cid)) as any[]
  const [mv] = (await execute('stock.move', 'read', [pk.move_ids], { fields: ['id', 'move_line_ids'] }, cid)) as any[]
  if (mv.move_line_ids?.length) await execute('stock.move.line', 'unlink', [mv.move_line_ids], kw, cid)
  await execute('stock.move.line', 'create', [{
    move_id: mv.id, picking_id: pickingId, product_id: g.productId, product_uom_id: m2o(prod.uom_id),
    location_id: g.kaynak, location_dest_id: g.hedef, quantity: 1, picked: true, ...(g.lotId && prod.tracking !== 'none' ? { lot_id: g.lotId } : {}),
  }], kw, cid)
  await execute('stock.move', 'write', [[mv.id], { picked: true }], kw, cid)
  await execute('stock.picking', 'button_validate', [[pickingId]], kw, cid)
  const [son] = (await execute('stock.picking', 'read', [[pickingId]], { fields: ['state'] }, cid)) as any[]
  if (son?.state !== 'done') throw new Error(`Odoo belgesi ${pk.name} tamamlanmadı (durum ${son?.state})`)
  return pk.name as string
}

function utsKalemi(uts: string | null) {
  const p = uts ? parseGs1DataMatrix(uts) : null
  if (!p?.gtin14 || (!p.serial && !p.lot)) return null
  return { barkod: p.gtin14, seriNo: p.serial ?? null, lotNo: p.lot ?? null, adet: 1 }
}

async function utsGonder(tip: 'TUKETICIDEN_IADE' | 'VERME' | 'TUKETICIYE_VERME' | 'ALMA', branchId: string, belgeNo: string, uts: string | null, karsi: { ad?: string; kurumNo?: string | null; vkn?: string | null }): Promise<{ uts: string | null; hata: string | null }> {
  const k = utsKalemi(uts)
  if (!k) return { uts: null, hata: uts ? 'ÜTS kodu çözülemedi — bildirim yapılmadı' : 'ÜTS kodu yok — bildirim yapılmadı' }
  const r = await bildirimOlusturVeGonder({ tip, branchId, belgeNo, karsiTaraf: { ad: karsi.ad, kurumNo: karsi.kurumNo ?? undefined, vkn: karsi.vkn ?? undefined } as any, hemenGonder: true, kalemler: [k] })
  return r.gonderildi ? { uts: `ÜTS ${tip} gönderildi`, hata: null } : { uts: null, hata: `ÜTS ${tip} gönderilemedi: ${r.hata ?? ''} (UTS Yönetimi'nde bekliyor)` }
}

export type EskiUrunGirdi = { productId?: number | null; lotId?: number | null; uts?: string | null; manuel?: { marka?: string; model?: string; renk?: string; olcu?: string } | null }

/** Eski ürünü belirle (işlem yapılmadan önce). Kartlı: productId (+lotId); kartsız: manuel alanlar. */
export async function eskiUrunAyarla(user: JwtPayload, id: string, g: EskiUrunGirdi) {
  const c = await db.warrantyClaim.findUnique({ where: { id } })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  if (!merkezMi(user) && (c.branchId !== user.branchId || c.kaynak === 'ATOLYE')) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
  if (c.eskiUrunDurum) throw new WarrantyError(400, 'Eski ürün için işlem başlamış; ürün değiştirilemez (merkeze sorun).', 'INVALID_TRANSITION')
  const uts = g.uts?.trim() || null
  if (g.productId) {
    const [p] = (await execute('product.product', 'read', [[Number(g.productId)]], { fields: ['display_name', 'tracking'], ...TUM })) as any[]
    if (!p) throw new WarrantyError(400, 'Ürün kartı bulunamadı.', 'VALIDATION')
    let lotId = g.lotId ? Number(g.lotId) : null
    let lotUts: string | null = null
    if (lotId) {
      const [l] = (await execute('stock.lot', 'read', [[lotId]], { fields: ['product_id', 'x_uts_kodu'], ...TUM })) as any[]
      if (!l || m2o(l.product_id) !== Number(g.productId)) throw new WarrantyError(400, 'Lot bu ürüne ait değil.', 'VALIDATION')
      lotUts = l.x_uts_kodu || null
    }
    await db.warrantyClaim.update({ where: { id }, data: { eskiUrunProductId: Number(g.productId), eskiUrunLotId: lotId, eskiUrunAd: p.display_name, eskiUrunUts: uts ?? lotUts, eskiUrunManuel: false } })
  } else {
    const m = g.manuel ?? {}
    const ad = [m.marka, m.model, m.renk, m.olcu].map((x) => (x ?? '').trim()).filter(Boolean).join(' ')
    if (!ad && !uts) throw new WarrantyError(400, 'Ürünü seçin ya da marka / model yazın.', 'VALIDATION')
    await db.warrantyClaim.update({ where: { id }, data: { eskiUrunProductId: null, eskiUrunLotId: null, eskiUrunAd: ad || 'Elle yazılan ürün', eskiUrunUts: uts, eskiUrunManuel: true } })
  }
}

/** Eski ürün işlemi: Odoo stok hareketi (kartlıysa) + ÜTS bildirimi; her adım kayıt geçmişine yazılır */
export async function eskiUrunIslem(user: JwtPayload, id: string, islem: EskiIslem, g: { disFirmaId?: string | null } = {}) {
  if (!ESKI_ISLEMLER.includes(islem)) throw new WarrantyError(400, 'İşlem geçersiz.', 'VALIDATION')
  const c = await db.warrantyClaim.findUnique({ where: { id }, include: { customer: true } })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  if (!merkezMi(user) && (c.branchId !== user.branchId || c.kaynak === 'ATOLYE')) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
  const durum: string | null = c.eskiUrunDurum ?? null
  const izinli: Record<EskiIslem, Array<string | null>> = {
    MUSTERIDEN_ALINDI: [null],
    FIRMAYA_GONDERILDI: ['MUSTERIDEN_ALINDI'],
    MUSTERIYE_IADE: ['MUSTERIDEN_ALINDI', 'FIRMAYA_GONDERILDI'],
  }
  if (!izinli[islem].includes(durum)) throw new WarrantyError(400, `Bu adım şu an yapılamaz (eski ürün durumu: ${durum ?? 'müşteride'}).`, 'INVALID_TRANSITION')

  // ürün belirlenmemişse satıştan almayı dene
  if (!c.eskiUrunProductId && !c.eskiUrunManuel) {
    const s = await satisLotu(c.saleItemId)
    if (!s) throw new WarrantyError(400, 'Önce eski ürünü seçin (kart / barkod / ÜTS) ya da elle yazın.', 'ESKI_URUN_YOK')
    await db.warrantyClaim.update({ where: { id }, data: { eskiUrunProductId: s.productId, eskiUrunLotId: s.lotId, eskiUrunAd: s.ad, eskiUrunUts: c.eskiUrunUts ?? s.uts, eskiUrunManuel: false } })
    Object.assign(c, { eskiUrunProductId: s.productId, eskiUrunLotId: s.lotId, eskiUrunAd: s.ad, eskiUrunUts: c.eskiUrunUts ?? s.uts, eskiUrunManuel: false })
  }
  const branch = c.branchId ? await prisma.branch.findUnique({ where: { id: c.branchId }, select: { id: true, code: true } }) : null
  if (!branch?.code || !LOKASYON_ID_MAP[branch.code]) throw new WarrantyError(400, 'Kaydın mağazası belirlenemedi.', 'VALIDATION')
  const kartli = !!c.eskiUrunProductId && !c.eskiUrunManuel

  let disFirma: { ad: string; kurumNo: string | null; vkn: string | null } | null = null
  if (islem === 'FIRMAYA_GONDERILDI' && g.disFirmaId) {
    const f = await prisma.utsDisFirma.findUnique({ where: { id: g.disFirmaId } })
    if (f) disFirma = { ad: f.ad, kurumNo: f.kurumNo, vkn: f.vkn }
  }

  const kullanici = await prisma.user.findUnique({ where: { id: user.userId }, select: { name: true } })
  const hareketler: EskiHareket[] = Array.isArray(c.eskiUrunHareketleri) ? [...c.eskiUrunHareketleri] : []
  const ekle = (h: Omit<EskiHareket, 'at' | 'userAdi'>) => hareketler.push({ ...h, at: new Date().toISOString(), userAdi: kullanici?.name ?? null })
  const ref = `${c.claimNo} ${islem === 'MUSTERIDEN_ALINDI' ? 'müşteriden geri alındı' : islem === 'FIRMAYA_GONDERILDI' ? 'firmaya gönderildi' : 'müşteriye geri verildi'}`

  // 1) Odoo stok hareketi (yalnız kartlı ürün). Hata → işlem DURUR (stok tutarsız kalmasın).
  let odooNot: string | null = kartli ? null : 'kaydı olmayan ürün — stok hareketi yok'
  if (kartli) {
    const gl = await garantiLokasyonu(branch.code)
    try {
      // lot takipli ürünün lotu bilinmiyorsa kayda özel lot açılır (ÜTS kodu yazılır)
      if (!c.eskiUrunLotId) {
        const [p] = (await execute('product.product', 'read', [[c.eskiUrunProductId]], { fields: ['tracking'], ...TUM })) as any[]
        if (p && p.tracking !== 'none') {
          const lotId = Number(await execute('stock.lot', 'create', [{ name: `${c.claimNo}-ESKI`, product_id: c.eskiUrunProductId, company_id: gl.companyId, ...(c.eskiUrunUts ? { x_uts_kodu: c.eskiUrunUts } : {}) }], {}, gl.companyId))
          await db.warrantyClaim.update({ where: { id }, data: { eskiUrunLotId: lotId } })
          c.eskiUrunLotId = lotId
        }
      }
      if (islem === 'MUSTERIDEN_ALINDI') {
        odooNot = await odooHareket({ companyId: gl.companyId, kaynak: MUSTERILER, hedef: gl.id, tur: 'incoming', productId: c.eskiUrunProductId, lotId: c.eskiUrunLotId, ref })
      } else if (islem === 'FIRMAYA_GONDERILDI') {
        odooNot = await odooHareket({ companyId: gl.companyId, kaynak: gl.id, hedef: TEDARIKCILER, tur: 'outgoing', productId: c.eskiUrunProductId, lotId: c.eskiUrunLotId, ref })
      } else {
        if (durum === 'FIRMAYA_GONDERILDI') {
          const geri = await odooHareket({ companyId: gl.companyId, kaynak: TEDARIKCILER, hedef: gl.id, tur: 'incoming', productId: c.eskiUrunProductId, lotId: c.eskiUrunLotId, ref: `${c.claimNo} firmadan geri geldi` })
          ekle({ islem: 'FIRMADAN_GERI', odoo: geri, uts: null, hata: null })
          // ara durum kaydedilir: sonraki adım hata verirse tekrar denemede geri geliş ikinci kez yapılmaz
          await db.warrantyClaim.update({ where: { id }, data: { eskiUrunDurum: 'MUSTERIDEN_ALINDI', eskiUrunHareketleri: hareketler } })
        }
        odooNot = await odooHareket({ companyId: gl.companyId, kaynak: gl.id, hedef: MUSTERILER, tur: 'outgoing', productId: c.eskiUrunProductId, lotId: c.eskiUrunLotId, ref })
      }
    } catch (e) {
      await db.warrantyClaim.update({ where: { id }, data: { eskiUrunHareketleri: hareketler } })
      throw new WarrantyError(400, `Odoo stok hareketi yapılamadı: ${e instanceof Error ? e.message : String(e)}`, 'ODOO_HATA')
    }
  }

  // 2) ÜTS (otomatik; hata işlemi durdurmaz, kayıtta uyarı kalır)
  let uts: { uts: string | null; hata: string | null }
  try {
    const belge = `${c.claimNo}-${islem === 'MUSTERIDEN_ALINDI' ? 'IADE' : islem === 'FIRMAYA_GONDERILDI' ? 'FIRMA' : 'GERI'}`
    if (islem === 'MUSTERIDEN_ALINDI') uts = await utsGonder('TUKETICIDEN_IADE', branch.id, belge, c.eskiUrunUts, { ad: c.customer?.name })
    else if (islem === 'FIRMAYA_GONDERILDI') {
      uts = disFirma?.kurumNo || disFirma?.vkn
        ? await utsGonder('VERME', branch.id, belge, c.eskiUrunUts, disFirma)
        : { uts: null, hata: 'Firmanın ÜTS kurum no’su seçilmedi — firmaya verme bildirimi yapılmadı' }
    } else uts = await utsGonder('TUKETICIYE_VERME', branch.id, belge, c.eskiUrunUts, { ad: c.customer?.name })
  } catch (e) {
    uts = { uts: null, hata: `ÜTS hatası: ${e instanceof Error ? e.message : String(e)}` }
  }
  ekle({ islem, odoo: odooNot, uts: uts.uts, hata: uts.hata })

  await db.warrantyClaim.update({
    where: { id },
    data: { eskiUrunDurum: islem, eskiUrunHareketleri: hareketler, ...(islem === 'FIRMAYA_GONDERILDI' && disFirma && !c.supplierName ? { supplierName: disFirma.ad } : {}) },
  })
}

/** ÜTS dış firma listesi (firmaya gönderimde seçmek için) */
export async function utsDisFirmalar() {
  return prisma.utsDisFirma.findMany({ where: { aktif: true }, select: { id: true, ad: true, kurumNo: true, vkn: true }, orderBy: { ad: 'asc' } })
}

/* ------------------------------------------------------------------------------------------------
 * 16.12.2026 — Garanti değişimi: firmanın gönderdiği YENİ ürün.
 * Kullanıcı kararları: yeni ürün SERVİS KAYDINDAN girer (GARANTİ deposuna, ÜTS alma otomatik);
 * müşteriye FATURASIZ 0 TL teslim edilir (satış/fatura yok, kasa/ciro etkilenmez, ÜTS tüketiciye verme otomatik).
 *  FIRMADAN_GELDI     Tedarikçiler → <şube>-GARANTI (giriş)   · ÜTS: firmadan alma (firmanın kurum no'su seçildiyse)
 *  MUSTERIYE_VERILDI  <şube>-GARANTI → Müşteriler (çıkış)     · ÜTS: tüketiciye verme
 * Lot takipli üründe kayda özel lot açılır: "<SRV no>-YENI" (okutulan ÜTS kodu lota yazılır).
 * ---------------------------------------------------------------------------------------------- */
export const YENI_ISLEMLER = ['FIRMADAN_GELDI', 'MUSTERIYE_VERILDI'] as const
export type YeniIslem = (typeof YENI_ISLEMLER)[number]

export async function yeniUrunIslem(user: JwtPayload, id: string, islem: YeniIslem, g: { productId?: number | null; uts?: string | null; disFirmaId?: string | null } = {}) {
  if (!YENI_ISLEMLER.includes(islem)) throw new WarrantyError(400, 'İşlem geçersiz.', 'VALIDATION')
  const c = await db.warrantyClaim.findUnique({ where: { id }, include: { customer: true } })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  if (!merkezMi(user) && (c.branchId !== user.branchId || c.kaynak === 'ATOLYE')) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
  const durum: string | null = c.yeniUrunDurum ?? null
  if (islem === 'FIRMADAN_GELDI' && durum !== null) throw new WarrantyError(400, 'Yeni ürün zaten girilmiş.', 'INVALID_TRANSITION')
  if (islem === 'MUSTERIYE_VERILDI' && durum !== 'FIRMADAN_GELDI') throw new WarrantyError(400, 'Önce firmadan gelen yeni ürünü girin.', 'INVALID_TRANSITION')
  const branch = c.branchId ? await prisma.branch.findUnique({ where: { id: c.branchId }, select: { id: true, code: true } }) : null
  if (!branch?.code || !LOKASYON_ID_MAP[branch.code]) throw new WarrantyError(400, 'Kaydın mağazası belirlenemedi.', 'VALIDATION')
  const gl = await garantiLokasyonu(branch.code)

  const kullanici = await prisma.user.findUnique({ where: { id: user.userId }, select: { name: true } })
  const hareketler: EskiHareket[] = Array.isArray(c.yeniUrunHareketleri) ? [...c.yeniUrunHareketleri] : []
  const ekle = (h: { islem: string; odoo: string | null; uts: string | null; hata: string | null }) => hareketler.push({ ...(h as any), at: new Date().toISOString(), userAdi: kullanici?.name ?? null })

  if (islem === 'FIRMADAN_GELDI') {
    const productId = Number(g.productId)
    if (!Number.isFinite(productId) || productId <= 0) throw new WarrantyError(400, 'Firmadan gelen yeni ürünü seçin (barkod / ÜTS / ad ile arayın).', 'VALIDATION')
    const [p] = (await execute('product.product', 'read', [[productId]], { fields: ['display_name', 'tracking'], ...TUM })) as any[]
    if (!p) throw new WarrantyError(400, 'Ürün kartı bulunamadı.', 'VALIDATION')
    const uts = g.uts?.trim() || null
    if (uts) {
      const var_ = (await execute('stock.lot', 'search_read', [veyaDomain(utsKosullari(uts, '='))], { fields: ['name'], limit: 1, ...TUM })) as any[]
      if (var_.length) throw new WarrantyError(400, `Bu ÜTS kodu sistemde zaten kayıtlı (lot ${var_[0].name}).`, 'UTS_MUKERRER')
    }
    let disFirma: { ad: string; kurumNo: string | null; vkn: string | null } | null = null
    if (g.disFirmaId) {
      const f = await prisma.utsDisFirma.findUnique({ where: { id: g.disFirmaId } })
      if (f) disFirma = { ad: f.ad, kurumNo: f.kurumNo, vkn: f.vkn }
    }
    let lotId: number | null = null
    let odooNot: string
    try {
      if (p.tracking !== 'none') {
        lotId = Number(await execute('stock.lot', 'create', [{ name: `${c.claimNo}-YENI`, product_id: productId, company_id: gl.companyId, ...(uts ? { x_uts_kodu: uts } : {}) }], {}, gl.companyId))
      }
      odooNot = await odooHareket({ companyId: gl.companyId, kaynak: TEDARIKCILER, hedef: gl.id, tur: 'incoming', productId, lotId, ref: `${c.claimNo} garanti değişimi — firmadan yeni ürün` })
    } catch (e) {
      throw new WarrantyError(400, `Odoo stok hareketi yapılamadı: ${e instanceof Error ? e.message : String(e)}`, 'ODOO_HATA')
    }
    // stok girdi → durum hemen kaydedilir (ÜTS hatası tekrar girişe yol açmasın)
    await db.warrantyClaim.update({ where: { id }, data: { yeniUrunDurum: 'FIRMADAN_GELDI', yeniUrunProductId: productId, yeniUrunLotId: lotId, yeniUrunAd: p.display_name, yeniUrunUts: uts, ...(disFirma && !c.supplierName ? { supplierName: disFirma.ad } : {}) } })
    let u: { uts: string | null; hata: string | null }
    try {
      u = disFirma?.kurumNo || disFirma?.vkn
        ? await utsGonder('ALMA', branch.id, `${c.claimNo}-YENI`, uts, disFirma)
        : { uts: null, hata: 'Firmanın ÜTS kurum no’su seçilmedi — firmadan alma bildirimi yapılmadı' }
    } catch (e) { u = { uts: null, hata: `ÜTS hatası: ${e instanceof Error ? e.message : String(e)}` } }
    ekle({ islem, odoo: odooNot, uts: u.uts, hata: u.hata })
    await db.warrantyClaim.update({ where: { id }, data: { yeniUrunHareketleri: hareketler } })
    return
  }

  // MUSTERIYE_VERILDI
  let odooNot: string
  try {
    odooNot = await odooHareket({ companyId: gl.companyId, kaynak: gl.id, hedef: MUSTERILER, tur: 'outgoing', productId: c.yeniUrunProductId, lotId: c.yeniUrunLotId, ref: `${c.claimNo} garanti değişimi — müşteriye teslim (faturasız)` })
  } catch (e) {
    throw new WarrantyError(400, `Odoo stok hareketi yapılamadı: ${e instanceof Error ? e.message : String(e)}`, 'ODOO_HATA')
  }
  await db.warrantyClaim.update({ where: { id }, data: { yeniUrunDurum: 'MUSTERIYE_VERILDI' } })
  let u: { uts: string | null; hata: string | null }
  try { u = await utsGonder('TUKETICIYE_VERME', branch.id, `${c.claimNo}-TESLIM`, c.yeniUrunUts, { ad: c.customer?.name }) }
  catch (e) { u = { uts: null, hata: `ÜTS hatası: ${e instanceof Error ? e.message : String(e)}` } }
  ekle({ islem, odoo: odooNot, uts: u.uts, hata: u.hata })
  await db.warrantyClaim.update({ where: { id }, data: { yeniUrunHareketleri: hareketler } })
}
