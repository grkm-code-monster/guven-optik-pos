import { apiClient } from './client'
import type { Customer, Sale } from './types'

export async function searchCustomers(q: string): Promise<Array<Customer & { lastSaleAt?: string | null }>> {
  const res = await apiClient.get('/customers', { params: { q } })
  return res.data
}

export async function createCustomer(input: any): Promise<Customer> {
  const res = await apiClient.post('/customers', input)
  return res.data
}

export async function resolveOdooCustomer(data: {
  odooPartnerId: number
  name: string
  phone: string
  email?: string | null
}): Promise<Customer> {
  const res = await apiClient.post('/customers/resolve-odoo', data)
  return res.data
}

export async function updateCustomer(id: string, input: any): Promise<Customer> {
  const res = await apiClient.put(`/customers/${id}`, input)
  return res.data
}

export async function getCustomerById(id: string): Promise<Customer & { sales: Pick<Sale, 'id' | 'createdAt' | 'netTotal' | 'status'>[] }> {
  const res = await apiClient.get(`/customers/${id}`)
  return res.data
}

export async function addPrescription(customerId: string, data: any): Promise<any> {
  const res = await apiClient.post(`/customers/${customerId}/prescriptions`, data)
  return res.data
}

export async function getCustomerPrescriptions(customerId: string): Promise<any[]> {
  const res = await apiClient.get(`/customers/${customerId}/prescriptions`)
  return res.data
}

export async function getLatestPrescription(customerId: string): Promise<any | null> {
  const res = await apiClient.get(`/customers/${customerId}/prescriptions/latest`)
  return res.data
}

export async function getReceteGecmisi(customerId: string): Promise<any[]> {
  const res = await apiClient.get(`/customers/${customerId}/receteler`)
  return res.data
}

export type LegacyCustomerSearchHit = {
  id: string
  ad?: string | null
  soyad?: string | null
  name: string
  telefon?: string | null
  kaynakSube?: string | null
  siberCariHesapId: number
  saleCount: number
  lastSaleAt?: string | null
  prescriptionCount: number
  lastPrescriptionAt?: string | null
  kartSayisi?: number
  _kaynak: 'legacy'
}

type Sayi = string | number | null | undefined

export type LegacyPrescription = {
  id: string
  siberStokHrkId?: number | null
  tarih?: string | null
  r_sph?: Sayi; r_cyl?: Sayi; r_aks?: number | null; r_add?: Sayi; r_pd?: string | null; r_yukseklik?: string | null
  l_sph?: Sayi; l_cyl?: Sayi; l_aks?: number | null; l_add?: Sayi; l_pd?: string | null; l_yukseklik?: string | null
  near_r_sph?: Sayi; near_r_cyl?: Sayi; near_r_aks?: number | null; near_r_add?: Sayi; near_r_pd?: string | null
  near_l_sph?: Sayi; near_l_cyl?: Sayi; near_l_aks?: number | null; near_l_add?: Sayi; near_l_pd?: string | null
  uzakCam?: string | null
  yakinCam?: string | null
  resmi?: boolean | null
  doktor?: string | null
  hastane?: string | null
  eReceteNo?: string | null
}

export type LegacyPayment = {
  id: string
  tarih?: string | null
  tutar: Sayi
  tur: string
  vadeTarih?: string | null
  kalan?: Sayi
  sonradan?: boolean
  kapattigiTur?: string | null
  subeAdi?: string | null
}

export type LegacySale = {
  id: string
  siberStokHrkId?: number
  tarih?: string | null
  toplamTutar?: Sayi
  brutToplam?: Sayi
  iskontoToplam?: Sayi
  subeKodu?: string | null
  subeAdi?: string | null
  belgeNo?: string | null
  tip?: 'SATIS' | 'HIZMET' | 'IADE' | string | null
  saticiAdi?: string | null
  notlar?: string | null
  kalanBorc?: Sayi
  kartAdi?: string | null
  items: Array<{ id: string; urunAdi?: string | null; grup?: string | null; marka?: string | null; miktar?: Sayi; fiyat?: Sayi; tutar?: Sayi }>
  payments?: LegacyPayment[]
  recete?: LegacyPrescription | null
}

export type LegacyCustomerDetail = {
  id: string
  name: string
  telefon?: string | null
  ad?: string | null
  soyad?: string | null
  tcKimlikNo?: string | null
  adres?: string | null
  kaynakSube?: string | null
  kartlar?: Array<{ id: string; siberCariHesapId: number; name: string; kaynakSube?: string | null }>
  sales: LegacySale[]
  prescriptions: LegacyPrescription[]
  toplamKalanBorc?: number
}

export async function searchLegacyCustomers(q: string): Promise<LegacyCustomerSearchHit[]> {
  const res = await apiClient.get('/customers/legacy-search', { params: { q } })
  return res.data
}

export async function getLegacyCustomerDetail(id: string): Promise<LegacyCustomerDetail> {
  const res = await apiClient.get(`/customers/legacy/${id}`)
  return res.data
}

export async function promoteLegacyCustomer(
  id: string,
  body?: { force?: boolean; mevcutMusteriId?: string },
): Promise<{ possibleDuplicate: boolean; customer?: Customer; mevcutMusteri?: { id: string; name: string; phone: string; identityNo?: string | null } }> {
  const res = await apiClient.post(`/customers/legacy/${id}/promote`, body ?? {})
  return res.data
}

