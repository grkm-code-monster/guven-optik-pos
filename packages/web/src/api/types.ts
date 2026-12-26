export interface User {
  id: string
  name: string
  username: string
  role: 'SALES_STAFF' | 'STORE_MANAGER' | 'WAREHOUSE_MANAGER' | 'WORKSHOP_STAFF' | 'REGIONAL_MANAGER' | 'ACCOUNTANT' | 'ADMIN'
  branchId: string
  branchCode?: string
  canWorkAtolye?: boolean
}

export interface Customer {
  id: string
  name: string
  phone: string
  note?: string
  adres?: string
  il?: string
  ilce?: string
  identityNo?: string
  birthDate?: string
  ePostaEmail?: string
}

export interface Product {
  id: string
  barcode?: string
  name: string
  productType: 'READY' | 'PRESCRIBED'
  category: string
  group?: string
  price: string
  taxRate: string
  brand?: string
  model?: string
  referansNo?: string | null
}

export interface Sale {
  id: string
  customerId: string
  userId?: string
  status: 'DRAFT' | 'PAID' | 'ORDERED' | 'IN_LAB' | 'READY' | 'DELIVERED' | 'VOID'
  createdAt?: string
  grossTotal: string
  discountTotal: string
  netTotal: string
  taxTotal: string
  itemsCount?: number
  customer?: Customer
  user?: { name: string }
  items?: SaleItem[]
  payments?: Payment[]
  referansNo?: string | null
  odooSaleOrderId?: number | null
  odooSyncError?: string | null
  draftMeta?: Record<string, unknown> | null
  eFaturaId?: string | null
  eFaturaDurum?: string | null
}

export interface SaleItem {
  id: string
  productId: string
  odooProductName?: string | null
  odooProductId?: string | null
  odooCategoryId?: number | null
  qty: number
  unitPrice: string
  discount: string
  taxAmount: string
  taxRate?: string | null
  lineTotal: string
  status: string
  linkType?: string | null
  linkedItemId?: string | null
  pairedItemId?: string | null
  prescription?: Prescription
  frames?: Frame[]
  lensOrderMeasurement?: Record<string, unknown> | null
  maintenanceNature?: string | null
  maintenanceDescription?: string | null
  product?: Product
}

export interface Prescription {
  prescriptionType: string
  r_pd?: number
  r_sph?: number
  r_cyl?: number
  r_aks?: number
  r_add?: number
  l_pd?: number
  l_sph?: number
  l_cyl?: number
  l_aks?: number
  l_add?: number
  near_r_sph?: number
  near_l_sph?: number
}

export interface Frame {
  id: string
  barcode?: string
  brand?: string
  model?: string
  h?: number
  cap?: number
  vertex?: number
  pantos?: number
  frameAngle?: number
}

export interface Payment {
  id: string
  paymentType: 'CASH' | 'CARD' | 'TRANSFER' | 'OPEN_ACCOUNT' | 'SGK' | 'VAKIF' | 'ETICARET'
  grossAmount: string
  commissionAmount?: string
  netAmount: string
  bankId?: string
  installment?: number
  /** 26.12.2026 — Açık Hesap ekranından girilen, borcu kapatan tahsilat */
  acikHesapTahsilati?: boolean
}

export interface DailyReport {
  date: string
  branchName: string
  openCash: string
  totalSales: string
  totalNet: string
  totalCommission: string
  cashTotal: string
  cardGross: string
  cardNet: string
  taxTotal: string
  expectedCash: string
  physicalCash?: string
  diff?: string
  saleCount: number
  bankBreakdown: BankBreakdown[]
  netCiro?: string
  kasaNakit?: string
  toplamBanka?: string
  toplamSgkHakki?: string
  toplamVakifOdemesi?: string
  ortalamaSepet?: string
  satisAdedi?: number
  // 22.10.2026 — aylık (ayın 1'i 08:00'de sıfırlanan, kümülatif) KDV toplamı
  aylikKdvToplami?: string
  // 06.11.2026 — aylık alınan nakit+havale+kart (KDV ve kart komisyonu düşülmüş)
  toplamTahsilat?: string
  // 06.11.2026 — aylık sipariş bedeli (müşteri payı: net − SGK − Vakıf − ciro düzeltme)
  aylikSiparisBedeli?: string
  // 23.10.2026 — aylık (ayın 1'i 08:00 -> seçili günün sonu) temsilci bazında adet/ciro;
  // Günlük Kasa PDF'indeki "Personel Performans" tablosu için (bkz. computeAylikOzet).
  aylikTemsilciBreakdown?: Array<{ repName: string; saleCount: number; ciro: string }>
  kategoriBreakdown?: {
    GUNES_GOZLUGU: number
    CAM: number
    LENS: number
    OPTIK_CERCEVE: number
    AKSESUAR: number
    SOLUSYON: number
    DIGER?: number
  }
  temsilciBreakdown?: Array<{
    repName: string
    saleCount: number
    ciro: string
    aylikHedef?: number
  }>
  kampanyaBreakdown?: Array<{ type: string; count: number }>
  transferTotal?: string
  openAccountTotal?: string
  cashIn?: string
  cashOut?: string
  advanceTotal?: string
  totalCommission?: string
  cardGross?: string
  cardNet?: string
  totalDiscount?: string
  salesDetail?: Array<{
    // 05.11.2026: ACIK_HESAP_TAHSILAT / MANUEL_TAHSILAT / CIRO_DUZELTME satırları backend'den
    // ayrı listeler olarak gelir, kasa tablosunda belirteç satırı olarak frontend'de eklenir.
    tip?: 'MASRAF' | 'SATIS' | 'ACIK_HESAP_TAHSILAT' | 'MANUEL_TAHSILAT' | 'CIRO_DUZELTME'
    // Belirteç satırlarında kaynak kaydın id'si (ör. ciro düzeltme silme için Payment.id)
    kaynakId?: string
    saleId: string
    createdAt: string
    deliveryDate: string | null
    customerName: string
    grossTotal: string
    netTotal: string
    taxExcluded: string
    discountPct: string
    sgkAmount: string
    repName: string
    cashAmount: string
    cardPayments: Array<{
      bankName: string
      installment: number
      grossAmount: string
      commissionAmount: string
      // Satışın kendi günü dışında (başka bir günün açık hesap borcu için) yapılmış
      // kredi kartı tahsilatı mı? true ise bu ödemenin komisyonu "Gün Toplamı" gibi
      // günün kendi satış komisyonunu temsil eden toplamlara dahil edilmemeli.
      isOpenAccountCollection?: boolean
    }>
    transferAmount: string
    itemSummary: string
  }>
  labIncidents?: {
    toplam: number
    lensBroken: number
    frameBroken: number
    measurementShift: number
    kayitlar: Array<{
      id: string
      saat: string
      saleId: string | null
      musteriAdi: string
      incidentType: string
      resolutionType: string | null
      transferRef: string | null
      ozelSiparisId: string | null
    }>
  }
  // Bu vardiyada tahsil edilmiş ama BAŞKA (eski) bir satışın açık hesap bakiyesine ait
  // ödemeler — artık "sehven" eski günün raporunda değil, burada gösteriliyor.
  acikHesapTahsilatlari?: Array<{
    paymentId: string
    saleId: string
    customerName: string
    saleDate: string
    collectedAt: string
    paymentType?: string
    paymentTypeLabel: string
    amount: string
    bankName?: string | null
    installment?: number | null
    commissionAmount?: string
  }>
  // Müşterinin sistemde satış kaydı HİÇ olmadığı (kağıt üstü eski borç) durumlar için
  // Açık Hesap sayfasının "Manuel Tahsilat" sekmesinden girilen serbest tahsilatlar.
  manuelTahsilatlar?: Array<{
    id: string
    customerName: string
    amount: string
    paymentType?: string
    paymentTypeLabel: string
    aciklama: string | null
    createdAt: string
    bankName?: string | null
    installment?: number | null
    commissionAmount?: string
  }>
  // 05.11.2026 — açık hesap borcundan sonradan verilen indirim (CİRO DÜZELTME); vergi hariç
  // cirodan aynen düşülür, nakit/kart değildir.
  ciroDuzeltmeleri?: Array<{
    paymentId: string
    saleId: string
    customerName: string
    saleDate: string
    createdAt: string
    amount: string
    // KDV'siz kısmı (satışın matrah oranıyla); Sipariş Bedeli'nden amount, Vergi Hariç'ten bu düşülür
    taxExcludedAmount?: string
    aciklama: string | null
    repName: string
  }>
}

export interface BankBreakdown {
  bankName: string
  installment: number
  gross: string
  commission: string
  net: string
}

