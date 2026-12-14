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
}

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
}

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
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 12, color: '#6b7280', whiteSpace: 'nowrap' }}>Firma</span>
        <input style={{ ...giris, maxWidth: 260 }} value={firma} onChange={(e) => setFirma(e.target.value)} disabled={kapali && !merkez} />
        {firma !== (kayit.firma ?? '') ? <button type="button" style={dugme} onClick={() => void firmaKaydet()}>Kaydet</button> : null}
      </div>

      {!kapali || merkez ? (
        <div style={{ background: '#f9fafb', borderRadius: 8, padding: 10, marginBottom: 10 }}>
          <div style={etiket}>Firma cevabı</div>
          <div>
            {Object.keys(FIRMA_CEVAP_AD).map((k) => (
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
