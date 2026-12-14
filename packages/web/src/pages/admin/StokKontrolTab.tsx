import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  getOdooKategoriler,
  getStokKontrol,
  indirUtsDuzeltmeSablon,
  olusturTransferTalebi,
  type StokKontrolUrun,
} from '../../api/stok.api'
import { createTransfer, searchTransferProductLots } from '../../api/transfer.api'
import { extractApiErrorMessage } from '../../utils/extractApiErrorMessage'
import { transferHataMesaji } from '../../utils/transferError'
import { AccordionSection, PRIMARY } from '../StokSorgulaPage'
import { adminApi } from './AdminLayout'

const LOKASYONLAR = ['GVN1', 'GVN3', 'GVN4', 'GVN6', 'GVN8', 'GVN9', 'GVNP', 'GVN2', 'GVN7', 'GVN10', 'GUVENP2', 'ANADEPO', 'ETICARET', 'GVN5']
// 25.11.2026 — filtre paneli Depo › Stok Durumu ile aynı görünümde: şube radyo listesi (alfabetik)
const LOKASYON_ETIKET: Record<string, string> = { ANADEPO: 'ANA-DEPO', ETICARET: 'E-TİCARET' }
const LOKASYON_SIRALI = [...LOKASYONLAR].sort((a, b) => (LOKASYON_ETIKET[a] ?? a).localeCompare(LOKASYON_ETIKET[b] ?? b, 'tr', { numeric: true }))

type LotSatir = {
  lotId: number | null
  lotNo: string
  sube: string
  miktar: number
  utsKodu: string | null
  utsDurumu: string
}

type LotTransferCtx = {
  productId: number
  urunAdi: string
  lot: LotSatir
}

function readAdminUser(): { id?: string; name?: string } | null {
  try {
    const raw = localStorage.getItem('admin-user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function bugunTarih() {
  return new Date().toISOString().slice(0, 10)
}

const LOKASYON_ID_MAP: Record<string, number> = {
  GVN1: 53, GVN3: 54, GVN4: 55, GVN6: 56, GVN8: 57, GVN9: 58,
  GVN2: 59, GVN10: 60, ANADEPO: 61, GVN5: 62, GVN7: 64, ETICARET: 65, GVNP: 66, GUVENP2: 67,
}

const inp: React.CSSProperties = {
  padding: '7px 12px',
  border: '1px solid #e5e7eb',
  borderRadius: 8,
  fontSize: 13,
  outline: 'none',
  backgroundColor: 'white',
  width: '100%',
  boxSizing: 'border-box',
}
const btn: React.CSSProperties = {
  padding: '8px 16px',
  borderRadius: 8,
  border: 'none',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 700,
}
const btnPrimary: React.CSSProperties = { ...btn, backgroundColor: '#1a1a2e', color: 'white' }
const th: React.CSSProperties = {
  padding: '10px 12px',
  textAlign: 'left',
  fontSize: 11,
  fontWeight: 800,
  color: '#6b7280',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
}
const td: React.CSSProperties = { padding: '10px 12px', fontSize: 13, verticalAlign: 'top' }
const subTh: React.CSSProperties = {
  padding: '8px 12px',
  textAlign: 'left',
  fontSize: 10,
  fontWeight: 800,
  color: '#6b7280',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  borderBottom: '1px solid #e5e7eb',
}
const subTd: React.CSSProperties = { padding: '8px 12px', fontSize: 12, borderBottom: '1px solid #f3f4f6' }

function kullanilabilir(l: { miktar: number; reserved: number }) {
  return Math.max(0, l.miktar - l.reserved)
}

function primaryStockBranch(u: StokKontrolUrun): string | null {
  let best: { kod: string; qty: number } | null = null
  for (const l of u.lokasyonlar) {
    const k = kullanilabilir(l)
    if (k > 0 && (!best || k > best.qty)) best = { kod: l.kod, qty: k }
  }
  return best?.kod ?? null
}

function lokasyonOzet(urun: StokKontrolUrun): string {
  return LOKASYONLAR.map((kod) => {
    const row = urun.lokasyonlar.find((l) => l.kod === kod)
    const miktar = row?.miktar ?? 0
    return `${kod}: ${miktar} adet`
  }).join(', ')
}

function lokasyonBadgeStyle(miktar: number): React.CSSProperties {
  if (miktar > 0) {
    return {
      display: 'inline-block',
      padding: '3px 8px',
      borderRadius: 6,
      fontSize: 11,
      fontWeight: 700,
      backgroundColor: '#dcfce7',
      color: '#166534',
      marginRight: 6,
      marginBottom: 4,
    }
  }
  return {
    display: 'inline-block',
    padding: '3px 8px',
    borderRadius: 6,
    fontSize: 11,
    fontWeight: 600,
    backgroundColor: '#f3f4f6',
    color: '#9ca3af',
    marginRight: 6,
    marginBottom: 4,
  }
}

export default function StokKontrolTab() {
  const [kategoriler, setKategoriler] = useState<Array<{ id: number; complete_name: string }>>([])
  const [arama, setArama] = useState('')
  const [modelArama, setModelArama] = useState('')
  const [acikBolum, setAcikBolum] = useState({ arama: true, sube: true, kategori: true, diger: true })
  const [kategoriId, setKategoriId] = useState('')
  const [fiyatMin, setFiyatMin] = useState('')
  const [fiyatMax, setFiyatMax] = useState('')
  const [stokDurumu, setStokDurumu] = useState<'tumu' | 'var' | 'sifir'>('tumu')
  const [sadeceStokta, setSadeceStokta] = useState(true)
  const [lokasyon, setLokasyon] = useState('')
  // 02.12.2026 — filtrede yalnız aktif şubeler (+ Ana Depo); okunamazsa tam liste
  const [aktifKodlar, setAktifKodlar] = useState<Set<string> | null>(null)
  useEffect(() => {
    adminApi.get('/admin/branches', { params: { aktif: 1 } })
      .then((res) => {
        const kodlar = ((res.data?.data ?? []) as Array<{ code?: string }>).map((x) => String(x.code ?? '').toUpperCase()).filter(Boolean)
        setAktifKodlar(kodlar.length ? new Set(kodlar) : null)
      })
      .catch(() => setAktifKodlar(null))
  }, [])
  const lokasyonListesi = useMemo(() => (aktifKodlar ? LOKASYON_SIRALI.filter((l) => aktifKodlar.has(l)) : LOKASYON_SIRALI), [aktifKodlar])
  const [kdv, setKdv] = useState('')
  const [urunler, setUrunler] = useState<StokKontrolUrun[]>([])
  const [loading, setLoading] = useState(false)
  const [mesaj, setMesaj] = useState<{ tip: 'ok' | 'err'; text: string } | null>(null)
  const [searched, setSearched] = useState(false)
  const [secili, setSecili] = useState<Set<number>>(new Set())
  const [transferAcik, setTransferAcik] = useState(false)
  const [hedefSube, setHedefSube] = useState('')
  const [transferYukleniyor, setTransferYukleniyor] = useState(false)
  const [expandedProductIds, setExpandedProductIds] = useState<Set<number>>(new Set())
  const [lotCache, setLotCache] = useState<Map<number, LotSatir[]>>(new Map())
  const [lotYukleniyor, setLotYukleniyor] = useState<Set<number>>(new Set())
  const [lotTransferCtx, setLotTransferCtx] = useState<LotTransferCtx | null>(null)
  const [lotHedefSube, setLotHedefSube] = useState('')
  const [lotTransferYukleniyor, setLotTransferYukleniyor] = useState(false)
  const [utsSablonYukleniyor, setUtsSablonYukleniyor] = useState(false)

  const seciliUrunler = useMemo(
    () => urunler.filter((u) => secili.has(u.productId)),
    [urunler, secili],
  )

  useEffect(() => {
    getOdooKategoriler().then((k) => setKategoriler(k)).catch(() => {})
  }, [])

  const ara = useCallback(async (): Promise<StokKontrolUrun[]> => {
    const hasFilter = arama.trim() || modelArama.trim() || kategoriId || fiyatMin || fiyatMax
      || stokDurumu !== 'tumu' || lokasyon || kdv
    if (!hasFilter) {
      setMesaj({ tip: 'err', text: 'En az bir filtre seçin veya arama yapın.' })
      return []
    }
    setLoading(true)
    setMesaj(null)
    setSearched(true)
    setSecili(new Set())
    setExpandedProductIds(new Set())
    setLotCache(new Map())
    try {
      const effectiveStokDurumu = sadeceStokta
        ? 'var'
        : (stokDurumu !== 'tumu' ? stokDurumu : undefined)
      const data = await getStokKontrol({
        q: arama.trim() || undefined,
        model: modelArama.trim() || undefined,
        kategoriId: kategoriId ? Number(kategoriId) : undefined,
        fiyatMin: fiyatMin ? Number(fiyatMin) : undefined,
        fiyatMax: fiyatMax ? Number(fiyatMax) : undefined,
        stokDurumu: effectiveStokDurumu,
        lokasyon: lokasyon || undefined,
        kdv: kdv ? Number(kdv) : undefined,
      })
      setUrunler(data)
      return data
    } catch (e: any) {
      setMesaj({ tip: 'err', text: e?.response?.data?.error ?? 'Stok kontrol verisi alınamadı' })
      setUrunler([])
      return []
    } finally {
      setLoading(false)
    }
    // 14.12.2026: modelArama bağımlılıklarda yoktu → Model kutusunun ESKİ değeriyle aranıyordu (bazen çıkıyor bazen çıkmıyor)
  }, [arama, modelArama, kategoriId, fiyatMin, fiyatMax, stokDurumu, sadeceStokta, lokasyon, kdv])

  function toggleExpand(productId: number) {
    const willExpand = !expandedProductIds.has(productId)
    setExpandedProductIds((prev) => {
      const next = new Set(prev)
      if (next.has(productId)) next.delete(productId)
      else next.add(productId)
      return next
    })
    if (willExpand && !lotCache.has(productId)) {
      void yukleLotlar(productId)
    }
  }

  async function yukleLotlar(productId: number, urunOverride?: StokKontrolUrun) {
    const urun = urunOverride ?? urunler.find((u) => u.productId === productId)
    if (!urun) return

    setLotYukleniyor((prev) => new Set(prev).add(productId))
    try {
      const subeler = urun.lokasyonlar.filter((l) => l.miktar > 0).map((l) => l.kod)
      const satirlar: LotSatir[] = []
      for (const sube of subeler) {
        const rows = await searchTransferProductLots(productId, sube, 'admin')
        for (const row of rows) {
          satirlar.push({
            lotId: row.lotId != null && Number.isFinite(Number(row.lotId)) ? Number(row.lotId) : null,
            lotNo: row.lotNo?.trim() || '—',
            sube,
            miktar: Number(row.stok) || 0,
            utsKodu: typeof row.utsKodu === 'string' ? row.utsKodu.trim() || null : null,
            utsDurumu: typeof row.utsDurumu === 'string' ? row.utsDurumu.trim() || '—' : '—',
          })
        }
      }
      setLotCache((prev) => new Map(prev).set(productId, satirlar))
    } catch (err) {
      console.error('[StokKontrol] lot/UTS yükleme hatası', { productId, err })
      setLotCache((prev) => new Map(prev).set(productId, []))
    } finally {
      setLotYukleniyor((prev) => {
        const next = new Set(prev)
        next.delete(productId)
        return next
      })
    }
  }

  async function yenileLotPanel(productId: number, urunOverride?: StokKontrolUrun) {
    setLotCache((prev) => {
      const next = new Map(prev)
      next.delete(productId)
      return next
    })
    await yukleLotlar(productId, urunOverride)
  }

  function lotTransferModalAc(urun: StokKontrolUrun, lot: LotSatir) {
    if (!lot.lotId) {
      setMesaj({ tip: 'err', text: 'Bu lot için Odoo lot kimliği bulunamadı — transfer başlatılamaz.' })
      return
    }
    if (!LOKASYON_ID_MAP[lot.sube]) {
      setMesaj({ tip: 'err', text: `Bilinmeyen şube kodu (${lot.sube}) — transfer başlatılamaz.` })
      return
    }
    setLotHedefSube('')
    setLotTransferCtx({ productId: urun.productId, urunAdi: urun.urunAdi, lot })
  }

  async function lotTransferGonder() {
    if (!lotTransferCtx) return
    const { productId, urunAdi, lot } = lotTransferCtx
    if (!lotHedefSube) {
      setMesaj({ tip: 'err', text: 'Hedef şube seçin.' })
      return
    }
    if (lot.sube === lotHedefSube) {
      setMesaj({ tip: 'err', text: 'Kaynak ve hedef şube aynı olamaz.' })
      return
    }
    const adminUser = readAdminUser()
    if (!adminUser?.id) {
      setMesaj({ tip: 'err', text: 'Oturum bulunamadı — yeniden giriş yapın.' })
      return
    }

    setLotTransferYukleniyor(true)
    try {
      const data = await createTransfer({
        cikisLokasyon: lot.sube,
        girisLokasyon: lotHedefSube,
        tarih: bugunTarih(),
        referans: `Stok Kontrol — ${urunAdi} (${lot.lotNo})`,
        not: '',
        urunler: [{
          id: productId,
          ad: urunAdi,
          lotId: lot.lotId,
          lotNo: lot.lotNo,
          varyant: '',
          adet: 1,
          utsKodu: lot.utsKodu,
          utsDurumu: lot.utsDurumu,
        }],
        personel: String(adminUser.id),
      }, 'admin')

      if (data?.success) {
        const ref = data.transferRef ?? data.transferId ?? ''
        const picking = data.odooPickingId ? ` (Odoo #${data.odooPickingId})` : ''
        const text = data.durum === 'basarili'
          ? `Transfer tamamlandı${ref ? `: ${ref}` : ''}${picking}`
          : (data.message ?? `Transfer gönderildi${ref ? `: ${ref}` : ''}${picking} — hedef şube kabul bekliyor`)
        setMesaj({ tip: 'ok', text })
        setLotTransferCtx(null)
        setLotHedefSube('')
        const wasExpanded = expandedProductIds.has(productId)
        const refreshed = await ara()
        if (wasExpanded) {
          setExpandedProductIds((prev) => new Set(prev).add(productId))
          const urun = refreshed.find((u) => u.productId === productId)
          if (urun) await yenileLotPanel(productId, urun)
        }
      } else {
        setMesaj({ tip: 'err', text: transferHataMesaji(data, 'Transfer oluşturulamadı') })
      }
    } catch (e: unknown) {
      setMesaj({ tip: 'err', text: extractApiErrorMessage(e, 'Transfer oluşturulamadı') })
    } finally {
      setLotTransferYukleniyor(false)
    }
  }

  function toggleSec(id: number) {
    setSecili((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleTumu() {
    const transferEdilebilir = urunler.filter((u) => primaryStockBranch(u))
    if (secili.size === transferEdilebilir.length && transferEdilebilir.length > 0) {
      setSecili(new Set())
    } else {
      setSecili(new Set(transferEdilebilir.map((u) => u.productId)))
    }
  }

  function transferModalAc() {
    if (!seciliUrunler.length) return
    const stoksuz = seciliUrunler.filter((u) => !primaryStockBranch(u))
    if (stoksuz.length) {
      setMesaj({ tip: 'err', text: 'Stokta olmayan ürün seçili — transfer yapılamaz.' })
      return
    }
    setHedefSube('')
    setTransferAcik(true)
  }

  async function utsSablonIndir() {
    if (!seciliUrunler.length) return
    setUtsSablonYukleniyor(true)
    setMesaj(null)
    try {
      await indirUtsDuzeltmeSablon(seciliUrunler.map((u) => u.productId))
      setMesaj({ tip: 'ok', text: `${seciliUrunler.length} ürün için UTS düzeltme şablonu indirildi.` })
    } catch (e: unknown) {
      setMesaj({ tip: 'err', text: extractApiErrorMessage(e, 'Şablon indirilemedi') })
    } finally {
      setUtsSablonYukleniyor(false)
    }
  }

  async function transferOlustur() {
    if (!hedefSube) {
      setMesaj({ tip: 'err', text: 'Hedef şube seçin.' })
      return
    }
    const hedefId = LOKASYON_ID_MAP[hedefSube]
    if (!hedefId) return

    const kalemler = []
    for (const u of seciliUrunler) {
      const kaynakKod = primaryStockBranch(u)
      if (!kaynakKod) continue
      const kaynakId = LOKASYON_ID_MAP[kaynakKod]
      if (!kaynakId || kaynakId === hedefId) {
        setMesaj({ tip: 'err', text: `"${u.urunAdi}" için geçersiz kaynak/hedef şube.` })
        return
      }
      kalemler.push({
        kaynak: kaynakId,
        hedef: hedefId,
        productId: u.productId,
        lotId: null,
        miktar: 1,
        urunAdi: u.urunAdi,
      })
    }

    if (!kalemler.length) return

    setTransferYukleniyor(true)
    try {
      const res = await olusturTransferTalebi(kalemler)
      const hatali = (res.transferler ?? []).filter((t: any) => t.tip === 'stok-hatasi')
      const kismi = (res.transferler ?? []).filter((t: any) => t.tip === 'sirketler-arasi' && t.durum === 'kismi')
      const basarisiz = (res.transferler ?? []).filter((t: any) => t.tip === 'sirketler-arasi' && t.durum === 'basarisiz')
      if (hatali.length) {
        setMesaj({ tip: 'err', text: hatali.map((h: any) => h.hata).join('; ') })
      } else if (kismi.length) {
        setMesaj({
          tip: 'err',
          text: res.message ?? kismi.map((t: any) => t.manuelMudahaleMesaji ?? t.hata).filter(Boolean).join('; '),
        })
      } else if (basarisiz.length || !res?.success) {
        setMesaj({ tip: 'err', text: res.message ?? basarisiz.map((t: any) => t.hata).join('; ') ?? 'Transfer oluşturulamadı' })
      } else {
        setMesaj({ tip: 'ok', text: res.message ?? 'Transfer talebi oluşturuldu.' })
        setSecili(new Set())
        setTransferAcik(false)
        void ara()
      }
    } catch (e: unknown) {
      setMesaj({ tip: 'err', text: extractApiErrorMessage(e, 'Transfer oluşturulamadı') })
    } finally {
      setTransferYukleniyor(false)
    }
  }

  const transferEdilebilirIds = urunler.filter((u) => primaryStockBranch(u)).map((u) => u.productId)

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 20, alignItems: 'start' }}>
      <aside style={{ backgroundColor: '#fafafa', border: '1px solid #e5e7eb', borderRadius: 12, padding: '4px 16px 16px' }}>
        <AccordionSection title="ARAMA" open={acikBolum.arama} onToggle={() => setAcikBolum((s) => ({ ...s, arama: !s.arama }))}>
          <input
            value={arama}
            onChange={(e) => setArama(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void ara() }}
            placeholder="Ürün adı, renk, barkod, UTS, lot no…"
            style={inp}
          />
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6, lineHeight: 1.4 }}>
            Kelime kelime arar (hepsi geçmeli): ürün adı, model, renk/nitelik, barkod, lot no, UTS karekodu.
            Karekodu okutabilirsiniz.
          </div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#6b7280', marginTop: 12, marginBottom: 4 }}>MODEL ARA</div>
          <input
            value={modelArama}
            onChange={(e) => setModelArama(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void ara() }}
            placeholder="Örn. MU2237"
            style={inp}
          />
        </AccordionSection>

        <AccordionSection title="ŞUBE / LOKASYON" open={acikBolum.sube} onToggle={() => setAcikBolum((s) => ({ ...s, sube: !s.sube }))}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {['', ...lokasyonListesi].map((l) => (
              <label
                key={l || 'tumu'}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer',
                  color: lokasyon === l ? PRIMARY : '#374151', fontWeight: lokasyon === l ? 700 : 400,
                }}
              >
                <input type="radio" name="stok-kontrol-lokasyon" checked={lokasyon === l} onChange={() => setLokasyon(l)} style={{ accentColor: PRIMARY }} />
                {l ? (LOKASYON_ETIKET[l] ?? l) : 'Tümü'}
              </label>
            ))}
          </div>
        </AccordionSection>

        <AccordionSection title="KATEGORİ" open={acikBolum.kategori} onToggle={() => setAcikBolum((s) => ({ ...s, kategori: !s.kategori }))}>
          <select value={kategoriId} onChange={(e) => setKategoriId(e.target.value)} style={inp}>
            <option value="">Tümü</option>
            {kategoriler.map((k) => <option key={k.id} value={k.id}>{k.complete_name}</option>)}
          </select>
        </AccordionSection>

        <AccordionSection title="DİĞER" open={acikBolum.diger} onToggle={() => setAcikBolum((s) => ({ ...s, diger: !s.diger }))}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
            <label>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280' }}>Min ₺</span>
              <input type="number" value={fiyatMin} onChange={(e) => setFiyatMin(e.target.value)} style={{ ...inp, marginTop: 4 }} />
            </label>
            <label>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280' }}>Max ₺</span>
              <input type="number" value={fiyatMax} onChange={(e) => setFiyatMax(e.target.value)} style={{ ...inp, marginTop: 4 }} />
            </label>
          </div>

          <label style={{ display: 'block', marginBottom: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280' }}>Stok durumu</span>
            <select
              value={stokDurumu}
              onChange={(e) => {
                const v = e.target.value as 'tumu' | 'var' | 'sifir'
                setStokDurumu(v)
                if (v === 'sifir') setSadeceStokta(false)
              }}
              style={{ ...inp, marginTop: 4 }}
            >
              <option value="tumu">Tümü</option>
              <option value="var">Stokta var</option>
              <option value="sifir">Stok sıfır</option>
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={sadeceStokta}
              onChange={(e) => {
                setSadeceStokta(e.target.checked)
                if (e.target.checked && stokDurumu === 'sifir') setStokDurumu('tumu')
              }}
            />
            <span style={{ color: sadeceStokta ? '#1a1a2e' : '#374151', fontWeight: sadeceStokta ? 600 : 400 }}>
              Sadece stokta olanlar
            </span>
          </label>

          <label style={{ display: 'block' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: '#6b7280' }}>KDV</span>
            <select value={kdv} onChange={(e) => setKdv(e.target.value)} style={{ ...inp, marginTop: 4 }}>
              <option value="">Tümü</option>
              <option value="10">%10</option>
              <option value="20">%20</option>
            </select>
          </label>
        </AccordionSection>

        <button type="button" onClick={() => void ara()} disabled={loading} style={{ ...btnPrimary, width: '100%', marginTop: 14, opacity: loading ? 0.7 : 1 }}>
          {loading ? 'Aranıyor...' : 'Ara'}
        </button>
        <button
          type="button"
          onClick={() => {
            setArama(''); setModelArama(''); setLokasyon(''); setKategoriId(''); setFiyatMin(''); setFiyatMax('')
            setStokDurumu('tumu'); setSadeceStokta(true); setKdv(''); setUrunler([]); setSearched(false); setMesaj(null); setSecili(new Set())
          }}
          style={{ ...btn, width: '100%', marginTop: 8, backgroundColor: '#f3f4f6', color: '#374151' }}
        >
          Temizle
        </button>
      </aside>

      <div>
        {mesaj ? (
          <div style={{
            marginBottom: 12, padding: '10px 14px', borderRadius: 8, fontSize: 13, fontWeight: 600,
            backgroundColor: mesaj.tip === 'ok' ? '#f0fdf4' : '#fff1f2',
            color: mesaj.tip === 'ok' ? '#166534' : '#991b1b',
            border: `1px solid ${mesaj.tip === 'ok' ? '#bbf7d0' : '#fecaca'}`,
          }}>
            {mesaj.text}
          </div>
        ) : null}

        {secili.size > 0 ? (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12,
            padding: '10px 14px', backgroundColor: '#eff6ff', borderRadius: 10, border: '1px solid #bfdbfe',
          }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{secili.size} ürün seçildi</span>
            <button type="button" onClick={transferModalAc} style={{ ...btn, backgroundColor: '#2563eb', color: 'white' }}>
              Transfer Talebi Oluştur
            </button>
            <button
              type="button"
              onClick={() => void utsSablonIndir()}
              disabled={utsSablonYukleniyor}
              style={{ ...btn, backgroundColor: '#059669', color: 'white', opacity: utsSablonYukleniyor ? 0.7 : 1 }}
            >
              {utsSablonYukleniyor ? 'İndiriliyor...' : 'UTS Düzeltme Şablonu İndir'}
            </button>
            <button type="button" onClick={() => setSecili(new Set())} style={btn}>Seçimi Temizle</button>
          </div>
        ) : null}

        <div style={{ backgroundColor: 'white', border: '1px solid #e5e7eb', borderRadius: 12, overflow: 'hidden' }}>
          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#6b7280' }}>Yükleniyor...</div>
          ) : !searched ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#9ca3af' }}>Filtre seçip Ara&apos;ya basın.</div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ backgroundColor: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                  <th style={{ ...th, width: 28, padding: '10px 4px' }}></th>
                  <th style={{ ...th, width: 36 }}>
                    <input
                      type="checkbox"
                      checked={transferEdilebilirIds.length > 0 && secili.size === transferEdilebilirIds.length}
                      onChange={toggleTumu}
                      disabled={!transferEdilebilirIds.length}
                    />
                  </th>
                  <th style={th}>Ürün Adı</th>
                  <th style={th}>Barkod</th>
                  <th style={th}>Kategori</th>
                  <th style={th}>Satış ₺</th>
                  <th style={th}>KDV</th>
                  <th style={th}>Toplam</th>
                  <th style={th}>Şube / Lokasyon Stokları</th>
                </tr>
              </thead>
              <tbody>
                {urunler.map((u) => {
                  const kaynak = primaryStockBranch(u)
                  const expanded = expandedProductIds.has(u.productId)
                  const lotSatirlar = lotCache.get(u.productId)
                  const lotLoading = lotYukleniyor.has(u.productId)
                  return (
                    <Fragment key={u.productId}>
                      <tr key={u.productId} style={{ borderBottom: expanded ? 'none' : '1px solid #f3f4f6' }}>
                        <td style={{ ...td, width: 28, padding: '10px 4px' }}>
                          <button
                            type="button"
                            onClick={() => toggleExpand(u.productId)}
                            aria-label={expanded ? 'Lot/UTS gizle' : 'Lot/UTS göster'}
                            style={{
                              border: 'none',
                              background: 'none',
                              cursor: 'pointer',
                              fontSize: 11,
                              color: '#6b7280',
                              padding: 0,
                              lineHeight: 1,
                            }}
                          >
                            {expanded ? '▼' : '▶'}
                          </button>
                        </td>
                        <td style={td}>
                        <input
                          type="checkbox"
                          checked={secili.has(u.productId)}
                          onChange={() => toggleSec(u.productId)}
                          disabled={!kaynak}
                          title={kaynak ? undefined : 'Stok yok — seçilemez'}
                        />
                      </td>
                      <td style={{ ...td, fontWeight: 700, maxWidth: 240 }}>{u.urunAdi}</td>
                      <td style={{ ...td, fontFamily: 'monospace', fontSize: 12, whiteSpace: 'nowrap' }}>{u.barkod?.trim() || '—'}</td>
                      <td style={{ ...td, fontSize: 12, color: '#6b7280', maxWidth: 160 }}>{u.kategori || '—'}</td>
                      <td style={td}>{u.satisFiyati?.toLocaleString('tr-TR', { minimumFractionDigits: 2 }) ?? '—'}</td>
                      <td style={td}>%{Math.round(u.kdvOrani ?? 0)}</td>
                      <td style={{ ...td, fontWeight: 800, whiteSpace: 'nowrap' }}>{u.toplamStok}</td>
                      <td style={td}>
                        <div style={{ marginBottom: 6 }}>
                          {LOKASYONLAR.map((kod) => {
                            const row = u.lokasyonlar.find((l) => l.kod === kod)
                            const miktar = row?.miktar ?? 0
                            return (
                              <span key={kod} style={lokasyonBadgeStyle(miktar)}>
                                {kod}: {miktar}
                              </span>
                            )
                          })}
                        </div>
                        {kaynak ? (
                          <div style={{ fontSize: 11, color: '#166534', fontWeight: 600 }}>
                            Kaynak: {kaynak} ({kullanilabilir(u.lokasyonlar.find((l) => l.kod === kaynak)!)} kullanılabilir)
                          </div>
                        ) : (
                          <div style={{ fontSize: 12, color: '#991b1b', fontWeight: 600 }}>
                            Bu ürün hiçbir şubede stokta değil.
                          </div>
                        )}
                        {u.toplamStok > 0 ? (
                          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }} title={lokasyonOzet(u)}>
                            {lokasyonOzet(u)}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                    {expanded ? (
                      <tr key={`${u.productId}-lotlar`} style={{ borderBottom: '1px solid #f3f4f6' }}>
                        <td colSpan={9} style={{ padding: 0, backgroundColor: '#f9fafb' }}>
                          {lotLoading ? (
                            <div style={{ padding: '12px 16px', fontSize: 12, color: '#6b7280' }}>Lot/UTS bilgisi yükleniyor...</div>
                          ) : lotSatirlar?.length ? (
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                              <thead>
                                <tr>
                                  <th style={{ ...subTh, paddingLeft: 44 }}>Lot / Seri No</th>
                                  <th style={subTh}>Şube</th>
                                  <th style={subTh}>Miktar</th>
                                  <th style={subTh}>UTS Kodu</th>
                                  <th style={subTh}>UTS Durumu</th>
                                  <th style={{ ...subTh, width: 100 }}>İşlem</th>
                                </tr>
                              </thead>
                              <tbody>
                                {lotSatirlar.map((lot, idx) => {
                                  const transferEdilebilir = Boolean(lot.lotId && LOKASYON_ID_MAP[lot.sube])
                                  return (
                                  <tr key={`${lot.sube}-${lot.lotNo}-${idx}`}>
                                    <td style={{ ...subTd, paddingLeft: 44, fontFamily: 'monospace', fontWeight: 600 }}>{lot.lotNo}</td>
                                    <td style={subTd}>{lot.sube}</td>
                                    <td style={subTd}>{lot.miktar}</td>
                                    <td style={{ ...subTd, fontFamily: 'monospace', fontSize: 11 }}>
                                      {typeof lot.utsKodu === 'string' && lot.utsKodu.trim() ? lot.utsKodu.trim() : '—'}
                                    </td>
                                    <td style={subTd}>{lot.utsDurumu}</td>
                                    <td style={subTd}>
                                      <button
                                        type="button"
                                        disabled={!transferEdilebilir}
                                        onClick={() => lotTransferModalAc(u, lot)}
                                        title={transferEdilebilir ? 'Bu lotu başka şubeye transfer et' : 'Lot kimliği veya şube kodu eksik'}
                                        style={{
                                          ...btn,
                                          padding: '4px 10px',
                                          fontSize: 11,
                                          backgroundColor: transferEdilebilir ? '#2563eb' : '#e5e7eb',
                                          color: transferEdilebilir ? 'white' : '#9ca3af',
                                          cursor: transferEdilebilir ? 'pointer' : 'not-allowed',
                                        }}
                                      >
                                        Transfer Et
                                      </button>
                                    </td>
                                  </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <div style={{ padding: '12px 16px', fontSize: 12, color: '#9ca3af' }}>
                              Bu ürün için lot/UTS kaydı yok
                            </div>
                          )}
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  )
                })}
                {!urunler.length ? (
                  <tr>
                    <td colSpan={9} style={{ ...td, textAlign: 'center', color: '#9ca3af', padding: 32 }}>
                      Eşleşen ürün bulunamadı.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {lotTransferCtx ? (
        <div style={{
          position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 2001,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        }}>
          <div style={{ backgroundColor: 'white', borderRadius: 16, padding: 24, width: '100%', maxWidth: 480 }}>
            <div style={{ fontSize: 18, fontWeight: 900, marginBottom: 8 }}>Lot Transferi</div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 16 }}>
              {lotTransferCtx.urunAdi.slice(0, 60)}
            </div>

            <div style={{ fontSize: 13, marginBottom: 12 }}>
              <div style={{ color: '#6b7280', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Lot / Seri No</div>
              <div style={{ fontFamily: 'monospace', fontWeight: 700 }}>{lotTransferCtx.lot.lotNo}</div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
              <div>
                <div style={{ color: '#6b7280', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Çıkış (sabit)</div>
                <div style={{ padding: '8px 12px', backgroundColor: '#f3f4f6', borderRadius: 8, fontWeight: 700 }}>
                  {lotTransferCtx.lot.sube}
                </div>
              </div>
              <div>
                <div style={{ color: '#6b7280', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>Miktar</div>
                <div style={{ padding: '8px 12px', backgroundColor: '#f3f4f6', borderRadius: 8, fontWeight: 700 }}>
                  1
                </div>
              </div>
            </div>

            <label style={{ display: 'block', marginBottom: 20 }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>Hedef şube</span>
              <select
                value={lotHedefSube}
                onChange={(e) => setLotHedefSube(e.target.value)}
                style={{ ...inp, marginTop: 4 }}
              >
                <option value="">— Seçin —</option>
                {LOKASYONLAR.filter((l) => l !== lotTransferCtx.lot.sube).map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => { setLotTransferCtx(null); setLotHedefSube('') }}
                disabled={lotTransferYukleniyor}
                style={btn}
              >
                İptal
              </button>
              <button
                type="button"
                onClick={() => void lotTransferGonder()}
                disabled={lotTransferYukleniyor || !lotHedefSube}
                style={{ ...btnPrimary, backgroundColor: '#2563eb' }}
              >
                {lotTransferYukleniyor ? 'Gönderiliyor...' : 'Transfer Başlat'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {transferAcik ? (
        <div style={{
          position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 2000,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        }}>
          <div style={{ backgroundColor: 'white', borderRadius: 16, padding: 24, width: '100%', maxWidth: 480 }}>
            <div style={{ fontSize: 18, fontWeight: 900, marginBottom: 8 }}>Transfer Talebi</div>
            <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 16 }}>
              {seciliUrunler.length} ürün — kaynak şube otomatik (stokta olan şube)
            </div>

            <ul style={{ fontSize: 12, color: '#374151', marginBottom: 16, paddingLeft: 18, maxHeight: 120, overflow: 'auto' }}>
              {seciliUrunler.map((u) => (
                <li key={u.productId} style={{ marginBottom: 4 }}>
                  {u.urunAdi.slice(0, 50)} → <strong>{primaryStockBranch(u)}</strong>
                </li>
              ))}
            </ul>

            <label style={{ display: 'block', marginBottom: 20 }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>Hedef şube</span>
              <select value={hedefSube} onChange={(e) => setHedefSube(e.target.value)} style={{ ...inp, marginTop: 4 }}>
                <option value="">— Seçin —</option>
                {LOKASYONLAR.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setTransferAcik(false)} disabled={transferYukleniyor} style={btn}>
                İptal
              </button>
              <button type="button" onClick={() => void transferOlustur()} disabled={transferYukleniyor || !hedefSube} style={{ ...btnPrimary, backgroundColor: '#2563eb' }}>
                {transferYukleniyor ? 'Oluşturuluyor...' : 'Onayla'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
