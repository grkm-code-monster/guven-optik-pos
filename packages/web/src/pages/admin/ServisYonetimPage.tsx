// 14.12.2026 — Yönetim › Garanti & İade → Açık Servis Listesi (depo / merkez). Eski GarantiYonetimPage'in yerine.
// Parça / ürün firmadan gelince depo listeyi firma + model ile süzer, kimin olduğunu görür, aşamayı ilerletir.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { adminApi } from './AdminLayout'
import {
  AsamaRozet, ASAMA_AD, ASAMA_SIRA, ServisDetay, TUR_AD, TUR_SIRA, anaDugme, dugme, giris, istenenYazi, kart, tl,
  type ServisSatir,
} from '../../components/servis/ServisOrtak'

const ROLLER = ['ADMIN', 'STORE_MANAGER', 'WAREHOUSE_MANAGER', 'REGIONAL_MANAGER']

function adminKullanici(): { role?: string } | null {
  try {
    const raw = localStorage.getItem('admin-user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export default function ServisYonetimPage() {
  const role = useMemo(() => adminKullanici()?.role, [])
  const [durum, setDurum] = useState<'acik' | 'kapali' | 'hepsi'>('acik')
  const [geciken, setGeciken] = useState(false)
  const [firma, setFirma] = useState('')
  const [q, setQ] = useState('')
  const [branchId, setBranchId] = useState('')
  const [tur, setTur] = useState('')
  const [asamaF, setAsamaF] = useState('')
  const [subeler, setSubeler] = useState<Array<{ id: string; code?: string; name?: string }>>([])
  const [satirlar, setSatirlar] = useState<ServisSatir[]>([])
  const [yukleniyor, setYukleniyor] = useState(false)
  const [hata, setHata] = useState<string | null>(null)
  const [secili, setSecili] = useState<ServisSatir | null>(null)

  useEffect(() => {
    adminApi.get('/admin/branch-list').then((r) => setSubeler(r.data?.data ?? r.data ?? [])).catch(() => setSubeler([]))
  }, [])

  const yukle = useCallback(async () => {
    setYukleniyor(true)
    setHata(null)
    try {
      const r = await adminApi.get('/servis', {
        params: { durum, geciken: geciken ? 1 : undefined, firma: firma.trim() || undefined, q: q.trim() || undefined, branchId: branchId || undefined, tur: tur || undefined },
      })
      setSatirlar(r.data ?? [])
    } catch (e: any) {
      setSatirlar([])
      setHata(e?.response?.data?.message ?? 'Liste alınamadı')
    } finally { setYukleniyor(false) }
  }, [durum, geciken, firma, q, branchId, tur])
  useEffect(() => { void yukle() }, [durum, geciken, branchId, tur]) // eslint-disable-line react-hooks/exhaustive-deps

  const gosterilen = useMemo(() => (asamaF ? satirlar.filter((s) => s.asama === asamaF) : satirlar), [satirlar, asamaF])
  const firmaOneri = useMemo(() => [...new Set(satirlar.map((s) => s.firma).filter(Boolean) as string[])].sort(), [satirlar])
  const ozet = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of satirlar) m.set(s.asama, (m.get(s.asama) ?? 0) + 1)
    return m
  }, [satirlar])

  // 15.12.2026 — firmalardan gelen puan / iade faturası özeti (yüklü listeden; "Hepsi" seçilirse tüm kayıtlar)
  const firmaOzet = useMemo(() => {
    const m = new Map<string, { puan: number; iade: number; adet: number; tutarsiz: number }>()
    for (const s of satirlar) {
      if (s.firmaCevabi !== 'PUAN' && s.firmaCevabi !== 'IADE_FATURASI') continue
      const k = s.firma || '(firma yazılmamış)'
      const o = m.get(k) ?? { puan: 0, iade: 0, adet: 0, tutarsiz: 0 }
      o.adet++
      if (s.firmaTutar === null) o.tutarsiz++
      else if (s.firmaCevabi === 'PUAN') o.puan += s.firmaTutar
      else o.iade += s.firmaTutar
      m.set(k, o)
    }
    return [...m.entries()].sort((a, b) => b[1].puan + b[1].iade - (a[1].puan + a[1].iade))
  }, [satirlar])
  const [ozetAcik, setOzetAcik] = useState(false)

  if (!role || !ROLLER.includes(role)) return <Navigate to="/admin/login" replace />

  return (
    <div style={{ fontFamily: 'var(--font-sans)', display: 'grid', gap: 12 }}>
      <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>Garanti & İade — Açık Servis Listesi</h1>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {ASAMA_SIRA.filter((a) => a !== 'TESLIM_EDILDI').map((a) => (
          <button key={a} type="button" onClick={() => setAsamaF(asamaF === a ? '' : a)}
            style={{ ...dugme, ...(asamaF === a ? { borderColor: '#C8102E', color: '#C8102E' } : {}) }}>
            {ASAMA_AD[a]} <b>{ozet.get(a) ?? 0}</b>
          </button>
        ))}
      </div>

      <div style={{ ...kart, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select style={{ ...giris, maxWidth: 150 }} value={durum} onChange={(e) => setDurum(e.target.value as any)}>
          <option value="acik">Açık kayıtlar</option>
          <option value="kapali">Teslim edilenler</option>
          <option value="hepsi">Hepsi</option>
        </select>
        <input list="servis-firmalar" style={{ ...giris, maxWidth: 200 }} placeholder="Firma" value={firma} onChange={(e) => setFirma(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void yukle() }} />
        <datalist id="servis-firmalar">{firmaOneri.map((f) => <option key={f} value={f} />)}</datalist>
        <input style={{ ...giris, maxWidth: 260 }} placeholder="Model, marka, müşteri, SRV no" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void yukle() }} />
        <select style={{ ...giris, maxWidth: 140 }} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
          <option value="">Tüm mağazalar</option>
          {subeler.map((b) => <option key={b.id} value={b.id}>{b.code ?? b.name}</option>)}
        </select>
        <select style={{ ...giris, maxWidth: 170 }} value={tur} onChange={(e) => setTur(e.target.value)}>
          <option value="">Tüm türler</option>
          {TUR_SIRA.map((t) => <option key={t} value={t}>{TUR_AD[t]}</option>)}
        </select>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, color: '#991b1b', fontWeight: 700 }}>
          <input type="checkbox" checked={geciken} onChange={(e) => setGeciken(e.target.checked)} /> Sadece gecikenler
        </label>
        <button type="button" style={anaDugme} onClick={() => void yukle()}>Ara</button>
      </div>

      {hata ? <div style={{ color: '#991b1b', fontSize: 13 }}>{hata}</div> : null}
      {role !== 'STORE_MANAGER' && firmaOzet.length ? (
        <div style={kart}>
          <button type="button" style={dugme} onClick={() => setOzetAcik(!ozetAcik)}>{ozetAcik ? '▾' : '▸'} Firma puan / iade faturası özeti ({firmaOzet.length} firma)</button>
          {ozetAcik ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
              <thead><tr style={{ textAlign: 'left', color: '#6b7280', fontSize: 12 }}>{['Firma', 'Kayıt', 'Puan', 'İade faturası', 'Toplam', 'Tutarı girilmemiş'].map((h) => <th key={h} style={{ padding: '4px 8px' }}>{h}</th>)}</tr></thead>
              <tbody>
                {firmaOzet.map(([f, o]) => (
                  <tr key={f}>
                    <td style={{ padding: '4px 8px' }}>{f}</td><td style={{ padding: '4px 8px' }}>{o.adet}</td>
                    <td style={{ padding: '4px 8px' }}>{tl(o.puan)}</td><td style={{ padding: '4px 8px' }}>{tl(o.iade)}</td>
                    <td style={{ padding: '4px 8px', fontWeight: 700 }}>{tl(o.puan + o.iade)}</td>
                    <td style={{ padding: '4px 8px', color: o.tutarsiz ? '#991b1b' : undefined }}>{o.tutarsiz || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>Listede görünen kayıtlardan hesaplanır — tüm geçmiş için durumu "Hepsi" seçin.</div>
        </div>
      ) : null}
      {secili ? (
        <ServisDetay key={secili.id} api={adminApi} kayit={secili} merkez={role !== 'STORE_MANAGER'} onKapat={() => setSecili(null)}
          onDegisti={(k) => { setSecili(k); setSatirlar((x) => x.map((y) => (y.id === k.id ? k : y))) }} />
      ) : null}

      <div style={{ ...kart, padding: 0, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: '#6b7280', fontSize: 12 }}>
              {['No', 'Mağaza', 'Müşteri', 'Ürün', 'İstenen', 'Firma', 'Tür', 'Aşama', 'Gün'].map((h) => <th key={h} style={{ padding: '8px 10px', borderBottom: '1px solid #e5e7eb' }}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {gosterilen.map((s) => (
              <tr key={s.id} onClick={() => setSecili(s)} style={{ cursor: 'pointer', background: secili?.id === s.id ? '#fff1f2' : 'white' }}>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', fontWeight: 700, whiteSpace: 'nowrap' }}>{s.no}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.subeKodu ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.musteriAdi ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.urunAdi ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{istenenYazi(s) || (s.aciklama ? s.aciklama.slice(0, 40) : '—')}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}>{s.firma ?? '—'}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', whiteSpace: 'nowrap' }}>{TUR_AD[s.tur] ?? s.tur}</td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6' }}><AsamaRozet asama={s.asama} /></td>
                <td style={{ padding: '7px 10px', borderBottom: '1px solid #f3f4f6', color: s.gecikti ? '#991b1b' : undefined, fontWeight: s.gecikti ? 800 : 400 }}>
                  {s.asama === 'TESLIM_EDILDI' ? '—' : s.gunSayisi}
                </td>
              </tr>
            ))}
            {!gosterilen.length && !yukleniyor ? <tr><td colSpan={9} style={{ padding: 14, color: '#6b7280' }}>Kayıt yok.</td></tr> : null}
            {yukleniyor ? <tr><td colSpan={9} style={{ padding: 14, color: '#6b7280' }}>Yükleniyor…</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}
