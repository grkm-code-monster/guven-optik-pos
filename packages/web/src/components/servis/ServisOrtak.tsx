// 14.12.2026 — Servis Kaydı (garanti / iade / yedek parça) ortak tipler, etiketler ve kayıt detayı.
// Mağaza ekranı (apiClient) ve yönetim ekranı (adminApi) aynı bileşenleri kullanır.
import { useState } from 'react'
import type { AxiosInstance } from 'axios'

export type ServisSatir = {
  id: string
  no: string
  tur: string
  asama: string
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
  gecmis: Array<{ asama: string; at: string; userAdi: string | null; not: string | null }>
  eskiKayit: boolean
  // 15.12.2026 — 2. aşama
  maliyet: number | null
  musteriFiyati: number | null
  kargoAlinacak: boolean
  kargoUcreti: number | null
  ucretsiz: boolean
  ucretSatis: SatisOzet | null
  firmaTutar: number | null
  firmaFaturaNo: string | null
  eskiCamGonderildiAt: string | null
  yeniSatis: SatisOzet | null
  kaynak: string | null
  eskiUrun: { durum: string | null; ad: string | null; uts: string | null; manuel: boolean; secili: boolean; hareketler: Array<{ islem: string; at: string; userAdi: string | null; odoo: string | null; uts: string | null; hata: string | null }> }
  yeniUrun?: { durum: string | null; ad: string | null; uts: string | null; hareketler: Array<{ islem: string; at: string; userAdi: string | null; odoo: string | null; uts: string | null; hata: string | null }> }
}
export type SatisOzet = { id: string; referansNo: string | null; netTotal: number; tarih: string }
export const tl = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₺')
const CAM_TURLERI = ['CAM_GARANTI', 'GUNES_CAMI']

export const TUR_AD: Record<string, string> = {
  YEDEK_PARCA: 'Yedek parça',
  ARIZA: 'Arıza garantisi',
  CAM_GARANTI: 'Cam garantisi',
  GUNES_CAMI: 'Güneş camı siparişi',
  IADE: 'İade',
  FIRMA_IADE_STOK: 'Firmaya iade (stok)',
}
export const TUR_SIRA = ['YEDEK_PARCA', 'ARIZA', 'CAM_GARANTI', 'GUNES_CAMI', 'IADE', 'FIRMA_IADE_STOK']

export const ASAMA_AD: Record<string, string> = {
  ACILDI: 'Açıldı',
  FIRMAYA_BILDIRILDI: 'Firmaya bildirildi',
  FIRMA_CEVABI: 'Firma cevap verdi',
  YOLDA: 'Yolda',
  DEPODA: 'Depoda',
  MAGAZADA: 'Mağazada',
  TESLIM_EDILDI: 'Teslim edildi',
}
export const ASAMA_SIRA = ['ACILDI', 'FIRMAYA_BILDIRILDI', 'FIRMA_CEVABI', 'YOLDA', 'DEPODA', 'MAGAZADA', 'TESLIM_EDILDI']
export const MAGAZA_ASAMALARI = ['FIRMAYA_BILDIRILDI', 'FIRMA_CEVABI', 'MAGAZADA', 'TESLIM_EDILDI']
export const ASAMA_RENK: Record<string, { bg: string; color: string }> = {
  ACILDI: { bg: '#fef9c3', color: '#854d0e' },
  FIRMAYA_BILDIRILDI: { bg: '#dbeafe', color: '#1e40af' },
  FIRMA_CEVABI: { bg: '#e0e7ff', color: '#3730a3' },
  YOLDA: { bg: '#fce7f3', color: '#831843' },
  DEPODA: { bg: '#ede9fe', color: '#5b21b6' },
  MAGAZADA: { bg: '#ffedd5', color: '#9a3412' },
  TESLIM_EDILDI: { bg: '#dcfce7', color: '#166534' },
}

export const ISTENEN_AD: Record<string, string> = {
  SAP_SAG: 'Sap sağ',
  SAP_SOL: 'Sap sol',
  MENTESE: 'Menteşe',
  BURUN_PEDI: 'Burun pedi',
  VIDA: 'Vida',
  KLIPS: 'Klips',
  CAM_SAG: 'Cam sağ',
  CAM_SOL: 'Cam sol',
  URUN_KUTUSU: 'Ürün kutusu',
  GARANTI_BELGESI: 'Garanti belgesi',
  KOMPLE_URUN: 'Komple ürün',
  DIGER: 'Diğer',
}
export const ISTENEN_SIRA = Object.keys(ISTENEN_AD)

export const FIRMA_CEVAP_AD: Record<string, string> = {
  PARCA: 'Parça gönderiyor',
  YENI_URUN: 'Yeni ürün gönderiyor',
  UCRETLI: 'Ücretli',
  RET: 'Reddetti',
  PUAN: 'Puan yükledi',
  IADE_FATURASI: 'İade faturası kesti',
  BEDELSIZ: 'Bedelsiz gönderiyor',
}
/** Tür bazında gösterilecek firma cevapları */
export const firmaCevaplari = (tur: string) =>
  CAM_TURLERI.includes(tur) ? ['BEDELSIZ', 'PUAN', 'IADE_FATURASI', 'UCRETLI', 'RET'] : ['PARCA', 'YENI_URUN', 'PUAN', 'IADE_FATURASI', 'UCRETLI', 'RET']

export const kart: React.CSSProperties = { background: 'white', border: '1px solid #e5e7eb', borderRadius: 10, padding: '12px 14px' }
export const etiket: React.CSSProperties = { fontSize: 11, color: '#6b7280', textTransform: 'uppercase', marginBottom: 6, fontWeight: 700 }
export const giris: React.CSSProperties = { width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, boxSizing: 'border-box' }
export const dugme: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: '1px solid #d1d5db', background: 'white', cursor: 'pointer', fontSize: 13, fontWeight: 600 }
export const anaDugme: React.CSSProperties = { ...dugme, background: '#C8102E', color: 'white', border: 'none' }

export function Cip({ secili, onClick, children }: { secili: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: '5px 11px', borderRadius: 999, fontSize: 12, cursor: 'pointer', margin: '0 6px 6px 0',
        border: secili ? '1px solid #C8102E' : '1px solid #d1d5db',
        background: secili ? '#fee2e2' : 'white', color: secili ? '#991b1b' : '#374151', fontWeight: secili ? 700 : 500,
      }}
    >
      {children}
    </button>
  )
}

export function AsamaRozet({ asama }: { asama: string }) {
  const r = ASAMA_RENK[asama] ?? { bg: '#f3f4f6', color: '#374151' }
  return <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 6, background: r.bg, color: r.color, fontWeight: 700, whiteSpace: 'nowrap' }}>{ASAMA_AD[asama] ?? asama}</span>
}

export const istenenYazi = (s: ServisSatir) => s.istenenler.map((x) => ISTENEN_AD[x] ?? x).join(', ')
export const trTarih = (iso: string | null) => (iso ? new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')

/** Kayıt detayı + aşama ilerletme. merkez=false ise sadece mağazanın işaretleyebileceği aşamalar görünür. */
export function ServisDetay({ api, kayit, merkez, onDegisti, onKapat }: {
  api: AxiosInstance
  kayit: ServisSatir
  merkez: boolean
  onDegisti: (k: ServisSatir) => void
  onKapat: () => void
}) {
  const [firmaCevabi, setFirmaCevabi] = useState<string>(kayit.firmaCevabi ?? '')
  const [not, setNot] = useState('')
  const [firma, setFirma] = useState(kayit.firma ?? '')
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)
  const kapali = kayit.asama === 'TESLIM_EDILDI'
  const simdikiSira = ASAMA_SIRA.indexOf(kayit.asama)
  const secenekler = ASAMA_SIRA.filter((a) => (merkez ? a !== kayit.asama : MAGAZA_ASAMALARI.includes(a) && ASAMA_SIRA.indexOf(a) > simdikiSira))

  async function asamaYap(asama: string) {
    setHata(null)
    if (asama === 'FIRMA_CEVABI' && !firmaCevabi) { setHata('Önce firma cevabını seçin.'); return }
    if (asama === 'TESLIM_EDILDI' && !window.confirm(`${kayit.no} müşteriye teslim edildi olarak kapatılsın mı?`)) return
    setMesgul(true)
    try {
      const r = await api.patch(`/servis/${kayit.id}/asama`, { asama, firmaCevabi: firmaCevabi || null, not: not.trim() || null })
      setNot('')
      onDegisti(r.data)
    } catch (e: any) {
      setHata(e?.response?.data?.message ?? 'Kaydedilemedi')
    } finally { setMesgul(false) }
  }
  async function firmaKaydet() {
    setHata(null)
    try {
      const r = await api.patch(`/servis/${kayit.id}`, { firma })
      onDegisti(r.data)
    } catch (e: any) { setHata(e?.response?.data?.message ?? 'Kaydedilemedi') }
  }

  return (
    <div style={{ ...kart, borderColor: '#C8102E' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontWeight: 900, fontSize: 16 }}>{kayit.no} <span style={{ fontWeight: 500, fontSize: 13, color: '#6b7280' }}>· {TUR_AD[kayit.tur] ?? kayit.tur}</span></div>
        <button type="button" style={dugme} onClick={onKapat}>Kapat</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: '4px 16px', fontSize: 13, marginBottom: 10 }}>
        <div><span style={{ color: '#6b7280' }}>Mağaza:</span> <b>{kayit.subeKodu ?? '—'}</b></div>
        <div><span style={{ color: '#6b7280' }}>Müşteri:</span> <b>{kayit.musteriAdi ?? '—'}</b> {kayit.musteriTelefon ?? ''}</div>
        <div><span style={{ color: '#6b7280' }}>Ürün:</span> <b>{kayit.urunAdi ?? '—'}</b></div>
        <div><span style={{ color: '#6b7280' }}>İstenen:</span> <b>{istenenYazi(kayit) || '—'}</b></div>
        {kayit.aciklama ? <div style={{ gridColumn: '1 / -1' }}><span style={{ color: '#6b7280' }}>Açıklama:</span> {kayit.aciklama}</div> : null}
        <div><span style={{ color: '#6b7280' }}>Aşama:</span> <AsamaRozet asama={kayit.asama} /> {kayit.gunSayisi} gündür</div>
        <div><span style={{ color: '#6b7280' }}>Fotoğraflar firmaya:</span> {kayit.fotoGonderildiAt ? trTarih(kayit.fotoGonderildiAt) : 'gönderilmedi'}</div>
        {kayit.firmaCevabi ? <div><span style={{ color: '#6b7280' }}>Firma cevabı:</span> <b>{FIRMA_CEVAP_AD[kayit.firmaCevabi] ?? kayit.firmaCevabi}</b></div> : null}
        {kayit.barkod || kayit.lotNo ? <div><span style={{ color: '#6b7280' }}>Barkod / seri:</span> {kayit.barkod ?? '—'} / {kayit.lotNo ?? '—'}</div> : null}
        <div><span style={{ color: '#6b7280' }}>Açan:</span> {kayit.acan ?? '—'} · {trTarih(kayit.createdAt)}</div>
        {kayit.kaynak === 'ATOLYE' ? <div><span style={{ color: '#6b7280' }}>Kaynak:</span> <b>Atölye — cam kırıldı</b></div> : null}
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 12, color: '#6b7280', whiteSpace: 'nowrap' }}>Firma</span>
        <input style={{ ...giris, maxWidth: 260 }} value={firma} onChange={(e) => setFirma(e.target.value)} disabled={kapali && !merkez} />
        {firma !== (kayit.firma ?? '') ? <button type="button" style={dugme} onClick={() => void firmaKaydet()}>Kaydet</button> : null}
      </div>

      {kayit.tur !== 'FIRMA_IADE_STOK' && kayit.kaynak !== 'ATOLYE' ? (
        <UcretBolumu api={api} kayit={kayit} merkez={merkez} kapali={kapali} onDegisti={onDegisti} />
      ) : null}
      {kayit.tur === 'ARIZA' && kayit.kaynak !== 'ATOLYE' && kayit.eskiUrun ? (
        <EskiUrunBolumu api={api} kayit={kayit} kapali={kapali && !merkez} onDegisti={onDegisti} />
      ) : null}
      {kayit.tur === 'ARIZA' && kayit.kaynak !== 'ATOLYE' && kayit.yeniUrun ? (
        <YeniUrunBolumu api={api} kayit={kayit} kapali={kapali && !merkez} onDegisti={onDegisti} />
      ) : null}
      {merkez || kayit.firmaCevabi || CAM_TURLERI.includes(kayit.tur) ? (
        <FirmaSonucBolumu api={api} kayit={kayit} merkez={merkez} kapali={kapali} onDegisti={onDegisti} />
      ) : null}

      {!kapali || merkez ? (
        <div style={{ background: '#f9fafb', borderRadius: 8, padding: 10, marginBottom: 10 }}>
          <div style={etiket}>Firma cevabı</div>
          <div>
            {firmaCevaplari(kayit.tur).map((k) => (
              <Cip key={k} secili={firmaCevabi === k} onClick={() => setFirmaCevabi(firmaCevabi === k ? '' : k)}>{FIRMA_CEVAP_AD[k]}</Cip>
            ))}
          </div>
          <input style={{ ...giris, marginBottom: 8 }} placeholder="Not (isteğe bağlı)" value={not} onChange={(e) => setNot(e.target.value)} />
          <div style={etiket}>Aşamayı işaretle</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {secenekler.map((a) => (
              <button key={a} type="button" disabled={mesgul} style={a === 'TESLIM_EDILDI' ? anaDugme : dugme} onClick={() => void asamaYap(a)}>
                {ASAMA_SIRA.indexOf(a) < simdikiSira ? '↩ ' : ''}{ASAMA_AD[a]}
              </button>
            ))}
            {!secenekler.length ? <span style={{ fontSize: 12, color: '#6b7280' }}>Sıradaki adımı depo / merkez işaretleyecek.</span> : null}
          </div>
          {hata ? <div style={{ color: '#991b1b', fontSize: 12, marginTop: 6 }}>{hata}</div> : null}
        </div>
      ) : null}

      <div style={etiket}>Geçmiş</div>
      <div style={{ fontSize: 12 }}>
        {kayit.gecmis.length ? kayit.gecmis.map((g, i) => (
          <div key={i} style={{ padding: '3px 0', borderBottom: '1px solid #f3f4f6' }}>
            {trTarih(g.at)} · <b>{ASAMA_AD[g.asama] ?? g.asama}</b>{g.userAdi ? ` · ${g.userAdi}` : ''}{g.not ? ` · ${g.not}` : ''}
          </div>
        )) : <div style={{ color: '#6b7280' }}>Eski kayıt — geçmiş yok.</div>}
      </div>
    </div>
  )
}

const sayiYaz = (n: number | null) => (n === null || n === undefined ? '' : String(n).replace('.', ','))
const sayiOku = (v: string) => (v.trim() === '' ? null : Number(v.replace(/\./g, '').replace(',', '.')))

/** Müşteriden alınacak ücret: maliyet (yalnız merkez), müşteri fiyatı (×1,20), kargo, ücretsiz, ücretin alındığı satış */
function UcretBolumu({ api, kayit, merkez, kapali, onDegisti }: { api: AxiosInstance; kayit: ServisSatir; merkez: boolean; kapali: boolean; onDegisti: (k: ServisSatir) => void }) {
  const [maliyet, setMaliyet] = useState(sayiYaz(kayit.maliyet))
  const [fiyat, setFiyat] = useState(sayiYaz(kayit.musteriFiyati))
  const [kargoVar, setKargoVar] = useState(kayit.kargoAlinacak)
  const [kargo, setKargo] = useState(sayiYaz(kayit.kargoUcreti))
  const [ucretsiz, setUcretsiz] = useState(kayit.ucretsiz)
  const [adaylar, setAdaylar] = useState<SatisOzet[] | null>(null)
  const [ref, setRef] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)
  const kilitli = kapali && !merkez
  const degisti = maliyet !== sayiYaz(kayit.maliyet) || fiyat !== sayiYaz(kayit.musteriFiyati) || kargoVar !== kayit.kargoAlinacak || kargo !== sayiYaz(kayit.kargoUcreti) || ucretsiz !== kayit.ucretsiz
  const toplam = (sayiOku(fiyat) ?? 0) + (kargoVar ? sayiOku(kargo) ?? 0 : 0)

  async function gonder(body: Record<string, unknown>) {
    setHata(null); setMesgul(true)
    try { const r = await api.patch(`/servis/${kayit.id}`, body); onDegisti(r.data); return true }
    catch (e: any) { setHata(e?.response?.data?.message ?? 'Kaydedilemedi'); return false }
    finally { setMesgul(false) }
  }
  async function kaydet() {
    const body: Record<string, unknown> = { musteriFiyati: sayiOku(fiyat), kargoAlinacak: kargoVar, kargoUcreti: kargoVar ? sayiOku(kargo) : null, ucretsiz }
    if (merkez) body.maliyet = sayiOku(maliyet)
    await gonder(body)
  }
  async function adaylariGetir() {
    setHata(null)
    try { const r = await api.get(`/servis/${kayit.id}/satis-adaylari`); setAdaylar(r.data) } catch (e: any) { setHata(e?.response?.data?.message ?? 'Satışlar alınamadı') }
  }

  return (
    <div style={{ background: '#f9fafb', borderRadius: 8, padding: 10, marginBottom: 10 }}>
      <div style={etiket}>Ücret</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
        {merkez ? (
          <label style={{ fontSize: 12 }}>Maliyet (yalnız merkez)
            <input style={{ ...giris, width: 130 }} inputMode="decimal" value={maliyet} onChange={(e) => setMaliyet(e.target.value)} disabled={kilitli || ucretsiz} />
          </label>
        ) : null}
        <label style={{ fontSize: 12 }}>Müşteri fiyatı
          <input style={{ ...giris, width: 130 }} inputMode="decimal" value={fiyat} onChange={(e) => setFiyat(e.target.value)} disabled={kilitli || ucretsiz} />
          {merkez ? (
            <button type="button" style={{ ...dugme, padding: '3px 8px', marginTop: 4, fontSize: 12 }} disabled={kilitli || ucretsiz || !sayiOku(maliyet)}
              onClick={() => setFiyat(sayiYaz(Math.round((sayiOku(maliyet) ?? 0) * 1.2 * 100) / 100))}>× 1,20</button>
          ) : null}
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={kargoVar} onChange={(e) => setKargoVar(e.target.checked)} disabled={kilitli || ucretsiz} /> Kargo ücreti alınacak
        </label>
        {kargoVar ? (
          <label style={{ fontSize: 12 }}>Kargo
            <input style={{ ...giris, width: 110 }} inputMode="decimal" value={kargo} onChange={(e) => setKargo(e.target.value)} disabled={kilitli || ucretsiz} />
          </label>
        ) : null}
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={ucretsiz} onChange={(e) => setUcretsiz(e.target.checked)} disabled={kilitli} /> <b>Ücretsiz (garanti kapsamında)</b>
        </label>
        {degisti && !kilitli ? <button type="button" style={anaDugme} disabled={mesgul} onClick={() => void kaydet()}>Kaydet</button> : null}
      </div>
      {!ucretsiz && toplam > 0 ? (
        <div style={{ marginTop: 8, fontSize: 13 }}>
          Müşteriden alınacak: <b>{tl(toplam)}</b> — ücret ayrı bir satışla alınır, sonra satış buraya bağlanır.
          <div style={{ marginTop: 6 }}>
            {kayit.ucretSatis ? (
              <span>✓ Ücret satışı: <b>{kayit.ucretSatis.referansNo ?? kayit.ucretSatis.id.slice(0, 8)}</b> · {tl(kayit.ucretSatis.netTotal)}
                {!kilitli ? <button type="button" style={{ ...dugme, padding: '2px 8px', marginLeft: 8, fontSize: 12 }} onClick={() => void gonder({ ucretSatisRef: null })}>Bağı kaldır</button> : null}
              </span>
            ) : !kilitli ? (
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <span style={{ color: '#991b1b', fontWeight: 700 }}>Ücret satışı bağlanmadı — teslim edilemez.</span>
                <button type="button" style={dugme} onClick={() => void adaylariGetir()}>Müşterinin satışlarını göster</button>
                <input style={{ ...giris, width: 220 }} placeholder="ya da satış no (GVNS-…)" value={ref} onChange={(e) => setRef(e.target.value)} />
                {ref.trim() ? <button type="button" style={dugme} disabled={mesgul} onClick={() => void gonder({ ucretSatisRef: ref.trim() }).then((ok) => ok && setRef(''))}>Bağla</button> : null}
              </span>
            ) : null}
            {adaylar && !kayit.ucretSatis ? (
              <div style={{ marginTop: 6 }}>
                {adaylar.length ? adaylar.map((a) => (
                  <button key={a.id} type="button" style={{ ...dugme, margin: '0 6px 6px 0', fontWeight: 500 }} onClick={() => void gonder({ ucretSatisRef: a.id })}>
                    {a.referansNo ?? a.id.slice(0, 8)} · {tl(a.netTotal)} · {trTarih(a.tarih)}
                  </button>
                )) : <span style={{ fontSize: 12, color: '#6b7280' }}>Kayıt açıldıktan sonra bu müşteriye satış yok. Önce ücret satışını yapın.</span>}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {ucretsiz ? <div style={{ marginTop: 6, fontSize: 12, color: '#166534' }}>Ücretsiz — teslimde ücret istenmez.</div> : null}
      {!ucretsiz && toplam <= 0 && !kilitli ? <div style={{ marginTop: 6, fontSize: 12, color: '#6b7280' }}>Teslimden önce fiyat yazın ya da "Ücretsiz" işaretleyin.</div> : null}
      {hata ? <div style={{ color: '#991b1b', fontSize: 12, marginTop: 6 }}>{hata}</div> : null}
    </div>
  )
}

/** Firma sonucu ayrıntısı: puan / iade faturası tutarı ve no (yalnız merkez), eski cam gönderildi, ret sonrası yeni satış */
function FirmaSonucBolumu({ api, kayit, merkez, kapali, onDegisti }: { api: AxiosInstance; kayit: ServisSatir; merkez: boolean; kapali: boolean; onDegisti: (k: ServisSatir) => void }) {
  const [tutar, setTutar] = useState(sayiYaz(kayit.firmaTutar))
  const [faturaNo, setFaturaNo] = useState(kayit.firmaFaturaNo ?? '')
  const [ref, setRef] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const kilitli = kapali && !merkez
  const cam = CAM_TURLERI.includes(kayit.tur)
  const parali = kayit.firmaCevabi === 'PUAN' || kayit.firmaCevabi === 'IADE_FATURASI'
  async function gonder(body: Record<string, unknown>) {
    setHata(null)
    try { const r = await api.patch(`/servis/${kayit.id}`, body); onDegisti(r.data) } catch (e: any) { setHata(e?.response?.data?.message ?? 'Kaydedilemedi') }
  }
  if (!cam && !parali && kayit.firmaCevabi !== 'RET') return null
  return (
    <div style={{ background: '#f9fafb', borderRadius: 8, padding: 10, marginBottom: 10 }}>
      <div style={etiket}>Firma sonucu</div>
      {merkez && parali ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 8 }}>
          <label style={{ fontSize: 12 }}>{kayit.firmaCevabi === 'PUAN' ? 'Yüklenen puan (₺)' : 'İade faturası tutarı'}
            <input style={{ ...giris, width: 140 }} inputMode="decimal" value={tutar} onChange={(e) => setTutar(e.target.value)} />
          </label>
          {kayit.firmaCevabi === 'IADE_FATURASI' ? (
            <label style={{ fontSize: 12 }}>Fatura no
              <input style={{ ...giris, width: 170 }} value={faturaNo} onChange={(e) => setFaturaNo(e.target.value)} />
            </label>
          ) : null}
          {tutar !== sayiYaz(kayit.firmaTutar) || faturaNo !== (kayit.firmaFaturaNo ?? '') ? (
            <button type="button" style={anaDugme} onClick={() => void gonder({ firmaTutar: sayiOku(tutar), firmaFaturaNo: faturaNo })}>Kaydet</button>
          ) : null}
        </div>
      ) : null}
      {cam ? (
        <label style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <input type="checkbox" checked={!!kayit.eskiCamGonderildiAt} disabled={kilitli} onChange={(e) => void gonder({ eskiCamGonderildi: e.target.checked })} />
          Eski cam (inceleme için) firmaya gönderildi {kayit.eskiCamGonderildiAt ? `· ${trTarih(kayit.eskiCamGonderildiAt)}` : ''}
        </label>
      ) : null}
      {kayit.firmaCevabi === 'RET' ? (
        <div style={{ fontSize: 13 }}>
          Firma reddetti. Müşteri yeni ürün alırsa satışı bağlayın:{' '}
          {kayit.yeniSatis ? (
            <b>{kayit.yeniSatis.referansNo ?? kayit.yeniSatis.id.slice(0, 8)} · {tl(kayit.yeniSatis.netTotal)}</b>
          ) : !kilitli ? (
            <span style={{ display: 'inline-flex', gap: 6 }}>
              <input style={{ ...giris, width: 200 }} placeholder="satış no (GVNS-…)" value={ref} onChange={(e) => setRef(e.target.value)} />
              {ref.trim() ? <button type="button" style={dugme} onClick={() => void gonder({ yeniSatisRef: ref.trim() }).then(() => setRef(''))}>Bağla</button> : null}
            </span>
          ) : '—'}
        </div>
      ) : null}
      {hata ? <div style={{ color: '#991b1b', fontSize: 12, marginTop: 6 }}>{hata}</div> : null}
    </div>
  )
}

const ESKI_ISLEM_AD: Record<string, string> = {
  MUSTERIDEN_ALINDI: 'Müşteriden geri alındı (GARANTİ deposuna)',
  FIRMAYA_GONDERILDI: 'Firmaya gönderildi',
  MUSTERIYE_IADE: 'Müşteriye geri verildi',
  FIRMADAN_GERI: 'Firmadan geri geldi',
}

/** 15.12.2026 — Arızalı eski ürün: seçim (kart / barkod / ÜTS ya da elle) + müşteriden al / firmaya gönder / müşteriye geri ver */
function EskiUrunBolumu({ api, kayit, kapali, onDegisti }: { api: AxiosInstance; kayit: ServisSatir; kapali: boolean; onDegisti: (k: ServisSatir) => void }) {
  const e = kayit.eskiUrun
  const [q, setQ] = useState('')
  const [sonuc, setSonuc] = useState<Array<{ productId: number; ad: string; barkod: string | null; lotId: number | null; lotAdi: string | null; uts: string | null }> | null>(null)
  const [elle, setElle] = useState(false)
  const [m, setM] = useState({ marka: '', model: '', renk: '', olcu: '', uts: '' })
  const [firmalar, setFirmalar] = useState<Array<{ id: string; ad: string; kurumNo: string | null }> | null>(null)
  const [firmaId, setFirmaId] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)

  async function calis(fn: () => Promise<{ data: ServisSatir }>) {
    setHata(null); setMesgul(true)
    try { const r = await fn(); onDegisti(r.data) } catch (x: any) { setHata(x?.response?.data?.message ?? 'İşlem yapılamadı') } finally { setMesgul(false) }
  }
  async function ara() {
    setHata(null)
    try { const r = await api.get('/servis/eski-urun-ara', { params: { q } }); setSonuc(r.data) } catch (x: any) { setHata(x?.response?.data?.message ?? 'Aranamadı') }
  }
  async function firmalariGetir() {
    try { const r = await api.get('/servis/uts-firmalar'); setFirmalar(r.data) } catch { setFirmalar([]) }
  }
  function islem(ad: string, body: Record<string, unknown> = {}) {
    const metin: Record<string, string> = {
      MUSTERIDEN_ALINDI: 'Eski ürün müşteriden alındı olarak işaretlensin mi? (GARANTİ deposuna giriş + ÜTS tüketiciden iade)',
      FIRMAYA_GONDERILDI: 'Eski ürün firmaya gönderildi olarak işaretlensin mi? (GARANTİ deposundan çıkış + ÜTS firmaya verme)',
      MUSTERIYE_IADE: 'Eski ürün müşteriye geri verilsin mi? (ÜTS tüketiciye verme)',
    }
    if (!window.confirm(metin[ad])) return
    void calis(() => api.post(`/servis/${kayit.id}/eski-urun/${ad}`, body))
  }

  return (
    <div style={{ background: '#f9fafb', borderRadius: 8, padding: 10, marginBottom: 10 }}>
      <div style={etiket}>Arızalı eski ürün (stok / ÜTS)</div>
      {e.secili ? (
        <div style={{ fontSize: 13, marginBottom: 6 }}>
          <b>{e.ad}</b>{e.manuel ? <span style={{ color: '#92400e' }}> · sistemde kaydı yok (elle yazıldı, stok hareketi yapılmaz)</span> : null}
          {e.uts ? <div style={{ fontSize: 11, color: '#6b7280' }}>ÜTS: {e.uts}</div> : <div style={{ fontSize: 11, color: '#92400e' }}>ÜTS kodu yok — ÜTS bildirimi yapılamaz</div>}
        </div>
      ) : !kapali ? (
        <div style={{ marginBottom: 6 }}>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>Satıştan açıldıysa ürün otomatik bulunur. Değilse ürünü okutun / arayın; sistemde kaydı yoksa elle yazın.</div>
          {!elle ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input style={{ ...giris, maxWidth: 320 }} placeholder="Barkod, ÜTS karekodu ya da ürün adı" value={q} onChange={(x) => setQ(x.target.value)} onKeyDown={(x) => { if (x.key === 'Enter') void ara() }} />
              <button type="button" style={dugme} onClick={() => void ara()}>Ara</button>
              <button type="button" style={dugme} onClick={() => setElle(true)}>Sistemde kaydı yok — elle yaz</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {(['marka', 'model', 'renk', 'olcu'] as const).map((k) => (
                <input key={k} style={{ ...giris, width: 120 }} placeholder={k === 'olcu' ? 'ölçü' : k} value={m[k]} onChange={(x) => setM({ ...m, [k]: x.target.value })} />
              ))}
              <input style={{ ...giris, width: 300 }} placeholder="ÜTS karekodu (okutun)" value={m.uts} onChange={(x) => setM({ ...m, uts: x.target.value })} />
              <button type="button" style={anaDugme} disabled={mesgul} onClick={() => void calis(() => api.put(`/servis/${kayit.id}/eski-urun`, { manuel: { marka: m.marka, model: m.model, renk: m.renk, olcu: m.olcu }, uts: m.uts }))}>Kaydet</button>
              <button type="button" style={dugme} onClick={() => setElle(false)}>Vazgeç</button>
            </div>
          )}
          {sonuc ? (
            <div style={{ marginTop: 6 }}>
              {sonuc.length ? sonuc.map((u) => (
                <button key={`${u.productId}-${u.lotId ?? ''}`} type="button" style={{ ...dugme, margin: '0 6px 6px 0', fontWeight: 500, textAlign: 'left' }}
                  onClick={() => void calis(() => api.put(`/servis/${kayit.id}/eski-urun`, { productId: u.productId, lotId: u.lotId, uts: u.uts }))}>
                  {u.ad}{u.lotAdi ? ` · ${u.lotAdi}` : ''}{u.barkod ? ` · ${u.barkod}` : ''}
                </button>
              )) : <span style={{ fontSize: 12, color: '#6b7280' }}>Bulunamadı — "Sistemde kaydı yok — elle yaz" seçin.</span>}
            </div>
          ) : null}
        </div>
      ) : null}

      <div style={{ fontSize: 12, marginBottom: 6 }}>Durum: <b>{e.durum ? ESKI_ISLEM_AD[e.durum] ?? e.durum : 'Müşteride'}</b></div>
      {!kapali ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {!e.durum ? <button type="button" style={dugme} disabled={mesgul} onClick={() => islem('MUSTERIDEN_ALINDI')}>Müşteriden aldık</button> : null}
          {e.durum === 'MUSTERIDEN_ALINDI' ? (
            <>
              {firmalar === null ? <button type="button" style={dugme} onClick={() => void firmalariGetir()}>Firmaya gönder…</button> : (
                <>
                  <select style={{ ...giris, maxWidth: 260 }} value={firmaId} onChange={(x) => setFirmaId(x.target.value)}>
                    <option value="">ÜTS firması seçin (yoksa ÜTS bildirimi yapılmaz)</option>
                    {firmalar.map((f) => <option key={f.id} value={f.id}>{f.ad}{f.kurumNo ? ` · ${f.kurumNo}` : ''}</option>)}
                  </select>
                  <button type="button" style={dugme} disabled={mesgul} onClick={() => islem('FIRMAYA_GONDERILDI', { disFirmaId: firmaId || null })}>Firmaya gönderildi</button>
                </>
              )}
            </>
          ) : null}
          {e.durum === 'MUSTERIDEN_ALINDI' || e.durum === 'FIRMAYA_GONDERILDI' ? (
            <button type="button" style={dugme} disabled={mesgul} onClick={() => islem('MUSTERIYE_IADE')}>Firma reddetti — müşteriye geri verildi</button>
          ) : null}
        </div>
      ) : null}
      {e.hareketler.length ? (
        <div style={{ fontSize: 11, marginTop: 6 }}>
          {e.hareketler.map((h, i) => (
            <div key={i} style={{ padding: '2px 0', borderBottom: '1px solid #f3f4f6' }}>
              {trTarih(h.at)} · <b>{ESKI_ISLEM_AD[h.islem] ?? h.islem}</b>{h.userAdi ? ` · ${h.userAdi}` : ''}{h.odoo ? ` · Odoo: ${h.odoo}` : ''}{h.uts ? ` · ${h.uts}` : ''}
              {h.hata ? <div style={{ color: '#991b1b', fontWeight: 700 }}>⚠ {h.hata}</div> : null}
            </div>
          ))}
        </div>
      ) : null}
      {hata ? <div style={{ color: '#991b1b', fontSize: 12, marginTop: 6 }}>{hata}</div> : null}
    </div>
  )
}

const YENI_ISLEM_AD: Record<string, string> = {
  FIRMADAN_GELDI: 'Firmadan yeni ürün geldi (GARANTİ deposuna)',
  MUSTERIYE_VERILDI: 'Yeni ürün müşteriye teslim edildi (faturasız, 0 TL)',
}

/** 16.12.2026 — Garanti değişimi: firmanın gönderdiği yeni ürün → GARANTİ deposu → müşteriye faturasız teslim */
function YeniUrunBolumu({ api, kayit, kapali, onDegisti }: { api: AxiosInstance; kayit: ServisSatir; kapali: boolean; onDegisti: (k: ServisSatir) => void }) {
  const y = kayit.yeniUrun!
  const [q, setQ] = useState('')
  const [sonuc, setSonuc] = useState<Array<{ productId: number; ad: string; barkod: string | null; lotId: number | null; lotAdi: string | null; uts: string | null }> | null>(null)
  const [secili, setSecili] = useState<{ productId: number; ad: string } | null>(null)
  const [uts, setUts] = useState('')
  const [firmalar, setFirmalar] = useState<Array<{ id: string; ad: string; kurumNo: string | null }> | null>(null)
  const [firmaId, setFirmaId] = useState('')
  const [hata, setHata] = useState<string | null>(null)
  const [mesgul, setMesgul] = useState(false)

  async function calis(fn: () => Promise<{ data: ServisSatir }>) {
    setHata(null); setMesgul(true)
    try { const r = await fn(); onDegisti(r.data) } catch (x: any) { setHata(x?.response?.data?.message ?? 'İşlem yapılamadı') } finally { setMesgul(false) }
  }
  async function ara() {
    setHata(null)
    try {
      const r = await api.get('/servis/eski-urun-ara', { params: { q } })
      setSonuc(r.data)
      if (!firmalar) { try { const f = await api.get('/servis/uts-firmalar'); setFirmalar(f.data) } catch { setFirmalar([]) } }
    } catch (x: any) { setHata(x?.response?.data?.message ?? 'Aranamadı') }
  }

  return (
    <div style={{ background: '#f0fdf4', borderRadius: 8, padding: 10, marginBottom: 10 }}>
      <div style={etiket}>Garanti değişimi — firmanın gönderdiği yeni ürün</div>
      {y.ad ? (
        <div style={{ fontSize: 13, marginBottom: 6 }}>
          <b>{y.ad}</b>
          {y.uts ? <div style={{ fontSize: 11, color: '#6b7280' }}>ÜTS: {y.uts}</div> : <div style={{ fontSize: 11, color: '#92400e' }}>ÜTS kodu yok — ÜTS bildirimi yapılamaz</div>}
        </div>
      ) : null}
      <div style={{ fontSize: 12, marginBottom: 6 }}>Durum: <b>{y.durum ? YENI_ISLEM_AD[y.durum] ?? y.durum : 'Firmadan bekleniyor'}</b></div>
      {!kapali && !y.durum ? (
        <div style={{ marginBottom: 6 }}>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 4 }}>Firmadan gelen ürünü okutun / arayın; ÜTS karekodunu da okutun. Ürün mağazanın GARANTİ deposuna girer (satış stoğunda görünmez).</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <input style={{ ...giris, maxWidth: 320 }} placeholder="Barkod, ÜTS karekodu ya da ürün adı" value={q} onChange={(x) => setQ(x.target.value)} onKeyDown={(x) => { if (x.key === 'Enter') void ara() }} />
            <button type="button" style={dugme} onClick={() => void ara()}>Ara</button>
          </div>
          {sonuc ? (
            <div style={{ marginTop: 6 }}>
              {sonuc.length ? sonuc.map((u) => (
                <button key={`${u.productId}-${u.lotId ?? ''}`} type="button"
                  style={{ ...dugme, margin: '0 6px 6px 0', fontWeight: secili?.productId === u.productId ? 800 : 500, textAlign: 'left', borderColor: secili?.productId === u.productId ? '#16a34a' : undefined }}
                  onClick={() => { setSecili({ productId: u.productId, ad: u.ad }); if (u.uts && !uts) setUts(u.uts) }}>
                  {u.ad}{u.barkod ? ` · ${u.barkod}` : ''}
                </button>
              )) : <span style={{ fontSize: 12, color: '#6b7280' }}>Bulunamadı — ürünün kartı yoksa önce ürün kartını açtırın.</span>}
            </div>
          ) : null}
          {secili ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <span style={{ fontSize: 12 }}>Seçilen: <b>{secili.ad}</b></span>
              <input style={{ ...giris, width: 300 }} placeholder="Yeni ürünün ÜTS karekodu (okutun)" value={uts} onChange={(x) => setUts(x.target.value)} />
              <select style={{ ...giris, maxWidth: 260 }} value={firmaId} onChange={(x) => setFirmaId(x.target.value)}>
                <option value="">ÜTS firması seçin (yoksa ÜTS alma bildirimi yapılmaz)</option>
                {(firmalar ?? []).map((f) => <option key={f.id} value={f.id}>{f.ad}{f.kurumNo ? ` · ${f.kurumNo}` : ''}</option>)}
              </select>
              <button type="button" style={anaDugme} disabled={mesgul}
                onClick={() => { if (window.confirm(`${secili.ad}\n\nFirmadan gelen yeni ürün GARANTİ deposuna girilsin mi? (ÜTS alma bildirimi otomatik)`)) void calis(() => api.post(`/servis/${kayit.id}/yeni-urun/FIRMADAN_GELDI`, { productId: secili.productId, uts: uts.trim() || null, disFirmaId: firmaId || null })) }}>
                Firmadan geldi — girişi yap
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {!kapali && y.durum === 'FIRMADAN_GELDI' ? (
        <button type="button" style={anaDugme} disabled={mesgul}
          onClick={() => { if (window.confirm('Yeni ürün müşteriye teslim edilsin mi?\n\nFaturasız, 0 TL: satış/fatura oluşmaz, kasa etkilenmez. GARANTİ deposundan düşer, ÜTS tüketiciye verme otomatik.')) void calis(() => api.post(`/servis/${kayit.id}/yeni-urun/MUSTERIYE_VERILDI`, {})) }}>
          Müşteriye teslim et (faturasız, 0 TL)
        </button>
      ) : null}
      {y.hareketler.length ? (
        <div style={{ fontSize: 11, marginTop: 6 }}>
          {y.hareketler.map((h, i) => (
            <div key={i} style={{ padding: '2px 0', borderBottom: '1px solid #f3f4f6' }}>
              {trTarih(h.at)} · <b>{YENI_ISLEM_AD[h.islem] ?? h.islem}</b>{h.userAdi ? ` · ${h.userAdi}` : ''}{h.odoo ? ` · Odoo: ${h.odoo}` : ''}{h.uts ? ` · ${h.uts}` : ''}
              {h.hata ? <div style={{ color: '#991b1b', fontWeight: 700 }}>⚠ {h.hata}</div> : null}
            </div>
          ))}
        </div>
      ) : null}
      {hata ? <div style={{ color: '#991b1b', fontSize: 12, marginTop: 6 }}>{hata}</div> : null}
    </div>
  )
}
