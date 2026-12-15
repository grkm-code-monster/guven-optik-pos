import { apiClient } from './client'
import type { Sale, SaleItem } from './types'

export async function createSale(input: { customerId: string; shiftId: string }): Promise<Sale> {
  const res = await apiClient.post('/sales', input)
  return res.data
}

export async function addItem(
  saleId: string,
  input: {
    productId: string
    odooProductId?: string | null
    odooProductName?: string | null
    odooCategoryId?: number
    lotNo?: string | null
    qty?: number
    unitPrice: string
    discount?: string
    linkedItemId?: string
    linkType?: string
    pairWithItemId?: string
    prescription?: any
    frames?: any[]
    maintenanceNature?: string | null
    maintenanceDescription?: string | null
  }
): Promise<SaleItem & { prescription_missing?: boolean }> {
  const res = await apiClient.post(`/sales/${saleId}/items`, input)
  return res.data
}

export async function updateItem(
  saleId: string,
  itemId: string,
  input: {
    productId: string
    odooProductId?: string | null
    odooProductName?: string | null
    odooCategoryId?: number
    lotNo?: string | null
    qty?: number
    unitPrice: string
    discount?: string
    linkedItemId?: string
    linkType?: string
    prescription?: any
    frames?: any[]
    maintenanceNature?: string | null
    maintenanceDescription?: string | null
  }
): Promise<SaleItem & { prescription_missing?: boolean }> {
  const res = await apiClient.put(`/sales/${saleId}/items/${itemId}`, input)
  return res.data
}

export async function deleteItem(saleId: string, itemId: string): Promise<any> {
  const res = await apiClient.delete(`/sales/${saleId}/items/${itemId}`)
  return res.data
}

export async function confirmSale(
  saleId: string,
  input: {
    payments: any[]
    thirdPartyAmount?: number
    sgkAmount?: number
    vakifAmount?: number
    kasaIndirimTutar?: number
    pricingInvoiceNote?: string
    lensOrderMeasurements?: any[]
    faturaKesilsin?: boolean
  },
): Promise<Sale> {
  const res = await apiClient.post(`/sales/${saleId}/confirm`, input)
  return res.data
}

export async function voidSale(saleId: string, input: { voidReason: string }): Promise<Sale> {
  const res = await apiClient.post(`/sales/${saleId}/void`, input)
  return res.data
}

export type BranchStaffMember = { id: string; name: string; role: string }

// Satış temsilcisini düzeltme (23.09.2026) — bkz. backend sale.service.ts
// reassignSaleUser. branchId verilmezse çağıranın kendi şubesi kullanılır.
export async function getBranchStaff(branchId?: string): Promise<BranchStaffMember[]> {
  const res = await apiClient.get('/sales/branch-staff', { params: branchId ? { branchId } : undefined })
  return res.data?.data ?? []
}

// 05.11.2026 — temsilci seçici: TÜM şubelerin aktif personeli (şube bilgisiyle)
export type TumPersonelMember = {
  id: string
  name: string
  role: string
  branchId: string | null
  branchCode: string | null
  branchName: string | null
}

export async function getTumPersonel(): Promise<TumPersonelMember[]> {
  const res = await apiClient.get('/sales/tum-personel')
  return res.data?.data ?? []
}

export type TemsilciGecmisi = {
  kaydiGiren: string
  temsilci: string
  gecmis: Array<{ tarih: string; eskiUserName: string; yeniUserName: string; degistiren: string; not: string | null }>
}

export async function getTemsilciGecmisi(saleId: string): Promise<TemsilciGecmisi | null> {
  const res = await apiClient.get(`/sales/${saleId}/temsilci-gecmisi`)
  return res.data?.data ?? null
}

export async function reassignSaleUser(
  saleId: string,
  input: { yeniUserId: string; not?: string },
): Promise<Sale> {
  const res = await apiClient.post(`/sales/${saleId}/temsilci-degistir`, input)
  return res.data
}

// Onaylanmış satışta sonradan keşfedilen KDV hatasını düzeltme (16.10.2026) —
// bkz. backend sale.service.ts duzenleSaleItemKdv. Sadece ADMIN. Odoo'daki
// kesinleşmiş faturaya dokunmaz, sadece yerel SaleItem/Sale kaydını düzeltir.
export async function duzenleSaleItemKdv(
  saleId: string,
  itemId: string,
  input: { taxRate: number; sebep: string },
): Promise<{ item: SaleItem; sale: Sale }> {
  const res = await apiClient.patch(`/sales/${saleId}/kalemler/${itemId}/kdv-duzelt`, input)
  return res.data
}

// Onaylanmış satışta sonradan keşfedilen reçete hatasını düzeltme
// (16.10.2026) — bkz. backend sale.service.ts duzenleSaleItemPrescription.
// Sadece ADMIN.
export async function duzenleSaleItemPrescription(
  saleId: string,
  itemId: string,
  input: {
    sebep: string
    degisiklikler: Partial<{
      r_sph: number | null
      r_cyl: number | null
      r_aks: number | null
      r_add: number | null
      l_sph: number | null
      l_cyl: number | null
      l_aks: number | null
      l_add: number | null
    }>
  },
): Promise<any> {
  const res = await apiClient.patch(`/sales/${saleId}/kalemler/${itemId}/recete-duzelt`, input)
  return res.data
}

export type PersonelFiyatSonuc = { maliyet: number; kdvOrani: number; fiyat: number }

export async function hesaplaPersonelFiyati(odooProductId: string): Promise<PersonelFiyatSonuc> {
  const res = await apiClient.post('/sales/personel-fiyat-hesapla', { odooProductId })
  return res.data
}

// Satış akışında KDV artık personelin elle seçtiği bir alan değil (16.10.2026
// — "%20 yerine %10 girilmiş" hatası sonrası). Ürün Odoo'da hangi vergiye
// bağlıysa o oran burada okunur ve ItemsStep.tsx'te salt-okunur gösterilir.
export async function getUrunKdvOrani(odooProductId: string): Promise<number> {
  const res = await apiClient.get('/sales/urun-kdv-orani', { params: { odooProductId } })
  return res.data?.kdvOrani
}

export async function getSales(filters?: {
  status?: string
  customerId?: string
  dateFrom?: string
  dateTo?: string
}): Promise<Sale[]> {
  const res = await apiClient.get('/sales', { params: filters })
  return res.data
}

export async function getSaleById(saleId: string): Promise<Sale> {
  const res = await apiClient.get(`/sales/${saleId}`)
  return res.data
}

export type AtolyeKuyrukItem = {
  id: string
  saleId: string
  status: string
  sentToLabAt?: string | null
  odooProductName?: string | null
  product?: { name: string; category: string } | null
  sale: {
    id: string
    createdAt: string
    customer?: { name: string; phone: string } | null
  }
}

export async function getAtolyeKuyruk(params: {
  branchId: string
  durum: 'IN_LAB' | 'READY'
}): Promise<AtolyeKuyrukItem[]> {
  const res = await apiClient.get('/sales/atolye-kuyruk', { params })
  return res.data.data ?? res.data
}

/** 15.12.2026 — Atölye işi yapamıyorsa GVN2 atölyesine yönlendirir. */
export async function atolyeMerkezeYonlendir(itemId: string, not?: string): Promise<void> {
  await apiClient.post(`/sales/atolye/${itemId}/merkeze-yonlendir`, not ? { not } : {})
}

export async function updateSaleItemStatus(
  saleId: string,
  itemId: string,
  status: string,
): Promise<SaleItem> {
  const res = await apiClient.patch(`/sales/${saleId}/items/${itemId}/status`, { status })
  return res.data
}

export type LabIncidentType = 'LENS_BROKEN' | 'FRAME_BROKEN' | 'MEASUREMENT_SHIFT'

export type LabStokLokasyon = {
  kod: string
  lokasyonId: number
  miktar: number
  kullanilabilir: number
}

export type ReportLabIncidentResult = {
  success: boolean
  incidentId?: string
  resolutionType?: 'NONE' | 'TRANSFER' | 'OZEL_SIPARIS'
  stokBulundu?: boolean
  lokasyonlar?: LabStokLokasyon[]
  ozelSiparisAcildi?: boolean
  zatenVar?: boolean
  ozelSiparisId?: string
  message?: string
  urunAdi?: string
}

export async function reportLabIncident(body: {
  saleItemId: string
  incidentType: LabIncidentType
  note?: string
}): Promise<ReportLabIncidentResult> {
  const res = await apiClient.post('/sales/lab-incident', body)
  return res.data
}

export async function confirmLabIncidentTransfer(
  incidentId: string,
  kaynakLokasyonId: number,
): Promise<{ success: boolean; message?: string }> {
  const res = await apiClient.post(`/sales/lab-incident/${incidentId}/confirm-transfer`, {
    kaynakLokasyonId,
  })
  return res.data
}

export async function saveDraftMeta(
  saleId: string,
  input: {
    step?: 1 | 2 | 3 | 4 | 5 | 5.5 | 6
    pricing?: unknown
    payments?: unknown
    measurements?: unknown
  },
): Promise<Sale> {
  const res = await apiClient.patch(`/sales/${saleId}/draft-meta`, input)
  return res.data
}

