/**
 * 14.12.2026 — SERVİS KAYDI (garanti / iade / yedek parça) — sadeleştirilmiş süreç, 1. aşama.
 *
 * Mevcut WarrantyClaim tablosu kullanılır; yeni alanlar (servisTuru, asama, istenenler, marka/model/renk,
 * firmaCevabi …) eklenmiştir. Eski kayıtlarda bu alanlar boştur → tür/aşama eski type/status'tan türetilir.
 * Eski onay/transfer alanlarına dokunulmaz. Eski `status` alanı her aşama değişiminde eşlenerek güncel tutulur
 * (Günlük Kasa Formu ve istatistikler onu okuyor).
 *
 * Aşamalar: ACILDI → FIRMAYA_BILDIRILDI → FIRMA_CEVABI → YOLDA → DEPODA → MAGAZADA → TESLIM_EDILDI (kapalı)
 *  - Mağaza (kendi şubesi): kayıt açar, "firmaya bildirildi" (fotoğraflar gönderildi), firma cevabı, "mağazada", teslim.
 *  - Merkez (admin / depo / bölge): her aşamayı ilerletebilir, geri alabilir.
 *  - Ürün girişinde "Kime?" ile bağlanınca (servis:<id>) müşteri siparişi açılır, aşama DEPODA olur.
 * Mağazaya bildirim GÖNDERİLMEZ (kullanıcı kararı); gecikme sadece merkez listesinde görünür.
 */
import { Role, WarrantyStatus, WarrantyType, type Prisma } from '@prisma/client'
import { prisma } from '../../database/prisma'
import type { JwtPayload } from '../auth/auth.types'
import { WarrantyError } from './warranty.service'

// Yeni kolonlar için tip (prisma client sunucuda yeniden üretilir; burada esnek erişim)
const db = prisma as any

export const SERVIS_TURLERI = ['YEDEK_PARCA', 'ARIZA', 'CAM_GARANTI', 'GUNES_CAMI', 'IADE', 'FIRMA_IADE_STOK'] as const
export type ServisTuru = (typeof SERVIS_TURLERI)[number]
export const ASAMALAR = ['ACILDI', 'FIRMAYA_BILDIRILDI', 'FIRMA_CEVABI', 'YOLDA', 'DEPODA', 'MAGAZADA', 'TESLIM_EDILDI'] as const
export type Asama = (typeof ASAMALAR)[number]
export const ISTENENLER = ['SAP_SAG', 'SAP_SOL', 'MENTESE', 'BURUN_PEDI', 'VIDA', 'KLIPS', 'CAM_SAG', 'CAM_SOL', 'URUN_KUTUSU', 'GARANTI_BELGESI', 'KOMPLE_URUN', 'DIGER'] as const
export const FIRMA_CEVAPLARI = ['PARCA', 'YENI_URUN', 'UCRETLI', 'RET'] as const

/** Gecikme sınırı (gün): bu aşamada bundan uzun kalan kayıt "gecikti" sayılır */
const GECIKME_GUN: Record<Asama, number> = {
  ACILDI: 3,
  FIRMAYA_BILDIRILDI: 7,
  FIRMA_CEVABI: 7,
  YOLDA: 15,
  DEPODA: 3,
  MAGAZADA: 15,
  TESLIM_EDILDI: Infinity,
}

const MERKEZ: Role[] = [Role.ADMIN, Role.WAREHOUSE_MANAGER, Role.REGIONAL_MANAGER]
const merkezMi = (u: JwtPayload) => MERKEZ.includes(u.role)
const MAGAZA_ASAMALARI: Asama[] = ['FIRMAYA_BILDIRILDI', 'FIRMA_CEVABI', 'MAGAZADA', 'TESLIM_EDILDI']

function eskiTurdenServis(type: WarrantyType): ServisTuru {
  if (type === 'SATISFACTION_RETURN') return 'IADE'
  if (type === 'STOCK_WARRANTY' || type === 'EXCESS_ORDER_RETURN') return 'FIRMA_IADE_STOK'
  return 'ARIZA'
}
function eskiDurumdanAsama(status: WarrantyStatus): Asama {
  switch (status) {
    case 'OPEN': return 'ACILDI'
    case 'SENT_TO_SUPPLIER':
    case 'WAITING_RESPONSE': return 'FIRMAYA_BILDIRILDI'
    case 'IN_RETURN_PROCESS': return 'YOLDA'
    default: return 'TESLIM_EDILDI'
  }
}
function servisTurundenEski(t: ServisTuru): WarrantyType {
  if (t === 'IADE') return 'SATISFACTION_RETURN'
  if (t === 'FIRMA_IADE_STOK') return 'STOCK_WARRANTY'
  return 'CUSTOMER_WARRANTY'
}
function asamadanEski(a: Asama, firmaCevabi: string | null): WarrantyStatus {
  switch (a) {
    case 'ACILDI': return 'OPEN'
    case 'FIRMAYA_BILDIRILDI': return 'SENT_TO_SUPPLIER'
    case 'FIRMA_CEVABI': return 'WAITING_RESPONSE'
    case 'YOLDA':
    case 'DEPODA':
    case 'MAGAZADA': return 'IN_RETURN_PROCESS'
    default: return firmaCevabi === 'RET' ? 'OUT_OF_WARRANTY' : 'RESOLVED'
  }
}

type Gecmis = { asama: Asama; at: string; userId: string; userAdi: string | null; not: string | null }

export type ServisSatir = {
  id: string
  no: string
  tur: ServisTuru
  asama: Asama
  asamaAt: string
  gunSayisi: number
  gecikti: boolean
  branchId: string | null
  subeKodu: string | null
  musteriAdi: string | null
  musteriTelefon: string | null
  urunAdi: string | null
  marka: string | null
  model: string | null
  renk: string | null
  barkod: string | null
  lotNo: string | null
  firma: string | null
  istenenler: string[]
  aciklama: string | null
  firmaCevabi: string | null
  fotoGonderildiAt: string | null
  ozelSiparisId: string | null
  acan: string | null
  createdAt: string
  teslimAt: string | null
  gecmis: Gecmis[]
  eskiKayit: boolean
}

async function subeKodlari() {
  return new Map((await prisma.branch.findMany({ select: { id: true, code: true } })).map((b) => [b.id, b.code]))
}

function satiraCevir(c: any, subeler: Map<string, string>): ServisSatir {
  const asama: Asama = (c.asama as Asama) ?? eskiDurumdanAsama(c.status)
  const asamaAt: Date = c.asamaAt ?? c.updatedAt ?? c.createdAt
  const gun = Math.floor((Date.now() - new Date(asamaAt).getTime()) / 86400000)
  return {
    id: c.id,
    no: c.claimNo,
    tur: (c.servisTuru as ServisTuru) ?? eskiTurdenServis(c.type),
    asama,
    asamaAt: new Date(asamaAt).toISOString(),
    gunSayisi: gun,
    gecikti: gun > GECIKME_GUN[asama],
    branchId: c.branchId ?? null,
    subeKodu: c.branchId ? subeler.get(c.branchId) ?? null : null,
    musteriAdi: c.customer?.name ?? null,
    musteriTelefon: c.customer?.phone ?? null,
    urunAdi: c.productName ?? null,
    marka: c.marka ?? null,
    model: c.model ?? null,
    renk: c.renk ?? null,
    barkod: c.barcode ?? null,
    lotNo: c.lotNo ?? null,
    firma: c.supplierName ?? null,
    istenenler: Array.isArray(c.istenenler) ? c.istenenler : [],
    aciklama: c.problemDesc ?? null,
    firmaCevabi: c.firmaCevabi ?? null,
    fotoGonderildiAt: c.fotoGonderildiAt ? new Date(c.fotoGonderildiAt).toISOString() : null,
    ozelSiparisId: c.ozelSiparisId ?? null,
    acan: c.user?.name ?? c.user?.username ?? null,
    createdAt: new Date(c.createdAt).toISOString(),
    teslimAt: c.teslimAt ? new Date(c.teslimAt).toISOString() : null,
    gecmis: Array.isArray(c.asamaGecmisi) ? (c.asamaGecmisi as Gecmis[]) : [],
    eskiKayit: !c.asama,
  }
}

const INCLUDE = { customer: true, user: true } as const

// ───────────────────────── liste ─────────────────────────
export async function servisListesi(
  user: JwtPayload,
  f: { durum?: 'acik' | 'kapali' | 'hepsi'; branchId?: string; firma?: string; marka?: string; q?: string; geciken?: boolean; tur?: string },
): Promise<ServisSatir[]> {
  const where: Prisma.WarrantyClaimWhereInput = {}
  if (!merkezMi(user)) {
    if (!user.branchId) throw new WarrantyError(403, 'Şube belirlenemedi.', 'FORBIDDEN')
    where.branchId = user.branchId
  } else if (f.branchId) where.branchId = f.branchId
  const and: any[] = []
  if (f.firma) and.push({ supplierName: { contains: f.firma, mode: 'insensitive' } })
  if (f.marka) and.push({ OR: [{ marka: { contains: f.marka, mode: 'insensitive' } }, { productName: { contains: f.marka, mode: 'insensitive' } }] })
  if (f.q) {
    const q = f.q.trim()
    and.push({
      OR: [
        { claimNo: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { customer: { phone: { contains: q } } },
        { productName: { contains: q, mode: 'insensitive' } },
        { model: { contains: q, mode: 'insensitive' } },
        { marka: { contains: q, mode: 'insensitive' } },
        { supplierName: { contains: q, mode: 'insensitive' } },
        { barcode: { contains: q, mode: 'insensitive' } },
      ],
    })
  }
  if (and.length) (where as any).AND = and
  const kayitlar = await db.warrantyClaim.findMany({ where, include: INCLUDE, orderBy: { createdAt: 'desc' }, take: 2000 })
  const subeler = await subeKodlari()
  let rows: ServisSatir[] = kayitlar.map((c: any) => satiraCevir(c, subeler))
  const durum = f.durum ?? 'acik'
  if (durum === 'acik') rows = rows.filter((r) => r.asama !== 'TESLIM_EDILDI')
  if (durum === 'kapali') rows = rows.filter((r) => r.asama === 'TESLIM_EDILDI')
  if (f.tur) rows = rows.filter((r) => r.tur === f.tur)
  if (f.geciken) rows = rows.filter((r) => r.gecikti)
  return rows
}

export async function servisGetir(user: JwtPayload, id: string): Promise<ServisSatir> {
  const c = await db.warrantyClaim.findUnique({ where: { id }, include: INCLUDE })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  if (!merkezMi(user) && c.branchId !== user.branchId) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
  return satiraCevir(c, await subeKodlari())
}

// ───────────────────────── oluşturma ─────────────────────────
async function yeniNo(): Promise<string> {
  const son = await prisma.warrantyClaim.findMany({ where: { claimNo: { startsWith: 'SRV-' } }, select: { claimNo: true } })
  let max = 0
  for (const s of son) {
    const n = Number(s.claimNo.slice(4))
    if (Number.isFinite(n) && n > max) max = n
  }
  return `SRV-${String(max + 1).padStart(4, '0')}`
}

export type ServisOlusturGirdi = {
  tur: ServisTuru
  customerId?: string | null
  saleId?: string | null
  saleItemId?: string | null
  urunAdi?: string | null
  marka?: string | null
  model?: string | null
  renk?: string | null
  barkod?: string | null
  lotNo?: string | null
  firma?: string | null
  istenenler?: string[]
  aciklama?: string | null
  fotoGonderildi?: boolean
  branchId?: string | null
}

export async function servisOlustur(user: JwtPayload, g: ServisOlusturGirdi): Promise<ServisSatir> {
  if (!SERVIS_TURLERI.includes(g.tur)) throw new WarrantyError(400, 'Tür geçersiz.', 'VALIDATION')
  const branchId = merkezMi(user) ? g.branchId || user.branchId : user.branchId
  if (!branchId) throw new WarrantyError(400, 'Mağaza belirlenemedi.', 'VALIDATION')
  if (g.tur !== 'FIRMA_IADE_STOK' && !g.customerId) throw new WarrantyError(400, 'Müşteri seçilmeli.', 'VALIDATION')
  const istenenler = (g.istenenler ?? []).filter((x) => (ISTENENLER as readonly string[]).includes(x))
  if (g.tur === 'YEDEK_PARCA' && !istenenler.length && !g.aciklama?.trim()) throw new WarrantyError(400, 'Ne istendiğini seçin ya da açıklama yazın.', 'VALIDATION')
  const urunAdi = (g.urunAdi?.trim() || [g.marka, g.model, g.renk].filter((x) => x && x.trim()).join(' ')).trim()
  if (!urunAdi) throw new WarrantyError(400, 'Ürün seçilmeli ya da marka/model yazılmalı.', 'VALIDATION')

  let saleItem: { id: string; saleId: string; lotNo: string | null; odooCategoryId: number | null } | null = null
  if (g.saleItemId) {
    saleItem = await prisma.saleItem.findUnique({ where: { id: g.saleItemId }, select: { id: true, saleId: true, lotNo: true, odooCategoryId: true } })
    if (!saleItem) throw new WarrantyError(400, 'Satış kalemi bulunamadı.', 'VALIDATION')
  }
  const kullanici = await prisma.user.findUnique({ where: { id: user.userId }, select: { name: true } })
  const simdi = new Date()
  const fotoAt = g.fotoGonderildi ? simdi : null
  const asama: Asama = fotoAt ? 'FIRMAYA_BILDIRILDI' : 'ACILDI'
  const gecmis: Gecmis[] = [{ asama: 'ACILDI', at: simdi.toISOString(), userId: user.userId, userAdi: kullanici?.name ?? null, not: null }]
  if (fotoAt) gecmis.push({ asama: 'FIRMAYA_BILDIRILDI', at: simdi.toISOString(), userId: user.userId, userAdi: kullanici?.name ?? null, not: 'Fotoğraflar firmaya gönderildi' })

  for (let deneme = 0; deneme < 5; deneme++) {
    const claimNo = await yeniNo()
    try {
      const c = await db.warrantyClaim.create({
        data: {
          claimNo,
          type: servisTurundenEski(g.tur),
          status: asamadanEski(asama, null),
          servisTuru: g.tur,
          asama,
          asamaAt: simdi,
          asamaGecmisi: gecmis,
          customerId: g.customerId || null,
          saleId: saleItem?.saleId ?? g.saleId ?? null,
          saleItemId: saleItem?.id ?? null,
          branchId,
          userId: user.userId,
          productName: urunAdi,
          odooCategoryId: saleItem?.odooCategoryId ?? null,
          marka: g.marka?.trim() || null,
          model: g.model?.trim() || null,
          renk: g.renk?.trim() || null,
          barcode: g.barkod?.trim() || null,
          lotNo: g.lotNo?.trim() || saleItem?.lotNo || null,
          supplierName: g.firma?.trim() || null,
          istenenler,
          problemDesc: g.aciklama?.trim() || null,
          fotoGonderildiAt: fotoAt,
        },
        include: INCLUDE,
      })
      return satiraCevir(c, await subeKodlari())
    } catch (e: any) {
      if (e?.code === 'P2002') continue // aynı numara aynı anda alındı → tekrar dene
      throw e
    }
  }
  throw new WarrantyError(500, 'Kayıt numarası alınamadı, tekrar deneyin.', 'NO_FAILED')
}

// ───────────────────────── aşama / güncelleme ─────────────────────────
export async function servisAsama(
  user: JwtPayload,
  id: string,
  g: { asama: Asama; firmaCevabi?: string | null; not?: string | null },
): Promise<ServisSatir> {
  if (!ASAMALAR.includes(g.asama)) throw new WarrantyError(400, 'Aşama geçersiz.', 'VALIDATION')
  const c = await db.warrantyClaim.findUnique({ where: { id } })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  const merkez = merkezMi(user)
  if (!merkez) {
    if (c.branchId !== user.branchId) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
    if (!MAGAZA_ASAMALARI.includes(g.asama)) throw new WarrantyError(403, 'Bu aşamayı depo / merkez işaretler.', 'FORBIDDEN')
  }
  const simdiki: Asama = (c.asama as Asama) ?? eskiDurumdanAsama(c.status)
  const ileri = ASAMALAR.indexOf(g.asama) > ASAMALAR.indexOf(simdiki)
  if (!ileri && !merkez) throw new WarrantyError(400, 'Aşama geri alınamaz (merkeze sorun).', 'INVALID_TRANSITION')
  if (simdiki === 'TESLIM_EDILDI' && !merkez) throw new WarrantyError(400, 'Kapanmış kayıt değiştirilemez.', 'INVALID_TRANSITION')
  let firmaCevabi: string | null = c.firmaCevabi ?? null
  if (g.firmaCevabi !== undefined && g.firmaCevabi !== null) {
    if (!(FIRMA_CEVAPLARI as readonly string[]).includes(g.firmaCevabi)) throw new WarrantyError(400, 'Firma cevabı geçersiz.', 'VALIDATION')
    firmaCevabi = g.firmaCevabi
  }
  if (g.asama === 'FIRMA_CEVABI' && !firmaCevabi) throw new WarrantyError(400, 'Firma cevabını seçin.', 'VALIDATION')
  const kullanici = await prisma.user.findUnique({ where: { id: user.userId }, select: { name: true } })
  const simdi = new Date()
  const gecmis: Gecmis[] = Array.isArray(c.asamaGecmisi) ? [...c.asamaGecmisi] : [{ asama: simdiki, at: new Date(c.createdAt).toISOString(), userId: c.userId ?? '', userAdi: null, not: 'eski kayıt' }]
  const notMetni = [g.firmaCevabi ? `Firma cevabı: ${g.firmaCevabi}` : null, g.not?.trim() || null].filter(Boolean).join(' · ') || null
  gecmis.push({ asama: g.asama, at: simdi.toISOString(), userId: user.userId, userAdi: kullanici?.name ?? null, not: notMetni })
  const data: Record<string, unknown> = {
    asama: g.asama,
    asamaAt: simdi,
    asamaGecmisi: gecmis,
    firmaCevabi,
    status: asamadanEski(g.asama, firmaCevabi),
  }
  if (!c.servisTuru) data.servisTuru = eskiTurdenServis(c.type)
  if (g.asama === 'FIRMAYA_BILDIRILDI' && !c.fotoGonderildiAt) data.fotoGonderildiAt = simdi
  if (g.asama === 'TESLIM_EDILDI') { data.teslimAt = simdi; data.teslimEdenId = user.userId }
  const u = await db.warrantyClaim.update({ where: { id }, data, include: INCLUDE })
  return satiraCevir(u, await subeKodlari())
}

export async function servisGuncelle(
  user: JwtPayload,
  id: string,
  g: { firma?: string | null; marka?: string | null; model?: string | null; renk?: string | null; istenenler?: string[]; aciklama?: string | null },
): Promise<ServisSatir> {
  const c = await db.warrantyClaim.findUnique({ where: { id } })
  if (!c) throw new WarrantyError(404, 'Servis kaydı bulunamadı.', 'NOT_FOUND')
  if (!merkezMi(user)) {
    if (c.branchId !== user.branchId) throw new WarrantyError(403, 'Bu kayda erişim yetkiniz yok.', 'FORBIDDEN')
    if (c.asama === 'TESLIM_EDILDI') throw new WarrantyError(400, 'Kapanmış kayıt değiştirilemez.', 'INVALID_TRANSITION')
  }
  const data: Record<string, unknown> = {}
  if (g.firma !== undefined) data.supplierName = g.firma?.trim() || null
  if (g.marka !== undefined) data.marka = g.marka?.trim() || null
  if (g.model !== undefined) data.model = g.model?.trim() || null
  if (g.renk !== undefined) data.renk = g.renk?.trim() || null
  if (g.aciklama !== undefined) data.problemDesc = g.aciklama?.trim() || null
  if (g.istenenler !== undefined) data.istenenler = g.istenenler.filter((x) => (ISTENENLER as readonly string[]).includes(x))
  const u = await db.warrantyClaim.update({ where: { id }, data, include: INCLUDE })
  return satiraCevir(u, await subeKodlari())
}

// ───────────────────────── ürün girişi "Kime?" bağı ─────────────────────────
const ISTENEN_AD: Record<string, string> = {
  SAP_SAG: 'sap sağ', SAP_SOL: 'sap sol', MENTESE: 'menteşe', BURUN_PEDI: 'burun pedi', VIDA: 'vida', KLIPS: 'klips',
  CAM_SAG: 'cam sağ', CAM_SOL: 'cam sol', URUN_KUTUSU: 'ürün kutusu', GARANTI_BELGESI: 'garanti belgesi', KOMPLE_URUN: 'komple ürün', DIGER: 'diğer',
}
export function servisEtiketi(s: { no: string; istenenler: string[]; urunAdi: string | null; aciklama?: string | null }) {
  const ist = s.istenenler.map((x) => ISTENEN_AD[x] ?? x).join(', ')
  return `${s.no} · ${ist || s.aciklama || 'servis'} · ${s.urunAdi ?? ''}`.trim()
}

/** Ürün girişinde bağlanabilecek açık servis kayıtları (henüz müşteri siparişi açılmamış, firmadan bir şey bekleyen). */
export async function kimeServisAdaylari(): Promise<ServisSatir[]> {
  const kayitlar = await db.warrantyClaim.findMany({
    where: { ozelSiparisId: null, status: { notIn: ['RESOLVED', 'OUT_OF_WARRANTY'] } },
    include: INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: 1000,
  })
  const subeler = await subeKodlari()
  return (kayitlar as any[])
    .map((c) => satiraCevir(c, subeler))
    .filter((r) => r.tur !== 'FIRMA_IADE_STOK' && ['ACILDI', 'FIRMAYA_BILDIRILDI', 'FIRMA_CEVABI', 'YOLDA'].includes(r.asama) && r.firmaCevabi !== 'RET')
}

/** "servis:<claimId>" ile bağlanan satırlar için müşteri siparişi aç, kayda bağla, aşamayı DEPODA yap. eski id → sipariş id */
export async function servisSiparisleriniAc(ids: string[], userId: string | null, createOzelSiparis: (input: any, userId: string | null) => Promise<any>): Promise<Map<string, string>> {
  const sonuc = new Map<string, string>()
  const claimIds = [...new Set(ids.filter((x) => x.startsWith('servis:')).map((x) => x.slice(7)))]
  if (!claimIds.length) return sonuc
  const subeler = await subeKodlari()
  for (const id of claimIds) {
    const c = await db.warrantyClaim.findUnique({ where: { id }, include: INCLUDE })
    if (!c) continue
    if (c.ozelSiparisId) { sonuc.set(`servis:${id}`, c.ozelSiparisId); continue }
    const s = satiraCevir(c, subeler)
    const sube = s.subeKodu ?? undefined
    const r = await createOzelSiparis(
      {
        musteriAdi: s.musteriAdi || 'Müşteri',
        musteriTelefon: s.musteriTelefon ?? '',
        musteriId: c.customerId ?? undefined,
        satisSiparisId: c.saleId ?? undefined,
        subeId: sube,
        subeAdi: sube,
        tip: 'STANDART',
        urunAdi: `SERVİS ${servisEtiketi(s)}`,
        urunKodu: s.no,
        miktar: 1,
        tedarikciAdi: s.firma ?? undefined,
        notlar: `Servis kaydı ${s.no} — ürün girişinde bağlandı`,
      },
      userId,
    )
    const sipId = (r as any)?.data?.id ?? (r as any)?.mevcutSiparis?.id
    if (!sipId) continue
    const simdi = new Date()
    const gecmis: Gecmis[] = [...s.gecmis, { asama: 'DEPODA', at: simdi.toISOString(), userId: userId ?? '', userAdi: null, not: 'Ürün girişinde bağlandı, mağazaya gönderiliyor' }]
    await db.warrantyClaim.update({
      where: { id },
      data: { ozelSiparisId: sipId, asama: 'DEPODA', asamaAt: simdi, asamaGecmisi: gecmis, status: 'IN_RETURN_PROCESS', servisTuru: s.tur },
    })
    sonuc.set(`servis:${id}`, sipId)
  }
  return sonuc
}

/** Bu ürün girişiyle zaten bağlanmış servis kayıtlarının sanal id'leri (tekrar sipariş açılmasın) */
export async function bagliServisIdleri(ozelSiparisIdler: string[]): Promise<string[]> {
  if (!ozelSiparisIdler.length) return []
  const k = await db.warrantyClaim.findMany({ where: { ozelSiparisId: { in: ozelSiparisIdler } }, select: { id: true } })
  return (k as Array<{ id: string }>).map((x) => `servis:${x.id}`)
}
