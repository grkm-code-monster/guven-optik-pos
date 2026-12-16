import { useEffect, useState, type CSSProperties } from 'react'
import { searchCerceveUrun, searchTransferProducts, type TransferUrun } from '../../api/transfer.api'
import { addItem, deleteItem, getSaleById, hesaplaPersonelFiyati, updateItem } from '../../api/sales.api'
import { apiClient } from '../../api/client'
import { useAuthStore } from '../../store/auth.store'
import BarkodKameraInput from '../BarkodKameraInput'
import OzelIslemModal from './OzelIslemModal'
import HazirGunesCamiModal from './HazirGunesCamiModal'
import { GUNES_CAMLARI_KATEGORI_ID, isHazirGunesCamiItem } from '../../utils/hazirGunesCami'
import type { SaleItem } from '../../api/types'
import { camOzelIslemleri, nitelikSatirlari, ozelIslemAdi, ustSeviyeKalemler } from '../../utils/ozelIslem'
import { isLensMeasurementSaleItem } from '../../utils/saleMeasurements'
import { getAktifLokasyon } from '../../utils/aktifLokasyon'
import { isGs1DataMatrix, parseGs1DataMatrix } from '../../utils/parseGs1DataMatrix'
import {
  BAKIM_KATEGORI_ID,
  DIREKT_KATEGORI_ID,
  getKategoriTreeRoot,
  hasKategoriTree,
  isKategoriLeaf,
  MULTI_KATEGORI_IDS,
  type KategoriNode,
} from './saleKategoriTree'
import type { ItemType } from './saleKategoriTree.types'

const ARAMA_YONTEMLERI = [
  { id: 'barkod', label: 'Barkod' },
  { id: 'uts', label: 'UTS kodu' },
  { id: 'lot', label: 'Lot/Seri' },
  { id: 'ad', label: 'Ürün adı' },
] as const

const typeCards: Array<{ type: ItemType; title: string; icon: string }> = [
  { type: 'FRAME', title: 'Optik Gözlük', icon: '🕶' },
  { type: 'SUN', title: 'Güneş Gözlüğü', icon: '☀️' },
  { type: 'CONTACT', title: 'Lens', icon: '🔍' },
  { type: 'SOLUTION', title: 'Solüsyon', icon: '💧' },
  { type: 'ACCESSORY', title: 'Aksesuar', icon: '✨' },
  { type: 'MAINTENANCE', title: 'Bakım', icon: '🔧' },
]

const lensTypeCard = { type: 'LENS' as const, title: 'Cam', icon: '👁' }

// 16.10.2026 — KDV artık Odoo'daki ürün bazlı vergi kaydından DEĞİL,
// mağazanın kendi kategori-bazlı varsayılan tablosundan geliyor (Odoo'da
// ürün vergisi sehven yanlış girilebiliyor — bir cam %20 olarak kayıtlıyken
// olması gereken %10'muş şikayeti üzerine). Bu sadece VARSAYILAN değeri
// belirler; personel aşağıdaki dropdown'dan istediği zaman değiştirebilir.
//   Optik Camlar, Optik Çerçeveler, Optik Lensler (renkli hariç): %10
//   Renkli Lensler, Güneş Gözlüğü, Solüsyon/Bakım/Aksesuar: %20
const RENKLI_KONTAKT_LENS_KATEGORI_ID = 50

function kategoriKdvOrani(type: ItemType | null | undefined, kategoriId: number | null | undefined): number {
  switch (type) {
    case 'LENS':
      return 10
    case 'FRAME':
      return 10
    case 'CONTACT':
      return kategoriId === RENKLI_KONTAKT_LENS_KATEGORI_ID ? 20 : 10
    case 'SUN':
      return 20
    case 'SOLUTION':
      return 20
    case 'ACCESSORY':
      return 20
    case 'MAINTENANCE':
      return 20
    default:
      return 20
  }
}

type PickedProduct = {
  odooVariantId: string
  ad: string
  varyant: string
  fiyat?: number | null
  lotNo?: string | null
  name: string
  price: string
  /** 15.12.2026 — arama sonucundaki mağaza stoğu (stoksuz lens/solüsyon sorusu için) */
  stok?: number | null
}

function money(v?: string | number | null) {
  if (v == null || v === '') return '-'
  const n = Number(v)
  if (Number.isNaN(n)) return String(v)
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(n)
}

const STOK_CAM_KATEGORI_IDS = [35, 36, 37, 39, 40, 41]
const KONTAKT_LENS_KATEGORI_IDS = [46, 47, 48, 49, 50]

function parseStokCamSph(urunAdi: string): number | null {
  const m = urunAdi.match(/(-?\d{4})\s+(-?0?\d{3,4})/)
  if (!m) return null
  return parseInt(m[1], 10) / 100
}

function parseStokCamCyl(urunAdi: string): number | null {
  const m = urunAdi.match(/(-?\d{4})\s+(-?0?\d{3,4})/)
  if (!m) return null
  return parseInt(m[2], 10) / 100
}

function transpozHesapla(sph: number, cyl: number, aks: number): { sph: number; cyl: number; aks: number } {
  const yeniSph = Math.round((sph + cyl) * 100) / 100
  const yeniCyl = Math.round(-cyl * 100) / 100
  const yeniAks = aks > 90 ? aks - 90 : aks + 90
  return { sph: yeniSph, cyl: yeniCyl, aks: yeniAks }
}

/** Stok cam ürün isimlerindeki "±NNNN" biçimine (4 haneli, işaretli) çevirir. */
function stokCamSayiFormatla(n: number): string {
  const yuvarlak = Math.round(Math.abs(n) * 100)
  return `${n < 0 ? '-' : ''}${String(yuvarlak).padStart(4, '0')}`
}

/** Reçete SPH/CYL'sinden, stok cam ürün adlarıyla eşleşecek arama terimini üretir. */
function stokCamAramaTerimi(sph: number, cyl: number): string {
  return `${stokCamSayiFormatla(sph)} ${stokCamSayiFormatla(cyl)}`
}

/** SPH+CYL'nin TEK birleşik ve art arda ifade olarak (ör. "-0200 -0200") ürün
 *  metninde BİREBİR geçip geçmediğini kontrol eder — backend'in ayrı-ayrı
 *  token AND filtresi SPH==CYL durumunda yanlış pozitif üretiyordu (bkz. yukarı
 *  yorum), bu fonksiyon o sorunu client-side'da kesin olarak kapatır. */
function terimBirebirGeciyorMu(u: TransferUrun, terim: string): boolean {
  // 08.12.2026 — metin değil SAYI karşılaştırması: silindiri 0 olan reçetede terim "-0200 0000",
  // ürün adı ise "-0200 -0000" — metin olarak hiç tutmuyor, öneri listesi boş kalıyordu.
  const [ts, tc] = terim.trim().split(/\s+/)
  const uSph = parseStokCamSph(u.ad ?? '')
  const uCyl = parseStokCamCyl(u.ad ?? '')
  if (uSph === null || uCyl === null || ts == null || tc == null) return false
  return diyoptriEsit(uSph, parseInt(ts, 10) / 100) && diyoptriEsit(uCyl, parseInt(tc, 10) / 100)
}

/** "1.56 Blue -0200 -0200" gibi bir üründen, sondaki "SPH CYL" terimini
 *  atarak marka/seri adını ("1.56 Blue") çıkarır — reçete öneri sonuçlarını
 *  marka bazında gruplamak için kullanılır. */
function stokCamMarkaCikar(u: TransferUrun, _terim: string): string {
  // 08.12.2026 — sondaki "SPH CYL" sayılarını at ("-0000" / "0000" farkından etkilenmez)
  return (u.ad ?? '').replace(/\s*-?\d{4}\s+-?0?\d{3,4}\s*$/, '').trim() || (u.ad ?? '')
}

type OneriTarafKey = 'uzak_r' | 'uzak_l' | 'yakin_r' | 'yakin_l'

function receteTarafDolu(rx: any, numaraTipi: 'uzak' | 'yakin', taraf: 'r' | 'l'): boolean {
  const prefix = numaraTipi === 'uzak' ? 'far' : 'near'
  const sph = rx?.[`${prefix}_${taraf}_sph`]
  const cyl = rx?.[`${prefix}_${taraf}_cyl`]
  return (sph != null && sph !== '') || (cyl != null && cyl !== '')
}

function receteUzakVar(rx: any): boolean {
  return receteTarafDolu(rx, 'uzak', 'r') || receteTarafDolu(rx, 'uzak', 'l')
}

function receteYakinVar(rx: any): boolean {
  return receteTarafDolu(rx, 'yakin', 'r') || receteTarafDolu(rx, 'yakin', 'l')
}

function parseOneriTaraf(key: OneriTarafKey): { numaraTipi: 'uzak' | 'yakin'; taraf: 'r' | 'l' } {
  const [numaraTipi, taraf] = key.split('_') as ['uzak' | 'yakin', 'r' | 'l']
  return { numaraTipi, taraf }
}

/** Ondalık yuvarlama farklarına (0.1+0.2 gibi) toleranslı eşitlik */
function diyoptriEsit(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.001
}

function receteOneriFiltrele(
  urunler: any[],
  rx: any,
  taraf: 'r' | 'l',
  numaraTipi: 'uzak' | 'yakin',
): { tam: any[]; transpoze: any[] } {
  const prefix = numaraTipi === 'uzak' ? 'far' : 'near'
  const sph = parseFloat(String(rx?.[`${prefix}_${taraf}_sph`] ?? '0'))
  const cyl = parseFloat(String(rx?.[`${prefix}_${taraf}_cyl`] ?? '0'))
  const aks = parseInt(String(rx?.[`${prefix}_${taraf}_aks`] ?? '0'))
  if (isNaN(sph) && isNaN(cyl)) return { tam: [], transpoze: [] }
  const tr = transpozHesapla(sph, cyl, aks)
  const tam: any[] = []
  const transpoze: any[] = []
  for (const u of urunler) {
    const uSph = parseStokCamSph(u.ad)
    const uCyl = parseStokCamCyl(u.ad)
    if (uSph === null || uCyl === null) continue
    // Stok ürün isimleri her zaman eksi silindir (minus-cyl) biçiminde
    // ("0100 -0050" gibi) — uCyl İŞARETLİ olarak parse ediliyor (genelde
    // negatif). Önceden burada Math.abs(cyl) ile karşılaştırılıyordu, bu da
    // işaretli (negatif) uCyl'in pozitif mutlak değere HİÇBİR ZAMAN eşit
    // olamamasına, yani öneri listesinin hep boş çıkmasına sebep oluyordu.
    // Artık işaretli değerler doğrudan karşılaştırılıyor.
    if (diyoptriEsit(uSph, sph) && diyoptriEsit(uCyl, cyl)) tam.push(u)
    else if (diyoptriEsit(uSph, tr.sph) && diyoptriEsit(uCyl, tr.cyl)) transpoze.push(u)
  }
  return { tam, transpoze }
}

function rxLensNum(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = parseFloat(String(v).replace(',', '.').replace(/^\+/, ''))
  return Number.isFinite(n) ? n : null
}

function lensNumVariants(n: number): string[] {
  const abs = Math.abs(n)
  const out = new Set<string>()
  out.add(String(n))
  out.add(`${n < 0 ? '-' : ''}${abs.toFixed(2)}`)
  out.add(`${n < 0 ? '-' : ''}${abs.toFixed(1)}`)
  if (n > 0) out.add(`+${abs.toFixed(2)}`)
  const enc = Math.round(abs * 100)
  out.add(`${n < 0 ? '-' : ''}${String(enc).padStart(4, '0')}`)
  return [...out]
}

function textContainsLensNum(text: string, n: number | null): boolean {
  if (n == null) return true
  const hay = text.toLowerCase()
  return lensNumVariants(n).some((v) => {
    const s = v.toLowerCase()
    return hay.includes(s) || hay.includes(s.replace(/^\+/, ''))
  })
}

function kontaktLensReceteVar(rx: any): boolean {
  const rSph = rx?.lens_r_sph
  const lSph = rx?.lens_l_sph
  return (rSph != null && rSph !== '') || (lSph != null && lSph !== '')
}

function lensRxDisplay(v: unknown): string {
  if (v == null || v === '') return '—'
  return String(v)
}

function lensRxOzet(rx: any, taraf: 'r' | 'l'): string {
  return [
    lensRxDisplay(lensRxAlan(rx, taraf, 'sph')),
    lensRxDisplay(lensRxAlan(rx, taraf, 'cyl')),
    lensRxDisplay(rx?.[`lens_${taraf}_bc`]),
    lensRxDisplay(rx?.[`lens_${taraf}_dia`]),
  ].join('/')
}

/** 16.12.2026 — kontakt lens reçetesi: lens alanları boşsa daimi (uzak) reçete kullanılır. */
function lensRxAlan(rx: any, taraf: 'r' | 'l', alan: 'sph' | 'cyl' | 'bc' | 'dia'): unknown {
  const v = rx?.[`lens_${taraf}_${alan}`]
  if (v != null && v !== '') return v
  if (alan === 'sph' || alan === 'cyl') {
    const lensVar = ['sph', 'cyl'].some((x) => rx?.[`lens_${taraf}_${x}`] != null && rx?.[`lens_${taraf}_${x}`] !== '')
    if (!lensVar) return rx?.[`far_${taraf}_${alan}`]
  }
  return null
}
function lensReceteDaimidenMi(rx: any, taraf: 'r' | 'l'): boolean {
  return !['sph', 'cyl'].some((x) => rx?.[`lens_${taraf}_${x}`] != null && rx?.[`lens_${taraf}_${x}`] !== '')
}
/** Ürün adındaki 4 haneli numaralar: "-0225", "+0150", "0000" → [-2.25, 1.5, 0] (sıra korunur). */
function adNumaralari(text: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(/(^|[\s(\/])([+-]?)(\d{4})(?=$|[\s)\/])/g)) out.push((m[2] === '-' ? -1 : 1) * parseInt(m[3], 10) / 100)
  return out
}
/** 16.12.2026 — lens reçete eşleşmesi: SPH (ve varsa CYL) ürün adındaki 4 haneli numarayla; BC/DIA ancak adda yazılıysa aranır. */
function lensUrunReceteUyar(u: any, sph: number | null, cyl: number | null, bc: number | null, dia: number | null): boolean {
  const text = [u.ad, u.varyant].filter(Boolean).join(' ')
  const nums = adNumaralari(text)
  const esit = (a: number, b: number) => Math.abs(a - b) < 0.001
  if (sph != null) {
    const ok = nums.length ? esit(nums[0], sph) : textContainsLensNum(text, sph)
    if (!ok) return false
  }
  if (cyl != null && cyl !== 0) {
    const ok = nums.length > 1 ? nums.slice(1).some((n) => esit(Math.abs(n), Math.abs(cyl))) : textContainsLensNum(text, Math.abs(cyl))
    if (!ok) return false
  }
  if (bc != null && /\b[78][.,]\d{1,2}\b/.test(text) && !textContainsLensNum(text, bc)) return false
  if (dia != null && /\b1[3-5][.,]\d{1,2}\b/.test(text) && !textContainsLensNum(text, dia)) return false
  return true
}

function buildSearchUrl(
  q: string,
  yontem: string,
  lokasyon: string,
  kategoriId?: number | null,
  kategoriIds?: number[] | null,
) {
  const params = new URLSearchParams({
    q,
    yontem,
    lokasyon,
    katalog: 'true',
  })
  if (kategoriId != null) params.set('kategoriId', String(kategoriId))
  if (kategoriIds?.length) params.set('kategoriIds', kategoriIds.join(','))
  return `/api/transfer/urun-ara?${params.toString()}`
}

async function handleScannedBarcode(kod: string, lokasyon: string) {
  if (isGs1DataMatrix(kod)) {
    const parsed = parseGs1DataMatrix(kod)
    if (parsed) {
      console.log('[GS1] parsed', parsed)
      const gtinCandidates = [parsed.gtin13, parsed.gtin14].filter(
        (v, i, arr) => arr.indexOf(v) === i,
      )
      for (const gtin of gtinCandidates) {
        const rows = await searchTransferProducts({
          q: gtin,
          yontem: 'barkod',
          lokasyon,
          katalog: true,
        })
        if (rows.length) {
          console.log('[GS1] barkod eşleşmesi', gtin, rows.length)
          return { q: gtin, yontem: 'barkod' as const, results: rows }
        }
      }
      if (parsed.serial) {
        const lotRows = await searchTransferProducts({
          q: parsed.serial,
          yontem: 'lot',
          lokasyon,
          katalog: true,
        })
        if (lotRows.length) {
          console.log('[GS1] lot/seri eşleşmesi', parsed.serial, lotRows.length)
          return { q: parsed.serial, yontem: 'lot' as const, results: lotRows }
        }
        console.log('[GS1] eşleşme yok; aranan gtin', parsed.gtin13, 'seri', parsed.serial)
      }
      return { q: parsed.gtin13, yontem: 'barkod' as const }
    }
  }

  let yontem: string = 'barkod'
  try {
    const { data } = await import('axios').then((m) =>
      m.default.get(
        `/api/transfer/urun-ara-akilli?q=${encodeURIComponent(kod)}&lokasyon=${encodeURIComponent(lokasyon)}`,
      ),
    )
    if (data?.yontem) {
      yontem = data.yontem === 'ad' ? 'barkod' : data.yontem
    }
  } catch {}
  return { q: kod, yontem }
}

export default function ItemsStep({
  saleId,
  items,
  onSaleUpdated,
  customerPrescription,
}: {
  saleId: string
  items: any[]
  onSaleUpdated: (sale: any) => void
  customerPrescription?: Record<string, unknown> | null
}) {
  const [modalOpen, setModalOpen] = useState(false)
  // 18.11.2026 — cam satırındaki "Özel İşlem" penceresi
  const [ozelIslemPencere, setOzelIslemPencere] = useState<{ cam: SaleItem; duzenlenen: SaleItem | null } | null>(null)
  // 18.11.2026 — "Hazır Güneş Camı" seçicisi (null = kapalı; duzenlenen = tek satır düzenleme)
  const [gunesPencere, setGunesPencere] = useState<{ duzenlenen: SaleItem | null } | null>(null)
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1)
  // 15.12.2026 — stoksuz lens/solüsyon satışında "Firmadan sipariş mi?" cevabı
  const [stoksuzKaynak, setStoksuzKaynak] = useState<'' | 'FIRMA' | 'MAGAZA'>('')
  const [pickedType, setPickedType] = useState<(typeof typeCards)[number] | null>(null)
  const [pickedKategoriId, setPickedKategoriId] = useState<number | null>(null)
  const [pickedKategoriIds, setPickedKategoriIds] = useState<number[] | null>(null)
  const [pickedKategoriLabel, setPickedKategoriLabel] = useState<string | null>(null)
  const [catStack, setCatStack] = useState<KategoriNode[][]>([])
  const [catPath, setCatPath] = useState<string[]>([])

  const [q, setQ] = useState('')
  const [aramaYontemi, setAramaYontemi] = useState<string>('ad')
  const [kameraAcik, setKameraAcik] = useState(false)
  const [searchResults, setSearchResults] = useState<TransferUrun[]>([])
  // 18.11.2026 — Optik Gözlük / Güneş Gözlüğü "Ürün adı" araması: ayrı alanlar
  const [cerceveAra, setCerceveAra] = useState({ ad: '', model: '', renk: '', olcu: '' })
  const [sadeceStokta, setSadeceStokta] = useState(true)
  const [productsLoading, setProductsLoading] = useState(false)
  const [pickedProduct, setPickedProduct] = useState<PickedProduct | null>(null)

  const [qty, setQty] = useState('1')
  const [unitPrice, setUnitPrice] = useState('')

    const role = useAuthStore((s) => s.user?.role)
    const personelFiyatYetkisiVar =
      role === 'STORE_MANAGER' || role === 'REGIONAL_MANAGER' || role === 'ADMIN'
    const [personelFiyatUygulanacak, setPersonelFiyatUygulanacak] = useState(false)
    const [personelFiyatYukleniyor, setPersonelFiyatYukleniyor] = useState(false)
    const [personelFiyatBilgisi, setPersonelFiyatBilgisi] = useState<{ maliyet: number; kdvOrani: number } | null>(null)
    const [personelFiyatHata, setPersonelFiyatHata] = useState<string | null>(null)

  const [taxes, setTaxes] = useState<Array<{ id: number; name: string; amount: number }>>([])
  const [selectedTaxId, setSelectedTaxId] = useState<number | null>(null)
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount')
  const [discountInput, setDiscountInput] = useState('0')
  const [prescriptionType, setPrescriptionType] = useState<string>('')
  const [maintenanceNature, setMaintenanceNature] = useState<string>('')
  const [maintenanceDescription, setMaintenanceDescription] = useState<string>('')
  const [oneriTabu, setOneriTabu] = useState<'oneri' | 'tumü'>('oneri')
  const [oneriTaraf, setOneriTaraf] = useState<OneriTarafKey>('uzak_r')
  const [kontaktOneriTaraf, setKontaktOneriTaraf] = useState<'r' | 'l'>('r')
  const [lensOneriSonuc, setLensOneriSonuc] = useState<any[]>([])
  const [lensOneriYukleniyor, setLensOneriYukleniyor] = useState(false)
  const [receteOneriSonuclari, setReceteOneriSonuclari] = useState<{ tam: TransferUrun[]; transpoze: TransferUrun[] }>({ tam: [], transpoze: [] })
  // Render sırasında sonuçları markaya göre gruplamak için hangi arama
  // teriminin ("-0200 -0200" gibi) tam/transpoze sonuçlarını ürettiğini
  // saklıyoruz — stokCamMarkaCikar bu terimi ürün adından çıkarmak için kullanır.
  const [receteOneriTerimler, setReceteOneriTerimler] = useState<{ tam: string; transpoze: string }>({ tam: '', transpoze: '' })
  const [receteOneriYukleniyor, setReceteOneriYukleniyor] = useState(false)
  // Reçeteye göre öneri artık VARSAYILAN KAPALI — kullanıcı isteğe bağlı açıyor.
  // Varsayılan davranış normal/düz varyant aramasıdır.
  const [receteOnerisiAcik, setReceteOnerisiAcik] = useState(false)

  const [error, setError] = useState<string | null>(null)
  const [editingItem, setEditingItem] = useState<any | null>(null)
  const [pendingLinkedItemId, setPendingLinkedItemId] = useState<string | null>(null)
  const [frameAkis, setFrameAkis] = useState<'secim' | 'urunAra' | 'sadeceCerceve' | 'kendiCercevesi' | null>(null)
  const [pairPrompt, setPairPrompt] = useState<{
    candidateId: string
    candidateName: string
    payload: Record<string, unknown>
  } | null>(null)

  useEffect(() => {
    apiClient
      .get('/odoo/taxes')
      .then((res) => {
        const list = res.data?.data ?? []
        const filtered = (Array.isArray(list) ? list : []).filter(
          (t: any) => Number(t?.amount) > 0 && typeof t?.name === 'string' && !t.name.startsWith('WH'),
        )
        setTaxes(filtered)
      })
      .catch(() => {})
  }, [])

  const cerceveModu =
    step === 3 && (pickedType?.type === 'FRAME' || pickedType?.type === 'SUN') && aramaYontemi === 'ad'

  useEffect(() => {
    if (!modalOpen || !cerceveModu) return
    const { ad, model, renk, olcu } = cerceveAra
    const bos = !ad.trim() && !model.trim() && !renk.trim()
    const lokasyon = getAktifLokasyon()
    const t = setTimeout(() => {
      if (bos) {
        setSearchResults([])
        return
      }
      setProductsLoading(true)
      setError(null)
      searchCerceveUrun({
        ad: ad.trim(),
        model: model.trim(),
        renk: renk.trim(),
        olcu: olcu.trim(),
        lokasyon,
        sadeceStok: sadeceStokta,
        kategoriId: pickedKategoriId ?? undefined,
        kategoriIds: pickedKategoriIds ?? undefined,
      })
        .then((data) => setSearchResults(Array.isArray(data) ? data : []))
        .catch((e: unknown) => {
          const d = (e as { response?: { data?: { message?: string; detail?: string } } })?.response?.data
          setError(d?.message ?? d?.detail ?? 'Ürünler alınamadı')
          setSearchResults([])
        })
        .finally(() => setProductsLoading(false))
    }, bos ? 0 : 350)
    return () => clearTimeout(t)
  }, [modalOpen, cerceveModu, cerceveAra, sadeceStokta, pickedKategoriId, pickedKategoriIds])

  useEffect(() => {
    if (!modalOpen || step !== 3) return
    if (cerceveModu) return
    const term = q.trim()
    // Stok cam kategorilerinde (Reçeteye göre öneri paneli) kullanıcı hiçbir şey
    // yazmadan, sadece kategori seçerek TÜM kategori kataloğunu (stokta olsun
    // olmasın) görebilmeli — aksi halde öneri paneli arama kutusuna yazı
    // girilmeden hep boş kalıyor ve "sadece stokta varsa öneriyor" gibi
    // görünüyordu. BAKIM kategorisi zaten bu şekilde çalışıyordu, aynı
    // istisnayı stok cam kategorilerine de uyguluyoruz.
    const bosTerimeIzinVer =
      pickedKategoriId === BAKIM_KATEGORI_ID ||
      (pickedKategoriId != null && STOK_CAM_KATEGORI_IDS.includes(pickedKategoriId)) ||
      (pickedKategoriIds?.some((id) => STOK_CAM_KATEGORI_IDS.includes(id)) ?? false)
    if (term.length < 1 && !bosTerimeIzinVer) {
      setSearchResults([])
      return
    }
    if (
      aramaYontemi !== 'barkod' &&
      aramaYontemi !== 'ad' &&
      pickedKategoriId == null &&
      !pickedKategoriIds?.length
    ) {
      return
    }

    const lokasyon = getAktifLokasyon()

    const t = setTimeout(() => {
      setProductsLoading(true)
      setError(null)
      searchTransferProducts({
        q: term,
        yontem: aramaYontemi,
        lokasyon,
        kategoriId: aramaYontemi === 'barkod' ? undefined : (pickedKategoriId ?? undefined),
        kategoriIds: aramaYontemi === 'barkod' ? undefined : (pickedKategoriIds ?? undefined),
        katalog: true,
      })
        .then((data) => {
          const rows = Array.isArray(data) ? data : []
          setSearchResults(rows)
        })
        .catch((e: any) => {
          setError(e?.response?.data?.message ?? e?.response?.data?.detail ?? 'Ürünler alınamadı')
          setSearchResults([])
        })
        .finally(() => setProductsLoading(false))
    }, 300)

    return () => clearTimeout(t)
  }, [modalOpen, step, q, aramaYontemi, pickedKategoriId, pickedKategoriIds, cerceveModu])

  // Reçeteye göre öneri: kullanıcının yazdığı arama metninden tamamen BAĞIMSIZ,
  // reçetedeki SPH/CYL numaralarını doğrudan backend'e arama terimi olarak
  // gönderir (hem tam hem transpozeli) ve 6 stok cam kategorisinin TAMAMINDA
  // arar. Önceden sadece o an yüklü olan (ve 2000 satırda kesilen) katalog
  // listesi client-side filtreleniyordu — bu da alfabetik sırada geç gelen
  // markaların (örn. "Org 1.5") hiç görünmemesine sebep oluyordu.
  useEffect(() => {
    if (!modalOpen || step !== 3 || !receteOnerisiAcik) {
      setReceteOneriSonuclari({ tam: [], transpoze: [] })
      setReceteOneriTerimler({ tam: '', transpoze: '' })
      return
    }
    const stokCamKategoriler = pickedKategoriIds?.length
      ? pickedKategoriIds.filter((id) => STOK_CAM_KATEGORI_IDS.includes(id))
      : pickedKategoriId != null && STOK_CAM_KATEGORI_IDS.includes(pickedKategoriId)
        ? [pickedKategoriId]
        : []
    if (!stokCamKategoriler.length || !customerPrescription) {
      setReceteOneriSonuclari({ tam: [], transpoze: [] })
      setReceteOneriTerimler({ tam: '', transpoze: '' })
      return
    }
    const rx = customerPrescription as any
    const { numaraTipi, taraf } = parseOneriTaraf(oneriTaraf)
    const prefix = numaraTipi === 'uzak' ? 'far' : 'near'
    const sphRaw = parseFloat(String(rx?.[`${prefix}_${taraf}_sph`] ?? '0'))
    const cylRaw = parseFloat(String(rx?.[`${prefix}_${taraf}_cyl`] ?? '0'))
    const aksRaw = parseInt(String(rx?.[`${prefix}_${taraf}_aks`] ?? '0'))
    if (isNaN(sphRaw) && isNaN(cylRaw)) {
      setReceteOneriSonuclari({ tam: [], transpoze: [] })
      setReceteOneriTerimler({ tam: '', transpoze: '' })
      return
    }
    const sph = isNaN(sphRaw) ? 0 : sphRaw
    const cyl = isNaN(cylRaw) ? 0 : cylRaw
    const aks = isNaN(aksRaw) ? 0 : aksRaw
    const tr = transpozHesapla(sph, cyl, aks)
    const tamTerim = stokCamAramaTerimi(sph, cyl)
    const transpozeTerim = stokCamAramaTerimi(tr.sph, tr.cyl)
    const lokasyon = getAktifLokasyon()
    let iptal = false
    setReceteOneriYukleniyor(true)
    Promise.all([
      searchTransferProducts({ q: tamTerim, yontem: 'ad', lokasyon, kategoriIds: stokCamKategoriler, katalog: true }).catch(() => []),
      tamTerim === transpozeTerim
        ? Promise.resolve([])
        : searchTransferProducts({ q: transpozeTerim, yontem: 'ad', lokasyon, kategoriIds: stokCamKategoriler, katalog: true }).catch(() => []),
    ])
      .then(([tamRowsHam, transpozeRowsHam]) => {
        if (iptal) return
        // DÜZELTME (16.10.2026): backend'in token-bazlı AND filtresi SPH ve CYL'yi
        // İKİ AYRI kelime gibi arıyor. SPH ve CYL aynı değerdeyse (ör. -2.00/-2.00
        // → ikisi de "-0200") iki token birbirinin AYNISI olduğu için kontrol
        // aslında "metinde en az bir kere -0200 geçsin" haline düşüyor — CYL'si
        // -0200 olan ama SPH'si tamamen farklı onlarca varyant da "tam eşleşme"
        // diye listeye giriyordu (301 sonuç şişmesi şikayeti). Burada SPH+CYL'yi
        // TEK BİRLEŞİK ve ART ARDA bir ifade olarak ("-0200 -0200") aratıp sadece
        // bunu BİREBİR içeren satırları bırakıyoruz.
        const tamRows = tamRowsHam.filter((r) => terimBirebirGeciyorMu(r, tamTerim))
        const transpozeRows = transpozeRowsHam.filter((r) => terimBirebirGeciyorMu(r, transpozeTerim))
        const tamIds = new Set(tamRows.map((r) => String(r.id)))
        setReceteOneriSonuclari({
          tam: tamRows,
          transpoze: transpozeRows.filter((r) => !tamIds.has(String(r.id))),
        })
        setReceteOneriTerimler({ tam: tamTerim, transpoze: transpozeTerim })
      })
      .finally(() => {
        if (!iptal) setReceteOneriYukleniyor(false)
      })
    return () => {
      iptal = true
    }
  }, [modalOpen, step, pickedKategoriId, pickedKategoriIds, customerPrescription, oneriTaraf, receteOnerisiAcik])

  // 16.12.2026 — Kontakt lens "Reçeteye göre öneri": arama kutusundan BAĞIMSIZ, reçetedeki SPH ile
  // seçili lens kategorilerinde sunucudan arar (önceden yalnız o an ekranda olan arama sonuçlarını
  // süzüyordu — arama yapılmadıysa hep "bulunamadı" çıkıyordu; ayrıca adlarda BC/DIA yazmadığı için
  // BC/DIA girilmiş reçetelerde hiçbir ürün eşleşmiyordu).
  const lensKategoriler = pickedKategoriIds?.length
    ? pickedKategoriIds.filter((id) => KONTAKT_LENS_KATEGORI_IDS.includes(id))
    : pickedKategoriId != null && KONTAKT_LENS_KATEGORI_IDS.includes(pickedKategoriId)
      ? [pickedKategoriId]
      : []
  const lensKategoriAnahtar = lensKategoriler.join(',')
  useEffect(() => {
    if (!modalOpen || step !== 3 || !lensKategoriAnahtar || !customerPrescription) { setLensOneriSonuc([]); return }
    const rx = customerPrescription as any
    const sph = rxLensNum(lensRxAlan(rx, kontaktOneriTaraf, 'sph'))
    const cyl = rxLensNum(lensRxAlan(rx, kontaktOneriTaraf, 'cyl'))
    const bc = rxLensNum(lensRxAlan(rx, kontaktOneriTaraf, 'bc'))
    const dia = rxLensNum(lensRxAlan(rx, kontaktOneriTaraf, 'dia'))
    if (sph == null) { setLensOneriSonuc([]); return }
    const terim = String(Math.round(Math.abs(sph) * 100)).padStart(4, '0')
    const lokasyon = getAktifLokasyon()
    let iptal = false
    setLensOneriYukleniyor(true)
    searchTransferProducts({ q: terim, yontem: 'ad', lokasyon, kategoriIds: lensKategoriAnahtar.split(',').map(Number), katalog: true })
      .catch(() => [])
      .then((rows) => { if (!iptal) setLensOneriSonuc((Array.isArray(rows) ? rows : []).filter((u) => lensUrunReceteUyar(u, sph, cyl, bc, dia))) })
      .finally(() => { if (!iptal) setLensOneriYukleniyor(false) })
    return () => { iptal = true }
  }, [modalOpen, step, lensKategoriAnahtar, customerPrescription, kontaktOneriTaraf])

  function resetModalState() {
    kameraKapat()
    setStep(1)
    setPickedType(null)
    setPickedKategoriId(null)
    setPickedKategoriIds(null)
    setPickedKategoriLabel(null)
    setCatStack([])
    setCatPath([])
    setQ('')
    setAramaYontemi('ad')
    setSearchResults([])
    setCerceveAra({ ad: '', model: '', renk: '', olcu: '' })
    setSadeceStokta(true)
    setPickedProduct(null)
    setQty('1')
    setUnitPrice('')
    setPersonelFiyatUygulanacak(false)
    setPersonelFiyatBilgisi(null)
    setPersonelFiyatHata(null)
    setDiscountType('amount')
    setDiscountInput('0')
    setPrescriptionType('')
    setMaintenanceNature('')
    setMaintenanceDescription('')
    setSelectedTaxId(null)
    setError(null)
    setEditingItem(null)
    setReceteOnerisiAcik(false)
    setPendingLinkedItemId(null)
    setFrameAkis(null)
    setPairPrompt(null)
  }

  function open() {
    resetModalState()
    setModalOpen(true)
  }

  function close() {
    kameraKapat()
    setModalOpen(false)
  }

  function kameraKapat() {
    setKameraAcik(false)
  }

  function onTypePicked(t: (typeof typeCards)[number]) {
    setPickedType(t)
    setPickedKategoriLabel(null)
    setPickedKategoriId(null)
    setPickedKategoriIds(null)
    setCatStack([])
    setCatPath([])
    setQ('')
    setSearchResults([])

    const directId = DIREKT_KATEGORI_ID[t.type]
    if (directId != null) {
      if (t.type === 'FRAME' || t.type === 'SUN') {
        setPickedKategoriId(directId)
        setFrameAkis('secim')
        setStep(1.5 as any)
        return
      }
      setPickedKategoriId(directId)
      setStep(3)
      return
    }
    if (hasKategoriTree(t.type)) {
      setCatStack([getKategoriTreeRoot(t.type)])
      setStep(2)
      return
    }
    setStep(3)
  }

  function onCategoryNodePicked(node: KategoriNode) {
    // Çoklu kategori — grup adımı atlanır
    const multiIds = MULTI_KATEGORI_IDS[node.label]
    if (multiIds) {
      setPickedKategoriIds(multiIds)
      setPickedKategoriId(null)
      setStep(3)
      return
    }
    if (isKategoriLeaf(node) && node.kategoriId === GUNES_CAMLARI_KATEGORI_ID) {
      // Bakım → Güneş Camları: kombinasyon seçicisi açılır (arama ekranı yerine)
      close()
      setGunesPencere({ duzenlenen: null })
      return
    }
    if (isKategoriLeaf(node)) {
      setPickedKategoriId(node.kategoriId)
      setPickedKategoriIds(null)
      setStep(3)
      return
    }
    setCatStack((prev) => [...prev, node.children])
    setCatPath((prev) => [...prev, node.label])
  }

  function categoryNavBack() {
    if (catStack.length <= 1) {
      setCatStack([])
      setCatPath([])
      setPickedKategoriId(null)
      setPickedKategoriIds(null)
      setStep(1)
      return
    }
    setCatStack((prev) => prev.slice(0, -1))
    setCatPath((prev) => prev.slice(0, -1))
  }

  function searchNavBack() {
    if (pickedType && hasKategoriTree(pickedType.type) && catStack.length > 0) {
      setStep(2)
      return
    }
    setStep(1)
  }

  const currentCatOptions = catStack.length ? catStack[catStack.length - 1] : []

  function pickSearchResult(u: TransferUrun) {
    const product: PickedProduct = {
      odooVariantId: String(u.id),
      ad: u.ad,
      varyant: u.varyant ?? '',
      fiyat: u.fiyat,
      lotNo: u.lotNo,
      name: [u.ad, u.varyant].filter(Boolean).join(' / '),
      price: String(u.fiyat ?? '0'),
      stok: u.stok ?? null,
    }
    setStoksuzKaynak('')
    setPickedProduct(product)
    setUnitPrice(product.price)
    setStep(4)
  }

  function toDecimalString(v: string | number | null | undefined): string {
    const s = String(v ?? '').trim().replace(',', '.')
    if (!s) return '0'
    const n = Number(s)
    if (!Number.isFinite(n)) return '0'
    return /^-?\d+(\.\d+)?$/.test(s) ? s : String(n)
  }

  function itemDisplayName(it: any): string {
    return (
      it.odooProductName ||
      (it.product?.name !== '__ODOO_PLACEHOLDER__' ? it.product?.name : null) ||
      'Cam'
    )
  }

  function findUnpairedCustomerFrameCandidate(): { id: string; name: string } | null {
    const candidates = items.filter(
      (it) =>
        String(it.status).toUpperCase() !== 'VOID' &&
        it.linkType === 'CUSTOMER_FRAME' &&
        !it.pairedItemId,
    )
    if (!candidates.length) return null
    const last = candidates[candidates.length - 1]
    return { id: last.id, name: itemDisplayName(last) }
  }

  async function personelFiyatToggle(checked: boolean) {
    setPersonelFiyatUygulanacak(checked)
    setPersonelFiyatHata(null)
    if (!checked) {
      setPersonelFiyatBilgisi(null)
      return
    }
    if (!pickedProduct) return
    const variantId = String(pickedProduct.odooVariantId).replace(/^odoo_/, '')
    setPersonelFiyatYukleniyor(true)
    try {
      const sonuc = await hesaplaPersonelFiyati(variantId)
      setUnitPrice(String(sonuc.fiyat))
      setPersonelFiyatBilgisi({ maliyet: sonuc.maliyet, kdvOrani: sonuc.kdvOrani })
      const eslesenVergi = taxes.find((t) => Number(t.amount) === Number(sonuc.kdvOrani))
      if (eslesenVergi) setSelectedTaxId(eslesenVergi.id)
    } catch (e: any) {
      setPersonelFiyatHata(e?.response?.data?.message ?? 'Personel fiyatı hesaplanamadı')
      setPersonelFiyatUygulanacak(false)
    } finally {
      setPersonelFiyatYukleniyor(false)
    }
  }

  const stoksuzSor =
    !editingItem &&
    (pickedType?.type === 'CONTACT' || pickedType?.type === 'SOLUTION') &&
    !!pickedProduct &&
    !pickedProduct.lotNo &&
    (pickedProduct.stok ?? 0) <= 0

  function buildSavePayload(): Record<string, unknown> | null {
    if (!pickedProduct) return null
    const variantId = String(pickedProduct.odooVariantId).replace(/^odoo_/, '')
    const discountAmount =
      discountType === 'percent'
        ? (Number(unitPrice) * Number(qty) * Number(discountInput)) / 100
        : Number(discountInput)
    const payload: Record<string, unknown> = {
      productId: `odoo_${variantId}`,
      odooProductId: variantId,
      odooProductName: pickedProduct.name,
      lotNo: pickedProduct.lotNo || null,
      qty: Math.max(1, Number(qty || 1)),
      unitPrice: toDecimalString(unitPrice || pickedProduct.price),
      discount: String(discountAmount),
      taxId: selectedTaxId,
      taxRate: selectedTaxId ? (taxes.find((t) => t.id === selectedTaxId)?.amount ?? null) : null,
    }
    if (pickedKategoriId != null) {
      payload.odooCategoryId = pickedKategoriId
    }
    if (stoksuzSor) payload.stoksuzKaynak = stoksuzKaynak || null
    if (pickedType?.type === 'MAINTENANCE') {
      payload.maintenanceNature = maintenanceNature.trim() || null
      payload.maintenanceDescription = maintenanceDescription.trim() || null
    }
    if (pickedType?.type === 'LENS') {
      if (pendingLinkedItemId && pendingLinkedItemId !== 'KENDI_CERCEVE') {
        payload.linkType = 'FRAME_LENS'
        payload.linkedItemId = pendingLinkedItemId
      } else if (pendingLinkedItemId === 'KENDI_CERCEVE') {
        payload.linkType = 'CUSTOMER_FRAME'
        payload.linkedItemId = undefined
      } else {
        payload.linkType = editingItem?.linkType ?? 'CUSTOMER_FRAME'
        payload.linkedItemId = editingItem?.linkedItemId ?? undefined
      }
      if (prescriptionType) {
        const backendType = prescriptionType.startsWith('SINGLE_') ? 'SINGLE' : prescriptionType
        const rx = customerPrescription as any

        const toStr = (v: any) => {
          if (v == null || v === '') return undefined
          return String(v).replace(/^\+/, '')
        }

        payload.prescription = {
          prescriptionType: backendType,
          prescriptionSource: 'MANUAL',
          r_sph: toStr(rx?.far_r_sph ?? rx?.r_sph),
          r_cyl: toStr(rx?.far_r_cyl ?? rx?.r_cyl),
          r_aks: rx?.far_r_aks ?? rx?.r_aks ? parseInt(String(rx?.far_r_aks ?? rx?.r_aks)) : undefined,
          r_add: toStr(rx?.far_r_add ?? rx?.r_add),
          r_pd: toStr(rx?.far_r_pd ?? rx?.r_pd),
          l_sph: toStr(rx?.far_l_sph ?? rx?.l_sph),
          l_cyl: toStr(rx?.far_l_cyl ?? rx?.l_cyl),
          l_aks: rx?.far_l_aks ?? rx?.l_aks ? parseInt(String(rx?.far_l_aks ?? rx?.l_aks)) : undefined,
          l_add: toStr(rx?.far_l_add ?? rx?.l_add),
          l_pd: toStr(rx?.far_l_pd ?? rx?.l_pd),
        }
      }
    }
    return payload
  }

  async function commitSave(payload: Record<string, unknown>, pairWithItemId?: string) {
    if (pairWithItemId) {
      payload.pairWithItemId = pairWithItemId
    }
    if (editingItem?.id) {
      await updateItem(saleId, editingItem.id, payload as any)
    } else {
      await addItem(saleId, payload as any)
    }
    const updated = await getSaleById(saleId)
    onSaleUpdated(updated)
    setPendingLinkedItemId(null)
    setPairPrompt(null)
    close()
  }

  async function save() {
    if (!pickedProduct) return
    setError(null)
    if (stoksuzSor && !stoksuzKaynak) {
      setError('Bu ürün mağaza stoğunda görünmüyor: "Firmadan sipariş edilecek" ya da "Mağazada vardı, teslim edildi" seçin.')
      return
    }
    try {
      const payload = buildSavePayload()
      if (!payload) return

      const isNewCustomerFrame =
        !editingItem?.id &&
        pickedType?.type === 'LENS' &&
        payload.linkType === 'CUSTOMER_FRAME'

      if (isNewCustomerFrame) {
        const candidate = findUnpairedCustomerFrameCandidate()
        if (candidate) {
          setPairPrompt({ candidateId: candidate.id, candidateName: candidate.name, payload })
          return
        }
      }

      await commitSave(payload)
    } catch (e: any) {
      setError(e?.response?.data?.message ?? 'Kalem eklenemedi')
    }
  }

  function openEdit(item: any) {
    setModalOpen(true)
    setEditingItem(item)
    setPrescriptionType(item?.prescription?.prescriptionType ?? '')
    setMaintenanceNature(item?.maintenanceNature ?? '')
    setMaintenanceDescription(item?.maintenanceDescription ?? '')
    setError(null)
    const matchedType = typeCards.find((t) => t.type === item?.product?.category) ?? typeCards[0]
    setPickedType(matchedType)
    const urunAdi =
      (item.odooProductName && !String(item.odooProductName).includes('PLACEHOLDER'))
        ? item.odooProductName
        : item.product?.name && !String(item.product.name).includes('PLACEHOLDER')
        ? item.product.name
        : 'Cam'
    setPickedProduct({
      odooVariantId: String(item?.odooProductId ?? item?.product?.odooId ?? item?.productId ?? '').replace(/^odoo_/, ''),
      ad: urunAdi,
      varyant: '',
      name: urunAdi,
      price: String(item?.unitPrice ?? item?.product?.price ?? '0'),
    })
    setQty(String(item?.qty ?? 1))
    setUnitPrice(String(item?.unitPrice ?? item?.product?.price ?? ''))
    setDiscountInput(String(item?.discount ?? '0'))
    setDiscountType('amount')
    // KDV: önce bu kalemde zaten kayıtlı oran varsa o korunur (aşağıdaki
    // useEffect), yoksa kategori varsayılanı uygulanır. Personel dropdown'dan
    // değiştirebilir.
    setStep(4)
  }

  // 16.10.2026 — KDV artık Odoo'dan OTOMATİK OKUNMUYOR (Odoo'daki ürün bazlı
  // vergi kaydı sehven yanlış girilebiliyor — "bu cam %20 kayıtlı ama olması
  // gereken %10" şikayeti). Bunun yerine mağazanın kendi kategori tablosundan
  // (kategoriKdvOrani) bir VARSAYILAN seçiliyor; personel dropdown'dan
  // istediği an değiştirebilir, kilitli değil. Zaten kayıtlı bir kalem
  // düzenleniyorsa (editingItem) önce o kalemde kayıtlı oran korunur.
  useEffect(() => {
    if (!modalOpen || step !== 4 || !taxes.length) return
    if (editingItem) {
      const existing = Number(editingItem?.taxRate ?? editingItem?.product?.taxRate)
      if (Number.isFinite(existing) && existing > 0) {
        const match = taxes.find((t) => Math.abs(t.amount - existing) < 0.1)
        if (match) {
          setSelectedTaxId(match.id)
          return
        }
      }
    }
    const oran = kategoriKdvOrani(pickedType?.type, pickedKategoriId)
    const match = taxes.find((t) => Math.abs(t.amount - oran) < 0.1)
    if (match) setSelectedTaxId(match.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen, step, taxes, editingItem, pickedType, pickedKategoriId])

  return (
    <div style={{ backgroundColor: 'white', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div style={{ fontWeight: 800 }}>Kalemler</div>
        <button
          type="button"
          onClick={open}
          style={{
            backgroundColor: '#C8102E',
            color: 'white',
            border: 'none',
            borderRadius: '10px',
            padding: '10px 14px',
            cursor: 'pointer',
            fontWeight: 800,
          }}
        >
          + Kalem Ekle
        </button>
      </div>

      <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {items.length === 0 ? <div style={{ fontSize: '13px', color: '#6b7280' }}>Henüz kalem yok.</div> : null}
        {ustSeviyeKalemler(items.filter((it) => String(it.status).toUpperCase() !== 'VOID'))
          .map((it) => (
          <div
            key={it.id}
            style={{
              border: '1px solid #e5e7eb',
              borderRadius: '10px',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ fontWeight: 800, fontSize: 14, color: '#111', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {(() => {
                  const urunAdi =
                    it.odooProductName ||
                    (it.product?.name !== '__ODOO_PLACEHOLDER__' ? it.product?.name : null) ||
                    'Odoo Ürünü'
                  return urunAdi
                })()}
              </div>
              <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                {(it.odooCategoryId === 6 || it.odooCategoryId === 7) &&
                items.filter(
                  (other) => other.linkedItemId === it.id && String(other.status).toUpperCase() !== 'VOID',
                ).length < 2 ? (
                  <button
                    type="button"
                    onClick={() => {
                      resetModalState()
                      setModalOpen(true)
                      setPickedType(lensTypeCard)
                      setCatStack([getKategoriTreeRoot('LENS')])
                      setCatPath([])
                      setStep(2)
                      setPendingLinkedItemId(it.id)
                    }}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid #059669',
                      backgroundColor: 'white',
                      color: '#059669',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    + Cam Ekle
                  </button>
                ) : null}
                {isLensMeasurementSaleItem(it) ? (
                  <button
                    type="button"
                    onClick={() => setOzelIslemPencere({ cam: it, duzenlenen: null })}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid #7c3aed',
                      backgroundColor: 'white',
                      color: '#7c3aed',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    🎨 Özel İşlem
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => (isHazirGunesCamiItem(it) ? setGunesPencere({ duzenlenen: it }) : openEdit(it))}
                  style={editBtnStyle}
                >
                  Düzenle
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const bagliIslem = camOzelIslemleri(items, it.id).length
                    const ok = window.confirm(
                      bagliIslem
                        ? `Bu kalemi ve ona bağlı ${bagliIslem} özel işlemi silmek istediğinize emin misiniz?`
                        : 'Bu kalemi silmek istediğinize emin misiniz?',
                    )
                    if (!ok) return
                    try {
                      await deleteItem(saleId, it.id)
                      const updated = await getSaleById(saleId)
                      onSaleUpdated(updated)
                    } catch (e: any) {
                      setError(e?.response?.data?.message ?? 'Kalem silinemedi')
                    }
                  }}
                  style={deleteBtnStyle}
                >
                  Sil
                </button>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, alignItems: 'end' }}>
              <div style={{ fontSize: 12, color: '#111' }}>
                <span style={{ fontWeight: 800 }}>Adet:</span> {it.qty}
              </div>
              <div style={{ fontSize: 12, color: '#111' }}>
                <span style={{ fontWeight: 800 }}>Liste:</span> {money(it.unitPrice)}
              </div>
              <div style={{ fontSize: 12, color: '#111' }}>
                <span style={{ fontWeight: 800 }}>İndirim:</span> {money(it.discount)}
              </div>
              <div style={{ fontSize: 12, color: '#111', textAlign: 'right' }}>
                <span style={{ fontWeight: 900, fontSize: 16 }}>Tutar: {money(it.lineTotal)}</span>
              </div>
            </div>
            {!isLensMeasurementSaleItem(it) && (it.maintenanceNature || it.maintenanceDescription) ? (
              <div style={{ fontSize: 12, color: '#4b5563' }}>
                {nitelikSatirlari(it.maintenanceNature).map((satir) => (
                  <div key={satir}>{satir}</div>
                ))}
                {it.maintenanceDescription ? <div style={{ fontStyle: 'italic' }}>Açıklama: {it.maintenanceDescription}</div> : null}
              </div>
            ) : null}
            {camOzelIslemleri(items, it.id).map((oi) => (
              <div
                key={oi.id}
                style={{
                  marginLeft: 14,
                  padding: '8px 10px',
                  borderLeft: '3px solid #7c3aed',
                  background: '#f5f3ff',
                  borderRadius: 8,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, fontSize: 12, color: '#111' }}>
                  <div style={{ fontWeight: 800, fontSize: 13 }}>🎨 {ozelIslemAdi(oi)}</div>
                  {nitelikSatirlari(oi.maintenanceNature).map((satir) => (
                    <div key={satir} style={{ color: '#4b5563' }}>{satir}</div>
                  ))}
                  {oi.maintenanceDescription ? (
                    <div style={{ color: '#6b7280', fontStyle: 'italic' }}>Firmaya not: {oi.maintenanceDescription}</div>
                  ) : null}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <span style={{ fontWeight: 800, fontSize: 13 }}>{money(oi.lineTotal)}</span>
                  <button type="button" onClick={() => setOzelIslemPencere({ cam: it, duzenlenen: oi })} style={editBtnStyle}>
                    Düzenle
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm('Bu özel işlemi silmek istediğinize emin misiniz?')) return
                      try {
                        await deleteItem(saleId, oi.id)
                        onSaleUpdated(await getSaleById(saleId))
                      } catch (e: unknown) {
                        const err = e as { response?: { data?: { message?: string } } }
                        setError(err?.response?.data?.message ?? 'Özel işlem silinemedi')
                      }
                    }}
                    style={deleteBtnStyle}
                  >
                    Sil
                  </button>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>

      {gunesPencere ? (
        <HazirGunesCamiModal
          saleId={saleId}
          duzenlenen={gunesPencere.duzenlenen}
          onClose={() => setGunesPencere(null)}
          onSaved={onSaleUpdated}
        />
      ) : null}
      {ozelIslemPencere ? (
        <OzelIslemModal
          saleId={saleId}
          cam={ozelIslemPencere.cam}
          camAdi={ozelIslemAdi(ozelIslemPencere.cam)}
          duzenlenen={ozelIslemPencere.duzenlenen}
          mevcutIslemler={camOzelIslemleri(items, ozelIslemPencere.cam.id)}
          onClose={() => setOzelIslemPencere(null)}
          onSaved={onSaleUpdated}
        />
      ) : null}
      {modalOpen ? (
        <div style={overlayStyle}>
          <div style={modalStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'center' }}>
              <div style={{ fontWeight: 900 }}>{editingItem ? 'Kalem Düzenle' : 'Kalem Ekle'}</div>
              <button type="button" onClick={close} style={ghostBtnStyle}>
                Kapat
              </button>
            </div>

            {error ? <div style={{ color: '#ef4444', fontSize: '13px', marginTop: '10px' }}>{error}</div> : null}

            {step === 1 ? (
              <div style={{ marginTop: '14px' }}>
                <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '10px', fontWeight: 700 }}>Adım 1 — Ürün tipi seç</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px' }}>
                  {typeCards.map((t) => (
                    <button key={t.type} type="button" onClick={() => onTypePicked(t)} style={typeCardStyle}>
                      <div style={{ fontSize: '18px', fontWeight: 900 }}>
                        {t.icon} {t.title}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {step === (1.5 as any) && frameAkis === 'secim' ? (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 4 }}>
                  {pickedType?.type === 'FRAME' ? 'Optik Gözlük' : 'Güneş Gözlüğü'} — nasıl devam edelim?
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setFrameAkis('kendiCercevesi')
                    setPickedType(lensTypeCard)
                    setCatStack([getKategoriTreeRoot('LENS')])
                    setCatPath([])
                    setStep(2)
                    setPendingLinkedItemId('KENDI_CERCEVE')
                  }}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid #e5e7eb',
                    backgroundColor: 'white',
                    cursor: 'pointer',
                    fontWeight: 800,
                    fontSize: 14,
                    textAlign: 'left',
                  }}
                >
                  👓 Kendi Çerçevesi → Cam Ekle
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFrameAkis('urunAra')
                    setStep(3)
                  }}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid #e5e7eb',
                    backgroundColor: 'white',
                    cursor: 'pointer',
                    fontWeight: 800,
                    fontSize: 14,
                    textAlign: 'left',
                  }}
                >
                  🔍 Ürün Ara → Çerçeve Seç
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFrameAkis('sadeceCerceve')
                    setStep(3)
                  }}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid #e5e7eb',
                    backgroundColor: 'white',
                    cursor: 'pointer',
                    fontWeight: 800,
                    fontSize: 14,
                    textAlign: 'left',
                  }}
                >
                  🕶 Sadece Çerçeve (Cam Yok)
                </button>

                <button
                  type="button"
                  onClick={() => setStep(1)}
                  style={{
                    padding: '10px',
                    borderRadius: 10,
                    border: '1px solid #e5e7eb',
                    backgroundColor: 'white',
                    cursor: 'pointer',
                    fontSize: 13,
                    color: '#6b7280',
                  }}
                >
                  ← Geri
                </button>
              </div>
            ) : null}

            {step === 2 && pickedType ? (
              <div style={{ marginTop: '14px' }}>
                <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '10px', fontWeight: 700 }}>
                  Adım 2 — Alt kategori ({pickedType.title})
                  {catPath.length ? ` · ${catPath.join(' › ')}` : ''}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {currentCatOptions.map((node) => (
                    <button
                      key={node.label}
                      type="button"
                      onClick={() => onCategoryNodePicked(node)}
                      style={typeCardStyle}
                    >
                      <span style={{ fontWeight: 800 }}>{node.label}</span>
                      {!isKategoriLeaf(node) ? <span style={{ color: '#9ca3af' }}> ›</span> : null}
                    </button>
                  ))}
                </div>
                <div style={{ marginTop: '10px' }}>
                  <button type="button" onClick={categoryNavBack} style={ghostBtnStyle}>
                    Geri
                  </button>
                </div>
              </div>
            ) : null}

            {step === 3 && pickedType ? (
              <div style={{ marginTop: '14px' }}>
                <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '10px', fontWeight: 700 }}>
                  Ürün ara — {pickedType.title}
                  {pickedKategoriLabel ? ` · ${pickedKategoriLabel}` : ''}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  {ARAMA_YONTEMLERI.map((y) => (
                    <button
                      key={y.id}
                      type="button"
                      onClick={() => setAramaYontemi(y.id)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 6,
                        border: '1px solid #e5e7eb',
                        backgroundColor: aramaYontemi === y.id ? '#C8102E' : 'white',
                        color: aramaYontemi === y.id ? 'white' : '#111',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {y.label}
                    </button>
                  ))}
                </div>
                {(
                  (pickedKategoriId != null && STOK_CAM_KATEGORI_IDS.includes(pickedKategoriId)) ||
                  (pickedKategoriIds?.some((id) => STOK_CAM_KATEGORI_IDS.includes(id)) ?? false)
                ) && customerPrescription && !receteOnerisiAcik ? (
                  <div style={{ marginBottom: 12 }}>
                    <button
                      type="button"
                      onClick={() => setReceteOnerisiAcik(true)}
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        padding: '8px 14px',
                        borderRadius: 8,
                        border: '1px solid #bfdbfe',
                        background: '#eff6ff',
                        color: '#1d4ed8',
                        cursor: 'pointer',
                      }}
                    >
                      ✦ Reçeteye göre öneri göster
                    </button>
                  </div>
                ) : null}
                {(
                  (pickedKategoriId != null && STOK_CAM_KATEGORI_IDS.includes(pickedKategoriId)) ||
                  (pickedKategoriIds?.some((id) => STOK_CAM_KATEGORI_IDS.includes(id)) ?? false)
                ) && customerPrescription && receteOnerisiAcik ? (() => {
                  const rx = customerPrescription as any
                  const uzakVar = receteUzakVar(rx)
                  const yakinVar = receteYakinVar(rx)
                  const tabDefs: Array<{ key: OneriTarafKey; label: string; sph: string; cyl: string }> = []
                  if (uzakVar && yakinVar) {
                    tabDefs.push(
                      { key: 'uzak_r', label: 'Uzak Sağ', sph: rx?.far_r_sph ?? '—', cyl: rx?.far_r_cyl ?? '—' },
                      { key: 'uzak_l', label: 'Uzak Sol', sph: rx?.far_l_sph ?? '—', cyl: rx?.far_l_cyl ?? '—' },
                      { key: 'yakin_r', label: 'Yakın Sağ', sph: rx?.near_r_sph ?? '—', cyl: rx?.near_r_cyl ?? '—' },
                      { key: 'yakin_l', label: 'Yakın Sol', sph: rx?.near_l_sph ?? '—', cyl: rx?.near_l_cyl ?? '—' },
                    )
                  } else if (uzakVar) {
                    tabDefs.push(
                      { key: 'uzak_r', label: 'Uzak Sağ', sph: rx?.far_r_sph ?? '—', cyl: rx?.far_r_cyl ?? '—' },
                      { key: 'uzak_l', label: 'Uzak Sol', sph: rx?.far_l_sph ?? '—', cyl: rx?.far_l_cyl ?? '—' },
                    )
                  } else if (yakinVar) {
                    tabDefs.push(
                      { key: 'yakin_r', label: 'Yakın Sağ', sph: rx?.near_r_sph ?? '—', cyl: rx?.near_r_cyl ?? '—' },
                      { key: 'yakin_l', label: 'Yakın Sol', sph: rx?.near_l_sph ?? '—', cyl: rx?.near_l_cyl ?? '—' },
                    )
                  } else {
                    tabDefs.push(
                      { key: 'uzak_r', label: 'Uzak Sağ', sph: rx?.far_r_sph ?? '—', cyl: rx?.far_r_cyl ?? '—' },
                      { key: 'uzak_l', label: 'Uzak Sol', sph: rx?.far_l_sph ?? '—', cyl: rx?.far_l_cyl ?? '—' },
                    )
                  }
                  const activeKey = tabDefs.some((t) => t.key === oneriTaraf) ? oneriTaraf : tabDefs[0].key
                  const onerilenHam = [
                    ...receteOneriSonuclari.tam.map((u) => ({ ...u, _eslesme: 'tam' as const, _terim: receteOneriTerimler.tam })),
                    ...receteOneriSonuclari.transpoze.map((u) => ({ ...u, _eslesme: 'transpoze' as const, _terim: receteOneriTerimler.transpoze })),
                  ]
                  // Markaya göre grupla: "1.56 Blue -0200 -0200" ve "1.56 Blue -0400 0200"
                  // gibi AYNI markanın farklı SPH/CYL varyantları artık exact-match
                  // filtresinden (terimBirebirGeciyorMu) geçtiği için her markadan
                  // SADECE gerçek reçeteye uyan TEK satırı gösteriyoruz — tam
                  // eşleşme sırada önce geldiği için transpozeye tercih edilir.
                  const markaGorulenler = new Set<string>()
                  const onerilen: typeof onerilenHam = []
                  for (const u of onerilenHam) {
                    const marka = stokCamMarkaCikar(u, u._terim)
                    if (markaGorulenler.has(marka)) continue
                    markaGorulenler.add(marka)
                    onerilen.push(u)
                  }
                  return (
                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '12px 14px', marginBottom: 12 }}>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#1d4ed8', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          ✦ Reçeteye göre öneri
                          {receteOneriYukleniyor && <span style={{ color: '#6b7280', fontSize: 11 }}>aranıyor…</span>}
                          {!receteOneriYukleniyor && onerilen.length > 0 && <span style={{ background: '#dbeafe', color: '#1d4ed8', fontSize: 11, padding: '2px 8px', borderRadius: 999 }}>{onerilen.length} eşleşme</span>}
                        </div>
                        <button
                          type="button"
                          onClick={() => setReceteOnerisiAcik(false)}
                          style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          Gizle
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                        {tabDefs.map((tab) => (
                          <button
                            key={tab.key}
                            type="button"
                            onClick={() => setOneriTaraf(tab.key)}
                            style={{
                              fontSize: 12,
                              padding: '4px 10px',
                              borderRadius: 6,
                              border: '1px solid #bfdbfe',
                              background: activeKey === tab.key ? '#1d4ed8' : 'white',
                              color: activeKey === tab.key ? 'white' : '#1d4ed8',
                              cursor: 'pointer',
                              fontWeight: 700,
                            }}
                          >
                            {tab.label} · {tab.sph} / {tab.cyl}
                          </button>
                        ))}
                      </div>
                      {onerilen.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#6b7280' }}>Reçeteye uygun stok bulunamadı — aşağıdan arama yapın.</div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {onerilen.map((u: any) => (
                            <div key={String(u.id)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'white', border: `1px solid ${u._eslesme === 'tam' ? '#1d4ed8' : '#93c5fd'}`, borderRadius: 8, padding: '8px 10px' }}>
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 700, color: '#1a1a2e' }}>{u.ad}</div>
                                <div style={{ fontSize: 11, color: u._eslesme === 'tam' ? '#1d4ed8' : '#6b7280', marginTop: 2 }}>
                                  {u._eslesme === 'tam' ? '✓ Tam eşleşme' : '↔ Transpoze eşleşme'}
                                </div>
                              </div>
                              <button type="button" onClick={() => pickSearchResult(u)} style={{ fontSize: 12, padding: '5px 12px', borderRadius: 6, border: 'none', background: '#1d4ed8', color: 'white', cursor: 'pointer', fontWeight: 700 }}>
                                Seç
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })() : null}

                {lensKategoriler.length > 0 && customerPrescription && (kontaktLensReceteVar(customerPrescription) || ['r', 'l'].some((t) => lensRxAlan(customerPrescription, t as 'r' | 'l', 'sph') != null && lensRxAlan(customerPrescription, t as 'r' | 'l', 'sph') !== '')) ? (() => {
                  const rx = customerPrescription as any
                  const activeTaraf = kontaktOneriTaraf
                  const onerilen = lensOneriSonuc.map((u) => ({
                    ...u,
                    _eslesme: 'tam' as const,
                  }))
                  return (
                    <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '12px 14px', marginBottom: 12 }}>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#1d4ed8', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                        ✦ Reçeteye göre öneri
                        {onerilen.length > 0 && (
                          <span style={{ background: '#dbeafe', color: '#1d4ed8', fontSize: 11, padding: '2px 8px', borderRadius: 999 }}>
                            {onerilen.length} eşleşme
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => setKontaktOneriTaraf('r')}
                          style={{
                            fontSize: 12,
                            padding: '4px 10px',
                            borderRadius: 6,
                            border: '1px solid #bfdbfe',
                            background: activeTaraf === 'r' ? '#1d4ed8' : 'white',
                            color: activeTaraf === 'r' ? 'white' : '#1d4ed8',
                            cursor: 'pointer',
                            fontWeight: 700,
                          }}
                        >
                          Sağ göz · {lensRxOzet(rx, 'r')}{lensReceteDaimidenMi(rx, 'r') ? ' (daimi reçeteden)' : ''}
                        </button>
                        <button
                          type="button"
                          onClick={() => setKontaktOneriTaraf('l')}
                          style={{
                            fontSize: 12,
                            padding: '4px 10px',
                            borderRadius: 6,
                            border: '1px solid #bfdbfe',
                            background: activeTaraf === 'l' ? '#1d4ed8' : 'white',
                            color: activeTaraf === 'l' ? 'white' : '#1d4ed8',
                            cursor: 'pointer',
                            fontWeight: 700,
                          }}
                        >
                          Sol göz · {lensRxOzet(rx, 'l')}{lensReceteDaimidenMi(rx, 'l') ? ' (daimi reçeteden)' : ''}
                        </button>
                      </div>
                      {lensOneriYukleniyor ? (
                        <div style={{ fontSize: 12, color: '#6b7280' }}>aranıyor…</div>
                      ) : onerilen.length === 0 ? (
                        <div style={{ fontSize: 12, color: '#6b7280' }}>Reçeteye uygun lens bulunamadı — aşağıdan arama yapın.</div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {onerilen.map((u: any) => (
                            <div
                              key={String(u.id)}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                background: 'white',
                                border: '1px solid #1d4ed8',
                                borderRadius: 8,
                                padding: '8px 10px',
                              }}
                            >
                              <div>
                                <div style={{ fontSize: 13, fontWeight: 700, color: '#1a1a2e' }}>{u.ad}</div>
                                {u.varyant ? (
                                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>{u.varyant}</div>
                                ) : null}
                                <div style={{ fontSize: 11, color: '#1d4ed8', marginTop: 2 }}>✓ Reçeteye uygun</div>
                              </div>
                              <button
                                type="button"
                                onClick={() => pickSearchResult(u)}
                                style={{
                                  fontSize: 12,
                                  padding: '5px 12px',
                                  borderRadius: 6,
                                  border: 'none',
                                  background: '#1d4ed8',
                                  color: 'white',
                                  cursor: 'pointer',
                                  fontWeight: 700,
                                }}
                              >
                                Seç
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })() : null}

                {cerceveModu ? (
                  <div style={{ marginBottom: 4 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1.5fr 1fr 1fr', gap: 8 }}>
                      {(
                        [
                          ['ad', 'Ürün adı / marka', 'örn. MATTEO veya MAT'],
                          ['model', 'Model', 'örn. 265'],
                          ['renk', 'Renk', 'örn. C6 veya 6'],
                          ['olcu', 'Ölçü', 'boş bırakılabilir'],
                        ] as const
                      ).map(([alan, etiket, ornek], i) => (
                        <label key={alan} style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>
                          {etiket}
                          <input
                            autoFocus={i === 0}
                            value={cerceveAra[alan]}
                            onChange={(e) => setCerceveAra((o) => ({ ...o, [alan]: e.target.value }))}
                            placeholder={ornek}
                            style={{ ...inputStyle, marginBottom: 0, marginTop: 4 }}
                          />
                        </label>
                      ))}
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginTop: 8, cursor: 'pointer' }}>
                      <input type="checkbox" checked={sadeceStokta} onChange={(e) => setSadeceStokta(e.target.checked)} />
                      Sadece bu mağazada stokta olanlar
                    </label>
                    <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>
                      Kutulardan birini doldurmanız yeter; en çok uyanlar en üstte listelenir.
                    </div>
                  </div>
                ) : null}

                {!cerceveModu && aramaYontemi === 'ad' && pickedKategoriId == null && !pickedKategoriIds?.length ? (
                  <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 8 }}>
                    Kategori seçilmedi — tüm kategorilerde aranıyor.
                  </div>
                ) : null}

                {cerceveModu ? null : (
                <BarkodKameraInput
                  value={q}
                  onChange={setQ}
                  kameraEnabled={aramaYontemi === 'barkod'}
                  kameraOpen={kameraAcik}
                  onKameraOpenChange={setKameraAcik}
                  onScan={async (kod) => {
                    const lokasyon = getAktifLokasyon()
                    const scan = await handleScannedBarcode(kod, lokasyon)
                    setAramaYontemi(scan.yontem)
                    setQ(scan.q)
                    if (scan.results) setSearchResults(scan.results)
                  }}
                  placeholder={aramaYontemi === 'barkod' ? 'Barkod okutun veya yazın...' : 'En az 1 karakter ara...'}
                  inputStyle={{ ...inputStyle, marginBottom: 0 }}
                />
                )}
                <div style={{ marginTop: '10px', maxHeight: '320px', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {productsLoading ? <div style={{ fontSize: '13px', color: '#6b7280' }}>Aranıyor...</div> : null}
                  {!productsLoading &&
                  (cerceveModu
                    ? Boolean(cerceveAra.ad.trim() || cerceveAra.model.trim() || cerceveAra.renk.trim())
                    : q.trim().length >= 1) &&
                  searchResults.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#6b7280', padding: '8px 0' }}>
                      Sonuç bulunamadı.
                    </div>
                  ) : null}
                  {searchResults.map((u) => (
                    <div key={String(u.id)} style={resultCardStyle}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 800, fontSize: '14px' }}>{u.ad}</div>
                        {u.model || u.renk || u.olcu ? (
                          <div style={{ fontSize: '13px', color: '#111827', marginTop: '2px', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                            {u.model ? <span>Model: <b>{u.model}</b></span> : null}
                            {u.renk ? <span>Renk: <b>{u.renk}</b></span> : null}
                            {u.olcu ? <span>Ölçü: <b>{u.olcu}</b></span> : null}
                          </div>
                        ) : u.varyant ? (
                          <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '2px' }}>Varyant: {u.varyant}</div>
                        ) : null}
                        <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '4px' }}>
                          {u.fiyat != null ? <>Fiyat: {money(u.fiyat)}</> : null}
                          {u.lotNo ? <> · Lot: {u.lotNo}</> : null}
                          {(u as any).utsKodu ? <> · UTS: {(u as any).utsKodu}</> : null}
                        </div>
                        <div
                          style={{
                            fontSize: '12px',
                            marginTop: '2px',
                            color: (u.stok ?? 0) === 0 ? '#dc2626' : '#4b5563',
                            fontWeight: (u.stok ?? 0) === 0 ? 600 : 400,
                          }}
                        >
                          Stok: {u.stok ?? 0} adet
                        </div>
                      </div>
                      <button type="button" onClick={() => pickSearchResult(u)} style={primaryBtnStyle}>
                        Seç
                      </button>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: '10px' }}>
                  <button type="button" onClick={searchNavBack} style={ghostBtnStyle}>
                    Geri
                  </button>
                </div>
              </div>
            ) : null}

            {step === 4 && pickedProduct ? (
              <div style={{ marginTop: '14px' }}>
                <div style={{ fontSize: '13px', color: '#6b7280', marginBottom: '10px', fontWeight: 700 }}>
                  Adım 4 — Miktar / Fiyat ({pickedProduct.name})
                </div>
                {stoksuzSor ? (
                  <div style={{ marginBottom: 12, padding: 10, borderRadius: 8, border: '2px solid #f59e0b', background: '#fffbeb' }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#92400e', marginBottom: 6 }}>Bu ürün mağaza stoğunda görünmüyor. Firmadan sipariş mi?</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {([['FIRMA', 'Firmadan sipariş edilecek'], ['MAGAZA', 'Mağazada vardı, müşteriye teslim edildi']] as const).map(([k, ad]) => (
                        <button key={k} type="button" onClick={() => setStoksuzKaynak(k)}
                          style={{ padding: '8px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 700,
                            border: stoksuzKaynak === k ? '2px solid #C8102E' : '1px solid #d1d5db', background: stoksuzKaynak === k ? '#fee2e2' : 'white' }}>
                          {ad}
                        </button>
                      ))}
                    </div>
                    <div style={{ fontSize: 11, color: '#6b7280', marginTop: 6 }}>
                      Firmadan sipariş: ürün girişinde "Kime?" listesinde bu müşteriye bekler. Mağazada vardı: satış tamamlanınca teslim edildi olur, stok düzeltilir.
                    </div>
                  </div>
                ) : null}
                {pickedType?.type === 'LENS' ? (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', marginBottom: 6 }}>
                      Reçete Tipi
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {[
                        { id: 'SINGLE', label: 'Daimi', sub: 'FAR' },
                        { id: 'SINGLE', label: 'Yakın', sub: 'NEAR' },
                        { id: 'PROGRESSIVE', label: 'Progresif', sub: '' },
                        { id: 'BIFOCAL', label: 'Bifokal', sub: '' },
                        { id: 'SUNGLASSES', label: 'Düzeltmesiz', sub: '' },
                      ].map((t) => (
                        <button
                          key={t.label}
                          type="button"
                          onClick={() => setPrescriptionType(t.id === 'SINGLE' ? `SINGLE_${t.sub}` : t.id)}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 8,
                            border: `1px solid ${prescriptionType === (t.id === 'SINGLE' ? `SINGLE_${t.sub}` : t.id) ? '#C8102E' : '#e5e7eb'}`,
                            backgroundColor: prescriptionType === (t.id === 'SINGLE' ? `SINGLE_${t.sub}` : t.id) ? '#C8102E' : 'white',
                            color: prescriptionType === (t.id === 'SINGLE' ? `SINGLE_${t.sub}` : t.id) ? 'white' : '#374151',
                            fontWeight: 700,
                            fontSize: 12,
                            cursor: 'pointer',
                          }}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {pickedType?.type === 'MAINTENANCE' ? (
                  <div style={{ marginBottom: 12, display: 'grid', gap: 10 }}>
                    <label>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: '#6b7280',
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          marginBottom: 6,
                        }}
                      >
                        Niteliği
                      </div>
                      <input
                        type="text"
                        value={maintenanceNature}
                        onChange={(e) => setMaintenanceNature(e.target.value)}
                        placeholder="Örn. Orijinal menteşe"
                        style={inputStyle}
                      />
                    </label>
                    <label>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: '#6b7280',
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          marginBottom: 6,
                        }}
                      >
                        Açıklama
                      </div>
                      <textarea
                        value={maintenanceDescription}
                        onChange={(e) => setMaintenanceDescription(e.target.value)}
                        placeholder="Bakım/onarım ile ilgili detaylı açıklama"
                        rows={3}
                        style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                      />
                    </label>
                  </div>
                ) : null}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
                  <Field label="Adet" value={qty} onChange={setQty} />
                  <Field label="Birim Fiyat" value={unitPrice} onChange={setUnitPrice} />
                  <Field label="İndirim" value={discountInput} onChange={setDiscountInput} />
                </div>
                {personelFiyatYetkisiVar ? (
                  <div
                    style={{
                      marginTop: 10,
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid #fde68a',
                      background: '#fffbeb',
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: '#92400e' }}>
                      <input
                        type="checkbox"
                        checked={personelFiyatUygulanacak}
                        disabled={personelFiyatYukleniyor}
                        onChange={(e) => void personelFiyatToggle(e.target.checked)}
                      />
                      Personel Fiyatı Uygula
                    </label>
                    {personelFiyatYukleniyor ? (
                      <div style={{ fontSize: 12, color: '#92400e', marginTop: 4 }}>Hesaplanıyor…</div>
                    ) : null}
                    {personelFiyatHata ? (
                      <div style={{ fontSize: 12, color: '#dc2626', marginTop: 4 }}>{personelFiyatHata}</div>
                    ) : null}
                  </div>
                ) : null}
                                <div style={{ marginTop: 10, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}>
                    <input
                      type="radio"
                      name="discountType"
                      checked={discountType === 'amount'}
                      onChange={() => setDiscountType('amount')}
                    />
                    ₺ Tutar
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700 }}>
                    <input
                      type="radio"
                      name="discountType"
                      checked={discountType === 'percent'}
                      onChange={() => setDiscountType('percent')}
                    />
                    % Oran
                  </label>
                </div>
                <div style={{ marginTop: 10 }}>
                  <label>
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        color: '#6b7280',
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        marginBottom: '6px',
                      }}
                    >
                      KDV ORANI (kategori varsayılanı — değiştirilebilir)
                    </div>
                    <select
                      value={selectedTaxId ?? ''}
                      onChange={(e) => setSelectedTaxId(e.target.value ? Number(e.target.value) : null)}
                      style={{ ...inputStyle, fontWeight: 700 }}
                    >
                      <option value="">Seçiniz</option>
                      {taxes.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name ?? `%${t.amount}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div style={{ marginTop: '12px', display: 'flex', gap: '10px' }}>
                  <button type="button" onClick={() => (editingItem ? close() : setStep(3))} style={{ ...ghostBtnStyle, flex: 1 }}>
                    Geri
                  </button>
                  <button type="button" onClick={() => void save()} style={{ ...primaryBtnStyle, flex: 1, padding: '12px 14px' }}>
                    Kaydet
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {pairPrompt ? (
        <div style={{ ...overlayStyle, zIndex: 60 }}>
          <div style={{ ...modalStyle, maxWidth: 440 }}>
            <div style={{ fontWeight: 900, fontSize: 16, marginBottom: 8 }}>Cam eşleştirme</div>
            <div style={{ fontSize: 14, color: '#374151', marginBottom: 20, lineHeight: 1.5 }}>
              Bu cam, <strong>{pairPrompt.candidateName}</strong> ile aynı gözlüğe mi ait?
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  void commitSave(pairPrompt.payload, pairPrompt.candidateId).catch((e: any) => {
                    setError(e?.response?.data?.message ?? 'Kalem eklenemedi')
                    setPairPrompt(null)
                  })
                }}
                style={{ ...primaryBtnStyle, width: '100%', textAlign: 'center' }}
              >
                Evet, eşle
              </button>
              <button
                type="button"
                onClick={() => {
                  void commitSave(pairPrompt.payload).catch((e: any) => {
                    setError(e?.response?.data?.message ?? 'Kalem eklenemedi')
                    setPairPrompt(null)
                  })
                }}
                style={{ ...ghostBtnStyle, width: '100%' }}
              >
                Hayır, ayrı gözlük / tek cam
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label>
      <div style={{ fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '6px' }}>
        {label}
      </div>
      <input value={value} onChange={(e) => onChange(e.target.value)} style={inputStyle} />
    </label>
  )
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(0,0,0,0.35)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
  zIndex: 50,
}

const modalStyle: CSSProperties = {
  width: '100%',
  maxWidth: '720px',
  maxHeight: '90vh',
  overflowY: 'auto',
  backgroundColor: 'white',
  borderRadius: '14px',
  border: '1px solid #e5e7eb',
  boxShadow: '0 10px 30px rgba(0,0,0,0.15)',
  padding: '16px',
}

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  border: '1px solid #e5e7eb',
  borderRadius: '10px',
  fontSize: '14px',
  outline: 'none',
}

const typeCardStyle: CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: '12px',
  padding: '14px',
  cursor: 'pointer',
  textAlign: 'left',
  backgroundColor: 'white',
}

const resultCardStyle: CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: '12px',
  padding: '12px',
  display: 'flex',
  justifyContent: 'space-between',
  gap: '12px',
  alignItems: 'center',
}

const primaryBtnStyle: CSSProperties = {
  backgroundColor: '#C8102E',
  color: 'white',
  border: 'none',
  borderRadius: '10px',
  padding: '10px 12px',
  cursor: 'pointer',
  fontWeight: 800,
}

const ghostBtnStyle: CSSProperties = {
  border: '1px solid #e5e7eb',
  backgroundColor: '#f3f4f6',
  borderRadius: '10px',
  padding: '10px 14px',
  cursor: 'pointer',
  fontWeight: 700,
}

const editBtnStyle: CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: 6,
  padding: '4px 10px',
  fontSize: 12,
  cursor: 'pointer',
  backgroundColor: 'white',
  fontWeight: 700,
}

const deleteBtnStyle: CSSProperties = {
  border: '1px solid #fca5a5',
  borderRadius: 6,
  padding: '4px 10px',
  fontSize: 12,
  cursor: 'pointer',
  color: '#ef4444',
  backgroundColor: '#fef2f2',
  fontWeight: 800,
}
