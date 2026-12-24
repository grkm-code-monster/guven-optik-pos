import { prisma } from '../../database/prisma';
import { syncCustomerToOdoo } from '../odoo/odoo.service';

function codeError(code: string, message: string) {
  const err = new Error(code) as Error & { code: string; message: string };
  err.code = code;
  err.message = message;
  return err;
}

function legacyDisplayName(ad: string | null | undefined, soyad: string | null | undefined) {
  return [ad, soyad].filter(Boolean).join(' ').trim() || 'İsimsiz Müşteri';
}

function legacyPrimaryPhone(legacy: { cepTelefon?: string | null; telefon1?: string | null }) {
  return (legacy.cepTelefon?.trim() || legacy.telefon1?.trim() || '').trim();
}

function normalizePhoneDigits(phone: string) {
  return phone.replace(/\D/g, '');
}

// ───────────── 24.12.2026: aynı kişinin birden fazla Siber kartı ─────────────
// Kural (kullanıcı kararı 1-a): aynı telefon + aynı soyadı + en az bir ortak ad → aynı kişi.
// Örn. "NECİBE TEKE" ve "MAZLUM NECİBE TEKE" birleşir, aynı telefondaki "DURSUN TEKE" ayrı kalır.
function trUpper(v: string) {
  return v.toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ').trim();
}

function isimParcalari(ad?: string | null, soyad?: string | null) {
  const kelimeler = trUpper([ad, soyad].filter(Boolean).join(' ')).split(' ').filter(Boolean);
  const soyadi = kelimeler.length ? kelimeler[kelimeler.length - 1] : '';
  return { soyadi, adlar: kelimeler.slice(0, -1) };
}

function telefonAnahtari(legacy: { cepTelefon?: string | null; telefon1?: string | null }) {
  const d = normalizePhoneDigits(legacyPrimaryPhone(legacy));
  return d.length >= 7 ? d.slice(-10) : '';
}

type KartOzet = { id: string; ad: string | null; soyad: string | null; cepTelefon: string | null; telefon1: string | null };

function ayniKisi(a: KartOzet, b: KartOzet) {
  const ta = telefonAnahtari(a);
  if (!ta || ta !== telefonAnahtari(b)) return false;
  const ia = isimParcalari(a.ad, a.soyad);
  const ib = isimParcalari(b.ad, b.soyad);
  if (!ia.soyadi || ia.soyadi !== ib.soyadi) return false;
  if (ia.adlar.length === 0 || ib.adlar.length === 0) return true;
  return ia.adlar.some((x) => ib.adlar.includes(x));
}

async function kardesKartlar(legacy: KartOzet): Promise<KartOzet[]> {
  const anahtar = telefonAnahtari(legacy);
  if (!anahtar) return [legacy];
  const adaylar = await prisma.legacyCustomer.findMany({
    where: { OR: [{ cepTelefon: { contains: anahtar } }, { telefon1: { contains: anahtar } }] },
    select: { id: true, ad: true, soyad: true, cepTelefon: true, telefon1: true },
    take: 50,
  });
  const kartlar = adaylar.filter((k) => k.id === legacy.id || ayniKisi(legacy, k));
  if (!kartlar.some((k) => k.id === legacy.id)) kartlar.push(legacy);
  return kartlar;
}

export async function searchLegacyCustomers(q: string) {
  const rows = await prisma.legacyCustomer.findMany({
    where: {
      OR: [
        { ad: { contains: q, mode: 'insensitive' } },
        { soyad: { contains: q, mode: 'insensitive' } },
        { telefon1: { contains: q, mode: 'insensitive' } },
        { cepTelefon: { contains: q, mode: 'insensitive' } },
      ],
    },
    take: 40,
    orderBy: [{ ad: 'asc' }, { soyad: 'asc' }],
    include: {
      _count: { select: { sales: true, prescriptions: true } },
    },
  });

  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const [saleStats, rxStats] = await Promise.all([
    prisma.legacySale.groupBy({
      by: ['legacyCustomerId'],
      where: { legacyCustomerId: { in: ids } },
      _max: { tarih: true },
    }),
    prisma.legacyPrescription.groupBy({
      by: ['legacyCustomerId'],
      where: { legacyCustomerId: { in: ids } },
      _max: { tarih: true },
    }),
  ]);

  const lastSaleByCustomer = new Map(saleStats.map((s) => [s.legacyCustomerId, s._max.tarih]));
  const lastRxByCustomer = new Map(rxStats.map((s) => [s.legacyCustomerId, s._max.tarih]));

  // Aynı kişiye ait kartları tek satırda topla
  const gruplar: (typeof rows)[] = [];
  for (const row of rows) {
    const g = gruplar.find((grp) => grp.some((x) => ayniKisi(x, row)));
    if (g) g.push(row);
    else gruplar.push([row]);
  }
  const enGec = (a: Date | null | undefined, b: Date | null | undefined) => (!a ? b ?? null : !b ? a : a > b ? a : b);

  return gruplar.slice(0, 20).map((grp) => {
    // Temsilci: en çok satışı olan kart
    const row = [...grp].sort((a, b) => b._count.sales - a._count.sales)[0];
    let lastSaleAt: Date | null = null;
    let lastPrescriptionAt: Date | null = null;
    for (const x of grp) {
      lastSaleAt = enGec(lastSaleAt, lastSaleByCustomer.get(x.id));
      lastPrescriptionAt = enGec(lastPrescriptionAt, lastRxByCustomer.get(x.id));
    }
    return {
      id: row.id,
      ad: row.ad,
      soyad: row.soyad,
      name: legacyDisplayName(row.ad, row.soyad),
      telefon: legacyPrimaryPhone(row) || null,
      kaynakSube: row.kaynakSube,
      siberCariHesapId: row.siberCariHesapId,
      saleCount: grp.reduce((a, x) => a + x._count.sales, 0),
      lastSaleAt,
      prescriptionCount: grp.reduce((a, x) => a + x._count.prescriptions, 0),
      lastPrescriptionAt,
      kartSayisi: grp.length,
      _kaynak: 'legacy' as const,
    };
  });
}

export async function getLegacyCustomerDetail(id: string) {
  const legacy = await prisma.legacyCustomer.findUnique({ where: { id } });

  if (!legacy) {
    throw codeError('LEGACY_CUSTOMER_NOT_FOUND', 'Arşiv müşterisi bulunamadı.');
  }

  const kartlar = await kardesKartlar(legacy);
  const kartIds = kartlar.map((k) => k.id);
  const kartDetay = await prisma.legacyCustomer.findMany({
    where: { id: { in: kartIds } },
    select: { id: true, siberCariHesapId: true, ad: true, soyad: true, kaynakSube: true },
  });
  const kartAdi = new Map(kartDetay.map((k) => [k.id, legacyDisplayName(k.ad, k.soyad)]));

  const [sales, prescriptions] = await Promise.all([
    prisma.legacySale.findMany({
      where: { legacyCustomerId: { in: kartIds } },
      include: { items: { orderBy: { siberStokHrkDtId: 'asc' } }, payments: { orderBy: [{ tarih: 'asc' }, { siberCariHrkId: 'asc' }] } } as any,
      orderBy: [{ tarih: 'desc' }, { siberStokHrkId: 'desc' }],
    }),
    prisma.legacyPrescription.findMany({
      where: { legacyCustomerId: { in: kartIds } },
      orderBy: [{ tarih: 'desc' }, { importedAt: 'desc' }],
    }),
  ]);

  const rxBySale = new Map<number, (typeof prescriptions)[number]>();
  for (const rx of prescriptions) if (rx.siberStokHrkId != null && !rxBySale.has(rx.siberStokHrkId)) rxBySale.set(rx.siberStokHrkId, rx);
  const saleHrk = new Set(sales.map((s) => s.siberStokHrkId));

  let toplamKalanBorc = 0;
  const satislar = sales.map((s: any) => {
    toplamKalanBorc += Number(s.kalanBorc ?? 0);
    return {
      ...s,
      kartAdi: kartAdi.get(s.legacyCustomerId) ?? null,
      recete: rxBySale.get(s.siberStokHrkId) ?? null,
    };
  });

  return {
    ...legacy,
    name: legacyDisplayName(legacy.ad, legacy.soyad),
    telefon: legacyPrimaryPhone(legacy) || null,
    kartlar: kartDetay.map((k) => ({ ...k, name: legacyDisplayName(k.ad, k.soyad) })),
    sales: satislar,
    // Satışa bağlı olmayan (sadece ölçü alınan) reçeteler
    prescriptions: prescriptions.filter((rx) => rx.siberStokHrkId == null || !saleHrk.has(rx.siberStokHrkId)),
    toplamKalanBorc: Math.round(toplamKalanBorc * 100) / 100,
  };
}

async function findPossibleDuplicate(legacy: {
  tcKimlikNo?: string | null;
  telefon1?: string | null;
  cepTelefon?: string | null;
}) {
  // 14.10.2026: müşteri eşleşmesi artık SADECE T.C. kimlik numarasına göre yapılıyor —
  // aynı telefonu paylaşan farklı kişiler (örn. kardeşler, aynı anneye kayıtlı telefon)
  // artık telefon eşleşmesi yüzünden yanlışlıkla aynı müşteri sayılmıyor.
  const tc = legacy.tcKimlikNo?.trim();
  if (tc) {
    const byTc = await prisma.customer.findFirst({ where: { identityNo: tc } });
    if (byTc) return byTc;
  }

  return null;
}

async function linkLegacyToCustomer(customerId: string, legacyCustomerId: string) {
  const updated = await prisma.customer.update({
    where: { id: customerId },
    data: { legacyCustomerId },
  });
  return updated;
}

async function createCustomerFromLegacy(legacy: Awaited<ReturnType<typeof getLegacyCustomerDetail>>) {
  const phone = legacyPrimaryPhone(legacy);
  if (!phone) {
    throw codeError('LEGACY_PHONE_MISSING', 'Arşiv kaydında telefon bilgisi yok, güncel kayıt oluşturulamaz.');
  }

  // 14.10.2026: telefon artık benzersizlik kontrolüne tabi değil — bkz. findPossibleDuplicate.
  if (legacy.tcKimlikNo?.trim()) {
    const tcExists = await prisma.customer.findFirst({
      where: { identityNo: legacy.tcKimlikNo.trim() },
    });
    if (tcExists) {
      throw codeError('CUSTOMER_TC_EXISTS', 'Bu TC kimlik numarası zaten kayıtlı.');
    }
  }

  const customer = await prisma.customer.create({
    data: {
      name: legacyDisplayName(legacy.ad, legacy.soyad),
      phone,
      identityNo: legacy.tcKimlikNo?.trim() || undefined,
      birthDate: legacy.dogumTarihi ?? undefined,
      note: legacy.adres ? `Arşiv adres: ${legacy.adres}` : undefined,
      legacyCustomerId: legacy.id,
    },
  });

  try {
    const odooPartnerId = await syncCustomerToOdoo({
      name: customer.name,
      phone: customer.phone,
      identityNo: customer.identityNo ?? undefined,
      birthDate: customer.birthDate ?? undefined,
      email: legacy.email ?? undefined,
      note: customer.note ?? undefined,
    });
    return await prisma.customer.update({
      where: { id: customer.id },
      data: { odooPartnerId },
    });
  } catch (err) {
    console.error('[Odoo] Legacy promote sync hatası:', err);
    return customer;
  }
}

export async function promoteLegacyCustomer(
  legacyId: string,
  options: { force?: boolean; mevcutMusteriId?: string } = {},
) {
  const legacy = await getLegacyCustomerDetail(legacyId);

  if (options.mevcutMusteriId) {
    const existing = await prisma.customer.findUnique({ where: { id: options.mevcutMusteriId } });
    if (!existing) {
      throw codeError('CUSTOMER_NOT_FOUND', 'Mevcut müşteri bulunamadı.');
    }
    const customer = await linkLegacyToCustomer(existing.id, legacy.id);
    return { possibleDuplicate: false as const, customer };
  }

  const alreadyLinked = await prisma.customer.findFirst({
    where: { legacyCustomerId: legacy.id },
  });
  if (alreadyLinked) {
    return { possibleDuplicate: false as const, customer: alreadyLinked };
  }

  if (!options.force) {
    const duplicate = await findPossibleDuplicate(legacy);
    if (duplicate) {
      return {
        possibleDuplicate: true as const,
        mevcutMusteri: {
          id: duplicate.id,
          name: duplicate.name,
          phone: duplicate.phone,
          identityNo: duplicate.identityNo,
          legacyCustomerId: duplicate.legacyCustomerId,
        },
      };
    }
  }

  const customer = await createCustomerFromLegacy(legacy);
  return { possibleDuplicate: false as const, customer };
}
