import type { ReceteDetay, ReceteGoz } from '../../utils/ozelSiparisRecete'

/**
 * 16.12.2026 — Siparişteki reçetenin tamamı: DAİMİ / YAKIN / LENS ayrı başlıklarla.
 * Boş takımlar gösterilmez. Hiç veri yoksa hiçbir şey çizmez.
 */
const BASLIK: Record<'daimi' | 'yakin' | 'lens', { ad: string; renk: string; zemin: string; alanlar: (keyof ReceteGoz)[] }> = {
  daimi: { ad: 'DAİMİ (UZAK)', renk: '#1f2937', zemin: '#f3f4f6', alanlar: ['sph', 'cyl', 'aks', 'add', 'pd'] },
  yakin: { ad: 'YAKIN', renk: '#92400e', zemin: '#fffbeb', alanlar: ['sph', 'cyl', 'aks', 'pd'] },
  lens: { ad: 'LENS', renk: '#065f46', zemin: '#ecfdf5', alanlar: ['bc', 'sph', 'cyl', 'aks', 'dia', 'add'] },
}

const ISARETLI: (keyof ReceteGoz)[] = ['sph', 'cyl', 'add']
function fmt(v: string | undefined, alan: keyof ReceteGoz) {
  if (v == null || v === '') return '—'
  const n = Number(v)
  if (!Number.isFinite(n)) return v
  return ISARETLI.includes(alan) ? `${n > 0 ? '+' : ''}${n.toFixed(2)}` : String(n)
}

export function receteDetayVar(d?: ReceteDetay | null): boolean {
  return Boolean(d && (d.daimi || d.yakin || d.lens))
}

export default function ReceteDetayBlok({ detay, kompakt = false }: { detay?: ReceteDetay | null; kompakt?: boolean }) {
  if (!detay || !receteDetayVar(detay)) return null
  const anahtarlar = (['daimi', 'yakin', 'lens'] as const).filter((k) => detay[k])

  if (kompakt) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, color: '#374151' }}>
        {anahtarlar.map((k) => {
          const b = BASLIK[k]
          const g = detay[k]!
          const satir = (goz?: ReceteGoz) => (goz ? b.alanlar.filter((a) => goz[a]).map((a) => `${a.toUpperCase()} ${fmt(goz[a], a)}`).join(' ') : '—')
          return (
            <div key={k}>
              <b style={{ color: b.renk }}>{b.ad}:</b> Sağ {satir(g.sag)} · Sol {satir(g.sol)}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {anahtarlar.map((k) => {
        const b = BASLIK[k]
        const g = detay[k]!
        return (
          <div key={k} style={{ backgroundColor: b.zemin, borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: b.renk, marginBottom: 4 }}>{b.ad}</div>
            <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '2px 6px', color: '#6b7280' }}></th>
                  {b.alanlar.map((a) => <th key={a} style={{ textAlign: 'left', padding: '2px 6px', color: '#6b7280' }}>{a.toUpperCase()}</th>)}
                </tr>
              </thead>
              <tbody>
                {(['sag', 'sol'] as const).map((t) => (
                  <tr key={t}>
                    <td style={{ padding: '2px 6px', fontWeight: 700, color: t === 'sag' ? '#C8102E' : '#1d4ed8' }}>{t === 'sag' ? 'SAĞ' : 'SOL'}</td>
                    {b.alanlar.map((a) => <td key={a} style={{ padding: '2px 6px' }}>{fmt(g[t]?.[a], a)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}
