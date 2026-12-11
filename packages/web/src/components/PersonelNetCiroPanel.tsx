// 11.12.2026 — Kontrol Paneli → Raporlar → "Personel Net Ciro" alt sekmesi.
// Personel satırına tıkla → ana gruplar; ana gruba tıkla → alt gruplar.
// Net ciro = Ciro (KDV dahil) − KDV − Kart POS komisyonu (satış günü) − SGK/Vakıf katkısı. Maliyet yok.
import { Fragment, useEffect, useState } from 'react'
import {
  downloadPersonelNetCiroExcel,
  getPersonelNetCiro,
  type NetCiroTutarlar,
  type PersonelNetCiroRapor,
} from '../api/reports.api'

const RED = '#A32D2D'
const GREEN = '#3B6D11'
const BLUE = '#185FA5'

function para(n: number) {
  return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(n || 0)
}

const TH: React.CSSProperties = { textAlign: 'right', padding: '8px 10px', fontSize: 12, color: '#6b7280', fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid #e5e7eb' }
const TD: React.CSSProperties = { textAlign: 'right', padding: '8px 10px', fontSize: 13, whiteSpace: 'nowrap', borderBottom: '1px solid #f3f4f6' }

function Tutarlar({ t, kalin }: { t: NetCiroTutarlar; kalin?: boolean }) {
  const w = kalin ? 700 : 400
  return (
    <>
      <td style={{ ...TD, fontWeight: w }}>{t.adet}</td>
      <td style={{ ...TD, fontWeight: w }}>{para(t.ciro)}</td>
      <td style={{ ...TD, fontWeight: w }}>{para(t.kdv)}</td>
      <td style={{ ...TD, fontWeight: w }}>{para(t.komisyon)}</td>
      <td style={{ ...TD, fontWeight: w }}>{para(t.sgk)}</td>
      <td style={{ ...TD, fontWeight: 800, color: RED }}>{para(t.net)}</td>
    </>
  )
}

export default function PersonelNetCiroPanel({ start, end, subeSecilebilir }: { start: string; end: string; subeSecilebilir?: boolean }) {
  const [rapor, setRapor] = useState<PersonelNetCiroRapor | null>(null)
  const [subeId, setSubeId] = useState<string | null>(null)
  const [subeler, setSubeler] = useState<{ id: string; kod: string; ad: string }[]>([])
  const [yukleniyor, setYukleniyor] = useState(false)
  const [hata, setHata] = useState<string | null>(null)
  const [acikPersonel, setAcikPersonel] = useState<Set<string>>(new Set())
  const [acikGrup, setAcikGrup] = useState<Set<string>>(new Set())

  useEffect(() => {
    let iptal = false
    setYukleniyor(true)
    setHata(null)
    getPersonelNetCiro(start, end, subeSecilebilir ? subeId : null)
      .then((r) => {
        if (iptal) return
        setRapor(r)
        if (r.subeler?.length) setSubeler(r.subeler)
        if (subeSecilebilir && !subeId) setSubeId(r.sube.id)
      })
      .catch((e) => {
        if (!iptal) {
          setRapor(null)
          setHata(e?.response?.data?.message ?? 'Rapor alınamadı.')
        }
      })
      .finally(() => {
        if (!iptal) setYukleniyor(false)
      })
    return () => {
      iptal = true
    }
  }, [start, end, subeId, subeSecilebilir])

  function degistir(set: Set<string>, key: string, setter: (s: Set<string>) => void) {
    const y = new Set(set)
    if (y.has(key)) y.delete(key)
    else y.add(key)
    setter(y)
  }

  async function excel() {
    try {
      const blob = await downloadPersonelNetCiroExcel(start, end, subeSecilebilir ? subeId : null)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `personel-net-ciro-${rapor?.sube.kod ?? ''}-${start}_${end}.xlsx`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      alert('Excel dışa aktarılamadı.')
    }
  }

  const btn: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: '1px solid #e5e7eb', background: 'white', fontWeight: 600, cursor: 'pointer' }

  return (
    <div>
      {subeSecilebilir && subeler.length ? (
        <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>Mağaza:</span>
          <select value={subeId ?? ''} onChange={(e) => setSubeId(e.target.value)} style={{ padding: 8, borderRadius: 8, border: '1px solid #e5e7eb' }}>
            {subeler.map((s) => (
              <option key={s.id} value={s.id}>
                {s.kod} — {s.ad}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 10 }}>
        Net ciro = Ciro (KDV dahil) − KDV − Kart POS komisyonu − SGK/Vakıf katkısı. Sonradan kartla tahsil edilen açık hesabın komisyonu düşülmez.
        {rapor ? ` · ${rapor.sube.kod} · ${rapor.satisAdedi} satış` : ''}
      </div>

      {yukleniyor ? <div style={{ fontSize: 13, color: '#6b7280', marginBottom: 12 }}>Yükleniyor…</div> : null}
      {hata ? <div style={{ fontSize: 13, color: RED, marginBottom: 12 }}>{hata}</div> : null}

      {rapor ? (
        <div style={{ overflowX: 'auto', background: 'white', border: '1px solid #e5e7eb', borderRadius: 12 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...TH, textAlign: 'left' }}>Personel / Ana grup / Alt grup</th>
                <th style={TH}>Adet</th>
                <th style={TH}>Ciro (KDV dahil)</th>
                <th style={TH}>KDV</th>
                <th style={TH}>Kart komisyonu</th>
                <th style={TH}>SGK / Vakıf</th>
                <th style={TH}>Net ciro</th>
              </tr>
            </thead>
            <tbody>
              {rapor.personeller.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ ...TD, textAlign: 'center', color: '#6b7280' }}>
                    Bu aralıkta satış yok.
                  </td>
                </tr>
              ) : null}
              {rapor.personeller.map((p) => {
                const pAcik = acikPersonel.has(p.userId)
                return (
                  <Fragment key={p.userId}>
                    <tr onClick={() => degistir(acikPersonel, p.userId, setAcikPersonel)} style={{ cursor: 'pointer', background: pAcik ? '#fff5f5' : 'white' }}>
                      <td style={{ ...TD, textAlign: 'left', fontWeight: 700 }}>
                        {pAcik ? '▾' : '▸'} {p.ad} <span style={{ color: '#6b7280', fontWeight: 400, fontSize: 12 }}>({p.satisAdedi} satış)</span>
                      </td>
                      <Tutarlar t={p} kalin />
                    </tr>
                    {pAcik
                      ? p.gruplar.map((g) => {
                          const gKey = `${p.userId}|${g.kategori}`
                          const gAcik = acikGrup.has(gKey)
                          return (
                            <Fragment key={gKey}>
                              <tr onClick={() => degistir(acikGrup, gKey, setAcikGrup)} style={{ cursor: 'pointer', background: '#fafafa' }}>
                                <td style={{ ...TD, textAlign: 'left', paddingLeft: 30, fontWeight: 600, color: BLUE }}>
                                  {gAcik ? '▾' : '▸'} {g.ad}
                                </td>
                                <Tutarlar t={g} />
                              </tr>
                              {gAcik
                                ? g.altlar.map((a) => (
                                    <tr key={`${gKey}|${a.ad}`}>
                                      <td style={{ ...TD, textAlign: 'left', paddingLeft: 56, color: '#374151' }}>{a.ad}</td>
                                      <Tutarlar t={a} />
                                    </tr>
                                  ))
                                : null}
                            </Fragment>
                          )
                        })
                      : null}
                  </Fragment>
                )
              })}
              <tr style={{ background: '#f3f4f6' }}>
                <td style={{ ...TD, textAlign: 'left', fontWeight: 800 }}>TOPLAM ({rapor.satisAdedi} satış)</td>
                <Tutarlar t={rapor.toplam} kalin />
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 12, marginTop: 16 }}>
        <button type="button" onClick={() => void excel()} style={{ ...btn, color: GREEN, borderColor: GREEN }}>
          Excel dışa aktar
        </button>
        <button type="button" onClick={() => window.print()} style={{ ...btn, color: BLUE, borderColor: BLUE }}>
          PDF al
        </button>
      </div>
    </div>
  )
}
