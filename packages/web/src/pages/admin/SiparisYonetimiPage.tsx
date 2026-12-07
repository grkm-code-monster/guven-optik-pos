import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { adminApi } from './AdminLayout'
import EtiketBasModal, { type EtiketModalUrun } from '../../components/etiket/EtiketBasModal'
import { extractApiErrorMessage } from '../../utils/extractApiErrorMessage'

/**
 * 07.12.2026 — Sipariş Yönetimi (Yönetim Paneli → Depo)
 * 1. aşama: Mal Kabul (siparişsiz) + akıllı ürün girişi.
 *   Marka → Model → Renk → Ölçü sırayla seçilir; her adımda sistemdeki benzerler gösterilir
 *   (145OO / OKK145OO / OKK145 aynı çekirdek) → mükerrer varyant açılmaz.
 *   Barkodu olmayana otomatik barkod (YYYYMMDD + 6 haneli sıra). Stoğa giriş sadece yönetici onayıyla.
 */

type Tur = 'OPTIK' | 'GUNES'
type Marka = { marka: string; markaKey: string; varyantSayisi: number; turler: Tur[]; yazimlar: string[] }
type Kategori = { kategori: string; tur: Tur; varyant: number }
type AgacVaryant = {
  id: number; model: string; renk: string; olcu: string; barkod: string | null
  fiyat: number; maliyet: number; stok: number; aktif: boolean; sablonAdi: string; kategori: string
}
type Agac = {
  marka: string
  markaKey: string
  sonekOptik: string | null
  sonekGunes: string | null
  sablonlar: { sablonAdi: string; kategori: string; tur: Tur; varyant: number; aktifVaryant: number }[]
  modeller: {
    kok: string
    onerilen: string
    yazimlar: { model: string; varyant: number; stok: number; aktif: number }[]
    renkler: { anahtar: string; renk: string; yazimlar: string[]; olculer: { anahtar: string; olcu: string; varyantlar: AgacVaryant[] }[] }[]
  }[]
}
type BarkodUrun = {
  id: number; ad: string; barkod: string; aktif: boolean; fiyat: number; maliyet: number; kategori: string
  marka: string | null; model: string | null; renk: string | null; olcu: string | null; sablonAdi: string | null
}
type Satir = {
  key: string
  kategori: string
  urunAdi: string
  model: string
  renk: string
  olcu: string
  barkod: string
  utsKodu: string
  adet: number
  satisFiyati: number
  maliyetFiyati: number
  kdvOrani: number
  odooVaryantId?: number
  tip: 'MEVCUT' | 'YENI_VARYANT' | 'YENI_MODEL'
  onizleme?: { durum: string; mesaj: string }
}

const LOKASYONLAR = ['ANADEPO', 'GVN1', 'GVN2', 'GVN3', 'GVN6', 'GVN9', 'GUVENP2']
const TASLAK_ANAHTAR = 'siparis-yonetimi-mal-kabul-taslak'

// ── yazım kuralları (sunucudakiyle aynı) ──
const buyuk = (s: string) => String(s ?? '').toLocaleUpperCase('tr-TR').trim()
const anahtar = (s: string) =>
  buyuk(s).replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C').replace(/[^A-Z0-9]/g, '')
function kokBul(m: string): string {
  const k = anahtar(m)
  const d = k.match(/\d+/g) ?? []
  let en = ''
  for (const x of d) if (x.length > en.length) en = x
  return en.length >= 2 ? en : k
}
function renkAnahtar(r: string): string {
  let k = anahtar(r)
  if (/^\d/.test(k)) k = `C${k}`
  const m = /^C0*(\d.*)$/.exec(k)
  return m ? `C${m[1]}` : k
}
function renkYaz(r: string, kategori: string): string {
  const ham = buyuk(r).replace(/\s+/g, '')
  if (!ham) return ''
  const k = buyuk(kategori)
  const ustGrup = /ÜST GRUP/.test(k) && !/ORTA ÜST/.test(k)
  if (ustGrup) return /^\d/.test(ham) ? `C${ham}` : ham
  return renkAnahtar(ham)
}
function olcuAnahtar(o: string): string {
  const m = String(o ?? '').match(/\d+/)
  return m ? String(Number(m[0])) : buyuk(o)
}
const tl = (n: number) => new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 }).format(n || 0)

const kart: CSSProperties = { background: 'white', border: '1px solid #e5e7eb', borderRadius: 12, padding: 16, marginBottom: 14 }
const etiket: CSSProperties = { fontSize: 12, fontWeight: 700, color: '#6b7280', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.3 }
const girdi: CSSProperties = { padding: '9px 11px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 14 }
const btn: CSSProperties = { padding: '8px 14px', borderRadius: 8, border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', fontWeight: 600, fontSize: 13 }
const btnAna: CSSProperties = { ...btn, background: '#1f2a78', color: 'white', borderColor: '#1f2a78' }
const cip = (secili: boolean, kesik = false): CSSProperties => ({
  padding: '5px 11px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: secili ? 700 : 500,
  border: kesik ? '1px dashed #9ca3af' : secili ? '2px solid #1f2a78' : '1px solid #d1d5db',
  background: secili ? '#e0e7ff' : 'white', color: kesik ? '#4b5563' : '#111827',
})

function readAdminRole(): string {
  try { return JSON.parse(localStorage.getItem('admin-user') || '{}')?.role ?? '' } catch { return '' }
}

export default function SiparisYonetimiPage() {
  const [sekme, setSekme] = useState<'mal-kabul' | 'siparisler' | 'ozel' | 'temizlik'>('mal-kabul')
  return (
    <div style={{ padding: 20, maxWidth: 1250, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 800, margin: '0 0 12px' }}>Sipariş Yönetimi</h1>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {([
          ['mal-kabul', 'Mal Kabul', true],
          ['siparisler', 'Siparişler · 2. aşama', false],
          ['ozel', 'Özel Siparişler · 4. aşama', false],
          ['temizlik', 'Model Temizliği · 3. aşama', false],
        ] as const).map(([k, ad, aktif]) => (
          <button key={k} type="button" disabled={!aktif} onClick={() => setSekme(k)}
            style={{ ...btn, background: sekme === k ? '#111827' : 'white', color: sekme === k ? 'white' : aktif ? '#111827' : '#9ca3af', cursor: aktif ? 'pointer' : 'not-allowed' }}>
            {ad}
          </button>
        ))}
      </div>
      {sekme === 'mal-kabul' ? <MalKabul /> : null}
    </div>
  )
}

function MalKabul() {
  const yonetici = readAdminRole() === 'ADMIN'
  const [markalar, setMarkalar] = useState<Marka[]>([])
  const [kategoriler, setKategoriler] = useState<Kategori[]>([])
  const [lokasyon, setLokasyon] = useState('ANADEPO')
  const [firma, setFirma] = useState('')
  const [faturaNo, setFaturaNo] = useState('')
  const [satirlar, setSatirlar] = useState<Satir[]>(() => {
    try { return JSON.parse(localStorage.getItem(TASLAK_ANAHTAR) || '[]') } catch { return [] }
  })
  const [hata, setHata] = useState<string | null>(null)
  const [bilgi, setBilgi] = useState<string | null>(null)
  const [okut, setOkut] = useState('')
  const [girisAcik, setGirisAcik] = useState(false)
  const [girisBarkod, setGirisBarkod] = useState('')
  const [isleniyor, setIsleniyor] = useState(false)
  const [onay, setOnay] = useState(false)
  const [etiketAcik, setEtiketAcik] = useState(false)
  const [etiketler, setEtiketler] = useState<EtiketModalUrun[]>([])
  const [gecmis, setGecmis] = useState<any[]>([])

  useEffect(() => {
    adminApi.get('/admin/siparis-yonetimi/markalar')
      .then((r) => { setMarkalar(r.data?.data ?? []); setKategoriler(r.data?.kategoriler ?? []) })
      .catch((e) => setHata(extractApiErrorMessage(e, 'Markalar yüklenemedi')))
    adminApi.get('/admin/siparis-yonetimi/mal-kabul').then((r) => setGecmis(r.data?.data ?? [])).catch(() => {})
  }, [])

  useEffect(() => {
    try { localStorage.setItem(TASLAK_ANAHTAR, JSON.stringify(satirlar)) } catch { /* yer yoksa geç */ }
  }, [satirlar])

  function satirEkle(s: Omit<Satir, 'key'>) {
    setSatirlar((list) => {
      // Aynı barkod, UTS'siz satır varsa adeti artır
      const i = list.findIndex((x) => x.barkod === s.barkod && !x.utsKodu && !s.utsKodu)
      if (i >= 0) return list.map((x, j) => (j === i ? { ...x, adet: x.adet + s.adet, onizleme: undefined } : x))
      return [...list, { ...s, key: `${Date.now()}-${Math.random()}` }]
    })
    setOnay(false)
  }

  async function okutEkle() {
    const b = okut.trim()
    if (!b) return
    setHata(null)
    try {
      const r = await adminApi.get(`/admin/siparis-yonetimi/barkod?b=${encodeURIComponent(b)}`)
      const u: BarkodUrun | null = r.data?.urun ?? null
      if (u && u.model) {
        satirEkle({
          kategori: u.kategori, urunAdi: u.sablonAdi ?? u.ad.split(' (')[0], model: u.model, renk: u.renk ?? '', olcu: u.olcu ?? '',
          barkod: u.barkod, utsKodu: '', adet: 1, satisFiyati: u.fiyat, maliyetFiyati: u.maliyet,
          kdvOrani: /GÜNEŞ/.test(u.kategori) ? 20 : 10, odooVaryantId: u.id, tip: 'MEVCUT',
        })
        setBilgi(`Eklendi: ${u.ad}${u.aktif ? '' : ' (arşivli kart — stoğa girince aktifleşir)'}`)
      } else if (u) {
        setHata(`Bu barkod sistemde "${u.ad}" ürününe ait ama çerçeve/güneş değil.`)
      } else {
        setGirisBarkod(b)
        setGirisAcik(true)
        setBilgi('Barkod sistemde yok — ürünü aşağıdan tanımlayın.')
      }
      setOkut('')
    } catch (e) {
      setHata(extractApiErrorMessage(e, 'Barkod sorgulanamadı'))
    }
  }

  const envanterSatirlari = () =>
    satirlar.map((s, i) => ({
      satirNo: i + 1, kategori: s.kategori, urunAdi: s.urunAdi, model: s.model, renk: s.renk, olcu: s.olcu,
      barkod: s.barkod, utsKodu: s.utsKodu, adet: s.adet, satisFiyati: s.satisFiyati, maliyetFiyati: s.maliyetFiyati,
      kdvOrani: s.kdvOrani, odooVaryantId: s.odooVaryantId,
    }))

  async function kontrolEt() {
    setHata(null); setBilgi(null); setIsleniyor(true)
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/mal-kabul/onizle', { satirlar: envanterSatirlari() })
      const sonuc: any[] = r.data?.satirlar ?? []
      setSatirlar((list) => list.map((s, i) => {
        const o = sonuc.find((x) => x.satirNo === i + 1)
        return { ...s, onizleme: o ? { durum: o.durum, mesaj: o.mesaj } : undefined }
      }))
      const hataSay = sonuc.filter((x) => x.durum === 'HATA').length
      if (hataSay) setHata(`${hataSay} satırda sorun var — kırmızı satırları düzeltin.`)
      else setBilgi('Kontrol tamam. Her şey uygunsa "Stoğa gir" ile onaylayın.')
      setOnay(false)
    } catch (e) {
      setHata(extractApiErrorMessage(e, 'Kontrol yapılamadı'))
    } finally { setIsleniyor(false) }
  }

  async function stogaGir() {
    setHata(null); setBilgi(null); setIsleniyor(true)
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/mal-kabul/uygula', {
        lokasyonKodu: lokasyon, satirlar: envanterSatirlari(), tedarikciAdi: firma.trim(), faturaNo: faturaNo.trim(),
      })
      const sonuc: any[] = r.data?.satirlar ?? []
      const basarisiz = sonuc.filter((x) => x.durum === 'BASARISIZ')
      const basariliNo = new Set(sonuc.filter((x) => x.durum !== 'BASARISIZ').map((x) => x.satirNo))
      const giren = satirlar.filter((_, i) => basariliNo.has(i + 1))
      setEtiketler(giren.flatMap((s) => Array.from({ length: s.utsKodu ? 1 : s.adet }, (_, k) => ({
        key: `${s.key}-${k}`, urunAdi: s.urunAdi, seriNo: '', fiyat: s.satisFiyati, barkod: s.barkod, secili: true,
        categAdi: s.kategori, renkVaryant: `${s.model} ${s.renk} ${s.olcu}`, utsKodu: s.utsKodu || null, utsKodlu: Boolean(s.utsKodu),
        lokasyon,
      }))) as EtiketModalUrun[])
      setSatirlar((list) => list
        .map((s, i) => ({ ...s, onizleme: basarisiz.find((x) => x.satirNo === i + 1) ? { durum: 'HATA', mesaj: basarisiz.find((x) => x.satirNo === i + 1).mesaj } : s.onizleme }))
        .filter((_, i) => !basariliNo.has(i + 1)))
      setBilgi(`Mal kabul${r.data?.kayit?.no ? ` #${r.data.kayit.no}` : ''}: ${giren.length} satır ${lokasyon} stoğuna girdi.${basarisiz.length ? ` ${basarisiz.length} satır girmedi (listede kaldı).` : ''}`)
      if (giren.length) setEtiketAcik(true)
      setOnay(false)
      adminApi.get('/admin/siparis-yonetimi/mal-kabul').then((x) => setGecmis(x.data?.data ?? [])).catch(() => {})
    } catch (e) {
      setHata(extractApiErrorMessage(e, 'Stoğa giriş yapılamadı'))
    } finally { setIsleniyor(false) }
  }

  const toplamAdet = satirlar.reduce((a, s) => a + s.adet, 0)
  const hataVar = satirlar.some((s) => s.onizleme?.durum === 'HATA')
  const kontrolEdildi = satirlar.length > 0 && satirlar.every((s) => s.onizleme)

  return (
    <>
      <div style={kart}>
        <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr 180px', gap: 12 }}>
          <label><div style={etiket}>Teslim yeri</div>
            <select value={lokasyon} onChange={(e) => setLokasyon(e.target.value)} style={{ ...girdi, width: '100%' }}>
              {LOKASYONLAR.map((l) => <option key={l} value={l}>{l === 'ANADEPO' ? 'ANA DEPO' : l}</option>)}
            </select></label>
          <label><div style={etiket}>Firma (isteğe bağlı)</div>
            <input value={firma} onChange={(e) => setFirma(e.target.value)} placeholder="Örn. Okkiali Optik" style={{ ...girdi, width: '100%' }} /></label>
          <label><div style={etiket}>Fatura / irsaliye no</div>
            <input value={faturaNo} onChange={(e) => setFaturaNo(e.target.value)} style={{ ...girdi, width: '100%' }} /></label>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <input value={okut} onChange={(e) => setOkut(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void okutEkle() }}
            placeholder="Barkod okutun — sistemde varsa direkt eklenir" style={{ ...girdi, flex: 1, minWidth: 260, fontSize: 16 }} autoFocus />
          <button type="button" style={btn} onClick={() => void okutEkle()}>Ekle</button>
          <span style={{ color: '#9ca3af' }}>ya da</span>
          <button type="button" style={btnAna} onClick={() => { setGirisBarkod(''); setGirisAcik(true) }}>+ Ürün tanımla</button>
        </div>
      </div>

      {girisAcik ? (
        <UrunGiris markalar={markalar} kategoriler={kategoriler} baslangicBarkod={girisBarkod}
          onEkle={(s) => { satirEkle(s); setGirisAcik(false); setGirisBarkod(''); setBilgi(`Listeye eklendi: ${s.model} ${s.renk} ${s.olcu}`) }}
          onKapat={() => setGirisAcik(false)} />
      ) : null}

      {hata ? <div style={{ ...kart, background: '#fef2f2', borderColor: '#fecaca', color: '#b91c1c', padding: '10px 14px', whiteSpace: 'pre-line' }}>{hata}</div> : null}
      {bilgi ? <div style={{ ...kart, background: '#f0fdf4', borderColor: '#bbf7d0', color: '#166534', padding: '10px 14px' }}>{bilgi}</div> : null}

      <div style={kart}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ fontWeight: 800 }}>Gelen ürünler · {satirlar.length} satır · {toplamAdet} adet</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {satirlar.length ? <button type="button" style={btn} onClick={() => { if (window.confirm('Liste boşaltılsın mı?')) setSatirlar([]) }}>Listeyi boşalt</button> : null}
            <button type="button" style={btn} disabled={!satirlar.length || isleniyor} onClick={() => void kontrolEt()}>{isleniyor ? 'Bekleyin…' : '1 · Kontrol et'}</button>
            {yonetici ? (
              onay ? (
                <>
                  <span style={{ fontSize: 13, alignSelf: 'center' }}>{toplamAdet} adet {lokasyon === 'ANADEPO' ? 'ANA DEPO' : lokasyon} stoğuna girecek. Onaylıyor musunuz?</span>
                  <button type="button" style={{ ...btnAna, background: '#16a34a', borderColor: '#16a34a' }} disabled={isleniyor} onClick={() => void stogaGir()}>Evet, stoğa gir</button>
                  <button type="button" style={btn} onClick={() => setOnay(false)}>Vazgeç</button>
                </>
              ) : (
                <button type="button" style={{ ...btnAna, background: '#16a34a', borderColor: '#16a34a', opacity: kontrolEdildi && !hataVar ? 1 : 0.5 }}
                  disabled={!kontrolEdildi || hataVar || isleniyor} title={!kontrolEdildi ? 'Önce "Kontrol et"' : hataVar ? 'Hatalı satırları düzeltin' : ''}
                  onClick={() => setOnay(true)}>2 · Stoğa gir</button>
              )
            ) : <span style={{ fontSize: 12, color: '#9a3412', alignSelf: 'center' }}>Stoğa girişi yönetici onaylar.</span>}
          </div>
        </div>
        {!satirlar.length ? <div style={{ color: '#6b7280', fontSize: 14, padding: '10px 0' }}>Henüz ürün yok. Barkod okutun ya da "+ Ürün tanımla".</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ background: '#f3f4f6', textAlign: 'left' }}>
                {['Ürün', 'Model', 'Renk', 'Ölçü', 'Barkod', 'UTS', 'Adet', 'Satış', 'Maliyet', 'Durum', ''].map((h) => <th key={h} style={{ padding: '7px 8px' }}>{h}</th>)}
              </tr></thead>
              <tbody>{satirlar.map((s) => (
                <tr key={s.key} style={{ borderBottom: '1px solid #f3f4f6', background: s.onizleme?.durum === 'HATA' ? '#fef2f2' : undefined }}>
                  <td style={{ padding: '6px 8px' }}>{s.urunAdi}<div style={{ fontSize: 11, color: '#9ca3af' }}>{s.kategori.replace('All / ', '')}</div></td>
                  <td style={{ padding: '6px 8px', fontWeight: 700 }}>{s.model}</td>
                  <td style={{ padding: '6px 8px' }}>{s.renk}</td>
                  <td style={{ padding: '6px 8px' }}>{s.olcu}</td>
                  <td style={{ padding: '6px 8px', fontFamily: 'monospace' }}>{s.barkod}</td>
                  <td style={{ padding: '6px 8px', fontSize: 11, maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }} title={s.utsKodu}>{s.utsKodu ? '✓' : ''}</td>
                  <td style={{ padding: '6px 8px' }}>
                    <input type="number" min={1} value={s.adet} disabled={Boolean(s.utsKodu)} style={{ ...girdi, width: 60, padding: '4px 6px' }}
                      onChange={(e) => setSatirlar((l) => l.map((x) => (x.key === s.key ? { ...x, adet: Math.max(1, Number(e.target.value) || 1), onizleme: undefined } : x)))} /></td>
                  <td style={{ padding: '6px 8px' }}>{tl(s.satisFiyati)}</td>
                  <td style={{ padding: '6px 8px' }}>{tl(s.maliyetFiyati)}</td>
                  <td style={{ padding: '6px 8px', fontSize: 12 }}>
                    <span style={{ fontWeight: 700, color: s.tip === 'MEVCUT' ? '#166534' : s.tip === 'YENI_VARYANT' ? '#1d4ed8' : '#9a3412' }}>
                      {s.tip === 'MEVCUT' ? 'Mevcut kart' : s.tip === 'YENI_VARYANT' ? 'Yeni varyant' : 'Yeni model'}
                    </span>
                    {s.onizleme ? <div style={{ color: s.onizleme.durum === 'HATA' ? '#b91c1c' : '#6b7280' }}>{s.onizleme.mesaj}</div> : null}
                  </td>
                  <td style={{ padding: '6px 8px' }}><button type="button" style={{ ...btn, padding: '3px 8px' }} onClick={() => setSatirlar((l) => l.filter((x) => x.key !== s.key))}>✕</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>

      {gecmis.length ? (
        <div style={kart}>
          <div style={{ fontWeight: 800, marginBottom: 8 }}>Son mal kabuller</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <tbody>{gecmis.slice(0, 10).map((g) => {
              const st: any[] = Array.isArray(g.satirlar) ? g.satirlar : []
              return (
                <tr key={g.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                  <td style={{ padding: '5px 8px', fontWeight: 700 }}>#{g.no}</td>
                  <td style={{ padding: '5px 8px' }}>{new Date(g.createdAt).toLocaleString('tr-TR')}</td>
                  <td style={{ padding: '5px 8px' }}>{g.lokasyon}</td>
                  <td style={{ padding: '5px 8px' }}>{g.tedarikciAdi || '—'}</td>
                  <td style={{ padding: '5px 8px' }}>{st.length} satır · {st.reduce((a, x) => a + (Number(x.adet) || 0), 0)} adet</td>
                  <td style={{ padding: '5px 8px', color: '#6b7280' }}>{g.olusturanAdi || ''}</td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      ) : null}

      <EtiketBasModal acik={etiketAcik} urunler={etiketler} source="admin" kaynak="EXCEL_ENVANTER" onKapat={() => setEtiketAcik(false)} />
    </>
  )
}

/** Akıllı ürün girişi: Marka → Model → Renk → Ölçü → Barkod/fiyat */
function UrunGiris({ markalar, kategoriler, baslangicBarkod, onEkle, onKapat }: {
  markalar: Marka[]
  kategoriler: Kategori[]
  baslangicBarkod: string
  onEkle: (s: Omit<Satir, 'key'>) => void
  onKapat: () => void
}) {
  const [markaYazi, setMarkaYazi] = useState('')
  const [agac, setAgac] = useState<Agac | null>(null)
  const [yeniMarka, setYeniMarka] = useState(false)
  const [tur, setTur] = useState<Tur>('OPTIK')
  const [yeniKategori, setYeniKategori] = useState('')
  const [modelYazi, setModelYazi] = useState('')
  const [secModel, setSecModel] = useState<string | null>(null) // mevcut yazım
  const [yeniModelOnay, setYeniModelOnay] = useState(false)
  const [yeniModelAd, setYeniModelAd] = useState('')
  const [secRenk, setSecRenk] = useState<string | null>(null) // renk anahtarı
  const [yeniRenk, setYeniRenk] = useState('')
  const [secOlcu, setSecOlcu] = useState<string | null>(null)
  const [yeniOlcu, setYeniOlcu] = useState('')
  const [barkod, setBarkod] = useState(baslangicBarkod)
  const [barkodDurum, setBarkodDurum] = useState<{ tip: 'ok' | 'hata' | 'bilgi'; mesaj: string } | null>(null)
  const [uts, setUts] = useState('')
  const [adet, setAdet] = useState(1)
  const [fiyat, setFiyat] = useState('')
  const [maliyet, setMaliyet] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [yukleniyor, setYukleniyor] = useState(false)

  const markaEsles = useMemo(() => {
    const k = anahtar(markaYazi)
    if (!k) return [] as Marka[]
    return markalar.filter((m) => m.markaKey.includes(k) || m.yazimlar.some((y) => anahtar(y).includes(k))).slice(0, 8)
  }, [markaYazi, markalar])

  async function markaSec(m: Marka) {
    setMarkaYazi(m.marka); setYeniMarka(false); setHata(null); setYukleniyor(true)
    sifirla('model')
    try {
      const r = await adminApi.get(`/admin/siparis-yonetimi/urun-agaci?marka=${encodeURIComponent(m.marka)}`)
      const a: Agac = r.data
      setAgac(a)
      const turler = [...new Set(a.sablonlar.map((s) => s.tur))]
      setTur(turler.includes('OPTIK') ? 'OPTIK' : (turler[0] ?? 'OPTIK'))
    } catch (e) { setHata(extractApiErrorMessage(e, 'Marka bilgileri alınamadı')) } finally { setYukleniyor(false) }
  }

  function sifirla(den: 'model' | 'renk' | 'olcu') {
    if (den === 'model') { setModelYazi(''); setSecModel(null); setYeniModelOnay(false); setYeniModelAd('') }
    if (den === 'model' || den === 'renk') { setSecRenk(null); setYeniRenk('') }
    setSecOlcu(null); setYeniOlcu('')
  }

  const sablon = useMemo(() => agac?.sablonlar.find((s) => s.tur === tur) ?? null, [agac, tur])
  const kategori = yeniMarka ? yeniKategori : (sablon?.kategori ?? '')
  const urunAdi = yeniMarka ? `${buyuk(markaYazi)} ${tur === 'GUNES' ? 'GÜNEŞ GÖZLÜĞÜ' : 'OPTİK ÇERÇEVE'}` : (sablon?.sablonAdi ?? '')
  const sonek = tur === 'GUNES' ? agac?.sonekGunes : agac?.sonekOptik

  // Model benzerleri: aynı çekirdek ya da çekirdeği yazılanı içerenler
  const modelBenzer = useMemo(() => {
    if (!agac || !modelYazi.trim()) return []
    const k = kokBul(modelYazi)
    const tam = agac.modeller.filter((m) => m.kok === k)
    const yakin = k.length >= 3 ? agac.modeller.filter((m) => m.kok !== k && (m.kok.includes(k) || k.includes(m.kok)) && m.kok.length >= 3) : []
    return [...tam, ...yakin].slice(0, 6)
  }, [agac, modelYazi])
  const modelGrup = useMemo(() => (secModel && agac ? agac.modeller.find((m) => m.yazimlar.some((y) => y.model === secModel)) ?? null : null), [secModel, agac])
  const modelAdi = secModel ?? (yeniModelOnay ? buyuk(yeniModelAd).replace(/\s+/g, '') : '')

  const renkGrup = modelGrup?.renkler.find((r) => r.anahtar === secRenk) ?? null
  // Seçilen model yazımında bu renk varsa onun yazımı; yoksa kurala göre (C01 → C1)
  const yazimRenk = renkGrup?.olculer.flatMap((o) => o.varyantlar).find((v) => v.model === secModel)?.renk
  const renkAdi = renkGrup ? (yazimRenk ?? renkYaz(renkGrup.renk, kategori)) : renkYaz(yeniRenk, kategori)
  const olcuGrup = renkGrup?.olculer.find((o) => o.anahtar === secOlcu) ?? null
  const olcuAdi = olcuGrup ? olcuGrup.olcu : (yeniOlcu.match(/\d+/)?.[0] ?? '')

  // Seçilen model yazımındaki birebir varyant (aynı yazım + renk + ölçü)
  const mevcut: AgacVaryant | null = olcuGrup
    ? (olcuGrup.varyantlar.find((v) => v.model === secModel && renkAnahtar(v.renk) === secRenk) ?? null)
    : null
  const baskaYazimda: AgacVaryant | null = olcuGrup && !mevcut ? olcuGrup.varyantlar[0] ?? null : null

  // Fiyat önerisi: mevcut varyant > aynı model > markanın şablonundaki ilk varyant
  useEffect(() => {
    let f = 0, m = 0
    if (mevcut) { f = mevcut.fiyat; m = mevcut.maliyet }
    else if (modelGrup) {
      const vs = modelGrup.renkler.flatMap((r) => r.olculer.flatMap((o) => o.varyantlar)).filter((v) => v.fiyat > 0)
      if (vs[0]) { f = vs[0].fiyat; m = vs.find((v) => v.maliyet > 0)?.maliyet ?? 0 }
    } else if (agac) {
      const vs = agac.modeller.flatMap((md) => md.renkler.flatMap((r) => r.olculer.flatMap((o) => o.varyantlar))).filter((v) => v.fiyat > 0 && v.kategori === kategori)
      const say = new Map<string, number>()
      for (const v of vs) say.set(`${v.fiyat}|${v.maliyet}`, (say.get(`${v.fiyat}|${v.maliyet}`) ?? 0) + 1)
      const en = [...say.entries()].sort((a, b) => b[1] - a[1])[0]
      if (en) { const [a, b] = en[0].split('|').map(Number); f = a; m = b }
    }
    setFiyat(f ? String(f) : ''); setMaliyet(m ? String(m) : '')
  }, [mevcut?.id, modelGrup?.kok, kategori, agac])

  // Mevcut varyantın barkodu varsa o kullanılır
  useEffect(() => {
    if (mevcut?.barkod) { setBarkod(mevcut.barkod); setBarkodDurum({ tip: 'ok', mesaj: 'Mevcut kartın barkodu kullanılıyor' }) }
  }, [mevcut?.id])

  async function barkodKontrol(b: string) {
    const x = b.trim()
    if (!x) { setBarkodDurum(null); return }
    try {
      const r = await adminApi.get(`/admin/siparis-yonetimi/barkod?b=${encodeURIComponent(x)}`)
      const u: BarkodUrun | null = r.data?.urun ?? null
      if (!u) setBarkodDurum({ tip: 'ok', mesaj: 'Barkod boşta, kullanılabilir' })
      else if (mevcut && u.id === mevcut.id) setBarkodDurum({ tip: 'ok', mesaj: 'Mevcut kartın barkodu' })
      else setBarkodDurum({ tip: 'hata', mesaj: `Bu barkod başka bir ürüne ait: ${u.ad}. Barkodun sahibi esastır — o ürünü seçin ya da barkodu kontrol edin.` })
    } catch { setBarkodDurum({ tip: 'bilgi', mesaj: 'Barkod kontrol edilemedi' }) }
  }

  async function otomatikBarkod() {
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/otomatik-barkod', { adet: 1 })
      const b = r.data?.barkodlar?.[0]
      if (b) { setBarkod(b); setBarkodDurum({ tip: 'ok', mesaj: 'Otomatik barkod verildi — etiket basılmalı' }) }
    } catch (e) { setBarkodDurum({ tip: 'hata', mesaj: extractApiErrorMessage(e, 'Otomatik barkod alınamadı') }) }
  }

  function ekle() {
    setHata(null)
    if (!kategori || !urunAdi) return setHata('Marka / ürün türü seçin.')
    if (!modelAdi) return setHata('Model seçin ya da yeni model girin.')
    if (!renkAdi) return setHata('Renk seçin ya da yeni renk girin.')
    if (!olcuAdi) return setHata('Ölçü seçin ya da girin.')
    if (!barkod.trim()) return setHata('Barkod okutun ya da "Otomatik barkod" verin.')
    if (barkodDurum?.tip === 'hata') return setHata(barkodDurum.mesaj)
    if (mevcut?.barkod && mevcut.barkod !== barkod.trim()) return setHata(`Bu kartın barkodu ${mevcut.barkod}; farklı barkod yazılamaz.`)
    const f = Number(String(fiyat).replace(',', '.')), m = Number(String(maliyet).replace(',', '.'))
    if (!(f > 0)) return setHata('Satış fiyatı girin.')
    if (!(m > 0)) return setHata('Maliyet fiyatı girin.')
    const utsListesi = uts.split(/\s+/).map((x) => x.trim()).filter(Boolean)
    const temel = {
      kategori: mevcut?.kategori ?? kategori, urunAdi: mevcut?.sablonAdi ?? urunAdi, model: modelAdi, renk: mevcut?.renk ?? renkAdi,
      olcu: mevcut?.olcu ?? olcuAdi, barkod: barkod.trim(), satisFiyati: f, maliyetFiyati: m,
      kdvOrani: tur === 'GUNES' ? 20 : 10, odooVaryantId: mevcut?.id,
      tip: (mevcut ? 'MEVCUT' : secModel ? 'YENI_VARYANT' : 'YENI_MODEL') as Satir['tip'],
    }
    if (utsListesi.length) for (const u of utsListesi) onEkle({ ...temel, utsKodu: u, adet: 1 })
    else onEkle({ ...temel, utsKodu: '', adet: Math.max(1, adet) })
  }

  const turler = agac ? [...new Set(agac.sablonlar.map((s) => s.tur))] : []

  return (
    <div style={{ ...kart, borderColor: '#c7d2fe' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ fontWeight: 800 }}>Ürün tanımla {baslangicBarkod ? <span style={{ fontWeight: 400, color: '#6b7280' }}>· okutulan barkod: {baslangicBarkod}</span> : null}</div>
        <button type="button" style={{ ...btn, padding: '3px 10px' }} onClick={onKapat}>Kapat</button>
      </div>

      {/* 1 · Marka */}
      <div style={etiket}>1 · Marka</div>
      <input value={markaYazi} onChange={(e) => { setMarkaYazi(e.target.value); setAgac(null); setYeniMarka(false); sifirla('model') }}
        placeholder="Marka yazın (örn. OKKIALI)" style={{ ...girdi, width: 280 }} />
      {!agac && !yeniMarka && markaYazi.trim() ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          {markaEsles.map((m) => (
            <span key={m.markaKey} style={cip(false)} onClick={() => void markaSec(m)}>
              {m.marka} <span style={{ color: '#9ca3af' }}>· {m.varyantSayisi} varyant{m.yazimlar.length > 1 ? ` · yazımlar: ${m.yazimlar.join(', ')}` : ''}</span>
            </span>
          ))}
          <span style={cip(false, true)} onClick={() => { if (markaEsles.length === 0 || window.confirm(`Benzer markalar var (${markaEsles.map((m) => m.marka).join(', ')}). Yine de "${buyuk(markaYazi)}" yeni marka olarak açılsın mı?`)) { setYeniMarka(true); setAgac(null) } }}>
            + Yeni marka: {buyuk(markaYazi)}
          </span>
        </div>
      ) : null}
      {yukleniyor ? <div style={{ fontSize: 13, color: '#6b7280', marginTop: 6 }}>Yükleniyor…</div> : null}

      {(agac || yeniMarka) ? (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
          {(yeniMarka || turler.length > 1) ? (['OPTIK', 'GUNES'] as Tur[]).filter((t) => yeniMarka || turler.includes(t)).map((t) => (
            <span key={t} style={cip(tur === t)} onClick={() => { setTur(t); sifirla('model'); setYeniKategori('') }}>{t === 'OPTIK' ? 'Optik çerçeve' : 'Güneş gözlüğü'}</span>
          )) : null}
          {yeniMarka ? (
            <select value={yeniKategori} onChange={(e) => setYeniKategori(e.target.value)} style={girdi}>
              <option value="">Kategori seçin…</option>
              {kategoriler.filter((k) => k.tur === tur).map((k) => <option key={k.kategori} value={k.kategori}>{k.kategori.replace('All / ', '')}</option>)}
            </select>
          ) : <span style={{ fontSize: 13, color: '#166534' }}>✓ {urunAdi} · {kategori.replace('All / ', '')}</span>}
        </div>
      ) : null}

      {/* 2 · Model */}
      {(agac || (yeniMarka && yeniKategori)) ? (
        <>
          <div style={{ ...etiket, marginTop: 16 }}>2 · Model</div>
          <input value={modelYazi} onChange={(e) => { setModelYazi(e.target.value); sifirla('renk'); setSecModel(null); setYeniModelOnay(false); setYeniModelAd('') }}
            placeholder="Model no (örn. 145)" style={{ ...girdi, width: 220 }} />
          {modelYazi.trim() && !secModel && !yeniModelOnay ? (
            <div style={{ marginTop: 8 }}>
              {modelBenzer.length ? (
                <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '8px 10px', fontSize: 13, marginBottom: 6 }}>
                  <div style={{ fontWeight: 700, color: '#92400e', marginBottom: 6 }}>⚠ Sistemde benzer model var — aynı model ise listeden seçin:</div>
                  {modelBenzer.map((g) => (
                    <div key={g.kok} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                      {g.yazimlar.map((y, i) => (
                        <span key={y.model} style={{ ...cip(false), borderColor: i === 0 ? '#1f2a78' : '#d1d5db' }}
                          onClick={() => { setSecModel(y.model); setModelYazi(y.model) }}>
                          {y.model} <span style={{ color: '#9ca3af' }}>· {y.aktif} varyant · stok {y.stok}</span>{i === 0 && g.yazimlar.length > 1 ? <b style={{ color: '#1f2a78' }}> önerilen</b> : null}
                        </span>
                      ))}
                    </div>
                  ))}
                </div>
              ) : null}
              <span style={cip(false, true)} onClick={() => {
                const ham = buyuk(modelYazi).replace(/\s+/g, '')
                const oneri = sonek && !ham.endsWith(sonek) && /\d$/.test(ham) ? `${ham}${sonek}` : ham
                if (modelBenzer.length && !window.confirm(`Benzer modeller var (${modelBenzer.flatMap((g) => g.yazimlar.map((y) => y.model)).join(', ')}). Yine de yeni model açılsın mı?`)) return
                setYeniModelAd(oneri); setYeniModelOnay(true)
              }}>+ Hiçbiri değil, yeni model</span>
            </div>
          ) : null}
          {yeniModelOnay ? (
            <div style={{ marginTop: 8, fontSize: 13 }}>
              Yeni model adı: <input value={yeniModelAd} onChange={(e) => setYeniModelAd(e.target.value)} style={{ ...girdi, width: 160, padding: '5px 8px' }} />
              {sonek ? <span style={{ color: '#6b7280' }}> · Bu markada modeller "{sonek}" ile bitiyor</span> : null}
            </div>
          ) : null}
          {secModel ? <div style={{ fontSize: 13, color: '#166534', marginTop: 6 }}>✓ Mevcut model: <b>{secModel}</b> <button type="button" style={{ ...btn, padding: '1px 8px', marginLeft: 6 }} onClick={() => { setSecModel(null); sifirla('renk') }}>değiştir</button></div> : null}
        </>
      ) : null}

      {/* 3 · Renk */}
      {modelAdi ? (
        <>
          <div style={{ ...etiket, marginTop: 16 }}>3 · Renk {modelGrup ? <span style={{ textTransform: 'none', fontWeight: 400 }}>(bu modelin tüm yazımlarındaki renkler)</span> : null}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {(modelGrup?.renkler ?? []).map((r) => (
              <span key={r.anahtar} style={cip(secRenk === r.anahtar)} onClick={() => { setSecRenk(r.anahtar); setYeniRenk(''); setSecOlcu(null); setYeniOlcu('') }}>
                {r.renk}{r.yazimlar.length > 1 ? <span style={{ color: '#9ca3af' }}> ({r.yazimlar.join('/')})</span> : null}
              </span>
            ))}
            <input value={yeniRenk} onChange={(e) => { setYeniRenk(e.target.value); setSecRenk(null); setSecOlcu(null) }} placeholder="+ Yeni renk" style={{ ...girdi, width: 120, padding: '5px 8px' }} />
            {yeniRenk ? <span style={{ fontSize: 12, color: '#6b7280' }}>→ {renkYaz(yeniRenk, kategori)}
              {modelGrup?.renkler.some((r) => r.anahtar === renkAnahtar(yeniRenk)) ? <b style={{ color: '#b91c1c' }}> bu renk zaten var, listeden seçin</b> : null}</span> : null}
          </div>
        </>
      ) : null}

      {/* 4 · Ölçü */}
      {renkAdi && !(yeniRenk && modelGrup?.renkler.some((r) => r.anahtar === renkAnahtar(yeniRenk))) ? (
        <>
          <div style={{ ...etiket, marginTop: 16 }}>4 · Ölçü</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {(renkGrup?.olculer ?? []).map((o) => (
              <span key={o.anahtar} style={cip(secOlcu === o.anahtar)} onClick={() => { setSecOlcu(o.anahtar); setYeniOlcu('') }}>{o.olcu}</span>
            ))}
            <input value={yeniOlcu} onChange={(e) => { setYeniOlcu(e.target.value); setSecOlcu(null) }} placeholder="+ Yeni ölçü (örn. 51)" style={{ ...girdi, width: 150, padding: '5px 8px' }} />
            {yeniOlcu && renkGrup?.olculer.some((o) => o.anahtar === olcuAnahtar(yeniOlcu)) ? <b style={{ color: '#b91c1c', fontSize: 12 }}>bu ölçü zaten var, listeden seçin</b> : null}
          </div>
        </>
      ) : null}

      {/* 5 · Sonuç + barkod + fiyat */}
      {olcuAdi && !(yeniOlcu && renkGrup?.olculer.some((o) => o.anahtar === olcuAnahtar(yeniOlcu))) ? (
        <>
          <div style={{ marginTop: 16, padding: '8px 12px', borderRadius: 8, fontSize: 13,
            background: mevcut ? '#f0fdf4' : '#eff6ff', color: mevcut ? '#166534' : '#1e40af' }}>
            {mevcut
              ? <>✓ Mevcut kart: <b>{mevcut.model} {mevcut.renk} {mevcut.olcu}</b>{mevcut.barkod ? ` · barkod ${mevcut.barkod}` : ' · barkodu yok'}{mevcut.aktif ? '' : ' · arşivli (girişte aktifleşir)'} — yeni kart açılmayacak</>
              : <>Yeni varyant açılacak: <b>{modelAdi} {renkAdi} {olcuAdi}</b>{secModel ? '' : ' (yeni model)'}</>}
            {baskaYazimda ? <div style={{ color: '#9a3412', marginTop: 4 }}>⚠ Aynı renk ve ölçü "{baskaYazimda.model}" yazımında zaten var (barkod {baskaYazimda.barkod ?? '—'}). Aynı ürünse 2. adımda o yazımı seçin.</div> : null}
          </div>
          <div style={{ ...etiket, marginTop: 14 }}>5 · Barkod · UTS · fiyat · adet</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={barkod} disabled={Boolean(mevcut?.barkod)} onChange={(e) => { setBarkod(e.target.value); setBarkodDurum(null) }}
              onBlur={(e) => void barkodKontrol(e.target.value)} placeholder="Barkod okutun" style={{ ...girdi, width: 190, fontFamily: 'monospace' }} />
            {!mevcut?.barkod ? <button type="button" style={btn} onClick={() => void otomatikBarkod()}>Otomatik barkod</button> : null}
            <label style={{ fontSize: 12, color: '#6b7280' }}>Satış <input value={fiyat} onChange={(e) => setFiyat(e.target.value)} style={{ ...girdi, width: 90, padding: '6px 8px' }} /></label>
            <label style={{ fontSize: 12, color: '#6b7280' }}>Maliyet <input value={maliyet} onChange={(e) => setMaliyet(e.target.value)} style={{ ...girdi, width: 90, padding: '6px 8px' }} /></label>
            <label style={{ fontSize: 12, color: '#6b7280' }}>Adet <input type="number" min={1} value={adet} disabled={Boolean(uts.trim())} onChange={(e) => setAdet(Number(e.target.value) || 1)} style={{ ...girdi, width: 64, padding: '6px 8px' }} /></label>
          </div>
          {barkodDurum ? <div style={{ fontSize: 12, marginTop: 6, color: barkodDurum.tip === 'hata' ? '#b91c1c' : barkodDurum.tip === 'ok' ? '#166534' : '#6b7280' }}>{barkodDurum.mesaj}</div> : null}
          <textarea value={uts} onChange={(e) => setUts(e.target.value)} rows={2} placeholder="UTS karekodları (varsa) — her birini okutun; her karekod 1 adet sayılır"
            style={{ ...girdi, width: '100%', marginTop: 8, fontFamily: 'monospace', fontSize: 12 }} />
          {mevcut && (Number(fiyat) !== mevcut.fiyat || Number(maliyet) !== mevcut.maliyet) ? (
            <div style={{ fontSize: 12, color: '#9a3412', marginTop: 4 }}>Fiyatı değiştirirseniz kartın fiyatı da güncellenir (şu an {tl(mevcut.fiyat)} / {tl(mevcut.maliyet)}).</div>
          ) : null}
          <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
            <button type="button" style={btnAna} onClick={ekle}>Listeye ekle</button>
            {hata ? <span style={{ color: '#b91c1c', fontSize: 13 }}>{hata}</span> : null}
          </div>
        </>
      ) : null}
      {hata && !olcuAdi ? <div style={{ color: '#b91c1c', fontSize: 13, marginTop: 8 }}>{hata}</div> : null}
    </div>
  )
}
