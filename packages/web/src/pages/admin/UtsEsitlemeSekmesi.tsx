import { Fragment, useCallback, useEffect, useState } from 'react'
import { adminApi } from './AdminLayout'

/** 23.12.2026 — UTS Yönetimi > Gece Eşitleme raporu (her gece 23:00 çalışan otomatik UTS düzeltmesi) */
type Calisma = { id: string; tetikleyen: string; baslangic: string; bitis: string | null; ozet: Record<string, number>; satirlar: string[] }
type Bekleyen = {
  id: string; transferRef: string | null; lotAdi: string | null; uno: string; seriNo: string | null; lotNo: string | null
  kaynakSube: string | null; hedefSube: string | null; durum: string; deneme: number; sonHata: string | null; sonDeneme: string | null; cozum: string | null; createdAt: string
}

const DURUM_RENK: Record<string, string> = { BEKLIYOR: '#b45309', COZULEMEDI: '#b91c1c', TAMAM: '#15803d', SATILDI_TAMAM: '#15803d', IPTAL: '#6b7280' }
const DURUM_AD: Record<string, string> = { BEKLIYOR: 'Bekliyor', COZULEMEDI: 'Çözülemedi', TAMAM: 'Tamam', SATILDI_TAMAM: 'Tamam (satılmış)', IPTAL: 'İptal' }
const OZET_AD: Record<string, string> = {
  bekleyenAlmaBulunan: 'Bekleyen alma', kabulEdilen: 'Kabul edilen', kabulHatali: 'Kabul hatası', listeIslenen: 'Listeden işlenen',
  devredilen: 'Devredilen', tuketiciyeVerilen: 'Tüketiciye verilen', tamamlanan: 'Tamamlanan', halaBekleyen: 'Hâlâ bekleyen', hatali: 'Hatalı',
}
const tarih = (s?: string | null) => (s ? new Date(s).toLocaleString('tr-TR') : '—')
const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid #e5e7eb', fontSize: 12, color: '#6b7280' }
const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid #f3f4f6', fontSize: 12, verticalAlign: 'top' }

export default function UtsEsitlemeSekmesi() {
  const [calismalar, setCalismalar] = useState<Calisma[]>([])
  const [liste, setListe] = useState<Bekleyen[]>([])
  const [calisiyor, setCalisiyor] = useState(false)
  const [acik, setAcik] = useState<string | null>(null)
  const [filtre, setFiltre] = useState<'acik' | 'hepsi'>('acik')
  const [mesaj, setMesaj] = useState('')
  const [yukleniyor, setYukleniyor] = useState(false)

  const yukle = useCallback(async () => {
    setYukleniyor(true)
    try {
      const r = await adminApi.get('/admin/uts/esitleme')
      setCalismalar(r.data.data.calismalar ?? [])
      setListe(r.data.data.liste ?? [])
      setCalisiyor(!!r.data.data.calisiyor)
    } catch (e) {
      setMesaj(`Rapor alınamadı: ${(e as Error).message}`)
    } finally {
      setYukleniyor(false)
    }
  }, [])
  useEffect(() => { void yukle() }, [yukle])

  const calistir = async () => {
    if (!window.confirm('Gece eşitlemesi şimdi çalıştırılsın mı? UTS\'deki bütün bekleyen almalar kabul edilir.')) return
    try {
      const r = await adminApi.post('/admin/uts/esitleme/calistir')
      setMesaj(r.data.mesaj ?? 'Başlatıldı')
      setTimeout(() => { void yukle() }, 3000)
    } catch (e) {
      setMesaj(`Başlatılamadı: ${(e as Error).message}`)
    }
  }
  const iptal = async (id: string) => {
    if (!window.confirm('Bu ürün bekleme listesinden çıkarılsın mı? (Gece denenmez)')) return
    await adminApi.post(`/admin/uts/esitleme/${id}/iptal`)
    void yukle()
  }

  const gorunen = filtre === 'acik' ? liste.filter((x) => x.durum === 'BEKLIYOR' || x.durum === 'COZULEMEDI') : liste
  const sayac = liste.reduce<Record<string, number>>((a, x) => { a[x.durum] = (a[x.durum] ?? 0) + 1; return a }, {})

  return (
    <div>
      <div style={{ background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 8, padding: 12, marginBottom: 16, fontSize: 13, lineHeight: 1.5 }}>
        Her gece <b>23:00</b>'te otomatik çalışır: tüm şubelerin UTS'de kabul bekleyen kayıtlarını kabul eder; transferde
        &quot;ALMA yok&quot; alan ürünlerin UTS'deki sahibini bulup ürünün fiziksel olarak bulunduğu şubeye devreder; satılmışsa
        tüketiciye verme bildirimini yapar. Stoka ve faturalara dokunmaz.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <button type="button" onClick={() => void yukle()} disabled={yukleniyor} style={{ padding: '6px 12px' }}>{yukleniyor ? 'Yükleniyor…' : 'Yenile'}</button>
        <button type="button" onClick={() => void calistir()} disabled={calisiyor} style={{ padding: '6px 12px' }}>{calisiyor ? 'Şu an çalışıyor…' : 'Şimdi çalıştır'}</button>
        {mesaj ? <span style={{ fontSize: 12, color: '#374151' }}>{mesaj}</span> : null}
      </div>

      <h3 style={{ fontSize: 15, margin: '16px 0 8px' }}>Son çalışmalar</h3>
      {calismalar.length === 0 ? <div style={{ fontSize: 13, color: '#6b7280' }}>Henüz çalışma yok.</div> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 20 }}>
          <thead><tr><th style={th}>Başlangıç</th><th style={th}>Bitiş</th><th style={th}>Tetikleyen</th><th style={th}>Özet</th><th style={th} /></tr></thead>
          <tbody>
            {calismalar.map((c) => (
              <Fragment key={c.id}>
                <tr>
                  <td style={td}>{tarih(c.baslangic)}</td>
                  <td style={td}>{c.bitis ? tarih(c.bitis) : 'devam ediyor'}</td>
                  <td style={td}>{c.tetikleyen === 'CRON' ? 'Otomatik' : 'Elle'}</td>
                  <td style={td}>{Object.entries(c.ozet ?? {}).filter(([, v]) => v).map(([k, v]) => `${OZET_AD[k] ?? k}: ${v}`).join(' · ') || '—'}</td>
                  <td style={td}><button type="button" onClick={() => setAcik(acik === c.id ? null : c.id)} style={{ fontSize: 12 }}>{acik === c.id ? 'Kapat' : `Ayrıntı (${(c.satirlar ?? []).length})`}</button></td>
                </tr>
                {acik === c.id ? (
                  <tr><td style={td} colSpan={5}>
                    <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11, maxHeight: 400, overflow: 'auto', background: '#f9fafb', padding: 8, margin: 0 }}>{(c.satirlar ?? []).join('\n') || 'İşlem yok'}</pre>
                  </td></tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}

      <h3 style={{ fontSize: 15, margin: '16px 0 8px' }}>
        Bekleme listesi{' '}
        <span style={{ fontSize: 12, fontWeight: 400, color: '#6b7280' }}>
          {Object.entries(sayac).map(([k, v]) => `${DURUM_AD[k] ?? k}: ${v}`).join(' · ')}
        </span>
      </h3>
      <div style={{ marginBottom: 8, fontSize: 13 }}>
        <label><input type="radio" checked={filtre === 'acik'} onChange={() => setFiltre('acik')} /> Sadece açık olanlar</label>{' '}
        <label style={{ marginLeft: 12 }}><input type="radio" checked={filtre === 'hepsi'} onChange={() => setFiltre('hepsi')} /> Hepsi</label>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>
          <th style={th}>Durum</th><th style={th}>Lot / Transfer</th><th style={th}>UTS (UNO / Seri / Lot)</th><th style={th}>Yön</th>
          <th style={th}>Deneme</th><th style={th}>Son durum</th><th style={th} />
        </tr></thead>
        <tbody>
          {gorunen.map((x) => (
            <tr key={x.id}>
              <td style={{ ...td, color: DURUM_RENK[x.durum] ?? '#111', fontWeight: 700 }}>{DURUM_AD[x.durum] ?? x.durum}</td>
              <td style={td}>{x.lotAdi ?? '—'}<div style={{ color: '#6b7280' }}>{x.transferRef ?? ''}</div></td>
              <td style={td}>{x.uno}<div style={{ color: '#6b7280' }}>Seri: {x.seriNo ?? '—'} · Lot: {x.lotNo ?? '—'}</div></td>
              <td style={td}>{x.kaynakSube ?? '?'} → {x.hedefSube ?? '?'}</td>
              <td style={td}>{x.deneme}<div style={{ color: '#6b7280' }}>{tarih(x.sonDeneme)}</div></td>
              <td style={td}>{x.cozum ?? x.sonHata ?? '—'}</td>
              <td style={td}>{x.durum === 'BEKLIYOR' || x.durum === 'COZULEMEDI' ? <button type="button" onClick={() => void iptal(x.id)} style={{ fontSize: 11 }}>Listeden çıkar</button> : null}</td>
            </tr>
          ))}
          {gorunen.length === 0 ? <tr><td style={td} colSpan={7}>Kayıt yok.</td></tr> : null}
        </tbody>
      </table>
    </div>
  )
}
