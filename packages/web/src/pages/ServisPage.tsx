// 14.12.2026 — Mağaza › Garanti & İade (Servis Kaydı). Eski GarantiPage'in yerine.
// İki sekme: Yeni kayıt (tek form) · Mağazanın kayıtları (aşama işaretleme, teslim).
import { useCallback, useEffect, useState } from 'react'
import { apiClient } from '../api/client'
import { createCustomer } from '../api/customers.api'
import {
  AsamaRozet, Cip, ISTENEN_AD, ISTENEN_SIRA, ServisDetay, TUR_AD, TUR_SIRA, anaDugme, dugme, etiket, giris, istenenYazi, kart,
  type ServisSatir,
} from '../components/servis/ServisOrtak'

type Musteri = { id: string; name: string; phone?: string | null }
type Kalem = { id: string; ad: string; lotNo: string | null; barkod: string | null; tarih: string }

export default function ServisPage() {
  const [sekme, setSekme] = useState<'yeni' | 'liste'>('yeni')
  const [anahtar, setAnahtar] = useState(0)
  return (
    <div style={{ fontFamily: 'var(--font-sans)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>Garanti & İade — Servis Kaydı</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" style={sekme === 'yeni' ? anaDugme : dugme} onClick={() => { setSekme('yeni'); setAnahtar((x) => x + 1) }}>+ Yeni kayıt</button>
          <button type="button" style={sekme === 'liste' ? anaDugme : dugme} onClick={() => setSekme('liste')}>Mağazanın kayıtları</button>
        </div>
      </div>
      {sekme === 'yeni' ? <YeniKayit key={anahtar} onYeni={() => setAnahtar((x) => x + 1)} onBitti={() => setSekme('liste')} /> : <Liste />}
    </div>
  )
}

function YeniKayit({ onBitti, onYeni }: { onBitti: () => void; onYeni: () => void }) {
  const [tur, setTur] = useState('YEDEK_PARCA')
  const [musteriQ, setMusteriQ] = useState('')
  const [musteriler, setMusteriler] = useState<Musteri[]>([])
  const [musteri, setMusteri] = useState<Musteri | null>(null)
  const [yeniMusteri, setYeniMusteri] = useState(false)
  const [yeniAd, setYeniAd] = useState('')
  const [yeniTel, setYeniTel] = useState('')
  const [kalemler, setKalemler] = useState<Kalem[]>([])
  const [kalem, setKalem] = useState<Kalem | null>(null)
  const [marka, setMarka] = useState('')
  const [model, setModel] = useState('')
  const [renk, setRenk] = useState('')
  const [firma, setFirma] = useState('')
  const [istenenler, setIstenenler] = useState<string[]>([])
  const [aciklama, setAciklama] = useState('')
  const [foto, setFoto] = useState(false)
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)
  const [sonuc, setSonuc] = useState<ServisSatir | null>(null)
  const stokIade = tur === 'FIRMA_IADE_STOK'

  async function musteriAra() {
    if (!musteriQ.trim()) return
    const r = await apiClient.get(`/customers?q=${encodeURIComponent(musteriQ.trim())}`)
    setMusteriler(r.data?.data ?? r.data ?? [])
  }
  async function musteriSec(m: Musteri) {
    setMusteri(m); setMusteriler([]); setKalem(null); setKalemler([])
    try {
      const r = await apiClient.get(`/sales?customerId=${m.id}&status=PAID`)
      const satislar: any[] = (r.data?.data ?? r.data ?? []).slice(0, 15)
      const detay = await Promise.all(satislar.map((s) => apiClient.get(`/sales/${s.id}`).then((x) => x.data).catch(() => null)))
      const liste: Kalem[] = []
      for (const s of detay) {
        if (!s) continue
        for (const k of s.items ?? []) {
          if (k.status === 'VOID') continue
          const ad = k.odooProductName && !String(k.odooProductName).includes('PLACEHOLDER') ? k.odooProductName : k.product?.name ?? 'Ürün'
          liste.push({ id: k.id, ad, lotNo: k.lotNo ?? null, barkod: k.barcode ?? null, tarih: s.createdAt })
        }
      }
      setKalemler(liste)
    } catch { setKalemler([]) }
  }
  async function yeniMusteriKaydet() {
    setHata(null)
    if (!yeniAd.trim() || !yeniTel.trim()) { setHata('Ad soyad ve telefon zorunlu.'); return }
    try {
      const m = await createCustomer({ name: yeniAd.trim(), phone: yeniTel.trim() })
      setMusteri({ id: (m as any).id, name: (m as any).name, phone: (m as any).phone })
      setYeniMusteri(false); setKalemler([])
    } catch (e: any) { setHata(e?.response?.data?.message ?? 'Müşteri kaydedilemedi.') }
  }
  function istenenDegis(k: string) {
    setIstenenler((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]))
  }
  async function kaydet() {
    setHata(null)
    if (!stokIade && !musteri) { setHata('Müşteri seçin ya da yeni müşteri ekleyin.'); return }
    if (!kalem && !marka.trim() && !model.trim()) { setHata('Satıştan ürün seçin ya da marka / model yazın.'); return }
    if (tur === 'YEDEK_PARCA' && !istenenler.length && !aciklama.trim()) { setHata('Ne istendiğini seçin ya da açıklama yazın.'); return }
    setMesgul(true)
    try {
      const r = await apiClient.post('/servis', {
        tur,
        customerId: musteri?.id ?? null,
        saleItemId: kalem?.id ?? null,
        urunAdi: kalem?.ad ?? null,
        marka, model, renk,
        barkod: kalem?.barkod ?? null,
        lotNo: kalem?.lotNo ?? null,
        firma, istenenler, aciklama,
        fotoGonderildi: foto,
      })
      setSonuc(r.data)
    } catch (e: any) {
      setHata(e?.response?.data?.message ?? 'Kayıt açılamadı.')
    } finally { setMesgul(false) }
  }

  if (sonuc) {
    return (
      <div style={{ ...kart, textAlign: 'center', padding: 24 }}>
        <div style={{ fontSize: 13, color: '#6b7280' }}>Servis kaydı açıldı</div>
        <div style={{ fontSize: 30, fontWeight: 900, color: '#C8102E', margin: '6px 0' }}>{sonuc.no}</div>
        <div style={{ fontSize: 13, marginBottom: 4 }}>{sonuc.musteriAdi ?? ''} · {sonuc.urunAdi}</div>
        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 14 }}>İsterseniz bu numarayı kargo poşetine kalemle yazın.</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          <button type="button" style={dugme} onClick={onYeni}>Yeni kayıt</button>
          <button type="button" style={anaDugme} onClick={onBitti}>Kayıtlara git</button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={kart}>
        <div style={etiket}>Tür</div>
        <div>{TUR_SIRA.map((t) => <Cip key={t} secili={tur === t} onClick={() => setTur(t)}>{TUR_AD[t]}</Cip>)}</div>
      </div>

      {!stokIade ? (
        <div style={kart}>
          <div style={etiket}>Müşteri</div>
          {musteri ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 14 }}><b>{musteri.name}</b> {musteri.phone ?? ''}</div>
              <button type="button" style={dugme} onClick={() => { setMusteri(null); setKalem(null); setKalemler([]) }}>Değiştir</button>
            </div>
          ) : yeniMusteri ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8 }}>
              <input style={giris} placeholder="Ad soyad" value={yeniAd} onChange={(e) => setYeniAd(e.target.value)} />
              <input style={giris} placeholder="Telefon" value={yeniTel} onChange={(e) => setYeniTel(e.target.value)} />
              <button type="button" style={anaDugme} onClick={() => void yeniMusteriKaydet()}>Ekle</button>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={giris} placeholder="Ad, soyad ya da telefon" value={musteriQ} onChange={(e) => setMusteriQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void musteriAra() }} />
                <button type="button" style={dugme} onClick={() => void musteriAra()}>Ara</button>
                <button type="button" style={dugme} onClick={() => setYeniMusteri(true)}>Yeni müşteri</button>
              </div>
              {musteriler.map((m) => (
                <div key={m.id} onClick={() => void musteriSec(m)} style={{ padding: '8px 10px', borderBottom: '1px solid #f3f4f6', cursor: 'pointer', fontSize: 13 }}>
                  <b>{m.name}</b> {m.phone ?? ''}
                </div>
              ))}
            </>
          )}
        </div>
      ) : null}

      <div style={kart}>
        <div style={etiket}>Ürün</div>
        {kalemler.length ? (
          <div style={{ marginBottom: 10, maxHeight: 220, overflowY: 'auto', border: '1px solid #f3f4f6', borderRadius: 8 }}>
            {kalemler.map((k) => (
              <div key={k.id} onClick={() => setKalem(kalem?.id === k.id ? null : k)}
                style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', cursor: 'pointer', fontSize: 13, background: kalem?.id === k.id ? '#fee2e2' : 'white' }}>
                <b>{k.ad}</b> <span style={{ color: '#6b7280', fontSize: 12 }}>· {new Date(k.tarih).toLocaleDateString('tr-TR')}{k.lotNo ? ` · seri ${k.lotNo}` : ''}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>{kalem ? `Seçili: ${kalem.ad}` : 'Bizden alınmadıysa ya da listede yoksa marka / model yazın:'}</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          <input style={giris} placeholder="Marka" value={marka} onChange={(e) => setMarka(e.target.value)} />
          <input style={giris} placeholder="Model" value={model} onChange={(e) => setModel(e.target.value)} />
          <input style={giris} placeholder="Renk" value={renk} onChange={(e) => setRenk(e.target.value)} />
        </div>
      </div>

      <div style={kart}>
        <div style={etiket}>Firma</div>
        <input style={{ ...giris, marginBottom: 10 }} placeholder="Ürünün / parçanın isteneceği firma" value={firma} onChange={(e) => setFirma(e.target.value)} />
        <div style={etiket}>Ne isteniyor</div>
        <div>{ISTENEN_SIRA.map((k) => <Cip key={k} secili={istenenler.includes(k)} onClick={() => istenenDegis(k)}>{ISTENEN_AD[k]}</Cip>)}</div>
        <input style={giris} placeholder="Açıklama (örn. sol sap menteşeden kırık)" value={aciklama} onChange={(e) => setAciklama(e.target.value)} />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 10 }}>
          <input type="checkbox" checked={foto} onChange={(e) => setFoto(e.target.checked)} /> Fotoğraflar firmaya gönderildi
        </label>
      </div>

      {hata ? <div style={{ color: '#991b1b', fontSize: 13 }}>{hata}</div> : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" style={anaDugme} disabled={mesgul} onClick={() => void kaydet()}>{mesgul ? 'Kaydediliyor…' : 'Kaydı aç'}</button>
      </div>
    </div>
  )
}

function Liste() {
  const [durum, setDurum] = useState<'acik' | 'kapali'>('acik')
  const [q, setQ] = useState('')
  const [satirlar, setSatirlar] = useState<ServisSatir[]>([])
  const [yukleniyor, setYukleniyor] = useState(false)
  const [secili, setSecili] = useState<ServisSatir | null>(null)

  const yukle = useCallback(async () => {
    setYukleniyor(true)
    try {
      const r = await apiClient.get('/servis', { params: { durum, q: q.trim() || undefined } })
      setSatirlar(r.data ?? [])
    } catch { setSatirlar([]) } finally { setYukleniyor(false) }
  }, [durum, q])
  useEffect(() => { void yukle() }, [durum]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" style={durum === 'acik' ? anaDugme : dugme} onClick={() => setDurum('acik')}>Açık</button>
        <button type="button" style={durum === 'kapali' ? anaDugme : dugme} onClick={() => setDurum('kapali')}>Teslim edilenler</button>
        <input style={{ ...giris, maxWidth: 320 }} placeholder="SRV no, müşteri, model, firma ara" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void yukle() }} />
        <button type="button" style={dugme} onClick={() => void yukle()}>Ara</button>
      </div>
      {secili ? (
        <ServisDetay key={secili.id} api={apiClient} kayit={secili} merkez={false} onKapat={() => setSecili(null)}
          onDegisti={(k) => { setSecili(k); setSatirlar((x) => x.map((y) => (y.id === k.id ? k : y))) }} />
      ) : null}
      <div style={{ ...kart, padding: 0, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: '#6b7280', fontSize: 12 }}>
              {['No', 'Tarih', 'Müşteri', 'Ürün', 'İstenen', 'Firma', 'Aşama', 'Gün'].map((h) => <th key={h} style={{ padding: '8px 10px', borderBottom: '1px solid #e5e7eb' }}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {satirlar.map((s) => (
              <tr key={s.id} onClick={() => setSecili(s)} style={{ cursor: 'pointer', background: secili?.id === s.id ? '#fff1f2' : 'white' }}>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', fontWeight: 700 }}>{s.no}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{new Date(s.createdAt).toLocaleDateString('tr-TR')}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.musteriAdi ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.urunAdi ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{istenenYazi(s) || '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.firma ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}><AsamaRozet asama={s.asama} /></td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.asama === 'TESLIM_EDILDI' ? '—' : s.gunSayisi}</td>
              </tr>
            ))}
            {!satirlar.length && !yukleniyor ? <tr><td colSpan={8} style={{ padding: 14, color: '#6b7280' }}>Kayıt yok.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}
