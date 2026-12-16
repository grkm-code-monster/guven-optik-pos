import { useMemo, useState } from 'react'
import ReceteDetayBlok, { receteDetayVar } from '../ozel-siparis/ReceteDetayBlok'
import type { ReceteDetay } from '../../utils/ozelSiparisRecete'

/**
 * 14.11.2026 — Ürün Girişi: bekleyen müşteri siparişleri paneli.
 * Fatura satırı müşteriye bağlanınca: satılan ürün otomatik eşleşir, ürün müşterinin mağazasına gider,
 * sipariş "geldi" olur. Bağ yoksa satır normal stok girişidir.
 */

export type SiparisAday = {
  id: string
  musteriAdi: string
  musteriTelefon: string | null
  subeId: string | null
  urunAdi: string
  miktar: number
  gelenAdet: number
  kalan: number
  durum: string
  tedarikciAdi: string | null
  olusturma: string
  satisTemsilcisi: string | null
  optikCam: boolean
  recete: {
    sagSph: number | null; sagCyl: number | null; sagAks: number | null; sagAdd: number | null
    solSph: number | null; solCyl: number | null; solAks: number | null; solAdd: number | null
    /** 16.12.2026 — reçetenin tamamı (Daimi / Yakın / Lens) */
    detay?: ReceteDetay | null
  }
  odooProductId: number | null
  odooTmplId: number | null
  odooUrunAdi: string | null
  odooBarkod: string | null
  /** 19.11.2026 — son 30 günde tamamı gelmiş (bilgi amaçlı, bağlanamaz) */
  geldi?: boolean
  girisNo?: string | null
  girisFaturaNo?: string | null
  girisTarihi?: string | null
}

export type SiparisBag = {
  siparisId: string
  musteriAdi: string
  subeId: string | null
  urunAdi: string
  optikCam: boolean
  /** Ürün eşleşmesi bu bağdan geldiyse bağ kaldırılınca eşleşme de kaldırılır */
  bagdanEslesti: boolean
}

const d2 = (v: number | null) => (v == null ? '' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`)
function receteOzet(r: SiparisAday['recete']): string {
  const sag = [d2(r.sagSph), d2(r.sagCyl)].filter(Boolean).join(' / ')
  const sol = [d2(r.solSph), d2(r.solCyl)].filter(Boolean).join(' / ')
  return [sag ? `Sağ ${sag}${r.sagAdd ? ` add ${d2(r.sagAdd)}` : ''}` : '', sol ? `Sol ${sol}${r.solAdd ? ` add ${d2(r.solAdd)}` : ''}` : ''].filter(Boolean).join(' · ')
}

const fold = (s: string) =>
  (s ?? '').toLocaleUpperCase('tr-TR').replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C')

const btn: React.CSSProperties = { padding: '4px 9px', borderRadius: 6, border: '1px solid #c4b5fd', backgroundColor: 'white', color: '#6d28d9', fontSize: 11, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }

const ESKI_GUN = 90

export default function MusteriSiparisPaneli({
  siparisler,
  yukleniyor,
  hata,
  kullanilan,
  firmaIpucu,
  aktifSatirAdi,
  onSatiraBagla,
  onTumune,
  onYenile,
  onYenidenAc,
  onLensKapat,
}: {
  siparisler: SiparisAday[]
  yukleniyor: boolean
  hata: string | null
  /** bu faturada siparişe bağlanmış adet (siparisId → adet) */
  kullanilan: Map<string, number>
  /** cari / fiziki tedarikçi adı — o firmanın siparişleri üstte */
  firmaIpucu: string
  aktifSatirAdi: string | null
  onSatiraBagla: (s: SiparisAday) => void
  onTumune: (musteriSiparisleri: SiparisAday[]) => void
  onYenile: () => void
  /** 19.11.2026 — yanlış girişe bağlanmış siparişi yeniden aç */
  onYenidenAc?: (s: SiparisAday) => void
  /** 15.12.2026 — eski lens/solüsyon kalemlerini kapat (envanter girişi + teslim edildi) */
  onLensKapat?: (ids: string[]) => void
}) {
  const [acik, setAcik] = useState(true)
  const [ara, setAra] = useState('')
  // 14.12.2026 — 90 günden eski bekleyenler ayrı, kapalı bölümde (aramada açılır)
  const [eskiAcik, setEskiAcik] = useState(false)
  const [simdi] = useState(() => Date.now())
  const [kapatSecili, setKapatSecili] = useState<Set<string>>(new Set())
  const kapatilabilir = (s: SiparisAday) => !!onLensKapat && s.id.startsWith('kalem:')

  // 19.11.2026 — tamamı gelmiş siparişler yalnızca aramada (gri, bağlanamaz) görünür
  const bekleyenler = useMemo(() => siparisler.filter((s) => !s.geldi), [siparisler])
  const liste = useMemo(() => {
    const q = fold(ara).trim()
    const firma = fold(firmaIpucu).split(/\s+/).filter((w) => w.length >= 3)
    const uyar = (s: SiparisAday) => !!s.tedarikciAdi && firma.some((w) => fold(s.tedarikciAdi ?? '').includes(w))
    const uyan = (s: SiparisAday) => !q || fold(`${s.musteriAdi} ${s.urunAdi} ${s.subeId ?? ''} ${s.musteriTelefon ?? ''} ${s.tedarikciAdi ?? ''} ${s.girisNo ?? ''} ${s.girisFaturaNo ?? ''}`).includes(q)
    const acik = bekleyenler
      .filter(uyan)
      .map((s) => ({ s, firma: uyar(s) }))
      .sort((a, b) => Number(b.firma) - Number(a.firma) || b.s.olusturma.localeCompare(a.s.olusturma))
    const gelmis = q ? siparisler.filter((s) => s.geldi && uyan(s)).map((s) => ({ s, firma: false })) : []
    const sinir = simdi - ESKI_GUN * 86400000
    const yeni = acik.filter((x) => new Date(x.s.olusturma).getTime() >= sinir)
    const eski = acik.filter((x) => new Date(x.s.olusturma).getTime() < sinir)
    return { yeni: [...yeni, ...gelmis], eski }
  }, [siparisler, bekleyenler, ara, firmaIpucu, simdi])
  const eskiGoster = eskiAcik || !!ara.trim()

  const musteriGrubu = (s: SiparisAday) =>
    bekleyenler.filter((x) => fold(x.musteriAdi) === fold(s.musteriAdi) && x.subeId === s.subeId)

  return (
    <div style={{ border: '2px solid #c4b5fd', borderRadius: 12, backgroundColor: '#faf5ff', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', cursor: 'pointer' }} onClick={() => setAcik((x) => !x)}>
        <b style={{ fontSize: 13, color: '#5b21b6' }}>👤 Bekleyen müşteri siparişleri ({bekleyenler.length})</b>
        <span style={{ fontSize: 11, color: '#6b7280' }}>
          {aktifSatirAdi ? <>Seçili satır: <b style={{ color: '#1a1a2e' }}>{aktifSatirAdi}</b> — aşağıdan müşteriyi seçin</> : 'Bir satırda "👤 Kime?" deyin, sonra müşteriyi seçin. Bağlanmayan satır normal stok girişidir.'}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 12 }}>{acik ? '▾' : '▸'}</span>
      </div>
      {acik ? (
        <div style={{ padding: '0 14px 12px' }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <input
              value={ara}
              onChange={(e) => setAra(e.target.value)}
              placeholder="Müşteri, ürün, mağaza, telefon ara… (son 30 günde gelmiş olanlar da aranır)"
              style={{ flex: 1, padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 12 }}
            />
            <button type="button" style={btn} onClick={onYenile}>↻</button>
          </div>
          {hata ? <div style={{ fontSize: 12, color: '#991b1b', marginBottom: 6 }}>{hata}</div> : null}
          {yukleniyor ? <div style={{ fontSize: 12, color: '#6b7280' }}>Siparişler okunuyor…</div> : null}
          <div style={{ maxHeight: 300, overflowY: 'auto', backgroundColor: 'white', borderRadius: 8, border: '1px solid #ede9fe' }}>
            {(() => {
              const satir = ({ s, firma }: { s: SiparisAday; firma: boolean }, eskiMi = false) => {
              if (s.geldi) {
                const t = s.girisTarihi ? new Date(s.girisTarihi).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
                return (
                  <div key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 10px', borderBottom: '1px solid #f3f4f6', backgroundColor: '#f9fafb' }}>
                    <div style={{ flex: 1, minWidth: 0, opacity: 0.75 }}>
                      <div style={{ fontSize: 12 }}>
                        <b>{s.musteriAdi}</b> · 🏪 {s.subeId ?? '—'}
                        <span style={{ marginLeft: 6, fontSize: 10, color: '#047857', fontWeight: 800 }}>✅ DAHA ÖNCE GELDİ OLARAK GİRİLDİ</span>
                      </div>
                      <div style={{ fontSize: 11, color: '#374151' }}>{s.urunAdi}</div>
                      <div style={{ fontSize: 11, color: '#047857' }}>
                        {t} · {s.girisNo ?? 'ürün girişi'}{s.girisFaturaNo ? ` · fatura ${s.girisFaturaNo}` : ' · faturasız'} ile {s.gelenAdet}/{s.miktar} adet bu siparişe bağlandı
                      </div>
                      <div style={{ fontSize: 10, color: '#6b7280' }}>Aynı ürün ise tekrar girmeyin. O giriş yanlış bağlandıysa "Yeniden aç" deyin.</div>
                    </div>
                    {onYenidenAc ? (
                      <div style={{ textAlign: 'right' }}>
                        <button type="button" style={{ ...btn, borderColor: '#fca5a5', color: '#991b1b' }} onClick={() => onYenidenAc(s)}>↺ Yeniden aç</button>
                      </div>
                    ) : null}
                  </div>
                )
              }
              const kul = kullanilan.get(s.id) ?? 0
              const kalan = s.kalan - kul
              const grup = musteriGrubu(s)
              return (
                <div key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 10px', borderBottom: '1px solid #f3f4f6', opacity: kalan > 0 ? 1 : 0.5 }}>
                  {eskiMi && kapatilabilir(s) ? (
                    <input type="checkbox" title="Kapatmak için seç" style={{ marginTop: 3 }} checked={kapatSecili.has(s.id)}
                      onChange={(e) => setKapatSecili((x) => { const y = new Set(x); if (e.target.checked) y.add(s.id); else y.delete(s.id); return y })} />
                  ) : null}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12 }}>
                      <b>{s.musteriAdi}</b> · 🏪 {s.subeId ?? '—'} · {new Date(s.olusturma).toLocaleDateString('tr-TR')}
                      {firma ? <span style={{ marginLeft: 6, fontSize: 10, color: '#059669', fontWeight: 800 }}>bu firmaya verilmiş</span> : null}
                      {s.tedarikciAdi && !firma ? <span style={{ marginLeft: 6, fontSize: 10, color: '#6b7280' }}>firma: {s.tedarikciAdi}</span> : null}
                    </div>
                    <div style={{ fontSize: 11, color: '#374151' }}>
                      {s.urunAdi}
                      {!s.odooTmplId ? <span style={{ marginLeft: 6, color: '#b45309' }}>(Odoo karşılığı yok — ürünü elle seçin)</span> : null}
                    </div>
                    {receteDetayVar(s.recete.detay)
                      ? <div style={{ marginTop: 2 }}><ReceteDetayBlok detay={s.recete.detay} kompakt /></div>
                      : s.optikCam && receteOzet(s.recete) ? <div style={{ fontSize: 11, color: '#6d28d9' }}>{receteOzet(s.recete)}</div> : null}
                  </div>
                  <div style={{ textAlign: 'right', fontSize: 11, whiteSpace: 'nowrap' }}>
                    <div>kalan <b>{Math.max(0, kalan)}</b>/{s.miktar}</div>
                    <div style={{ display: 'flex', gap: 4, marginTop: 3, justifyContent: 'flex-end' }}>
                      <button type="button" style={{ ...btn, opacity: aktifSatirAdi && kalan > 0 ? 1 : 0.4 }} disabled={!aktifSatirAdi || kalan <= 0} onClick={() => onSatiraBagla(s)}>
                        Satıra bağla
                      </button>
                      <button type="button" style={btn} title="Bağlanmamış tüm satırları bu müşterinin siparişlerine sırayla dağıt" onClick={() => onTumune(grup)}>
                        Tüm satırlar
                      </button>
                    </div>
                  </div>
                </div>
              )
              }
              return (
                <>
                  {liste.yeni.map((x) => satir(x))}
                  {liste.eski.length ? (
                    <div
                      style={{ padding: '7px 10px', fontSize: 12, fontWeight: 700, color: '#92400e', backgroundColor: '#fffbeb', borderBottom: '1px solid #fde68a', cursor: 'pointer' }}
                      onClick={() => setEskiAcik((x) => !x)}
                    >
                      {eskiGoster ? '▾' : '▸'} {ESKI_GUN} günden eski bekleyenler ({liste.eski.length}) — yanlışlıkla siparişte kalmış olabilir, kontrol edin
                    </div>
                  ) : null}
                  {eskiGoster && onLensKapat && liste.eski.some((x) => kapatilabilir(x.s)) ? (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', backgroundColor: '#fffbeb', borderBottom: '1px solid #fde68a', fontSize: 11 }}>
                      <button type="button" style={btn} onClick={() => setKapatSecili(new Set(liste.eski.filter((x) => kapatilabilir(x.s)).map((x) => x.s.id)))}>Tümünü seç</button>
                      <button type="button" style={btn} onClick={() => setKapatSecili(new Set())}>Temizle</button>
                      <button type="button" style={{ ...btn, borderColor: '#f59e0b', color: '#92400e', opacity: kapatSecili.size ? 1 : 0.4 }} disabled={!kapatSecili.size}
                        onClick={() => { onLensKapat([...kapatSecili]); setKapatSecili(new Set()) }}>
                        ✔ Seçilenleri kapat ({kapatSecili.size})
                      </button>
                      <span style={{ color: '#6b7280' }}>Lens / solüsyon: envanter girişi + teslim edildi. Önce ne yapılacağı gösterilir.</span>
                    </div>
                  ) : null}
                  {eskiGoster ? liste.eski.map((x) => satir(x, true)) : null}
                </>
              )
            })()}
            {!liste.yeni.length && !liste.eski.length && !yukleniyor ? <div style={{ fontSize: 12, color: '#6b7280', padding: 10 }}>Bekleyen müşteri siparişi yok.</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
