import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { adminApi } from './AdminLayout'
import { extractApiErrorMessage } from '../../utils/extractApiErrorMessage'

/**
 * 07.12.2026 — Sipariş Yönetimi (Yönetim Paneli → Depo)
 * Sipariş Formu: firmaya verilecek siparişin formu. Bu ekranda STOK GİRİLMEZ.
 *   Marka → Model → Renk → Ölçü sırayla seçilir; her adımda sistemdeki benzerler gösterilir
 *   (145OO / OKK145OO / OKK145 aynı çekirdek) → mükerrer varyant açılmaz.
 *   Bilgisi tam (marka/model/renk/ölçü/barkod) yeni ürünün kartı form kaydedilince hemen açılır;
 *   eksik olan "bilgi eksik" kalır, sonra tamamlanır. Fiyatlar isteğe bağlı.
 *   Stok girişi faturalı Ürün Girişi'nde, bu formla eşleştirilerek yapılır.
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
type Kalem = {
  key: string
  varyantId: number
  urunAdi: string
  nitelik?: string
  adet: number
  marka?: string
  kategori?: string
  sablonAdi?: string
  model?: string
  renk?: string
  olcu?: string
  barkod?: string
  /** 10.12.2026 — okutulan UTS karekodu: karta yazılmaz, Ürün Girişi'nde UTS olarak kullanılır */
  uts?: string
  fiyat?: number
  maliyet?: number
  tur?: Tur
  tip?: 'MEVCUT' | 'YENI_VARYANT' | 'YENI_MODEL'
  kartDurum?: 'KART_VAR' | 'KART_ACILDI' | 'BILGI_EKSIK' | 'HATA'
  kartMesaj?: string
  gelen?: number
}
type Form = {
  id?: string
  no?: number
  lokasyon: string
  tedarikciId: number | null
  tedarikciAdi: string
  beklenenTarih: string
  aciklama: string
  durum?: string
  kalemler: Kalem[]
}
type Cari = { id: number; name: string; vat?: string }
type SiparisKayit = {
  id: string; no: number; lokasyon: string; tedarikciId: number | null; tedarikciAdi: string | null; durum: string; kaynak: string
  kalemler: Kalem[]; aciklama: string | null; olusturanAdi: string | null; createdAt: string; verildi: string | null
}

const LOKASYONLAR = ['ANADEPO', 'GVN1', 'GVN2', 'GVN3', 'GVN6', 'GVN9', 'GUVENP2']
const TASLAK_ANAHTAR = 'siparis-yonetimi-form-taslak'
const BOS_FORM: Form = { lokasyon: 'ANADEPO', tedarikciId: null, tedarikciAdi: '', beklenenTarih: '', aciklama: '', kalemler: [] }
const DURUM_AD: Record<string, string> = { TASLAK: 'Taslak', VERILDI: 'Firmaya iletildi', TAMAMLANDI: 'Geldi', IPTAL: 'İptal' }
/** 10.12.2026 — UTS karekodu okutulduysa içinden GTIN'i barkod olarak ayırır (karekod barkod yerine karta yazılmasın) */
function karekodAyir(deger: string): { barkod: string; uts?: string } {
  const x = deger.trim()
  const m = x.match(/^\(?01\)?(\d{14})\(?21\)?/)
  return m && x.length > 20 ? { barkod: m[1], uts: x } : { barkod: x }
}
const yeniKey = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const nitelikYaz = (k: Kalem) => [k.model, k.renk, k.olcu].filter(Boolean).join(' ')
const kartTam = (k: Kalem) => Boolean(k.varyantId || (k.sablonAdi && k.kategori && k.model && k.renk && k.olcu && k.barkod))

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
/** 29.12.2026 — formdaki aynı ürün: şablon + model + renk + ölçü (hepsi dolu değilse null) */
function urunAnahtar(k: { sablonAdi?: string; marka?: string; model?: string; renk?: string; olcu?: string }): string | null {
  if (!k.model || !k.renk || !k.olcu) return null
  return [anahtar(k.sablonAdi || k.marka || ''), anahtar(k.model), renkAnahtar(k.renk), olcuAnahtar(k.olcu)].join('|')
}
/** Aynı ürünün satırları tek barkoda eşitlenir (ilk dolu barkod) */
function barkodEsitle(kalemler: Kalem[]): Kalem[] {
  const ilk = new Map<string, string>()
  for (const k of kalemler) { const a = urunAnahtar(k); if (a && !k.varyantId && k.barkod && !ilk.has(a)) ilk.set(a, k.barkod) }
  return kalemler.map((k) => { const a = urunAnahtar(k); const b = a && !k.varyantId ? ilk.get(a) : undefined; return b && k.barkod !== b ? { ...k, barkod: b } : k })
}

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


export default function SiparisYonetimiPage() {
  const [sekme, setSekme] = useState<'form' | 'siparisler' | 'ozel' | 'temizlik'>('form')
  const [form, setForm] = useState<Form>(() => {
    try { const x = JSON.parse(localStorage.getItem(TASLAK_ANAHTAR) || 'null'); return x?.kalemler ? x : BOS_FORM } catch { return BOS_FORM }
  })
  useEffect(() => { try { localStorage.setItem(TASLAK_ANAHTAR, JSON.stringify(form)) } catch { /* yer yoksa geç */ } }, [form])

  function formAc(sp: SiparisKayit) {
    const tarih = /\[beklenen:([\d-]+)\]/.exec(sp.aciklama ?? '')?.[1] ?? ''
    setForm({
      id: sp.id, no: sp.no, lokasyon: sp.lokasyon, tedarikciId: sp.tedarikciId, tedarikciAdi: sp.tedarikciAdi ?? '',
      beklenenTarih: tarih, aciklama: (sp.aciklama ?? '').replace(/\s*\[beklenen:[\d-]+\]/, '').trim(), durum: sp.durum,
      kalemler: (Array.isArray(sp.kalemler) ? sp.kalemler : []).map((k) => ({ ...k, key: k.key || yeniKey() })),
    })
    setSekme('form')
  }

  return (
    <div style={{ padding: 20, maxWidth: 1250, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 800, margin: '0 0 12px' }}>Sipariş Yönetimi</h1>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {([
          ['form', form.id ? `Sipariş Formu #${form.no}` : 'Sipariş Formu', true],
          ['siparisler', 'Siparişler', true],
          ['ozel', 'Özel Siparişler · sonra', false],
          ['temizlik', 'Model Temizliği · sonra', false],
        ] as const).map(([k, ad, aktif]) => (
          <button key={k} type="button" disabled={!aktif} onClick={() => setSekme(k)}
            style={{ ...btn, background: sekme === k ? '#111827' : 'white', color: sekme === k ? 'white' : aktif ? '#111827' : '#9ca3af', cursor: aktif ? 'pointer' : 'not-allowed' }}>
            {ad}
          </button>
        ))}
      </div>
      {sekme === 'form' ? <SiparisFormu form={form} setForm={setForm} /> : null}
      {sekme === 'siparisler' ? <Siparisler onAc={formAc} /> : null}
    </div>
  )
}

/** Firma alanı: carilerden arar; yoksa yeni cari açar */
function CariSec({ id, ad, onSec, kilitli }: { id: number | null; ad: string; onSec: (c: Cari | null) => void; kilitli?: boolean }) {
  const [q, setQ] = useState(ad)
  const [sonuc, setSonuc] = useState<Cari[]>([])
  const [arandi, setArandi] = useState(false)
  const [yeni, setYeni] = useState(false)
  const [yeniForm, setYeniForm] = useState({ name: '', vkn: '', vergiDairesi: '', telefon: '', il: '' })
  const [hata, setHata] = useState<string | null>(null)
  const [bekle, setBekle] = useState(false)
  useEffect(() => { setQ(ad) }, [ad])
  useEffect(() => {
    if (id || q.trim().length < 2) { setSonuc([]); setArandi(false); return }
    const t = setTimeout(() => {
      adminApi.get(`/admin/cari-ara?q=${encodeURIComponent(q.trim())}`)
        .then((r) => { setSonuc(r.data?.data ?? []); setArandi(true) })
        .catch(() => { setSonuc([]); setArandi(true) })
    }, 300)
    return () => clearTimeout(t)
  }, [q, id])

  async function kaydet() {
    if (!yeniForm.name.trim()) return setHata('Firma adı zorunlu')
    setBekle(true); setHata(null)
    try {
      const r = await adminApi.post('/admin/cari-olustur', { ...yeniForm, tip: 'tuzel' })
      const c: Cari | undefined = r.data?.data
      if (!c?.id) throw new Error('Cari açılamadı')
      onSec(c); setYeni(false)
    } catch (e) { setHata(extractApiErrorMessage(e, 'Cari açılamadı')) } finally { setBekle(false) }
  }

  if (id) {
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <div style={{ ...girdi, flex: 1, background: '#f0fdf4', borderColor: '#86efac', fontWeight: 700 }}>✓ {ad}</div>
        {!kilitli ? <button type="button" style={btn} onClick={() => { onSec(null); setQ('') }}>Değiştir</button> : null}
      </div>
    )
  }
  return (
    <div style={{ position: 'relative' }}>
      <input value={q} disabled={kilitli} onChange={(e) => { setQ(e.target.value); setYeni(false) }} placeholder="Firma adı ya da VKN yazın (carilerden gelir)" style={{ ...girdi, width: '100%' }} />
      {!yeni && q.trim().length >= 2 && arandi ? (
        <div style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #d1d5db', borderRadius: 8, marginTop: 4, maxHeight: 260, overflowY: 'auto', boxShadow: '0 6px 18px rgba(0,0,0,.08)' }}>
          {sonuc.map((c) => (
            <div key={c.id} onClick={() => onSec(c)} style={{ padding: '8px 10px', cursor: 'pointer', borderBottom: '1px solid #f3f4f6', fontSize: 13 }}>
              <b>{c.name}</b>{c.vat ? <span style={{ color: '#9ca3af' }}> · VKN {c.vat}</span> : null}
            </div>
          ))}
          {!sonuc.length ? <div style={{ padding: '8px 10px', fontSize: 13, color: '#6b7280' }}>Bu isimde cari yok.</div> : null}
          <div onClick={() => { setYeni(true); setYeniForm({ name: q.trim().toLocaleUpperCase('tr-TR'), vkn: /^\d{10,11}$/.test(q.trim()) ? q.trim() : '', vergiDairesi: '', telefon: '', il: '' }) }}
            style={{ padding: '8px 10px', cursor: 'pointer', fontSize: 13, color: '#1f2a78', fontWeight: 700 }}>+ Yeni cari aç: {q.trim()}</div>
        </div>
      ) : null}
      {yeni ? (
        <div style={{ marginTop: 8, padding: 12, border: '1px solid #c7d2fe', borderRadius: 8, background: '#f8fafc' }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13 }}>Yeni cari (tedarikçi)</div>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr', gap: 8 }}>
            <input value={yeniForm.name} onChange={(e) => setYeniForm({ ...yeniForm, name: e.target.value })} placeholder="Firma adı *" style={girdi} />
            <input value={yeniForm.vkn} onChange={(e) => setYeniForm({ ...yeniForm, vkn: e.target.value })} placeholder="VKN (isteğe bağlı)" style={girdi} />
            <input value={yeniForm.vergiDairesi} onChange={(e) => setYeniForm({ ...yeniForm, vergiDairesi: e.target.value })} placeholder="Vergi dairesi" style={girdi} />
            <input value={yeniForm.telefon} onChange={(e) => setYeniForm({ ...yeniForm, telefon: e.target.value })} placeholder="Telefon" style={girdi} />
            <input value={yeniForm.il} onChange={(e) => setYeniForm({ ...yeniForm, il: e.target.value })} placeholder="İl" style={girdi} />
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
            <button type="button" style={btnAna} disabled={bekle} onClick={() => void kaydet()}>{bekle ? 'Açılıyor…' : 'Cariyi aç ve seç'}</button>
            <button type="button" style={btn} onClick={() => setYeni(false)}>← Geri</button>
            {hata ? <span style={{ color: '#b91c1c', fontSize: 13 }}>{hata}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function SiparisFormu({ form, setForm }: { form: Form; setForm: (f: Form | ((f: Form) => Form)) => void }) {
  const [markalar, setMarkalar] = useState<Marka[]>([])
  const [kategoriler, setKategoriler] = useState<Kategori[]>([])
  const [hata, setHata] = useState<string | null>(null)
  const [bilgi, setBilgi] = useState<string | null>(null)
  const [okut, setOkut] = useState('')
  const [girisAcik, setGirisAcik] = useState(false)
  const [girisBarkod, setGirisBarkod] = useState('')
  const [isleniyor, setIsleniyor] = useState(false)
  const kilitli = form.durum === 'TAMAMLANDI' || form.durum === 'IPTAL'

  useEffect(() => {
    adminApi.get('/admin/siparis-yonetimi/markalar')
      .then((r) => { setMarkalar(r.data?.data ?? []); setKategoriler(r.data?.kategoriler ?? []) })
      .catch((e) => setHata(extractApiErrorMessage(e, 'Markalar yüklenemedi')))
  }, [])

  const alan = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const kalemGuncelle = (key: string, d: Partial<Kalem>) =>
    setForm((f) => ({ ...f, kalemler: f.kalemler.map((x) => (x.key === key ? { ...x, ...d, kartDurum: x.varyantId ? x.kartDurum : undefined, kartMesaj: x.varyantId ? x.kartMesaj : undefined } : x)) }))

  function kalemEkle(k: Omit<Kalem, 'key'>): boolean {
    // 29.12.2026 — yeni ürün formda zaten varsa (henüz kartı açılmamış) yeni satır açmadan adedi artır
    const a = !k.varyantId && !k.uts ? urunAnahtar(k) : null
    const ayniIdx = a ? form.kalemler.findIndex((x) => !x.varyantId && !x.uts && urunAnahtar(x) === a) : -1
    if (ayniIdx >= 0) {
      const x = form.kalemler[ayniIdx]
      if (window.confirm(`Bu ürün formda zaten var (satır ${ayniIdx + 1}: ${x.model} ${x.renk} ${x.olcu}, adet ${x.adet}).\nAdedini ${k.adet} artırayım mı?\n\nİptal derseniz ayrı satır açılır (aynı barkodla).`)) {
        setForm((f) => ({ ...f, kalemler: f.kalemler.map((y) => (y.key === x.key ? { ...y, adet: y.adet + k.adet, barkod: y.barkod || k.barkod } : y)) }))
        return true
      }
      k = { ...k, barkod: x.barkod || k.barkod }
    }
    setForm((f) => {
      // UTS karekodlu her ürün ayrı satırda kalır (her birinin karekodu farklı)
      const i = k.varyantId && !k.uts ? f.kalemler.findIndex((x) => x.varyantId === k.varyantId && !x.uts) : -1
      if (i >= 0) return { ...f, kalemler: f.kalemler.map((x, j) => (j === i ? { ...x, adet: x.adet + k.adet } : x)) }
      return { ...f, kalemler: barkodEsitle([...f.kalemler, { ...k, key: yeniKey() }]) }
    })
    return false
  }

  async function okutEkle() {
    const { barkod: b, uts } = karekodAyir(okut)
    if (!b) return
    setHata(null)
    try {
      const r = await adminApi.get(`/admin/siparis-yonetimi/barkod?b=${encodeURIComponent(b)}`)
      const u: BarkodUrun | null = r.data?.urun ?? null
      if (u) {
        kalemEkle({
          varyantId: u.id, urunAdi: u.ad, adet: 1, marka: u.marka ?? undefined, kategori: u.kategori, sablonAdi: u.sablonAdi ?? undefined,
          model: u.model ?? undefined, renk: u.renk ?? undefined, olcu: u.olcu ?? undefined, barkod: u.barkod, uts,
          fiyat: u.fiyat || undefined, maliyet: u.maliyet || undefined, tip: 'MEVCUT', kartDurum: 'KART_VAR',
        })
        setBilgi(`Eklendi: ${u.ad}`)
      } else {
        setGirisBarkod(uts ?? b); setGirisAcik(true)
        setBilgi('Barkod sistemde yok — ürünü aşağıdan tanımlayın.')
      }
      setOkut('')
    } catch (e) { setHata(extractApiErrorMessage(e, 'Barkod sorgulanamadı')) }
  }

  async function otomatikBarkodVer(key: string) {
    const k = form.kalemler.find((x) => x.key === key)
    const a = k ? urunAnahtar(k) : null
    const ayni = a ? form.kalemler.find((x) => x.key !== key && !x.varyantId && x.barkod && urunAnahtar(x) === a) : undefined
    if (ayni?.barkod) { kalemGuncelle(key, { barkod: ayni.barkod }); setBilgi(`Aynı ürünün barkodu kullanıldı: ${ayni.barkod}`); return }
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/otomatik-barkod', { adet: 1 })
      const b = r.data?.barkodlar?.[0]
      if (b) kalemGuncelle(key, { barkod: b })
    } catch (e) { setHata(extractApiErrorMessage(e, 'Otomatik barkod alınamadı')) }
  }

  async function kaydet() {
    setHata(null); setBilgi(null)
    if (!form.kalemler.length) return setHata('Forma en az bir ürün ekleyin.')
    setIsleniyor(true)
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/formlar', {
        id: form.id, lokasyon: form.lokasyon, tedarikciId: form.tedarikciId, tedarikciAdi: form.tedarikciAdi.trim() || null,
        aciklama: form.aciklama, beklenenTarih: form.beklenenTarih || null,
        kalemler: barkodEsitle(form.kalemler).map((k) => ({ ...k, nitelik: nitelikYaz(k) })),
      })
      const sp: SiparisKayit = r.data?.data
      const kalemler = (sp.kalemler ?? []).map((k) => ({ ...k, key: k.key || yeniKey() }))
      setForm((f) => ({ ...f, id: sp.id, no: sp.no, durum: sp.durum, kalemler }))
      const acilan = kalemler.filter((k) => k.kartDurum === 'KART_ACILDI').length
      const eksik = kalemler.filter((k) => k.kartDurum === 'BILGI_EKSIK').length
      const hatali = kalemler.filter((k) => k.kartDurum === 'HATA').length
      setBilgi(`Sipariş formu #${sp.no} kaydedildi.${acilan ? ` ${acilan} yeni ürün kartı açıldı.` : ''}${eksik ? ` ${eksik} satırda bilgi eksik (kart açılmadı) — tamamlayıp tekrar kaydedin.` : ''} Stok girilmedi.`)
      if (hatali) setHata(`${hatali} satırın kartı açılamadı — satırdaki mesaja bakın.`)
    } catch (e) { setHata(extractApiErrorMessage(e, 'Form kaydedilemedi')) } finally { setIsleniyor(false) }
  }

  async function durumDegis(durum: string, soru: string) {
    if (!form.id || !window.confirm(soru)) return
    try {
      const r = await adminApi.post(`/admin/siparis-yonetimi/formlar/${form.id}/durum`, { durum })
      alan('durum', r.data?.data?.durum ?? durum)
      setBilgi(`#${form.no}: ${DURUM_AD[durum]}`)
    } catch (e) { setHata(extractApiErrorMessage(e, 'Durum değiştirilemedi')) }
  }

  function yeniForm() {
    if (form.kalemler.length && !form.id && !window.confirm('Kaydedilmemiş form silinsin mi?')) return
    setForm(BOS_FORM); setHata(null); setBilgi(null); setGirisAcik(false)
  }

  const toplamAdet = form.kalemler.reduce((a, s) => a + s.adet, 0)
  const td: CSSProperties = { padding: '6px 6px', verticalAlign: 'top' }
  const kucuk: CSSProperties = { ...girdi, padding: '4px 6px', fontSize: 13 }

  return (
    <>
      <div style={kart}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ fontWeight: 800 }}>
            {form.id ? <>Sipariş formu #{form.no} · <span style={{ color: '#1f2a78' }}>{DURUM_AD[form.durum ?? 'TASLAK']}</span></> : 'Yeni sipariş formu'}
          </div>
          <button type="button" style={btn} onClick={yeniForm}>+ Yeni form</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr 160px', gap: 12 }}>
          <label><div style={etiket}>Teslim yeri</div>
            <select value={form.lokasyon} disabled={kilitli} onChange={(e) => alan('lokasyon', e.target.value)} style={{ ...girdi, width: '100%' }}>
              {LOKASYONLAR.map((l) => <option key={l} value={l}>{l === 'ANADEPO' ? 'ANA DEPO' : l}</option>)}
            </select></label>
          <div><div style={etiket}>Firma (cari)</div>
            <CariSec id={form.tedarikciId} ad={form.tedarikciAdi} kilitli={kilitli}
              onSec={(c) => setForm((f) => ({ ...f, tedarikciId: c?.id ?? null, tedarikciAdi: c?.name ?? '' }))} /></div>
          <label><div style={etiket}>Beklenen tarih</div>
            <input type="date" value={form.beklenenTarih} disabled={kilitli} onChange={(e) => alan('beklenenTarih', e.target.value)} style={{ ...girdi, width: '100%' }} /></label>
        </div>
        <label style={{ display: 'block', marginTop: 10 }}><div style={etiket}>Not</div>
          <input value={form.aciklama} disabled={kilitli} onChange={(e) => alan('aciklama', e.target.value)} placeholder="İsteğe bağlı (örn. fuar siparişi, temsilci adı)" style={{ ...girdi, width: '100%' }} /></label>
        {!kilitli ? (
          <div style={{ display: 'flex', gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={okut} onChange={(e) => setOkut(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void okutEkle() }}
              placeholder="Barkod okutun — sistemde varsa direkt eklenir" style={{ ...girdi, flex: 1, minWidth: 260, fontSize: 16 }} />
            <button type="button" style={btn} onClick={() => void okutEkle()}>Ekle</button>
            <span style={{ color: '#9ca3af' }}>ya da</span>
            <button type="button" style={btnAna} onClick={() => { setGirisBarkod(''); setGirisAcik(true) }}>+ Ürün tanımla</button>
          </div>
        ) : <div style={{ marginTop: 10, fontSize: 13, color: '#6b7280' }}>Bu form {DURUM_AD[form.durum ?? '']} durumunda — değiştirilemez.</div>}
      </div>

      {girisAcik && !kilitli ? (
        <UrunGiris markalar={markalar} kategoriler={kategoriler} baslangicBarkod={girisBarkod} formKalemler={form.kalemler}
          onEkle={(k) => { const birlesti = kalemEkle(k); setGirisAcik(false); setGirisBarkod(''); setBilgi(`${birlesti ? 'Adet artırıldı' : 'Forma eklendi'}: ${k.marka ?? ''} ${nitelikYaz(k as Kalem)}`) }}
          onKapat={() => setGirisAcik(false)} />
      ) : null}

      {hata ? <div style={{ ...kart, background: '#fef2f2', borderColor: '#fecaca', color: '#b91c1c', padding: '10px 14px', whiteSpace: 'pre-line' }}>{hata}</div> : null}
      {bilgi ? <div style={{ ...kart, background: '#f0fdf4', borderColor: '#bbf7d0', color: '#166534', padding: '10px 14px' }}>{bilgi}</div> : null}

      <div style={kart}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ fontWeight: 800 }}>Sipariş edilen ürünler · {form.kalemler.length} satır · {toplamAdet} adet</div>
          {!kilitli ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" style={btnAna} disabled={!form.kalemler.length || isleniyor} onClick={() => void kaydet()}>{isleniyor ? 'Kaydediliyor…' : form.id ? 'Değişiklikleri kaydet' : 'Formu kaydet'}</button>
              {form.id && form.durum === 'TASLAK' ? <button type="button" style={btn} onClick={() => void durumDegis('VERILDI', `#${form.no} firmaya iletildi olarak işaretlensin mi?`)}>Firmaya iletildi</button> : null}
              {form.id ? <button type="button" style={{ ...btn, color: '#dc2626' }} onClick={() => void durumDegis('IPTAL', `#${form.no} iptal edilsin mi?`)}>İptal et</button> : null}
            </div>
          ) : null}
        </div>
        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 8 }}>
          Kaydedince: bilgisi tam yeni ürünlerin kartı hemen açılır. Eksik olanlar "bilgi eksik" kalır; satırda tamamlayıp tekrar kaydedin. Stok girilmez — fiyatlar isteğe bağlı.
        </div>
        {!form.kalemler.length ? <div style={{ color: '#6b7280', fontSize: 14, padding: '10px 0' }}>Henüz ürün yok. Barkod okutun ya da "+ Ürün tanımla".</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead><tr style={{ background: '#f3f4f6', textAlign: 'left' }}>
                {['#', 'Ürün', 'Model', 'Renk', 'Ölçü', 'Barkod', 'Adet', 'Satış', 'Maliyet', 'Kart', ''].map((h) => <th key={h} style={{ padding: '7px 6px' }}>{h}</th>)}
              </tr></thead>
              <tbody>{form.kalemler.map((k, i) => {
                const duzenlenir = !kilitli && !k.varyantId
                const tam = kartTam(k)
                // 29.12.2026 — aynı ürünün önceki satırı (UTS karekodlu satırlar bilerek ayrı tutulur)
                const a = !k.varyantId ? urunAnahtar(k) : null
                const oncekiIdx = a ? form.kalemler.findIndex((x, j) => j < i && !x.varyantId && urunAnahtar(x) === a) : -1
                const onceki = oncekiIdx >= 0 ? form.kalemler[oncekiIdx] : null
                const mukerrer = onceki && !(k.uts && onceki.uts)
                const barkodFarkli = onceki && onceki.barkod && k.barkod && onceki.barkod !== k.barkod
                return (
                  <tr key={k.key} style={{ borderBottom: '1px solid #f3f4f6', background: k.kartDurum === 'HATA' || barkodFarkli ? '#fef2f2' : mukerrer ? '#fef9c3' : !tam ? '#fffbeb' : undefined }}>
                    <td style={{ ...td, color: '#9ca3af' }}>{i + 1}</td>
                    <td style={td}>{k.marka || k.sablonAdi || k.urunAdi}{mukerrer ? <div style={{ fontSize: 11, fontWeight: 700, color: '#9a3412' }}>⚠ satır {oncekiIdx + 1} ile aynı ürün</div> : null}{barkodFarkli ? <div style={{ fontSize: 11, fontWeight: 700, color: '#b91c1c' }}>barkod farklı — kayıtta {onceki!.barkod} yapılır</div> : null}<div style={{ fontSize: 11, color: '#9ca3af' }}>{(k.kategori ?? '').replace('All / ', '')}</div></td>
                    <td style={{ ...td, fontWeight: 700 }}>{duzenlenir ? <input value={k.model ?? ''} onChange={(e) => kalemGuncelle(k.key, { model: buyuk(e.target.value).replace(/\s+/g, '') })} style={{ ...kucuk, width: 100 }} /> : k.model}</td>
                    <td style={td}>{duzenlenir ? <input value={k.renk ?? ''} placeholder="renk" onChange={(e) => kalemGuncelle(k.key, { renk: e.target.value })} onBlur={(e) => kalemGuncelle(k.key, { renk: renkYaz(e.target.value, k.kategori ?? '') || undefined })} style={{ ...kucuk, width: 80 }} /> : k.renk}</td>
                    <td style={td}>{duzenlenir ? <input value={k.olcu ?? ''} placeholder="ölçü" onChange={(e) => kalemGuncelle(k.key, { olcu: e.target.value.match(/\d+/)?.[0] ?? '' })} style={{ ...kucuk, width: 56 }} /> : k.olcu}</td>
                    <td style={{ ...td, fontFamily: 'monospace' }}>
                      {duzenlenir ? (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <input value={k.barkod ?? ''} placeholder="barkod" onChange={(e) => { const a = karekodAyir(e.target.value); kalemGuncelle(k.key, a.uts ? { barkod: a.barkod, uts: a.uts } : { barkod: a.barkod }) }} style={{ ...kucuk, width: 130, fontFamily: 'monospace' }} />
                          {!k.barkod ? <button type="button" title="Otomatik barkod" style={{ ...btn, padding: '2px 6px', fontSize: 11 }} onClick={() => void otomatikBarkodVer(k.key)}>Oto</button> : null}
                        </div>
                      ) : k.barkod}
                      {k.uts ? <div title={k.uts} style={{ fontSize: 10, color: '#6b7280', maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>UTS: {k.uts}</div> : null}
                    </td>
                    <td style={td}><input type="number" min={1} value={k.adet} disabled={kilitli} style={{ ...kucuk, width: 56 }}
                      onChange={(e) => kalemGuncelle(k.key, { adet: Math.max(1, Number(e.target.value) || 1) })} />
                      {k.gelen ? <div style={{ fontSize: 11, color: '#166534' }}>gelen {k.gelen}</div> : null}</td>
                    <td style={td}>{!kilitli ? <input value={k.fiyat ?? ''} placeholder="—" onChange={(e) => kalemGuncelle(k.key, { fiyat: Number(e.target.value.replace(',', '.')) || undefined })} style={{ ...kucuk, width: 70 }} /> : (k.fiyat ? tl(k.fiyat) : '—')}</td>
                    <td style={td}>{!kilitli ? <input value={k.maliyet ?? ''} placeholder="—" onChange={(e) => kalemGuncelle(k.key, { maliyet: Number(e.target.value.replace(',', '.')) || undefined })} style={{ ...kucuk, width: 70 }} /> : (k.maliyet ? tl(k.maliyet) : '—')}</td>
                    <td style={{ ...td, fontSize: 12, minWidth: 130 }}>
                      {k.varyantId
                        ? <span style={{ fontWeight: 700, color: '#166534' }}>{k.kartDurum === 'KART_ACILDI' ? '✓ Kart açıldı' : '✓ Kart var'}</span>
                        : k.kartDurum === 'HATA'
                          ? <span style={{ fontWeight: 700, color: '#b91c1c' }}>Açılamadı</span>
                          : tam ? <span style={{ fontWeight: 700, color: '#1d4ed8' }}>Kaydedince açılacak</span>
                            : <span style={{ fontWeight: 700, color: '#9a3412' }}>Bilgi eksik</span>}
                      {k.kartMesaj && k.kartDurum !== 'KART_VAR' && k.kartDurum !== 'KART_ACILDI' ? <div style={{ color: '#6b7280' }}>{k.kartMesaj}</div> : null}
                    </td>
                    <td style={td}>{!kilitli ? <button type="button" title="Satırı sil" style={{ ...btn, padding: '3px 8px' }} onClick={() => { if (!k.varyantId || window.confirm('Satır formdan çıkarılsın mı? (Açılan kart silinmez)')) setForm((f) => ({ ...f, kalemler: f.kalemler.filter((x) => x.key !== k.key) })) }}>✕</button> : null}</td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}

function Siparisler({ onAc }: { onAc: (sp: SiparisKayit) => void }) {
  const [list, setList] = useState<SiparisKayit[]>([])
  const [durum, setDurum] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [yukleniyor, setYukleniyor] = useState(true)
  useEffect(() => {
    setYukleniyor(true)
    adminApi.get(`/admin/siparis-yonetimi/formlar${durum ? `?durum=${durum}` : ''}`)
      .then((r) => { setList(r.data?.data ?? []); setHata(null) })
      .catch((e) => setHata(extractApiErrorMessage(e, 'Siparişler yüklenemedi')))
      .finally(() => setYukleniyor(false))
  }, [durum])
  return (
    <div style={kart}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
        {[['', 'Hepsi'], ['TASLAK', 'Taslak'], ['VERILDI', 'Firmaya iletildi'], ['TAMAMLANDI', 'Geldi'], ['IPTAL', 'İptal']].map(([k, ad]) => (
          <span key={k} style={cip(durum === k)} onClick={() => setDurum(k)}>{ad}</span>
        ))}
      </div>
      {hata ? <div style={{ color: '#b91c1c', marginBottom: 8 }}>{hata}</div> : null}
      {yukleniyor ? <div style={{ color: '#6b7280' }}>Yükleniyor…</div> : !list.length ? <div style={{ color: '#6b7280' }}>Kayıt yok.</div> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr style={{ background: '#f3f4f6', textAlign: 'left' }}>
            {['No', 'Tarih', 'Firma', 'Teslim', 'Ürün', 'Bilgi eksik', 'Durum', 'Kaynak', 'Oluşturan', ''].map((h) => <th key={h} style={{ padding: '7px 8px' }}>{h}</th>)}
          </tr></thead>
          <tbody>{list.map((sp) => {
            const ks = Array.isArray(sp.kalemler) ? sp.kalemler : []
            const eksik = ks.filter((k) => !k.varyantId).length
            return (
              <tr key={sp.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                <td style={{ padding: '6px 8px', fontWeight: 700 }}>#{sp.no}</td>
                <td style={{ padding: '6px 8px' }}>{new Date(sp.createdAt).toLocaleDateString('tr-TR')}</td>
                <td style={{ padding: '6px 8px' }}>{sp.tedarikciAdi || '—'}</td>
                <td style={{ padding: '6px 8px' }}>{sp.lokasyon === 'ANADEPO' ? 'ANA DEPO' : sp.lokasyon}</td>
                <td style={{ padding: '6px 8px' }}>{ks.length} satır · {ks.reduce((a, k) => a + (Number(k.adet) || 0), 0)} adet
                  {ks.some((k) => Number(k.gelen) > 0) ? <span style={{ color: '#166534' }}> · gelen {ks.reduce((a, k) => a + (Number(k.gelen) || 0), 0)}</span> : null}</td>
                <td style={{ padding: '6px 8px', color: eksik ? '#9a3412' : '#9ca3af' }}>{eksik || '—'}</td>
                <td style={{ padding: '6px 8px' }}>{DURUM_AD[sp.durum] ?? sp.durum}</td>
                <td style={{ padding: '6px 8px', color: '#6b7280' }}>{sp.kaynak === 'FORM' ? 'Sipariş formu' : sp.kaynak === 'ZIYARET' ? 'Firma ziyareti' : sp.kaynak}</td>
                <td style={{ padding: '6px 8px', color: '#6b7280' }}>{sp.olusturanAdi || ''}</td>
                <td style={{ padding: '6px 8px' }}><button type="button" style={{ ...btn, padding: '3px 10px' }} onClick={() => onAc(sp)}>{sp.durum === 'TAMAMLANDI' || sp.durum === 'IPTAL' ? 'Gör' : 'Aç / düzenle'}</button></td>
              </tr>
            )
          })}</tbody>
        </table>
      )}
    </div>
  )
}

/** Akıllı ürün girişi: Marka → Model → Renk → Ölçü → Barkod (fiyat isteğe bağlı). Her adımda ← Geri. */
function UrunGiris({ markalar, kategoriler, baslangicBarkod, formKalemler, onEkle, onKapat }: {
  markalar: Marka[]
  kategoriler: Kategori[]
  baslangicBarkod: string
  formKalemler: Kalem[]
  onEkle: (k: Omit<Kalem, 'key'>) => void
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
  const [barkod, setBarkod] = useState(() => karekodAyir(baslangicBarkod).barkod)
  const [uts, setUts] = useState<string | undefined>(() => karekodAyir(baslangicBarkod).uts)
  const [barkodDurum, setBarkodDurum] = useState<{ tip: 'ok' | 'hata' | 'bilgi'; mesaj: string } | null>(null)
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
  // 29.12.2026 — aynı ürün bu formda (kartı henüz açılmamış) zaten var mı
  const formAnahtar = !mevcut ? urunAnahtar({ sablonAdi: urunAdi, marka: markaYazi, model: modelAdi, renk: renkAdi, olcu: olcuAdi }) : null
  const formdaAyniIdx = formAnahtar ? formKalemler.findIndex((x) => !x.varyantId && urunAnahtar(x) === formAnahtar) : -1
  const formdaAyni = formdaAyniIdx >= 0 ? formKalemler[formdaAyniIdx] : null
  useEffect(() => {
    if (formdaAyni?.barkod) { setBarkod(formdaAyni.barkod); setBarkodDurum({ tip: 'ok', mesaj: 'Formdaki aynı ürünün barkodu kullanılıyor' }) }
  }, [formdaAyni?.key])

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
    if (formdaAyni?.barkod) { setBarkod(formdaAyni.barkod); setBarkodDurum({ tip: 'ok', mesaj: 'Formdaki aynı ürünün barkodu kullanıldı — yeni barkod üretilmedi' }); return }
    try {
      const r = await adminApi.post('/admin/siparis-yonetimi/otomatik-barkod', { adet: 1 })
      const b = r.data?.barkodlar?.[0]
      if (b) { setBarkod(b); setBarkodDurum({ tip: 'ok', mesaj: 'Otomatik barkod verildi — etiket basılmalı' }) }
    } catch (e) { setBarkodDurum({ tip: 'hata', mesaj: extractApiErrorMessage(e, 'Otomatik barkod alınamadı') }) }
  }

  // Bir önceki adıma dön (seçimi geri al)
  function geri() {
    setHata(null)
    if (secOlcu || yeniOlcu) { setSecOlcu(null); setYeniOlcu(''); return }
    if (secRenk || yeniRenk) { setSecRenk(null); setYeniRenk(''); return }
    if (secModel || yeniModelOnay || modelYazi) { sifirla('model'); return }
    if (agac || yeniMarka || markaYazi) { setAgac(null); setYeniMarka(false); setYeniKategori(''); setMarkaYazi(''); return }
    onKapat()
  }
  const adim = olcuAdi ? 5 : renkAdi ? 4 : modelAdi ? 3 : (agac || yeniMarka) ? 2 : 1

  function ekle() {
    setHata(null)
    if (!kategori || !urunAdi) return setHata('Marka / ürün türü seçin.')
    if (!modelAdi) return setHata('Model seçin ya da yeni model girin.')
    const b = barkod.trim()
    if (b && barkodDurum?.tip === 'hata') return setHata(barkodDurum.mesaj)
    if (mevcut?.barkod && b && mevcut.barkod !== b) return setHata(`Bu kartın barkodu ${mevcut.barkod}; farklı barkod yazılamaz.`)
    const f = Number(String(fiyat).replace(',', '.')), m = Number(String(maliyet).replace(',', '.'))
    const marka = agac?.marka ?? buyuk(markaYazi)
    const renk = mevcut?.renk ?? renkAdi
    const olcu = mevcut?.olcu ?? olcuAdi
    onEkle({
      varyantId: mevcut?.id ?? 0,
      urunAdi: `${marka} ${[modelAdi, renk, olcu].filter(Boolean).join(' ')}`.trim(),
      adet: Math.max(1, adet),
      marka, kategori: mevcut?.kategori ?? kategori, sablonAdi: mevcut?.sablonAdi ?? urunAdi,
      model: modelAdi, renk: renk || undefined, olcu: olcu || undefined, barkod: (mevcut?.barkod ?? b) || undefined, uts,
      fiyat: f > 0 ? f : undefined, maliyet: m > 0 ? m : undefined, tur,
      tip: mevcut ? 'MEVCUT' : secModel ? 'YENI_VARYANT' : 'YENI_MODEL',
      kartDurum: mevcut ? 'KART_VAR' : undefined,
    })
  }

  const turler = agac ? [...new Set(agac.sablonlar.map((s) => s.tur))] : []

  return (
    <div style={{ ...kart, borderColor: '#c7d2fe' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ fontWeight: 800 }}>Ürün tanımla · <span style={{ color: '#1f2a78' }}>adım {adim}/5</span> {baslangicBarkod ? <span style={{ fontWeight: 400, color: '#6b7280' }}>· okutulan barkod: {baslangicBarkod}</span> : null}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" style={{ ...btn, padding: '3px 10px' }} onClick={geri}>← Geri</button>
          <button type="button" style={{ ...btn, padding: '3px 10px' }} onClick={onKapat}>Kapat</button>
        </div>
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
            {formdaAyni ? <div style={{ color: '#9a3412', marginTop: 4, fontWeight: 700 }}>⚠ Bu ürün formda zaten var: satır {formdaAyniIdx + 1} (adet {formdaAyni.adet}{formdaAyni.barkod ? `, barkod ${formdaAyni.barkod}` : ''}). "Forma ekle" deyince adedini artırmayı soracak.</div> : null}
            {baskaYazimda ? <div style={{ color: '#9a3412', marginTop: 4 }}>⚠ Aynı renk ve ölçü "{baskaYazimda.model}" yazımında zaten var (barkod {baskaYazimda.barkod ?? '—'}). Aynı ürünse 2. adımda o yazımı seçin.</div> : null}
          </div>
          <div style={{ ...etiket, marginTop: 14 }}>5 · Barkod · adet · fiyat (fiyat isteğe bağlı)</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={barkod} disabled={Boolean(mevcut?.barkod)} onChange={(e) => { const a = karekodAyir(e.target.value); setBarkod(a.barkod); if (a.uts) setUts(a.uts); setBarkodDurum(null) }}
              onBlur={(e) => void barkodKontrol(e.target.value)} placeholder="Barkod (yoksa boş bırakın)" style={{ ...girdi, width: 200, fontFamily: 'monospace' }} />
            {!mevcut?.barkod ? <button type="button" style={btn} onClick={() => void otomatikBarkod()}>Otomatik barkod</button> : null}
            <label style={{ fontSize: 12, color: '#6b7280' }}>Adet <input type="number" min={1} value={adet} onChange={(e) => setAdet(Number(e.target.value) || 1)} style={{ ...girdi, width: 64, padding: '6px 8px' }} /></label>
            <label style={{ fontSize: 12, color: '#6b7280' }}>Satış <input value={fiyat} onChange={(e) => setFiyat(e.target.value)} placeholder="—" style={{ ...girdi, width: 90, padding: '6px 8px' }} /></label>
            <label style={{ fontSize: 12, color: '#6b7280' }}>Maliyet <input value={maliyet} onChange={(e) => setMaliyet(e.target.value)} placeholder="—" style={{ ...girdi, width: 90, padding: '6px 8px' }} /></label>
          </div>
          {uts ? <div style={{ fontSize: 12, marginTop: 6, color: '#1d4ed8' }}>UTS karekodu ayrıldı (karta yazılmaz, girişte kullanılır): <span style={{ fontFamily: 'monospace' }}>{uts}</span> <button type="button" style={{ ...btn, padding: '1px 6px', fontSize: 11 }} onClick={() => setUts(undefined)}>✕</button></div> : null}
          {barkodDurum ? <div style={{ fontSize: 12, marginTop: 6, color: barkodDurum.tip === 'hata' ? '#b91c1c' : barkodDurum.tip === 'ok' ? '#166534' : '#6b7280' }}>{barkodDurum.mesaj}</div> : null}
          {!mevcut && !barkod.trim() ? <div style={{ fontSize: 12, color: '#9a3412', marginTop: 4 }}>Barkod yoksa satır "bilgi eksik" kalır; kart, barkod girilince (ya da "Otomatik barkod" ile) açılır.</div> : null}
          {mevcut && ((Number(fiyat) > 0 && Number(fiyat) !== mevcut.fiyat) || (Number(maliyet) > 0 && Number(maliyet) !== mevcut.maliyet)) ? (
            <div style={{ fontSize: 12, color: '#9a3412', marginTop: 4 }}>Not: mevcut kartın fiyatı bu ekrandan değişmez (şu an {tl(mevcut.fiyat)} / {tl(mevcut.maliyet)}); fiyat faturalı girişte güncellenir.</div>
          ) : null}
          <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
            <button type="button" style={btn} onClick={geri}>← Geri</button>
            <button type="button" style={btnAna} onClick={ekle}>Forma ekle</button>
            {hata ? <span style={{ color: '#b91c1c', fontSize: 13 }}>{hata}</span> : null}
          </div>
        </>
      ) : null}
      {/* Renk/ölçü belli değilse: eksik bilgiyle ekle (sonra satırda tamamlanır) */}
      {modelAdi && !olcuAdi ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 14, alignItems: 'center', flexWrap: 'wrap', borderTop: '1px dashed #e5e7eb', paddingTop: 10 }}>
          <button type="button" style={btn} onClick={geri}>← Geri</button>
          <label style={{ fontSize: 12, color: '#6b7280' }}>Adet <input type="number" min={1} value={adet} onChange={(e) => setAdet(Number(e.target.value) || 1)} style={{ ...girdi, width: 64, padding: '6px 8px' }} /></label>
          <button type="button" style={btn} onClick={ekle}>Eksik bilgiyle forma ekle</button>
          <span style={{ fontSize: 12, color: '#6b7280' }}>Renk/ölçü sonra listede tamamlanır; tamamlanınca kart açılır.</span>
        </div>
      ) : null}
      {hata && !olcuAdi ? <div style={{ color: '#b91c1c', fontSize: 13, marginTop: 8 }}>{hata}</div> : null}
    </div>
  )
}
