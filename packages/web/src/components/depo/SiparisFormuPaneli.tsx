import { useMemo, useState } from 'react'

/**
 * 07.12.2026 — Ürün Girişi: bu firmadan beklenen sipariş formları (Sipariş Yönetimi'nden).
 * Fatura satırı form kalemine bağlanınca: kalemin ürün kartı satıra eşleşir (kart varsa),
 * giriş tamamlanınca gelen adet forma işlenir; hepsi gelince form "Geldi" olur.
 * Öneri otomatik uygulanmaz — "Faturayla eşleştir" ya da "Satıra bağla" ile uygulanır.
 */

export type FormKalemAday = {
  key: string
  varyantId: number
  tmplId: number | null
  odooAd: string | null
  urunAdi: string
  nitelik: string
  barkod: string | null
  adet: number
  gelen: number
  kalan: number
}
export type FormAday = {
  id: string
  no: number
  lokasyon: string
  tedarikciId: number | null
  tedarikciAdi: string | null
  durum: string
  kaynak: string
  createdAt: string
  kalemler: FormKalemAday[]
}
export type FormBag = {
  formId: string; formNo: number; kalemKey: string; urunAdi: string; formdanEslesti: boolean
  /** 30.12.2026 — toplu fatura satırı forma dağıtıldı (eşleştirme hafızasına yazılmaz) */
  dagitim?: boolean
}
export type DagitimSecim = { k: FormKalemAday; adet: number }

const fold = (s: string) =>
  (s ?? '').toLocaleUpperCase('tr-TR').replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C')

const btn: React.CSSProperties = { padding: '4px 9px', borderRadius: 6, border: '1px solid #93c5fd', backgroundColor: 'white', color: '#1d4ed8', fontSize: 11, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }

export function formFirmaUyar(f: FormAday, firmaIdleri: (number | null)[], firmaIpucu: string): boolean {
  if (f.tedarikciId && firmaIdleri.some((x) => x && Number(x) === Number(f.tedarikciId))) return true
  const kelimeler = fold(firmaIpucu).split(/\s+/).filter((w) => w.length >= 3)
  return !!f.tedarikciAdi && kelimeler.some((w) => fold(f.tedarikciAdi ?? '').includes(w))
}

export default function SiparisFormuPaneli({
  formlar,
  yukleniyor,
  hata,
  kullanilan,
  satirNo,
  firmaIdleri,
  firmaIpucu,
  aktifSatirAdi,
  aktifSatirAdet,
  onSatiraBagla,
  onFormuEslestir,
  onDagit,
  onYenile,
}: {
  formlar: FormAday[]
  yukleniyor: boolean
  hata: string | null
  /** bu faturada form kalemine bağlanan adet ("formId|kalemKey" → adet) */
  kullanilan: Map<string, number>
  /** "formId|kalemKey" → bağlı fatura satır numaraları */
  satirNo: Map<string, number[]>
  firmaIdleri: (number | null)[]
  firmaIpucu: string
  aktifSatirAdi: string | null
  /** seçili fatura satırının adedi (dağıtım sayacı için) */
  aktifSatirAdet: number | null
  onSatiraBagla: (f: FormAday, k: FormKalemAday) => void
  onFormuEslestir: (f: FormAday) => void
  /** 30.12.2026 — seçili toplu satırı formun birden çok (farklı) kalemine böl */
  onDagit: (f: FormAday, secim: DagitimSecim[]) => void
  onYenile: () => void
}) {
  const [acik, setAcik] = useState(true)
  const [digerleri, setDigerleri] = useState(false)
  const [acikForm, setAcikForm] = useState<Set<string>>(new Set())
  // 30.12.2026 — dağıtım modu: hangi form, kalem → adet, arama filtresi
  const [dagitForm, setDagitForm] = useState<string | null>(null)
  const [dagitAdet, setDagitAdet] = useState<Record<string, number>>({})
  const [dagitAra, setDagitAra] = useState('')
  const dagitimKapat = () => { setDagitForm(null); setDagitAdet({}); setDagitAra('') }

  const { firmaninki, diger } = useMemo(() => {
    const a: FormAday[] = [], b: FormAday[] = []
    for (const f of formlar) {
      if (!f.kalemler.some((k) => k.kalan > 0)) continue
      ;(formFirmaUyar(f, firmaIdleri, firmaIpucu) ? a : b).push(f)
    }
    return { firmaninki: a, diger: b }
  }, [formlar, firmaIdleri, firmaIpucu])

  const kart = (f: FormAday, firma: boolean) => {
    const kalanToplam = f.kalemler.reduce((a, k) => a + k.kalan, 0)
    const bagliToplam = f.kalemler.reduce((a, k) => a + (kullanilan.get(`${f.id}|${k.key}`) ?? 0), 0)
    const ac = acikForm.has(f.id) || (firma && firmaninki.length <= 2)
    return (
      <div key={f.id} style={{ backgroundColor: 'white', borderRadius: 8, border: '1px solid #dbeafe', marginBottom: 8 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 10px', cursor: 'pointer' }}
          onClick={() => setAcikForm((s) => { const n = new Set(s); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n })}>
          <span style={{ fontSize: 12 }}>{ac ? '▾' : '▸'}</span>
          <div style={{ flex: 1, fontSize: 12 }}>
            <b>Form #{f.no}</b> · {f.tedarikciAdi || 'firma yok'} · {new Date(f.createdAt).toLocaleDateString('tr-TR')} · teslim {f.lokasyon === 'ANADEPO' ? 'ANA DEPO' : f.lokasyon}
            {firma ? <span style={{ marginLeft: 6, fontSize: 10, color: '#059669', fontWeight: 800 }}>bu firmanın siparişi</span> : null}
            <div style={{ fontSize: 11, color: '#6b7280' }}>
              {f.kalemler.length} kalem · beklenen <b>{kalanToplam}</b> adet{bagliToplam ? <> · bu faturada bağlanan <b style={{ color: '#1d4ed8' }}>{bagliToplam}</b></> : null}
              {f.durum === 'VERILDI' ? ' · firmaya iletildi' : ' · taslak'}
            </div>
          </div>
          {aktifSatirAdi ? (
            <button type="button" style={{ ...btn, borderColor: '#f59e0b', color: '#92400e' }}
              onClick={(e) => { e.stopPropagation(); setDagitForm(f.id); setDagitAdet({}); setDagitAra('') }}
              title="Seçili toplu satırı (ör. tek kalemde 94 adet) bu formun farklı kalemlerine böl">📦 Bu satırı dağıt</button>
          ) : null}
          <button type="button" style={btn} onClick={(e) => { e.stopPropagation(); onFormuEslestir(f) }}
            title="Faturadaki satırları bu formun kalemleriyle ürün/barkod üzerinden eşleştir">Faturayla eşleştir</button>
        </div>
        {dagitForm === f.id && aktifSatirAdi ? dagitimKutusu(f) : ac ? (
          <div style={{ borderTop: '1px solid #eff6ff' }}>
            {f.kalemler.map((k) => {
              const id = `${f.id}|${k.key}`
              const kul = kullanilan.get(id) ?? 0
              const kalan = k.kalan - kul
              const satirlar = satirNo.get(id) ?? []
              return (
                <div key={k.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '6px 10px 6px 28px', borderBottom: '1px solid #f3f4f6', opacity: k.kalan > 0 ? 1 : 0.5 }}>
                  <div style={{ flex: 1, minWidth: 0, fontSize: 11 }}>
                    <div style={{ color: '#111827' }}>{k.odooAd ?? k.urunAdi}</div>
                    <div style={{ color: '#6b7280' }}>
                      {k.barkod ? <>barkod {k.barkod}</> : 'barkod yok'}
                      {!k.varyantId ? <span style={{ marginLeft: 6, color: '#b45309' }}>(kartı açılmamış — ürünü elle seçin)</span> : null}
                      {satirlar.length ? <span style={{ marginLeft: 6, color: '#1d4ed8', fontWeight: 700 }}>✓ faturada satır {satirlar.join(', ')}</span> : null}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', fontSize: 11, whiteSpace: 'nowrap' }}>
                    <div>kalan <b>{Math.max(0, kalan)}</b>/{k.adet}{k.gelen ? <span style={{ color: '#6b7280' }}> (önce gelen {k.gelen})</span> : null}</div>
                    <button type="button" style={{ ...btn, marginTop: 3, opacity: aktifSatirAdi && kalan > 0 ? 1 : 0.4 }} disabled={!aktifSatirAdi || kalan <= 0} onClick={() => onSatiraBagla(f, k)}>
                      Satıra bağla
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    )
  }

  function dagitimKutusu(f: FormAday) {
    const bosu = (k: FormKalemAday) => Math.max(0, k.kalan - (kullanilan.get(`${f.id}|${k.key}`) ?? 0))
    const ara = fold(dagitAra.trim())
    const liste = f.kalemler.filter((k) => bosu(k) > 0 && (!ara || fold(`${k.odooAd ?? k.urunAdi} ${k.nitelik} ${k.barkod ?? ''}`).includes(ara)))
    const secilen = f.kalemler.reduce((t, k) => t + (dagitAdet[k.key] ?? 0), 0)
    const hedef = aktifSatirAdet ?? 0
    const fark = hedef - secilen
    const kartsiz = f.kalemler.filter((k) => (dagitAdet[k.key] ?? 0) > 0 && !k.varyantId).length
    const hepsiniSec = () => setDagitAdet((d) => { const n = { ...d }; for (const k of liste) n[k.key] = bosu(k); return n })
    const temizle = () => setDagitAdet((d) => { const n = { ...d }; for (const k of liste) delete n[k.key]; return n })
    return (
      <div style={{ borderTop: '1px solid #fde68a', backgroundColor: '#fffbeb', padding: '8px 10px' }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: '#92400e', marginBottom: 6 }}>
          📦 Dağıt: <span style={{ color: '#1a1a2e' }}>{aktifSatirAdi}</span> · {hedef} adet → Form #{f.no} kalemleri
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
          <input value={dagitAra} onChange={(e) => setDagitAra(e.target.value)} placeholder="Süz: marka / model (ör. DE VALENTINI)"
            style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 12, minWidth: 240 }} />
          <button type="button" style={btn} onClick={hepsiniSec}>Görünenlerin hepsini seç ({liste.length})</button>
          <button type="button" style={btn} onClick={temizle}>Görünenleri bırak</button>
        </div>
        <div style={{ maxHeight: 260, overflowY: 'auto', backgroundColor: 'white', border: '1px solid #fde68a', borderRadius: 6 }}>
          {liste.map((k) => {
            const a = dagitAdet[k.key] ?? 0
            const b = bosu(k)
            return (
              <label key={k.key} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderBottom: '1px solid #f3f4f6', fontSize: 11 }}>
                <input type="checkbox" checked={a > 0} onChange={(e) => setDagitAdet((d) => ({ ...d, [k.key]: e.target.checked ? b : 0 }))} />
                <span style={{ flex: 1 }}>{k.odooAd ?? k.urunAdi}{k.barkod ? <span style={{ color: '#6b7280' }}> · {k.barkod}</span> : null}
                  {!k.varyantId ? <span style={{ color: '#b45309' }}> (kartı açılmamış)</span> : null}</span>
                <input type="number" min={0} max={b} value={a} onChange={(e) => setDagitAdet((d) => ({ ...d, [k.key]: Math.max(0, Math.min(b, Number(e.target.value) || 0)) }))}
                  style={{ width: 52, padding: '2px 4px', fontSize: 11 }} />
                <span style={{ color: '#6b7280', width: 54 }}>/ {b} kalan</span>
              </label>
            )
          })}
          {!liste.length ? <div style={{ fontSize: 11, color: '#6b7280', padding: 8 }}>Kalan kalemi olan ürün yok.</div> : null}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, fontWeight: 800, color: fark === 0 ? '#166534' : fark > 0 ? '#92400e' : '#b91c1c' }}>
            Seçilen {secilen} / satır {hedef}{fark === 0 ? ' ✓' : fark > 0 ? ` — ${fark} adet dağıtılmadan ayrı satırda kalır` : ` — ${-fark} adet FAZLA, azaltın`}
          </span>
          {kartsiz ? <span style={{ fontSize: 11, color: '#b45309' }}>{kartsiz} kalemin kartı açılmamış — o satırlarda ürünü elle seçeceksiniz</span> : null}
          <button type="button" style={{ ...btn, marginLeft: 'auto' }} onClick={dagitimKapat}>Vazgeç</button>
          <button type="button" disabled={!secilen || fark < 0}
            style={{ ...btn, backgroundColor: !secilen || fark < 0 ? '#e5e7eb' : '#1d4ed8', color: !secilen || fark < 0 ? '#6b7280' : 'white', borderColor: '#1d4ed8' }}
            onClick={() => { onDagit(f, f.kalemler.filter((k) => (dagitAdet[k.key] ?? 0) > 0).map((k) => ({ k, adet: dagitAdet[k.key] }))); dagitimKapat() }}>
            Dağıt ({secilen} adet)
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ border: '2px solid #93c5fd', borderRadius: 12, backgroundColor: '#eff6ff', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', cursor: 'pointer' }} onClick={() => setAcik((x) => !x)}>
        <b style={{ fontSize: 13, color: '#1e40af' }}>📦 Bu firmadan beklenen sipariş formları ({firmaninki.length})</b>
        <span style={{ fontSize: 11, color: '#6b7280' }}>
          {aktifSatirAdi ? <>Seçili satır: <b style={{ color: '#1a1a2e' }}>{aktifSatirAdi}</b> — aşağıdan form kalemini seçin</> : '"Faturayla eşleştir" ya da satırda "📦 Form?" deyip kalemi seçin. Gelen adet forma işlenir.'}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 12 }}>{acik ? '▾' : '▸'}</span>
      </div>
      {acik ? (
        <div style={{ padding: '0 14px 12px' }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center' }}>
            {yukleniyor ? <span style={{ fontSize: 12, color: '#6b7280' }}>Formlar okunuyor…</span> : null}
            {hata ? <span style={{ fontSize: 12, color: '#991b1b' }}>{hata}</span> : null}
            <button type="button" style={{ ...btn, marginLeft: 'auto' }} onClick={onYenile}>↻</button>
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {firmaninki.map((f) => kart(f, true))}
            {!firmaninki.length && !yukleniyor ? (
              <div style={{ fontSize: 12, color: '#6b7280', padding: '4px 2px 8px' }}>
                {firmaIpucu.trim() ? 'Bu firmaya ait açık sipariş formu yok.' : 'Önce firmayı (cari) seçin; o firmanın formları burada çıkar.'}
              </div>
            ) : null}
            {diger.length ? (
              <>
                <div style={{ fontSize: 11, color: '#1d4ed8', cursor: 'pointer', fontWeight: 700, margin: '4px 2px 8px' }} onClick={() => setDigerleri((x) => !x)}>
                  {digerleri ? '▾' : '▸'} Diğer firmaların açık formları ({diger.length})
                </div>
                {digerleri ? diger.map((f) => kart(f, false)) : null}
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
