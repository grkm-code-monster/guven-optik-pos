import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  getBekleyenTransferler,
  getGonderilenTransferler,
  getTransferAksiyonLogs,
  kabulTransfer,
  sorunTransfer,
  type TransferAksiyonOzet,
} from '../../api/transfer.api'
import { useAuthStore } from '../../store/auth.store'
import EtiketBasModal, { type EtiketModalUrun } from '../etiket/EtiketBasModal'

import { getAktifLokasyon } from '../../utils/aktifLokasyon'
import { extractApiErrorMessage } from '../../utils/extractApiErrorMessage'
import { transferHataMesaji } from '../../utils/transferError'
import { downloadKutuCiktisiPdf } from '../../utils/kutuCiktisiPdf'

// 04.12.2026 — Sadeleştirilmiş transfer ekranı: Kabul bekleyenler / Kabul edilenler / Gönderdiklerim,
// tek tuşla ve toplu kabul, kodlar yerine okunur bilgiler.

const AKTIF_LOKASYONLAR = ['ANADEPO', 'GVN1', 'GVN2', 'GVN3', 'GVN6', 'GVN9', 'GUVENP2']

const SUBE_ADI: Record<string, string> = {
  ANADEPO: 'Ana Depo',
  GUVENP2: 'GUVENP2 (Panayır)',
  ETICARET: 'E-Ticaret',
}

function subeAdi(kod: string | null | undefined, yedek?: string | null): string {
  if (kod) return SUBE_ADI[kod] ?? kod
  const y = String(yedek ?? '').split('/').pop()?.trim()
  return y || 'Bilinmeyen yer'
}

const saatFmt = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' })
const gunFmt = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit' })

function tarihOkunur(value: string | null | undefined): string {
  if (!value) return '—'
  // Odoo tarihleri UTC ve "YYYY-MM-DD HH:MM:SS" biçiminde gelir
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`)
  if (Number.isNaN(d.getTime())) return '—'
  const bugun = new Date()
  const dun = new Date()
  dun.setDate(bugun.getDate() - 1)
  const ayniGun = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  if (ayniGun(d, bugun)) return `Bugün ${saatFmt.format(d)}`
  if (ayniGun(d, dun)) return `Dün ${saatFmt.format(d)}`
  return `${gunFmt.format(d)} ${saatFmt.format(d)}`
}

function gunFarki(value: string | null | undefined): number {
  if (!value) return 0
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`)
  if (Number.isNaN(d.getTime())) return 0
  return Math.floor((Date.now() - d.getTime()) / 86400000)
}

/** Aynı ürün birden fazla satırdaysa tek satırda "x2" olarak göster */
function urunOzeti(urunler: any[]): { ad: string; adet: number }[] {
  const m = new Map<string, number>()
  for (const u of urunler ?? []) {
    const ad = String(u.ad ?? 'Ürün')
    m.set(ad, (m.get(ad) ?? 0) + (Number(u.beklenenAdet) || 1))
  }
  return [...m.entries()].map(([ad, adet]) => ({ ad, adet }))
}

function toplamAdet(urunler: any[]): number {
  return (urunler ?? []).reduce((a, u) => a + (Number(u.beklenenAdet) || 1), 0)
}

function aksiyonRozet(label: string, row?: { durum: string; mesaj?: string | null }) {
  if (!row) return null
  const ok = row.durum === 'basarili'
  const skip = row.durum === 'atlandi'
  const bg = ok ? '#dcfce7' : skip ? '#fef3c7' : '#fee2e2'
  const color = ok ? '#166534' : skip ? '#92400e' : '#991b1b'
  return (
    <span key={label} title={row.mesaj ? `${label}: ${row.mesaj}` : label}
      style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: bg, color }}>
      {label} {ok ? '✓' : skip ? '–' : '✗'}
    </span>
  )
}

type Props = {
  source?: 'pos' | 'admin'
  lokasyon?: string
  showGonderilen?: boolean
}

type Sekme = 'bekleyen' | 'kabul' | 'giden'

function readAdminUser(): { role?: string } | null {
  try {
    const raw = localStorage.getItem('admin-user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

const btnAna: CSSProperties = {
  padding: '10px 18px', borderRadius: 10, border: 'none', cursor: 'pointer',
  fontWeight: 800, fontSize: 14, background: '#16a34a', color: 'white', whiteSpace: 'nowrap',
}
const btnIkincil: CSSProperties = {
  padding: '7px 12px', borderRadius: 8, border: '1px solid #e5e7eb', cursor: 'pointer',
  fontWeight: 600, fontSize: 12, background: 'white', color: '#374151', whiteSpace: 'nowrap',
}

export default function BekleyenTransferler({
  source = 'pos',
  lokasyon: lokasyonProp,
  showGonderilen = true,
}: Props) {
  const posUser = useAuthStore((s) => s.user)
  const adminUser = source === 'admin' ? readAdminUser() : null
  const user = posUser ?? adminUser
  const posBranchCode = useAuthStore((s) => s.user?.branchCode)

  const [aktifLokasyon, setAktifLokasyon] = useState(
    () => lokasyonProp ?? getAktifLokasyon(source === 'pos' ? posBranchCode : null),
  )
  const [sekme, setSekme] = useState<Sekme>('bekleyen')
  const [gelen, setGelen] = useState<any[]>([])
  const [giden, setGiden] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [isleniyor, setIsleniyor] = useState<Record<string, boolean>>({})
  const [topluOnay, setTopluOnay] = useState(false)
  const [topluDurum, setTopluDurum] = useState<string | null>(null)
  const [sorunAcikId, setSorunAcikId] = useState<string | null>(null)
  const [sorunNot, setSorunNot] = useState('')
  const [detayAcik, setDetayAcik] = useState<Record<string, boolean>>({})
  const [etiketAcik, setEtiketAcik] = useState(false)
  const [etiketUrunler, setEtiketUrunler] = useState<EtiketModalUrun[]>([])
  const [aksiyonOzet, setAksiyonOzet] = useState<Record<string, TransferAksiyonOzet>>({})

  const canAccept = user?.role === 'STORE_MANAGER' || user?.role === 'ADMIN'

  useEffect(() => {
    if (lokasyonProp) setAktifLokasyon(lokasyonProp)
    else if (source === 'pos' && posBranchCode) setAktifLokasyon(posBranchCode)
  }, [lokasyonProp, source, posBranchCode])

  function yukle() {
    setLoading(true)
    setError(null)
    setTopluOnay(false)
    Promise.all([
      getBekleyenTransferler(aktifLokasyon, source),
      showGonderilen ? getGonderilenTransferler(aktifLokasyon, source) : Promise.resolve([]),
    ])
      .then(([g, d]) => {
        const gelenList = Array.isArray(g) ? g : []
        const gidenList = Array.isArray(d) ? d : []
        const gelenIdSet = new Set(gelenList.map((t: any) => String(t.transferId)))
        const gidenTekil = gidenList.filter((t: any) => !gelenIdSet.has(String(t.transferId)))
        setGelen(gelenList)
        setGiden(gidenTekil)
        if (source === 'admin') {
          const refs = [...gelenList, ...gidenTekil].map((t: any) => t.transferRef).filter(Boolean)
          if (refs.length) {
            void getTransferAksiyonLogs(refs, source)
              .then((data) => setAksiyonOzet(data.ozet ?? {}))
              .catch(() => setAksiyonOzet({}))
          }
        }
      })
      .catch((e: unknown) => {
        setGelen([])
        setGiden([])
        setError(`${extractApiErrorMessage(e, 'Transferler yüklenemedi')}. Yenile'ye basıp tekrar deneyin.`)
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    yukle()
  }, [aktifLokasyon, source, showGonderilen])

  const bekleyenler = useMemo(
    () => gelen.filter((t) => t.durum !== 'done' && t.durum !== 'cancel'),
    [gelen],
  )
  const kabulEdilenler = useMemo(
    () => gelen.filter((t) => t.durum === 'done')
      .sort((a, b) => String(b.kabulTarihi ?? '').localeCompare(String(a.kabulTarihi ?? ''))),
    [gelen],
  )
  const bekleyenUrunAdedi = useMemo(
    () => bekleyenler.reduce((a, t) => a + toplamAdet(t.urunler), 0),
    [bekleyenler],
  )

  function etiketleriHazirla(t: any): EtiketModalUrun[] {
    return (t.urunler ?? []).map((u: any, i: number) => ({
      key: `${t.transferId}-${i}`,
      urunAdi: u.ad ?? 'Ürün',
      seriNo: u.seriNo ?? u.lotNo ?? '',
      fiyat: u.fiyat ?? 0,
      barkod: u.barkod ?? null,
      secili: u.etiketSecili !== false,
      categAdi: u.categAdi,
      renkVaryant: u.varyant ?? u.renkVaryant,
      utsKodu: u.utsKodu ?? null,
      utsKodlu: u.utsDurumu === 'ALINDI' || Boolean(u.utsKodu),
      lotNo: u.lotNo ?? u.seriNo ?? null,
      lokasyon: t.hedefSube ?? aktifLokasyon,
    }))
  }

  /** Tek transferi kabul eder; hata mesajını döndürür (başarılıysa null) */
  async function tekKabul(t: any): Promise<string | null> {
    const id = String(t.transferId)
    setIsleniyor((p) => ({ ...p, [id]: true }))
    try {
      // sayimlar boş → gelen her şey eksiksiz kabul edilir (tek tuş)
      const data = await kabulTransfer({ transferId: id, sayimlar: [] }, source)
      if (data?.success) return null
      return transferHataMesaji(data, 'Kabul edilemedi')
    } catch (e: unknown) {
      return extractApiErrorMessage(e, 'Kabul edilemedi')
    } finally {
      setIsleniyor((p) => ({ ...p, [id]: false }))
    }
  }

  async function kabulEt(t: any) {
    setError(null)
    setSuccess(null)
    if (!canAccept) {
      setError('Kabul işlemini mağaza müdürü yapabilir.')
      return
    }
    const hata = await tekKabul(t)
    if (hata) {
      setError(`Kabul edilemedi (${subeAdi(t.kaynakSube, t.gonderen)}, ${tarihOkunur(t.atanmaTarihi ?? t.tarih)}): ${hata}`)
      return
    }
    setSuccess(`Kabul edildi: ${subeAdi(t.kaynakSube, t.gonderen)} — ${toplamAdet(t.urunler)} ürün stoğa girdi.`)
    const etiketler = etiketleriHazirla(t)
    if (etiketler.length) {
      setEtiketUrunler(etiketler)
      setEtiketAcik(true)
    }
    yukle()
  }

  async function hepsiniKabulEt() {
    setError(null)
    setSuccess(null)
    setTopluOnay(false)
    if (!canAccept) {
      setError('Kabul işlemini mağaza müdürü yapabilir.')
      return
    }
    const liste = [...bekleyenler]
    const hatalar: string[] = []
    const etiketler: EtiketModalUrun[] = []
    let tamam = 0
    for (let i = 0; i < liste.length; i++) {
      const t = liste[i]
      setTopluDurum(`Kabul ediliyor: ${i + 1} / ${liste.length}`)
      const hata = await tekKabul(t)
      if (hata) hatalar.push(`${subeAdi(t.kaynakSube, t.gonderen)} (${tarihOkunur(t.atanmaTarihi ?? t.tarih)}): ${hata}`)
      else {
        tamam++
        etiketler.push(...etiketleriHazirla(t))
      }
    }
    setTopluDurum(null)
    if (tamam) setSuccess(`${tamam} transfer kabul edildi, ürünler stoğa girdi.`)
    if (hatalar.length) setError(`${hatalar.length} transfer kabul edilemedi:\n${hatalar.join('\n')}`)
    if (etiketler.length) {
      setEtiketUrunler(etiketler)
      setEtiketAcik(true)
    }
    yukle()
  }

  async function sorunBildir(t: any) {
    setError(null)
    try {
      const data = await sorunTransfer({ transferId: String(t.transferId), not: sorunNot }, source)
      if (data?.success) {
        setSuccess('Sorun kaydedildi, yönetici görecek.')
        setSorunAcikId(null)
        setSorunNot('')
        yukle()
      } else {
        setError(transferHataMesaji(data, 'Sorun kaydedilemedi'))
      }
    } catch (e: unknown) {
      setError(extractApiErrorMessage(e, 'Sorun kaydedilemedi'))
    }
  }

  async function kutuCiktisiYazdir(t: any) {
    try {
      await downloadKutuCiktisiPdf({
        refNo: t.refNo ?? String(t.transferId),
        gonderen: subeAdi(t.kaynakSube, t.gonderen),
        alici: subeAdi(t.hedefSube, t.alici ?? aktifLokasyon),
        personel: t.personel,
        tarih: t.atanmaTarihi ?? t.tarih,
        items: (t.urunler ?? []).map((u: any) => ({
          ad: u.ad, varyant: u.varyant, seriNo: u.seriNo, lotNo: u.lotNo, barkod: u.barkod, beklenenAdet: u.beklenenAdet,
        })),
      })
    } catch (e: unknown) {
      setError(extractApiErrorMessage(e, 'Kutu çıktısı oluşturulamadı'))
    }
  }

  function kart(t: any, tur: Sekme) {
    const id = String(t.transferId)
    const ozet = urunOzeti(t.urunler)
    const adet = toplamAdet(t.urunler)
    const acik = detayAcik[id] || ozet.length <= 4
    const gorunen = acik ? ozet : ozet.slice(0, 3)
    const bekleyenGun = tur === 'bekleyen' ? gunFarki(t.atanmaTarihi ?? t.tarih) : 0
    const yon = tur === 'giden' ? 'Kime' : 'Kimden'
    const yer = tur === 'giden' ? subeAdi(t.hedefSube, t.alici) : subeAdi(t.kaynakSube, t.gonderen)
    const personel = t.personel && t.personel !== 'Bilinmiyor' ? ` · Gönderen: ${t.personel}` : ''
    return (
      <div key={id} style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: 12, padding: '14px 16px', marginBottom: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15, color: '#111827' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#9ca3af', marginRight: 6 }}>{yon}</span>
              {yer} · {adet} ürün
            </div>
            <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>
              {tur === 'kabul'
                ? `Kabul: ${tarihOkunur(t.kabulTarihi)} · Gönderim: ${tarihOkunur(t.atanmaTarihi ?? t.tarih)}`
                : `${tarihOkunur(t.atanmaTarihi ?? t.tarih)}${personel}`}
            </div>
            {bekleyenGun >= 2 ? (
              <div style={{ display: 'inline-block', marginTop: 6, fontSize: 11, fontWeight: 700, color: '#9a3412', background: '#ffedd5', borderRadius: 6, padding: '2px 8px' }}>
                {bekleyenGun} gündür kabul bekliyor
              </div>
            ) : null}
            {tur === 'giden' ? (
              <div style={{ display: 'inline-block', marginTop: 6, fontSize: 11, fontWeight: 700, borderRadius: 6, padding: '2px 8px',
                color: t.durum === 'done' ? '#166534' : '#1e40af', background: t.durum === 'done' ? '#dcfce7' : '#dbeafe' }}>
                {t.durum === 'done' ? 'Gönderildi' : 'Yolda — karşı mağazanın kabulü bekleniyor'}
              </div>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {tur === 'bekleyen' && canAccept ? (
              <button type="button" style={{ ...btnAna, opacity: isleniyor[id] ? 0.6 : 1 }}
                disabled={Boolean(isleniyor[id]) || Boolean(topluDurum)} onClick={() => void kabulEt(t)}>
                {isleniyor[id] ? 'Kabul ediliyor…' : 'Kabul et'}
              </button>
            ) : null}
          </div>
        </div>

        <div style={{ marginTop: 10, fontSize: 13, color: '#374151', lineHeight: 1.7 }}>
          {gorunen.map((u) => (
            <div key={u.ad}>• {u.ad}{u.adet > 1 ? <b> × {u.adet}</b> : null}</div>
          ))}
          {!acik ? (
            <button type="button" onClick={() => setDetayAcik((p) => ({ ...p, [id]: true }))}
              style={{ border: 'none', background: 'none', color: '#2563eb', cursor: 'pointer', padding: 0, fontSize: 12, fontWeight: 600 }}>
              + {ozet.length - 3} ürün daha
            </button>
          ) : null}
          {ozet.length === 0 ? <div style={{ color: '#9ca3af' }}>Ürün bilgisi okunamadı</div> : null}
        </div>

        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" style={btnIkincil} onClick={() => void kutuCiktisiYazdir(t)}>📦 Kutu çıktısı</button>
          {tur === 'bekleyen' && canAccept ? (
            <button type="button" style={btnIkincil}
              onClick={() => { setSorunAcikId(sorunAcikId === id ? null : id); setSorunNot('') }}>
              Sorun bildir
            </button>
          ) : null}
          {source === 'admin' && t.transferRef ? (
            <span style={{ display: 'inline-flex', gap: 4, marginLeft: 'auto' }}>
              {aksiyonRozet('e-Fat', aksiyonOzet[t.transferRef]?.EFATURA)}
              {aksiyonRozet('e-İrs', aksiyonOzet[t.transferRef]?.EIRSALIYE)}
              {aksiyonRozet('UTS', aksiyonOzet[t.transferRef]?.UTS_VERME ?? aksiyonOzet[t.transferRef]?.UTS_ALMA)}
              <span style={{ fontSize: 10, color: '#9ca3af' }}>{t.refNo}</span>
            </span>
          ) : null}
        </div>

        {sorunAcikId === id ? (
          <div style={{ marginTop: 10 }}>
            <textarea value={sorunNot} onChange={(e) => setSorunNot(e.target.value)} rows={2}
              placeholder="Ne sorun var? Örnek: 2 ürün gelmedi, 1 ürün kırık."
              style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 13 }} />
            <button type="button" style={{ ...btnIkincil, marginTop: 6, borderColor: '#f59e0b', color: '#92400e' }}
              disabled={!sorunNot.trim()} onClick={() => void sorunBildir(t)}>
              Sorunu gönder
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  const sekmeBtn = (k: Sekme, etiket: string) => (
    <button type="button" key={k} onClick={() => { setSekme(k); setTopluOnay(false) }}
      style={{
        padding: '9px 16px', borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 13,
        background: sekme === k ? '#1a1a2e' : '#f3f4f6', color: sekme === k ? 'white' : '#374151',
      }}>
      {etiket}
    </button>
  )

  const liste = sekme === 'bekleyen' ? bekleyenler : sekme === 'kabul' ? kabulEdilenler : giden
  const bosMesaj = sekme === 'bekleyen'
    ? 'Kabul bekleyen transfer yok.'
    : sekme === 'kabul' ? 'Son 14 günde kabul edilen transfer yok.' : 'Son 14 günde gönderilen transfer yok.'

  return (
    <div style={{ backgroundColor: '#fafafa', border: '1px solid #e5e7eb', borderRadius: 12, padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {sekmeBtn('bekleyen', `Kabul bekleyenler (${bekleyenler.length})`)}
          {sekmeBtn('kabul', 'Kabul edilenler')}
          {showGonderilen ? sekmeBtn('giden', 'Gönderdiklerim') : null}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {source === 'admin' ? (
            <select value={aktifLokasyon} onChange={(e) => setAktifLokasyon(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 13 }}>
              {AKTIF_LOKASYONLAR.map((l) => <option key={l} value={l}>{subeAdi(l)}</option>)}
            </select>
          ) : (
            <div style={{ fontSize: 13, color: '#6b7280', fontWeight: 600 }}>{subeAdi(aktifLokasyon)}</div>
          )}
          <button type="button" onClick={yukle} style={btnIkincil}>Yenile</button>
        </div>
      </div>

      {sekme === 'bekleyen' && bekleyenler.length > 0 ? (
        <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: 12, padding: '12px 16px', marginBottom: 12,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 14, color: '#111827' }}>
            <b>{bekleyenler.length}</b> transfer, toplam <b>{bekleyenUrunAdedi}</b> ürün mağazanıza gelmeyi bekliyor.
            {!canAccept ? <div style={{ fontSize: 12, color: '#9a3412', marginTop: 4 }}>Kabul işlemini mağaza müdürü yapabilir.</div> : null}
          </div>
          {canAccept ? (
            topluDurum ? (
              <div style={{ fontWeight: 800, color: '#166534' }}>{topluDurum}</div>
            ) : topluOnay ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: '#374151' }}>Hepsi mağazaya ulaştı mı?</span>
                <button type="button" style={btnAna} onClick={() => void hepsiniKabulEt()}>
                  Evet, {bekleyenler.length} transferi kabul et
                </button>
                <button type="button" style={btnIkincil} onClick={() => setTopluOnay(false)}>Vazgeç</button>
              </div>
            ) : (
              <button type="button" style={btnAna} onClick={() => setTopluOnay(true)}>✓ Hepsini kabul et</button>
            )
          ) : null}
        </div>
      ) : null}

      {error ? <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10, whiteSpace: 'pre-line' }}>{error}</div> : null}
      {success ? <div style={{ color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px', fontSize: 13, marginBottom: 10 }}>{success}</div> : null}
      {loading ? <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 8 }}>Yükleniyor…</div> : null}
      {!loading && liste.length === 0 ? <div style={{ fontSize: 14, color: '#6b7280', padding: '16px 4px' }}>{bosMesaj}</div> : null}

      {liste.map((t) => kart(t, sekme))}

      <EtiketBasModal
        acik={etiketAcik}
        urunler={etiketUrunler}
        source={source}
        kaynak="TRANSFER"
        onKapat={() => setEtiketAcik(false)}
      />
    </div>
  )
}
