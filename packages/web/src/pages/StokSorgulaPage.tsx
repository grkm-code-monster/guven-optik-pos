import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AxiosInstance } from 'axios'
import { apiClient } from '../api/client'
import { adminApi } from './admin/AdminLayout'
import { useAuthStore } from '../store/auth.store'
import FiyatDegisenUrunlerTab from '../components/stok/FiyatDegisenUrunlerTab'
import { trIncludes } from '../utils/turkishSearch'

export const PRIMARY = '#c0392b'

const CATEGORIES = [
  'Optik Cam',
  'Lens / Kontakt',
  'Çerçeve',
  'Güneş Gözlüğü',
  'Aksesuar',
  'Diğer',
] as const

type CategoryLabel = (typeof CATEGORIES)[number]

type OdooLocation = {
  id: number
  name: string
  complete_name?: string
}

type StockLocationRow = {
  quantId: number
  locationId: number | null
  locationName: string
  quantity: number
  reservedQuantity: number
  lotNo?: string
  utsKodu?: string
  /** aranan lot / UTS karekodu bu satır */
  eslesen?: boolean
}

type StockGroupRow = {
  productId: number
  productName: string
  categName: string | null
  model?: string | null
  renk?: string | null
  nitelik?: string | null
  barkod?: string | null
  lotEslesti?: boolean
  totalQuantity: number
  totalReserved: number
  locations: StockLocationRow[]
}

export function AccordionSection({
  title,
  open,
  onToggle,
  children,
}: {
  title: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div style={{ borderBottom: '1px solid #e5e7eb' }}>
      <button
        type="button"
        onClick={onToggle}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '10px 0',
          border: 'none',
          background: 'none',
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 800,
          color: PRIMARY,
          textAlign: 'left',
          letterSpacing: '0.04em',
        }}
      >
        <span style={{ width: 14 }}>{open ? '∨' : '›'}</span>
        {title}
      </button>
      {open ? <div style={{ paddingBottom: 12 }}>{children}</div> : null}
    </div>
  )
}

export function StockQueryPanel({ variant = 'pos' }: { variant?: 'pos' | 'admin' }) {
  const isAdmin = variant === 'admin'
  const api: AxiosInstance = isAdmin ? adminApi : apiClient

  const [locations, setLocations] = useState<OdooLocation[]>([])
  const [locationId, setLocationId] = useState('')
  const [search, setSearch] = useState('')
  const [modelSearch, setModelSearch] = useState('')
  const [selectedCategories, setSelectedCategories] = useState<CategoryLabel[]>([])
  const [onlyInStock, setOnlyInStock] = useState(true)
  const [includeReserved, setIncludeReserved] = useState(false)
  const [rows, setRows] = useState<StockGroupRow[]>([])
  const [truncated, setTruncated] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set())
  const [loadingLoc, setLoadingLoc] = useState(true)
  const [loadingStock, setLoadingStock] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searched, setSearched] = useState(false)

  const [openSections, setOpenSections] = useState({
    arama: true,
    sube: true,
    kategori: true,
    diger: true,
  })

  useEffect(() => {
    setLoadingLoc(true)
    api
      .get('/admin/branches', { params: { aktif: 1 } })
      .then((res) => {
        const data: OdooLocation[] = res.data?.data ?? []
        setLocations(data)
      })
      .catch((e: any) => {
        setError(e?.response?.data?.message ?? e?.response?.data?.error ?? 'Lokasyonlar yüklenemedi')
      })
      .finally(() => setLoadingLoc(false))
  }, [api])

  const locationOptions = useMemo(() => {
    return [...locations].sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }))
  }, [locations])

  const displayRows = useMemo(() => {
    let list = rows
    const hasCategData = list.some((row) => !!row.categName)
    if (selectedCategories.length > 0 && hasCategData) {
      list = list.filter((row) => {
        const categName = row.categName
        if (!categName) return false
        return selectedCategories.some((c) => trIncludes(categName, c))
      })
    }
    if (onlyInStock) {
      list = list.filter((row) => Number(row.totalQuantity) > 0)
    }
    return list
  }, [rows, selectedCategories, onlyInStock])

  function toggleExpanded(productId: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(productId)) next.delete(productId)
      else next.add(productId)
      return next
    })
  }

  const fetchStock = useCallback(async () => {
    setLoadingStock(true)
    setError(null)
    setSearched(true)
    setExpandedIds(new Set())
    try {
      const params: Record<string, string> = {}
      if (locationId) params.locationId = locationId
      if (search.trim()) params.search = search.trim()
      if (modelSearch.trim()) params.model = modelSearch.trim()
      if (selectedCategories.length > 0) params.categories = selectedCategories.join(',')
      if (!onlyInStock) params.inStockOnly = '0'
      const res = await api.get('/admin/stock', { params })
      if (!res.data?.success) {
        setError(res.data?.error ?? 'Stok yüklenemedi')
        setRows([])
        setTruncated(false)
        return
      }
      const gelen: StockGroupRow[] = res.data.data ?? []
      setRows(gelen)
      setTruncated(!!res.data.truncated)
      // karekod / lot ile bulunan ürünler açık gelsin
      setExpandedIds(new Set(gelen.filter((r) => r.lotEslesti).map((r) => r.productId)))
    } catch (e: any) {
      setError(e?.response?.data?.message ?? e?.response?.data?.error ?? 'Stok yüklenemedi')
      setRows([])
      setTruncated(false)
    } finally {
      setLoadingStock(false)
    }
  }, [api, locationId, search, modelSearch, selectedCategories, onlyInStock])

  function clearFilters() {
    setSearch('')
    setModelSearch('')
    setLocationId('')
    setSelectedCategories([])
    setOnlyInStock(true)
    setIncludeReserved(false)
    setRows([])
    setTruncated(false)
    setExpandedIds(new Set())
    setSearched(false)
    setError(null)
  }

  function toggleCategory(cat: CategoryLabel) {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    )
  }

  const cardStyle: React.CSSProperties = isAdmin
    ? {
        backgroundColor: 'white',
        border: '1px solid #e5e7eb',
        borderRadius: 12,
        padding: 16,
        marginBottom: 10,
      }
    : {
        backgroundColor: 'white',
        border: '1px solid #e5e7eb',
        borderRadius: 12,
        padding: 16,
        marginBottom: 10,
        boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
      }

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '8px 10px',
    border: '1px solid #e5e7eb',
    borderRadius: 8,
    fontSize: 13,
    boxSizing: 'border-box',
  }

  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 0, minHeight: 400 }}>
      {/* Sol filtre paneli */}
      <aside
        style={{
          width: 260,
          flexShrink: 0,
          borderRight: '1px solid #e5e7eb',
          padding: '12px 16px 16px',
          backgroundColor: '#fafafa',
        }}
      >
        <AccordionSection
          title="ARAMA"
          open={openSections.arama}
          onToggle={() => setOpenSections((s) => ({ ...s, arama: !s.arama }))}
        >
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void fetchStock() }}
            placeholder="Ürün adı, renk, barkod, UTS, lot no…"
            style={inputStyle}
          />
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6, lineHeight: 1.4 }}>
            Kelime kelime arar (hepsi geçmeli): ürün adı, model, renk/nitelik, barkod, lot no, UTS karekodu.
            Karekodu okutabilirsiniz.
          </div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#6b7280', marginTop: 12, marginBottom: 4 }}>MODEL ARA</div>
          <input
            type="text"
            value={modelSearch}
            onChange={(e) => setModelSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void fetchStock() }}
            placeholder="Örn. MU2237"
            style={inputStyle}
          />
        </AccordionSection>

        <AccordionSection
          title="ŞUBE / LOKASYON"
          open={openSections.sube}
          onToggle={() => setOpenSections((s) => ({ ...s, sube: !s.sube }))}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                cursor: 'pointer',
                color: !locationId ? PRIMARY : '#374151',
                fontWeight: !locationId ? 700 : 400,
              }}
            >
              <input
                type="radio"
                name="location"
                checked={!locationId}
                onChange={() => setLocationId('')}
                style={{ accentColor: PRIMARY }}
              />
              Tümü
            </label>
            {loadingLoc ? (
              <span style={{ fontSize: 12, color: '#9ca3af' }}>Yükleniyor...</span>
            ) : (
              locationOptions.map((loc) => (
                <label
                  key={loc.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    cursor: 'pointer',
                    color: locationId === String(loc.id) ? PRIMARY : '#374151',
                    fontWeight: locationId === String(loc.id) ? 700 : 400,
                  }}
                >
                  <input
                    type="radio"
                    name="location"
                    checked={locationId === String(loc.id)}
                    onChange={() => setLocationId(String(loc.id))}
                    style={{ accentColor: PRIMARY }}
                  />
                  {loc.name}
                </label>
              ))
            )}
          </div>
        </AccordionSection>

        <AccordionSection
          title="KATEGORİ"
          open={openSections.kategori}
          onToggle={() => setOpenSections((s) => ({ ...s, kategori: !s.kategori }))}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {CATEGORIES.map((cat) => (
              <label
                key={cat}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                  cursor: 'pointer',
                  color: selectedCategories.includes(cat) ? PRIMARY : '#374151',
                  fontWeight: selectedCategories.includes(cat) ? 600 : 400,
                }}
              >
                <input
                  type="checkbox"
                  checked={selectedCategories.includes(cat)}
                  onChange={() => toggleCategory(cat)}
                  style={{ accentColor: PRIMARY }}
                />
                {cat}
              </label>
            ))}
          </div>
        </AccordionSection>

        <AccordionSection
          title="DİĞER"
          open={openSections.diger}
          onToggle={() => setOpenSections((s) => ({ ...s, diger: !s.diger }))}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={onlyInStock}
                onChange={(e) => setOnlyInStock(e.target.checked)}
                style={{ accentColor: PRIMARY }}
              />
              <span style={{ color: onlyInStock ? PRIMARY : '#374151' }}>Sadece stokta olanlar</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeReserved}
                onChange={(e) => setIncludeReserved(e.target.checked)}
                style={{ accentColor: PRIMARY }}
              />
              <span style={{ color: includeReserved ? PRIMARY : '#374151' }}>Rezerve dahil et</span>
            </label>
          </div>
        </AccordionSection>

        <button
          type="button"
          onClick={() => void fetchStock()}
          disabled={loadingStock}
          style={{
            width: '100%',
            marginTop: 12,
            padding: '12px',
            borderRadius: 10,
            border: 'none',
            backgroundColor: isAdmin ? '#1a1a2e' : PRIMARY,
            color: 'white',
            fontWeight: 800,
            fontSize: 14,
            cursor: loadingStock ? 'wait' : 'pointer',
            opacity: loadingStock ? 0.7 : 1,
          }}
        >
          {loadingStock ? 'Aranıyor...' : 'ARA'}
        </button>
        <button
          type="button"
          onClick={clearFilters}
          style={{
            width: '100%',
            marginTop: 8,
            padding: '8px',
            border: 'none',
            background: 'none',
            color: '#6b7280',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            textDecoration: 'underline',
          }}
        >
          Filtreleri Temizle
        </button>
      </aside>

      {/* Sağ sonuç alanı */}
      <main style={{ flex: 1, padding: 16, minWidth: 0 }}>
        {searched && !loadingStock ? (
          <div style={{ fontSize: 14, fontWeight: 700, color: '#374151', marginBottom: 6 }}>
            {displayRows.length} ürün bulundu
          </div>
        ) : null}

        {searched && !loadingStock && truncated ? (
          <p style={{ fontSize: 12, color: '#b45309', marginBottom: 12 }}>
            Sonuç sayısı çok yüksek — ilk 3000 stok kaydı üzerinden gruplandı. Daha kesin sonuç için arama veya
            lokasyon filtresi daraltın.
          </p>
        ) : null}

        {error ? <p style={{ color: '#ef4444', fontSize: 13, marginBottom: 12 }}>{error}</p> : null}

        {loadingStock ? (
          <p style={{ color: '#6b7280' }}>Yükleniyor...</p>
        ) : searched && displayRows.length === 0 && !error ? (
          <p style={{ color: '#6b7280' }}>Stok kaydı bulunamadı.</p>
        ) : null}

        {!loadingStock && displayRows.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {displayRows.map((row) => {
              const qty = Number(row.totalQuantity) || 0
              const reserved = Number(row.totalReserved) || 0
              const available = includeReserved ? qty : qty - reserved
              const stockColor = qty > 0 ? '#166534' : '#991b1b'
              const stockBg = qty > 0 ? '#dcfce7' : '#fee2e2'
              const isOpen = expandedIds.has(row.productId)
              const locCount = row.locations.length

              return (
                <div key={row.productId} style={{ ...cardStyle, marginBottom: 0, padding: 0, overflow: 'hidden' }}>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(row.productId)}
                    style={{
                      width: '100%',
                      display: 'grid',
                      gridTemplateColumns: '1fr auto',
                      gap: 12,
                      alignItems: 'center',
                      padding: 16,
                      border: 'none',
                      background: 'none',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 12, color: '#9ca3af', width: 12 }}>{isOpen ? '∨' : '›'}</span>
                        <span style={{ fontWeight: 800, fontSize: 15, color: isAdmin ? '#111' : PRIMARY }}>
                          {row.productName}
                        </span>
                      </div>
                      {row.model || row.renk || row.nitelik || row.barkod ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontSize: 12, color: '#374151', marginTop: 4, marginLeft: 20 }}>
                          {row.model ? <span><b style={{ color: '#9ca3af', fontWeight: 700 }}>Model</b> {row.model}</span> : null}
                          {row.renk ? <span><b style={{ color: '#9ca3af', fontWeight: 700 }}>Renk</b> {row.renk}</span> : null}
                          {row.nitelik ? <span><b style={{ color: '#9ca3af', fontWeight: 700 }}>Nitelik</b> {row.nitelik}</span> : null}
                          {row.barkod ? <span><b style={{ color: '#9ca3af', fontWeight: 700 }}>Barkod</b> {row.barkod}</span> : null}
                        </div>
                      ) : null}
                      <div style={{ fontSize: 13, color: '#6b7280', marginTop: 4, marginLeft: 20 }}>
                        {locCount} lokasyonda kayıt
                        {row.lotEslesti ? <span style={{ marginLeft: 8, color: '#b45309', fontWeight: 800 }}>★ aranan lot / karekod bu üründe</span> : null}
                      </div>
                      {includeReserved && reserved > 0 ? (
                        <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 4, marginLeft: 20 }}>
                          Rezerve: {reserved}
                        </div>
                      ) : null}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '6px 12px',
                          borderRadius: 999,
                          fontWeight: 800,
                          fontSize: 14,
                          backgroundColor: stockBg,
                          color: stockColor,
                        }}
                      >
                        {qty}
                      </span>
                      <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6, fontWeight: 600 }}>
                        Kullanılabilir: {available}
                      </div>
                    </div>
                  </button>

                  {isOpen ? (
                    <div style={{ borderTop: '1px solid #e5e7eb', backgroundColor: '#fafafa' }}>
                      {row.locations
                        .slice()
                        .sort((a, b) => Number(!!b.eslesen) - Number(!!a.eslesen) || b.quantity - a.quantity)
                        .map((loc) => {
                          const locAvailable = includeReserved
                            ? loc.quantity
                            : loc.quantity - loc.reservedQuantity
                          return (
                            <div
                              key={loc.quantId}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr auto',
                                gap: 12,
                                alignItems: 'center',
                                padding: '10px 16px 10px 40px',
                                borderTop: '1px solid #eee',
                                fontSize: 13,
                                backgroundColor: loc.eslesen ? '#fffbeb' : undefined,
                                opacity: row.lotEslesti && !loc.eslesen ? 0.55 : 1,
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 700, color: '#374151' }}>
                                  {loc.eslesen ? <span style={{ color: '#b45309' }}>★ </span> : null}
                                  {loc.locationName}
                                </div>
                                {loc.lotNo ? (
                                  <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>Lot/Seri: {loc.lotNo}</div>
                                ) : null}
                                {loc.utsKodu ? (
                                  <div style={{ fontSize: 12, color: '#9ca3af', marginTop: 1, wordBreak: 'break-all' }}>UTS: {loc.utsKodu}</div>
                                ) : null}
                              </div>
                              <div style={{ textAlign: 'right', fontWeight: 700, color: '#374151' }}>
                                {loc.quantity}
                                {includeReserved && loc.reservedQuantity > 0 ? (
                                  <span style={{ fontSize: 11, color: '#9ca3af', fontWeight: 500 }}>
                                    {' '}
                                    (kullanılabilir: {locAvailable})
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          )
                        })}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}

        {!searched && !loadingStock ? (
          <p style={{ color: '#9ca3af', fontSize: 13 }}>Stok listesi için filtre seçip ARA&apos;ya basın.</p>
        ) : null}
      </main>
    </div>
  )
}

export default function StokSorgulaPage() {
  const role = useAuthStore((s) => s.user?.role)
  const fiyatSekmesiGoster = role === 'STORE_MANAGER' || role === 'REGIONAL_MANAGER' || role === 'ADMIN'
  const [activeTab, setActiveTab] = useState<'stok' | 'fiyat'>('stok')

  return (
    <div>
      <h1 style={{ margin: '0 0 20px', fontSize: 24, fontWeight: 900, color: PRIMARY }}>Stok Sorgula</h1>

      {fiyatSekmesiGoster ? (
        <div style={{ display: 'flex', gap: 4, borderBottom: '2px solid #e5e7eb', marginBottom: 20 }}>
          {([
            ['stok', '📦 Stok Sorgula'],
            ['fiyat', '💰 Fiyatı Değişen Ürünler'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              style={{
                padding: '10px 18px',
                fontSize: 13,
                background: 'none',
                border: 'none',
                borderBottom: activeTab === id ? `2px solid ${PRIMARY}` : '2px solid transparent',
                marginBottom: -2,
                fontWeight: activeTab === id ? 900 : 600,
                cursor: 'pointer',
                color: activeTab === id ? PRIMARY : '#6b7280',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {activeTab === 'stok' || !fiyatSekmesiGoster ? <StockQueryPanel variant="pos" /> : null}
      {activeTab === 'fiyat' && fiyatSekmesiGoster ? <FiyatDegisenUrunlerTab /> : null}
    </div>
  )
}
