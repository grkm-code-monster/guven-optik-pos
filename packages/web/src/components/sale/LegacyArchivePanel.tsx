import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  getLegacyCustomerDetail,
  promoteLegacyCustomer,
  searchLegacyCustomers,
  type LegacyCustomerDetail,
  type LegacyCustomerSearchHit,
  type LegacyPrescription,
  type LegacySale,
} from '../../api/customers.api'

function formatDate(v: string | Date | null | undefined) {
  if (!v) return '-'
  return new Date(v).toLocaleDateString('tr-TR')
}

function formatMoney(v: unknown) {
  const n = Number(v)
  if (Number.isNaN(n)) return '-'
  return `${n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`
}

type LegacyArchiveSearchProps = {
  query: string
  enabled: boolean
  onPromoted: (customer: any) => void
  onError?: (message: string) => void
}

export function LegacyArchiveSearchResults({
  query,
  enabled,
  onPromoted,
  onError,
}: LegacyArchiveSearchProps) {
  const [legacyResults, setLegacyResults] = useState<LegacyCustomerSearchHit[]>([])
  const [legacyLoading, setLegacyLoading] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [detailById, setDetailById] = useState<Record<string, LegacyCustomerDetail>>({})
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null)
  const [promoteLoadingId, setPromoteLoadingId] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<{
    legacyId: string
    mevcutMusteri: { id: string; name: string; phone: string; identityNo?: string | null }
  } | null>(null)

  useEffect(() => {
    if (!enabled) {
      setLegacyResults([])
      setExpandedId(null)
      setDuplicate(null)
      return
    }
    const t = setTimeout(() => {
      setLegacyLoading(true)
      searchLegacyCustomers(query.trim())
        .then(setLegacyResults)
        .catch((e: any) => onError?.(e?.response?.data?.message ?? 'Arşiv araması başarısız'))
        .finally(() => setLegacyLoading(false))
    }, 300)
    return () => clearTimeout(t)
  }, [query, enabled, onError])

  async function loadDetail(id: string) {
    if (detailById[id]) return detailById[id]
    setDetailLoadingId(id)
    try {
      const detail = await getLegacyCustomerDetail(id)
      setDetailById((prev) => ({ ...prev, [id]: detail }))
      return detail
    } finally {
      setDetailLoadingId(null)
    }
  }

  async function toggleDetail(id: string) {
    if (expandedId === id) {
      setExpandedId(null)
      return
    }
    setExpandedId(id)
    await loadDetail(id)
  }

  async function handlePromote(legacyId: string, opts?: { force?: boolean; mevcutMusteriId?: string }) {
    setPromoteLoadingId(legacyId)
    setDuplicate(null)
    try {
      const res = await promoteLegacyCustomer(legacyId, opts)
      if (res.possibleDuplicate && res.mevcutMusteri) {
        setDuplicate({ legacyId, mevcutMusteri: res.mevcutMusteri })
        return
      }
      if (res.customer) {
        onPromoted(res.customer)
      }
    } catch (e: any) {
      onError?.(e?.response?.data?.message ?? 'Güncel kayda dönüştürme başarısız')
    } finally {
      setPromoteLoadingId(null)
    }
  }

  if (!enabled) return null

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: '#92400e', marginBottom: 8 }}>
        📜 SİBER OPTİK ARŞİVİ
      </div>
      {legacyLoading ? (
        <div style={{ fontSize: 13, color: '#6b7280' }}>Arşivde aranıyor...</div>
      ) : legacyResults.length === 0 ? (
        <div style={{ fontSize: 13, color: '#6b7280' }}>Arşivde de sonuç bulunamadı.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {legacyResults.map((row) => {
            const expanded = expandedId === row.id
            const detail = detailById[row.id]
            return (
              <div
                key={row.id}
                style={{
                  border: '1px solid #fcd34d',
                  borderRadius: 10,
                  padding: '10px 12px',
                  backgroundColor: '#fffbeb',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 800, fontSize: 14, color: '#111' }}>{row.name}</span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 800,
                          color: '#92400e',
                          background: '#fef3c7',
                          borderRadius: 999,
                          padding: '2px 8px',
                        }}
                      >
                        ARŞİV KAYDI
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>{row.telefon || 'Telefon yok'}</div>
                    <div style={{ fontSize: 11, color: '#78716c', marginTop: 4 }}>
                      {row.kaynakSube ? `${row.kaynakSube} · ` : ''}
                      {row.saleCount} satış
                      {row.lastSaleAt ? ` · son: ${formatDate(row.lastSaleAt)}` : ''}
                      {row.prescriptionCount ? ` · ${row.prescriptionCount} reçete` : ''}
                      {row.kartSayisi && row.kartSayisi > 1 ? ` · ${row.kartSayisi} kart birleşik` : ''}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => void toggleDetail(row.id)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid #e5e7eb',
                      background: 'white',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {expanded ? 'Detayı gizle' : 'Detayları gör'}
                  </button>
                  <button
                    type="button"
                    disabled={promoteLoadingId === row.id}
                    onClick={() => void handlePromote(row.id)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: 'none',
                      background: '#C8102E',
                      color: 'white',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: 'pointer',
                      opacity: promoteLoadingId === row.id ? 0.7 : 1,
                    }}
                  >
                    {promoteLoadingId === row.id ? 'Ekleniyor...' : 'Güncel müşteri olarak ekle'}
                  </button>
                </div>

                {expanded ? (
                  <div style={{ marginTop: 10, borderTop: '1px solid #fde68a', paddingTop: 10 }}>
                    {detailLoadingId === row.id ? (
                      <div style={{ fontSize: 12, color: '#6b7280' }}>Detay yükleniyor...</div>
                    ) : detail ? (
                      <LegacyArchiveDetailView detail={detail} compact />
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      {duplicate ? (
        <div
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 10,
            border: '1px solid #fca5a5',
            background: '#fef2f2',
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 13, color: '#991b1b', marginBottom: 6 }}>
            Olası mükerrer kayıt
          </div>
          <div style={{ fontSize: 13, color: '#7f1d1d', marginBottom: 10 }}>
            {duplicate.mevcutMusteri.name} ({duplicate.mevcutMusteri.phone}) zaten sistemde kayıtlı.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={promoteLoadingId === duplicate.legacyId}
              onClick={() =>
                void handlePromote(duplicate.legacyId, { mevcutMusteriId: duplicate.mevcutMusteri.id })
              }
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #991b1b',
                background: 'white',
                color: '#991b1b',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Mevcut kayda bağla
            </button>
            <button
              type="button"
              disabled={promoteLoadingId === duplicate.legacyId}
              onClick={() => void handlePromote(duplicate.legacyId, { force: true })}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: 'none',
                background: '#991b1b',
                color: 'white',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Yine de yeni kayıt aç
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function sayiVar(v: unknown) {
  return v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v))
}

function derece(v: unknown) {
  if (!sayiVar(v)) return '–'
  const n = Number(v)
  const t = Math.abs(n).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return n > 0 ? `+${t}` : n < 0 ? `-${t}` : t
}

function metin(v: unknown) {
  if (v === null || v === undefined || String(v).trim() === '') return '–'
  return String(v)
}

const GRUP_ETIKET: Record<string, string> = {
  OPTİK: 'ÇERÇEVE',
  GÜNEŞ: 'GÜNEŞ',
  CAM: 'CAM',
  'LENS OPTİK': 'LENS',
  'LENS ESTETİK': 'RENKLİ LENS',
  SOLÜSYON: 'SOLÜSYON',
  'YARDIMCI MALZEME': 'AKSESUAR',
}

const hucre: CSSProperties = { padding: '3px 6px', borderBottom: '1px solid #f3f4f6', textAlign: 'center', whiteSpace: 'nowrap' }
const baslikHucre: CSSProperties = { ...hucre, fontWeight: 800, color: '#6b7280', fontSize: 10 }

function receteDolu(rx: LegacyPrescription, yakin: boolean) {
  const alan = yakin
    ? [rx.near_r_sph, rx.near_r_cyl, rx.near_r_aks, rx.near_r_add, rx.near_l_sph, rx.near_l_cyl, rx.near_l_aks, rx.near_l_add, rx.yakinCam]
    : [rx.r_sph, rx.r_cyl, rx.r_aks, rx.r_add, rx.l_sph, rx.l_cyl, rx.l_aks, rx.l_add, rx.uzakCam]
  return alan.some((v) => v !== null && v !== undefined && v !== '' && Number(v) !== 0)
}

function ReceteTablosu({ rx }: { rx: LegacyPrescription }) {
  const satirlar: Array<[string, unknown, unknown, unknown, unknown, unknown, unknown]> = []
  if (receteDolu(rx, false)) {
    satirlar.push(['Uzak  Sağ', rx.r_sph, rx.r_cyl, rx.r_aks, rx.r_add, rx.r_pd, rx.r_yukseklik])
    satirlar.push(['Uzak  Sol', rx.l_sph, rx.l_cyl, rx.l_aks, rx.l_add, rx.l_pd, rx.l_yukseklik])
  }
  if (receteDolu(rx, true)) {
    satirlar.push(['Yakın Sağ', rx.near_r_sph, rx.near_r_cyl, rx.near_r_aks, rx.near_r_add, rx.near_r_pd, null])
    satirlar.push(['Yakın Sol', rx.near_l_sph, rx.near_l_cyl, rx.near_l_aks, rx.near_l_add, rx.near_l_pd, null])
  }
  const ek = [
    rx.resmi ? 'Resmi (SGK) reçete' : null,
    rx.uzakCam ? `Uzak cam: ${rx.uzakCam}` : null,
    rx.yakinCam ? `Yakın cam: ${rx.yakinCam}` : null,
    rx.doktor ? `Doktor: ${rx.doktor}` : null,
    rx.hastane ? `Hastane: ${rx.hastane}` : null,
    rx.eReceteNo ? `e-Reçete: ${rx.eReceteNo}` : null,
  ].filter(Boolean)
  return (
    <div>
      {satirlar.length > 0 ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 11, color: '#111' }}>
            <thead>
              <tr>
                <th style={{ ...baslikHucre, textAlign: 'left' }}></th>
                <th style={baslikHucre}>SPH</th>
                <th style={baslikHucre}>CYL</th>
                <th style={baslikHucre}>AKS</th>
                <th style={baslikHucre}>ADD</th>
                <th style={baslikHucre}>PD</th>
                <th style={baslikHucre}>YÜKS.</th>
              </tr>
            </thead>
            <tbody>
              {satirlar.map((r) => (
                <tr key={r[0]}>
                  <td style={{ ...hucre, textAlign: 'left', fontWeight: 700 }}>{r[0]}</td>
                  <td style={hucre}>{derece(r[1])}</td>
                  <td style={hucre}>{derece(r[2])}</td>
                  <td style={hucre}>{sayiVar(r[3]) && Number(r[3]) !== 0 ? `${r[3]}°` : '–'}</td>
                  <td style={hucre}>{sayiVar(r[4]) && Number(r[4]) !== 0 ? derece(r[4]) : '–'}</td>
                  <td style={hucre}>{metin(r[5])}</td>
                  <td style={hucre}>{metin(r[6])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {ek.length ? <div style={{ fontSize: 11, color: '#4b5563', marginTop: 4 }}>{ek.join(' · ')}</div> : null}
    </div>
  )
}

function BolumBaslik({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: 10, fontWeight: 900, color: '#6b7280', letterSpacing: 0.5, margin: '8px 0 4px' }}>{children}</div>
}

function SatisKarti({ sale, cokKart }: { sale: LegacySale; cokKart: boolean }) {
  const iade = sale.tip === 'IADE'
  const hizmet = sale.tip === 'HIZMET'
  const isaret = iade ? -1 : 1
  const odemeler = sale.payments ?? []
  const kalan = Number(sale.kalanBorc ?? 0)
  const baslik = [
    formatDate(sale.tarih),
    sale.subeAdi || (sale.subeKodu ? `Şube ${sale.subeKodu}` : null),
    sale.belgeNo ? `Belge ${sale.belgeNo}` : null,
    sale.saticiAdi ? `Satıcı: ${sale.saticiAdi}` : null,
  ].filter(Boolean)
  return (
    <div
      style={{
        border: `1px solid ${iade ? '#fca5a5' : '#e5e7eb'}`,
        borderRadius: 10,
        padding: 10,
        background: iade ? '#fef2f2' : 'white',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: '#111' }}>
          {iade ? <span style={{ color: '#b91c1c' }}>İADE · </span> : null}
          {hizmet ? <span style={{ color: '#1d4ed8' }}>HİZMET / ATÖLYE · </span> : null}
          {baslik.join(' · ')}
        </div>
        <div style={{ fontSize: 13, fontWeight: 900, color: iade ? '#b91c1c' : '#111' }}>
          {formatMoney(isaret * Number(sale.toplamTutar ?? 0))}
        </div>
      </div>
      {cokKart && sale.kartAdi ? <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 2 }}>Kart: {sale.kartAdi}</div> : null}

      {sale.items.length > 0 ? (
        <>
          <BolumBaslik>ÜRÜNLER</BolumBaslik>
          {sale.items.map((item) => (
            <div key={item.id} style={{ display: 'flex', gap: 8, fontSize: 11, color: '#374151', padding: '2px 0', alignItems: 'baseline' }}>
              <span style={{ minWidth: 64, fontSize: 9, fontWeight: 800, color: '#92400e' }}>
                {item.grup ? GRUP_ETIKET[item.grup] ?? item.grup : ''}
              </span>
              <span style={{ flex: 1 }}>{item.urunAdi || 'Ürün'}</span>
              <span style={{ whiteSpace: 'nowrap' }}>{Number(item.miktar ?? 1)} ad</span>
              <span style={{ whiteSpace: 'nowrap', minWidth: 80, textAlign: 'right' }}>
                {formatMoney(isaret * Number(item.tutar ?? (Number(item.fiyat ?? 0) * Number(item.miktar ?? 1))))}
              </span>
            </div>
          ))}
          {Number(sale.iskontoToplam ?? 0) > 0 ? (
            <div style={{ fontSize: 10, color: '#6b7280', textAlign: 'right', marginTop: 2 }}>
              (indirim uygulanmış fiyatlar)
            </div>
          ) : null}
        </>
      ) : null}

      {sale.notlar ? (
        <>
          <BolumBaslik>NOT</BolumBaslik>
          <div style={{ fontSize: 11, color: '#374151', whiteSpace: 'pre-wrap' }}>{sale.notlar}</div>
        </>
      ) : null}

      {sale.recete ? (
        <>
          <BolumBaslik>REÇETE</BolumBaslik>
          <ReceteTablosu rx={sale.recete} />
        </>
      ) : null}

      {odemeler.length > 0 ? (
        <>
          <BolumBaslik>ÖDEMELER</BolumBaslik>
          {odemeler.map((o) => {
            const acik = Number(o.kalan ?? 0)
            return (
              <div key={o.id} style={{ display: 'flex', gap: 8, fontSize: 11, color: '#374151', padding: '2px 0', alignItems: 'baseline' }}>
                <span style={{ flex: 1 }}>
                  {o.sonradan ? `${formatDate(o.tarih)} · Sonradan tahsilat · ` : ''}
                  {o.tur}
                  {o.sonradan && o.kapattigiTur ? ` (${o.kapattigiTur.toLocaleLowerCase('tr-TR')} kapanışı)` : ''}
                  {o.vadeTarih && !o.sonradan ? ` · vade ${formatDate(o.vadeTarih)}` : ''}
                  {acik > 0 ? <span style={{ color: '#b91c1c', fontWeight: 700 }}> · açık {formatMoney(acik)}</span> : null}
                </span>
                <span style={{ whiteSpace: 'nowrap', minWidth: 80, textAlign: 'right', color: Number(o.tutar) < 0 ? '#b91c1c' : '#111' }}>
                  {formatMoney(o.tutar)}
                </span>
              </div>
            )
          })}
        </>
      ) : null}

      {kalan > 0 ? (
        <div style={{ marginTop: 6, fontSize: 12, fontWeight: 900, color: '#b91c1c', textAlign: 'right' }}>
          Kalan borç: {formatMoney(kalan)}
        </div>
      ) : null}
    </div>
  )
}

export function LegacyArchiveDetailView({
  detail,
  compact = false,
}: {
  detail: LegacyCustomerDetail
  compact?: boolean
}) {
  const kartlar = detail.kartlar ?? []
  const cokKart = kartlar.length > 1
  const borc = Number(detail.toplamKalanBorc ?? 0)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {!compact ? (
        <div style={{ fontSize: 13, color: '#444' }}>
          <div><strong>Ad Soyad:</strong> {detail.name}</div>
          <div><strong>Telefon:</strong> {detail.telefon || '-'}</div>
          <div><strong>TC:</strong> {detail.tcKimlikNo || '-'}</div>
          <div><strong>Şube:</strong> {detail.kaynakSube || '-'}</div>
          <div><strong>Adres:</strong> {detail.adres || '-'}</div>
        </div>
      ) : null}

      {cokKart ? (
        <div style={{ fontSize: 11, color: '#78716c', background: '#fafaf9', border: '1px solid #e7e5e4', borderRadius: 8, padding: '6px 8px' }}>
          Bu kişinin Siber'de {kartlar.length} kartı var, hepsi birlikte gösteriliyor:{' '}
          {kartlar.map((k) => `${k.name}${k.kaynakSube ? ` (${k.kaynakSube})` : ''}`).join(', ')}
        </div>
      ) : null}

      {borc > 0 ? (
        <div style={{ fontSize: 13, fontWeight: 900, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '8px 10px' }}>
          Siber kaydına göre kapanmamış borç: {formatMoney(borc)}
          <div style={{ fontSize: 10, fontWeight: 600, color: '#7f1d1d', marginTop: 2 }}>
            Teslimde ödenecek / açık hesap olarak yazılıp Siber'de kapatılmamış tutar. Ödendiyse Siber'e işlenmemiş olabilir.
          </div>
        </div>
      ) : null}

      <div>
        <div style={{ fontSize: 11, fontWeight: 800, color: '#6b7280', marginBottom: 6 }}>SATIŞ GEÇMİŞİ</div>
        {detail.sales.length === 0 ? (
          <div style={{ fontSize: 12, color: '#6b7280' }}>Satış kaydı yok</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {detail.sales.map((sale) => (
              <SatisKarti key={sale.id} sale={sale} cokKart={cokKart} />
            ))}
          </div>
        )}
      </div>

      {detail.prescriptions.length > 0 ? (
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#6b7280', marginBottom: 6 }}>SADECE REÇETE (satışsız ölçümler)</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {detail.prescriptions.map((rx) => (
              <div key={rx.id} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 8, background: 'white' }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#111', marginBottom: 4 }}>{formatDate(rx.tarih)}</div>
                <ReceteTablosu rx={rx} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function LegacyArchiveHistorySection({ legacyCustomerId }: { legacyCustomerId: string }) {
  const [detail, setDetail] = useState<LegacyCustomerDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    setError(null)
    getLegacyCustomerDetail(legacyCustomerId)
      .then(setDetail)
      .catch((e: any) => setError(e?.response?.data?.message ?? 'Geçmiş kayıtlar yüklenemedi'))
      .finally(() => setLoading(false))
  }, [legacyCustomerId])

  return (
    <div style={{ marginTop: 20, borderTop: '1px solid #e5e7eb', paddingTop: 16 }}>
      <div style={{ fontSize: 15, fontWeight: 900, color: '#1a1a2e', marginBottom: 12 }}>📜 Geçmiş Kayıtlar</div>
      {loading ? <div style={{ fontSize: 13, color: '#6b7280' }}>Yükleniyor...</div> : null}
      {error ? <div style={{ fontSize: 13, color: '#991b1b' }}>{error}</div> : null}
      {detail ? <LegacyArchiveDetailView detail={detail} /> : null}
    </div>
  )
}
