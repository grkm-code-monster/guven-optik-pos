import {
  CashMovementType,
  ItemStatus,
  LinkType,
  PaymentType,
  Prisma,
  ProductCategory,
  ProductType,
  Role,
  SaleStatus,
  ShiftStatus,
} from '@prisma/client';
import { prisma } from '../../database/prisma';
import { appendPartnerNote, execute } from '../odoo/odoo.service';
import { faturaAlacakHesabi, faturaSirketi, odooTahsilatOlustur, odooTahsilatiFaturayaBagla, tahsilatYevmiyesi } from '../odoo/odoo-tahsilat';
import { getCompanyIdFromLokasyon, resolveBranchStockLocationId } from '../odoo/odooLocations';
import { resolveWarehouseIdForCompany, validateSalePickingsFromBranch } from '../odoo/odoo-delivery.util';
import { stoksuzKaynakUygula } from './lens-kapat.service';
import { ODOO_TAX_CHART_COMPANY_ID, readProductSaleTaxRate, resolvePosLineTax } from '../odoo/odoo-tax.util';
import { resolveStandardPriceAcrossCompanies } from '../odoo/odoo-standard-price.util';
import { createBildirimler } from '../bildirim/bildirim.service';
import { calculateCommission } from '../payments/commission.service';
import { tetikleSatisEFatura } from '../efatura/uyumsoft-efatura.service';
import { generateSatisReferansNo } from '../shared/referans-no.util';
import { ensureOpenShift } from '../shifts/shift.service';
import type {
  AddSaleItemInputType,
  ConfirmSaleInputType,
  CreateSaleInputType,
  DuzenleSaleItemFiyatInputType,
  DuzenleSaleItemKdvInputType,
  DuzenleSaleItemPrescriptionInputType,
  ReassignSaleUserInputType,
  UpdateDraftMetaInputType,
  VoidSaleInputType,
} from './sale.types';
import { isLabEligibleSaleItem, refreshLabCategoryFromOdoo } from './sale-item-lab.util';
import { updateOzelSiparisDurum } from '../ozel-siparis/ozel-siparis.service';
import { calcInclusiveLineAmounts, resolveSaleItemTaxRate } from './sale-tax.util';
import type { JwtPayload } from '../auth/auth.types';

function codeError(code: string, message: string) {
  const err = new Error(code) as Error & { code: string; message: string };
  err.code = code;
  err.message = message;
  return err;
}

function calcNearSph(farSph: Prisma.Decimal, add: Prisma.Decimal): Prisma.Decimal {
  return farSph.plus(add);
}

const ODOO_PLACEHOLDER_NAME = '__ODOO_PLACEHOLDER__';
let odooPlaceholderProductIdCache: string | null = null;

async function getOdooPlaceholderProduct() {
  if (odooPlaceholderProductIdCache) {
    const cached = await prisma.product.findUnique({ where: { id: odooPlaceholderProductIdCache } });
    if (cached) return cached;
    odooPlaceholderProductIdCache = null;
  }
  const existing = await prisma.product.findFirst({ where: { name: ODOO_PLACEHOLDER_NAME } });
  if (existing) {
    odooPlaceholderProductIdCache = existing.id;
    return existing;
  }
  const created = await prisma.product.create({
    data: {
      name: ODOO_PLACEHOLDER_NAME,
      productType: ProductType.READY,
      category: ProductCategory.ACCESSORY,
      price: new Prisma.Decimal(0),
      taxRate: new Prisma.Decimal(0),
      isActive: false,
    },
  });
  odooPlaceholderProductIdCache = created.id;
  return created;
}

async function resolveProductForInput(input: AddSaleItemInputType) {
  const raw = input.productId;
  const isOdoo = typeof raw === 'string' && raw.startsWith('odoo_');
  if (isOdoo) {
    const odooId = (input.odooProductId ?? raw.replace(/^odoo_/, '')) || null;
    const odooName = input.odooProductName ?? null;
    const local = await prisma.product.findUnique({ where: { id: raw } });
    if (local?.isActive) {
      return {
        product: local,
        resolvedProductId: local.id,
        resolvedOdooProductId: odooId,
        resolvedOdooProductName: odooName,
        isOdooPlaceholder: false,
      };
    }
    const placeholder = await getOdooPlaceholderProduct();
    // Geçici: Odoo BAKIM (kategori 63) hizmet kalemleri READY/ACCESSORY placeholder üzerinden referanslanır
    return {
      product: placeholder,
      resolvedProductId: placeholder.id,
      resolvedOdooProductId: odooId,
      resolvedOdooProductName: odooName,
      isOdooPlaceholder: true,
    };
  }
  const local = await prisma.product.findUnique({ where: { id: raw } });
  if (!local?.isActive) throw codeError('PRODUCT_NOT_FOUND', 'Ürün bulunamadı.');
  return {
    product: local,
    resolvedProductId: local.id,
    resolvedOdooProductId: input.odooProductId ?? null,
    resolvedOdooProductName: input.odooProductName ?? null,
    isOdooPlaceholder: false,
  };
}

function isLensCategory(product: { category: ProductCategory }, input: AddSaleItemInputType) {
  if (product.category === ProductCategory.LENS_RX) return true;
  if (input.odooCategoryId != null && input.linkType) return true;
  return false;
}

export async function recalcSaleTotals(
  db: Prisma.TransactionClient | typeof prisma,
  saleId: string,
) {
  const items = await db.saleItem.findMany({
    where: { saleId, status: { not: ItemStatus.VOID } },
    include: { product: { select: { taxRate: true } } },
  });

  let taxTotal = new Prisma.Decimal(0);
  let grossTotal = new Prisma.Decimal(0);
  let discountTotal = new Prisma.Decimal(0);

  for (const item of items) {
    // 22.10.2026 düzeltmesi — ÖNCEDEN: recalcSaleTotals, kalem eklenirken/
    // düzenlenirken (addSaleItem/updateSaleItem) personelin ELLE seçtiği veya
    // kategoriye göre doğru atanmış taxRate'i (örn. CAM/LENS %10) YOK SAYIYOR,
    // her çağrıda resolveSaleItemTaxRate'i inputTaxRate GÖNDERMEDEN yeniden
    // çalıştırıyordu. Bu da odooProductId yoksa (yerel stok camlar gibi) ve
    // Product.taxRate DB'de hâlâ şema varsayılanı %20'deyse (kategoriye göre
    // doğru oran sadece satış anında frontend'den geliyor, Product tablosunun
    // kendisine yazılmıyor), doğru atanmış %10'un her satış kalemi
    // değişikliğinde (miktar/iskonto değişince, confirmSale'de, vb.) sessizce
    // %20'ye geri dönmesine yol açıyordu — KDV ve "Vergi Hariç" toplamları
    // şişiyordu. Artık kalemin ZATEN SAHİP OLDUĞU (add/update sırasında doğru
    // çözülmüş) taxRate'i inputTaxRate olarak tekrar veriyoruz; recalc sadece
    // tutarları yeniden toplar, KDV oranını yeniden TAHMİN ETMEZ.
    const taxRateNum = await resolveSaleItemTaxRate({
      inputTaxRate: item.taxRate != null ? Number(item.taxRate) : null,
      odooProductId: item.odooProductId,
      productTaxRate: item.product.taxRate,
    });
    const taxRate = new Prisma.Decimal(taxRateNum);
    const { taxAmount, lineTotal } = calcInclusiveLineAmounts({
      unitPrice: item.unitPrice,
      qty: item.qty,
      discount: item.discount,
      taxRate,
    });
    await db.saleItem.update({
      where: { id: item.id },
      data: { taxRate, taxAmount, lineTotal },
    });
    grossTotal = grossTotal.plus(item.unitPrice.times(item.qty));
    discountTotal = discountTotal.plus(item.discount);
    taxTotal = taxTotal.plus(taxAmount);
  }

  const netTotal = grossTotal.minus(discountTotal);

  return db.sale.update({
    where: { id: saleId },
    data: { grossTotal, discountTotal, taxTotal, netTotal },
  });
}

export async function createSale(userId: string, branchId: string, input: CreateSaleInputType) {
  const shift = await prisma.shift.findUnique({ where: { id: input.shiftId } });
  if (!shift || shift.status !== ShiftStatus.OPEN || shift.branchId !== branchId) {
    throw codeError('SHIFT_NOT_OPEN', 'Vardiya açık olmalı.');
  }

  return prisma.sale.create({
    data: {
      customerId: input.customerId,
      userId,
      branchId,
      shiftId: input.shiftId,
      grossTotal: new Prisma.Decimal(0),
      discountTotal: new Prisma.Decimal(0),
      netTotal: new Prisma.Decimal(0),
      taxTotal: new Prisma.Decimal(0),
      status: SaleStatus.DRAFT,
    },
  });
}

export async function addSaleItem(saleId: string, input: AddSaleItemInputType) {
  const sale = await prisma.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  if (sale.status !== SaleStatus.DRAFT) throw codeError('SALE_NOT_EDITABLE', 'Satış düzenlenemez.');

  const { product, resolvedProductId, resolvedOdooProductId, resolvedOdooProductName } =
    await resolveProductForInput(input);

  if (isLensCategory(product, input)) {
    const hasLinked = Boolean(input.linkedItemId);
    const hasCustomerFrame = input.linkType === 'CUSTOMER_FRAME';
    if (!hasLinked && !hasCustomerFrame) {
      throw codeError('LENS_REQUIRES_FRAME_LINK', 'Cam kalemi bir çerçeveye bağlı olmalı.');
    }
  }

  const unitPrice = new Prisma.Decimal(input.unitPrice);
  const discount = new Prisma.Decimal(input.discount);
  const qty = input.qty;
  const taxRateNum = await resolveSaleItemTaxRate({
    inputTaxRate: (input as { taxRate?: number | null }).taxRate,
    odooProductId: resolvedOdooProductId,
    productTaxRate: product.taxRate,
  });
  const taxRate = new Prisma.Decimal(taxRateNum);

  const { taxAmount, lineTotal } = calcInclusiveLineAmounts({
    unitPrice,
    qty,
    discount,
    taxRate,
  });

  const result = await prisma.$transaction(async (tx) => {
    const saleItem = await tx.saleItem.create({
      data: {
        saleId,
        productId: resolvedProductId,
        odooCategoryId: input.odooCategoryId ?? null,
        odooProductId: resolvedOdooProductId,
        odooProductName: resolvedOdooProductName,
        lotNo: input.lotNo?.trim() || null,
        qty,
        unitPrice,
        discount,
        taxRate,
        taxAmount,
        lineTotal,
        linkedItemId: input.linkedItemId,
        linkType: input.linkType,
        status: ItemStatus.PENDING,
        maintenanceNature: input.maintenanceNature?.trim() || null,
        ...({ stoksuzKaynak: input.stoksuzKaynak ?? null } as Record<string, unknown>),
        maintenanceDescription: input.maintenanceDescription?.trim() || null,
      },
    });

    let prescription = null as any;
    let prescriptionMissing = false;

    if (product.productType === ProductType.PRESCRIBED || input.prescription) {
      if (input.prescription) {
        const r_sph = input.prescription.r_sph ? new Prisma.Decimal(input.prescription.r_sph) : null;
        const r_add = input.prescription.r_add ? new Prisma.Decimal(input.prescription.r_add) : null;
        const l_sph = input.prescription.l_sph ? new Prisma.Decimal(input.prescription.l_sph) : null;
        const l_add = input.prescription.l_add ? new Prisma.Decimal(input.prescription.l_add) : null;

        const near_r_sph =
          r_sph && r_add ? calcNearSph(r_sph, r_add) : (input.prescription.near_r_sph ? new Prisma.Decimal(input.prescription.near_r_sph) : null);
        const near_l_sph =
          l_sph && l_add ? calcNearSph(l_sph, l_add) : (input.prescription.near_l_sph ? new Prisma.Decimal(input.prescription.near_l_sph) : null);

        prescription = await tx.prescription.create({
          data: {
            saleItemId: saleItem.id,
            prescriptionType: input.prescription.prescriptionType,
            prescriptionSource: input.prescription.prescriptionSource,
            doctorName: input.prescription.doctorName,
            prescriptionDate: input.prescription.prescriptionDate ? new Date(input.prescription.prescriptionDate) : undefined,
            eReceteCode: input.prescription.eReceteCode,

            r_pd: input.prescription.r_pd ? new Prisma.Decimal(input.prescription.r_pd) : undefined,
            r_sph: input.prescription.r_sph ? new Prisma.Decimal(input.prescription.r_sph) : undefined,
            r_cyl: input.prescription.r_cyl ? new Prisma.Decimal(input.prescription.r_cyl) : undefined,
            r_aks: input.prescription.r_aks,
            r_add: input.prescription.r_add ? new Prisma.Decimal(input.prescription.r_add) : undefined,

            l_pd: input.prescription.l_pd ? new Prisma.Decimal(input.prescription.l_pd) : undefined,
            l_sph: input.prescription.l_sph ? new Prisma.Decimal(input.prescription.l_sph) : undefined,
            l_cyl: input.prescription.l_cyl ? new Prisma.Decimal(input.prescription.l_cyl) : undefined,
            l_aks: input.prescription.l_aks,
            l_add: input.prescription.l_add ? new Prisma.Decimal(input.prescription.l_add) : undefined,

            near_r_sph: near_r_sph ?? undefined,
            near_l_sph: near_l_sph ?? undefined,

            lens_r_sph: input.prescription.lens_r_sph ? new Prisma.Decimal(input.prescription.lens_r_sph) : undefined,
            lens_r_cyl: input.prescription.lens_r_cyl ? new Prisma.Decimal(input.prescription.lens_r_cyl) : undefined,
            lens_r_aks: input.prescription.lens_r_aks,
            lens_r_bc: input.prescription.lens_r_bc ? new Prisma.Decimal(input.prescription.lens_r_bc) : undefined,
            lens_r_dia: input.prescription.lens_r_dia ? new Prisma.Decimal(input.prescription.lens_r_dia) : undefined,
            lens_r_add: input.prescription.lens_r_add ? new Prisma.Decimal(input.prescription.lens_r_add) : undefined,
            lens_r_color: input.prescription.lens_r_color,
            lens_r_brand: input.prescription.lens_r_brand,

            lens_l_sph: input.prescription.lens_l_sph ? new Prisma.Decimal(input.prescription.lens_l_sph) : undefined,
            lens_l_cyl: input.prescription.lens_l_cyl ? new Prisma.Decimal(input.prescription.lens_l_cyl) : undefined,
            lens_l_aks: input.prescription.lens_l_aks,
            lens_l_bc: input.prescription.lens_l_bc ? new Prisma.Decimal(input.prescription.lens_l_bc) : undefined,
            lens_l_dia: input.prescription.lens_l_dia ? new Prisma.Decimal(input.prescription.lens_l_dia) : undefined,
            lens_l_add: input.prescription.lens_l_add ? new Prisma.Decimal(input.prescription.lens_l_add) : undefined,
            lens_l_color: input.prescription.lens_l_color,
            lens_l_brand: input.prescription.lens_l_brand,

            solution: input.prescription.solution,
            solutionQty: input.prescription.solutionQty,
          },
        });
      } else {
        prescriptionMissing = true;
      }
    }

    let frames = [] as any[];
    if (input.frames?.length) {
      frames = await Promise.all(
        input.frames.map((f) =>
          tx.frame.create({
            data: {
              saleItemId: saleItem.id,
              sortOrder: f.sortOrder,
              barcode: f.barcode,
              brand: f.brand,
              model: f.model,
              h: f.h ? new Prisma.Decimal(f.h) : undefined,
              cap: f.cap ? new Prisma.Decimal(f.cap) : undefined,
              vertex: f.vertex ? new Prisma.Decimal(f.vertex) : undefined,
              pantos: f.pantos ? new Prisma.Decimal(f.pantos) : undefined,
              frameAngle: f.frameAngle ? new Prisma.Decimal(f.frameAngle) : undefined,
            },
          }),
        ),
      );
    }

    if (input.pairWithItemId) {
      const partner = await tx.saleItem.findFirst({
        where: {
          id: input.pairWithItemId,
          saleId,
          linkType: LinkType.CUSTOMER_FRAME,
          pairedItemId: null,
        },
      });
      if (!partner) {
        throw codeError('PAIR_ITEM_NOT_FOUND', 'Eşleştirilecek cam kalemi bulunamadı veya zaten eşleşmiş.');
      }
      await tx.saleItem.update({
        where: { id: saleItem.id },
        data: { pairedItemId: partner.id },
      });
      await tx.saleItem.update({
        where: { id: partner.id },
        data: { pairedItemId: saleItem.id },
      });
    }

    await recalcSaleTotals(tx, saleId);

    return { saleItem, prescription, frames, prescription_missing: prescriptionMissing };
  });

  return result;
}

export async function updateSaleItem(saleItemId: string, input: AddSaleItemInputType) {
  const saleItem = await prisma.saleItem.findUnique({ where: { id: saleItemId }, include: { sale: true, product: true } });
  if (!saleItem) throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  if (saleItem.sale.status !== SaleStatus.DRAFT) throw codeError('SALE_NOT_EDITABLE', 'Satış düzenlenemez.');

  const { product, resolvedProductId, resolvedOdooProductId, resolvedOdooProductName } =
    await resolveProductForInput(input);

  if (isLensCategory(product, input)) {
    const hasLinked = Boolean(input.linkedItemId);
    const hasCustomerFrame = input.linkType === 'CUSTOMER_FRAME';
    if (!hasLinked && !hasCustomerFrame) {
      throw codeError('LENS_REQUIRES_FRAME_LINK', 'Cam kalemi bir çerçeveye bağlı olmalı.');
    }
  }

  const unitPrice = new Prisma.Decimal(input.unitPrice);
  const discount = new Prisma.Decimal(input.discount);
  const qty = input.qty;
  const taxRateNum = await resolveSaleItemTaxRate({
    inputTaxRate: (input as { taxRate?: number | null }).taxRate,
    odooProductId: resolvedOdooProductId,
    productTaxRate: product.taxRate,
  });
  const taxRate = new Prisma.Decimal(taxRateNum);
  const { taxAmount, lineTotal } = calcInclusiveLineAmounts({
    unitPrice,
    qty,
    discount,
    taxRate,
  });

  const updated = await prisma.$transaction(async (tx) => {
    const upd = await tx.saleItem.update({
      where: { id: saleItemId },
      data: {
        productId: resolvedProductId,
        odooCategoryId: input.odooCategoryId ?? null,
        odooProductId: resolvedOdooProductId,
        odooProductName: resolvedOdooProductName,
        lotNo: input.lotNo?.trim() || null,
        qty,
        unitPrice,
        discount,
        taxRate,
        taxAmount,
        lineTotal,
        linkedItemId: input.linkedItemId,
        linkType: input.linkType,
        maintenanceNature: input.maintenanceNature?.trim() || null,
        ...({ stoksuzKaynak: input.stoksuzKaynak ?? null } as Record<string, unknown>),
        maintenanceDescription: input.maintenanceDescription?.trim() || null,
      },
    });

    await tx.prescription.deleteMany({ where: { saleItemId: saleItemId } });
    if (product.productType === ProductType.PRESCRIBED && input.prescription) {
      const r_sph = input.prescription.r_sph ? new Prisma.Decimal(input.prescription.r_sph) : null;
      const r_add = input.prescription.r_add ? new Prisma.Decimal(input.prescription.r_add) : null;
      const l_sph = input.prescription.l_sph ? new Prisma.Decimal(input.prescription.l_sph) : null;
      const l_add = input.prescription.l_add ? new Prisma.Decimal(input.prescription.l_add) : null;

      const near_r_sph = r_sph && r_add ? calcNearSph(r_sph, r_add) : (input.prescription.near_r_sph ? new Prisma.Decimal(input.prescription.near_r_sph) : null);
      const near_l_sph = l_sph && l_add ? calcNearSph(l_sph, l_add) : (input.prescription.near_l_sph ? new Prisma.Decimal(input.prescription.near_l_sph) : null);

      await tx.prescription.create({
        data: {
          saleItemId: upd.id,
          prescriptionType: input.prescription.prescriptionType,
          prescriptionSource: input.prescription.prescriptionSource,
          doctorName: input.prescription.doctorName,
          prescriptionDate: input.prescription.prescriptionDate ? new Date(input.prescription.prescriptionDate) : undefined,
          eReceteCode: input.prescription.eReceteCode,
          r_pd: input.prescription.r_pd ? new Prisma.Decimal(input.prescription.r_pd) : undefined,
          r_sph: input.prescription.r_sph ? new Prisma.Decimal(input.prescription.r_sph) : undefined,
          r_cyl: input.prescription.r_cyl ? new Prisma.Decimal(input.prescription.r_cyl) : undefined,
          r_aks: input.prescription.r_aks,
          r_add: input.prescription.r_add ? new Prisma.Decimal(input.prescription.r_add) : undefined,
          l_pd: input.prescription.l_pd ? new Prisma.Decimal(input.prescription.l_pd) : undefined,
          l_sph: input.prescription.l_sph ? new Prisma.Decimal(input.prescription.l_sph) : undefined,
          l_cyl: input.prescription.l_cyl ? new Prisma.Decimal(input.prescription.l_cyl) : undefined,
          l_aks: input.prescription.l_aks,
          l_add: input.prescription.l_add ? new Prisma.Decimal(input.prescription.l_add) : undefined,
          near_r_sph: near_r_sph ?? undefined,
          near_l_sph: near_l_sph ?? undefined,
          lens_r_sph: input.prescription.lens_r_sph ? new Prisma.Decimal(input.prescription.lens_r_sph) : undefined,
          lens_r_cyl: input.prescription.lens_r_cyl ? new Prisma.Decimal(input.prescription.lens_r_cyl) : undefined,
          lens_r_aks: input.prescription.lens_r_aks,
          lens_r_bc: input.prescription.lens_r_bc ? new Prisma.Decimal(input.prescription.lens_r_bc) : undefined,
          lens_r_dia: input.prescription.lens_r_dia ? new Prisma.Decimal(input.prescription.lens_r_dia) : undefined,
          lens_r_add: input.prescription.lens_r_add ? new Prisma.Decimal(input.prescription.lens_r_add) : undefined,
          lens_r_color: input.prescription.lens_r_color,
          lens_r_brand: input.prescription.lens_r_brand,
          lens_l_sph: input.prescription.lens_l_sph ? new Prisma.Decimal(input.prescription.lens_l_sph) : undefined,
          lens_l_cyl: input.prescription.lens_l_cyl ? new Prisma.Decimal(input.prescription.lens_l_cyl) : undefined,
          lens_l_aks: input.prescription.lens_l_aks,
          lens_l_bc: input.prescription.lens_l_bc ? new Prisma.Decimal(input.prescription.lens_l_bc) : undefined,
          lens_l_dia: input.prescription.lens_l_dia ? new Prisma.Decimal(input.prescription.lens_l_dia) : undefined,
          lens_l_add: input.prescription.lens_l_add ? new Prisma.Decimal(input.prescription.lens_l_add) : undefined,
          lens_l_color: input.prescription.lens_l_color,
          lens_l_brand: input.prescription.lens_l_brand,
          solution: input.prescription.solution,
          solutionQty: input.prescription.solutionQty,
        },
      });
    }

    await tx.frame.deleteMany({ where: { saleItemId: saleItemId } });
    if (input.frames?.length) {
      await Promise.all(
        input.frames.map((f) =>
          tx.frame.create({
            data: {
              saleItemId: upd.id,
              sortOrder: f.sortOrder,
              barcode: f.barcode,
              brand: f.brand,
              model: f.model,
              h: f.h ? new Prisma.Decimal(f.h) : undefined,
              cap: f.cap ? new Prisma.Decimal(f.cap) : undefined,
              vertex: f.vertex ? new Prisma.Decimal(f.vertex) : undefined,
              pantos: f.pantos ? new Prisma.Decimal(f.pantos) : undefined,
              frameAngle: f.frameAngle ? new Prisma.Decimal(f.frameAngle) : undefined,
            },
          }),
        ),
      );
    }

    await recalcSaleTotals(tx, upd.saleId);
    return upd;
  });

  return updated;
}

export async function removeSaleItem(saleItemId: string) {
  const saleItem = await prisma.saleItem.findUnique({ where: { id: saleItemId }, include: { sale: true } });
  if (!saleItem) throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  if (saleItem.sale.status !== SaleStatus.DRAFT) throw codeError('SALE_NOT_EDITABLE', 'Satış düzenlenemez.');

  await prisma.saleItem.update({
    where: { id: saleItemId },
    data: { status: ItemStatus.VOID },
  });
  // 18.11.2026 — cama bağlı "Özel İşlem" kalemleri (linkedItemId = cam, linkType yok)
  // cam silinince onunla birlikte silinir (çerçeveye bağlı camlara dokunulmaz).
  await prisma.saleItem.updateMany({
    where: { saleId: saleItem.saleId, linkedItemId: saleItemId, linkType: null, status: { not: ItemStatus.VOID } },
    data: { status: ItemStatus.VOID },
  });

  await recalcSaleTotals(prisma, saleItem.saleId);
  return { ok: true };
}

const STATUS_ALLOWED_ROLES: Partial<Record<ItemStatus, Role[]>> = {
  ORDERED: [Role.SALES_STAFF, Role.STORE_MANAGER, Role.WAREHOUSE_MANAGER, Role.ADMIN],
  IN_LAB: [Role.WORKSHOP_STAFF, Role.WAREHOUSE_MANAGER, Role.STORE_MANAGER, Role.ADMIN],
  READY: [Role.WORKSHOP_STAFF, Role.WAREHOUSE_MANAGER, Role.STORE_MANAGER, Role.ADMIN],
  DELIVERED: [Role.SALES_STAFF, Role.STORE_MANAGER, Role.ADMIN],
  PENDING: [Role.ADMIN, Role.STORE_MANAGER],
};

function assertStatusTransitionAllowed(
  role: Role,
  targetStatus: ItemStatus,
  canWorkAtolye = false,
): void {
  const atolyeStatuses: ItemStatus[] = [ItemStatus.IN_LAB, ItemStatus.READY];
  if (canWorkAtolye && atolyeStatuses.includes(targetStatus)) {
    return;
  }

  const allowed = STATUS_ALLOWED_ROLES[targetStatus];
  if (!allowed?.includes(role)) {
    throw codeError('FORBIDDEN_STATUS_TRANSITION', 'Bu durum geçişi için yetkiniz yok.');
  }
}

export async function updateSaleItemStatus(
  saleItemId: string,
  status: ItemStatus,
  role: Role,
  canWorkAtolye = false,
  options?: {
    deliveryDate?: Date | null;
    atolyeBranchId?: string;
    userId?: string;
  },
) {
  assertStatusTransitionAllowed(role, status, canWorkAtolye);

  const existing = await prisma.saleItem.findUnique({
    where: { id: saleItemId },
    include: { product: { select: { category: true } } },
  });
  if (!existing) throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');

  const data: Prisma.SaleItemUpdateInput = {
    status,
    ...(options?.deliveryDate !== undefined ? { deliveryDate: options.deliveryDate } : {}),
  };

  if (status === ItemStatus.IN_LAB) {
    const refreshed = await refreshLabCategoryFromOdoo({ ...existing, id: saleItemId });
    if (!isLabEligibleSaleItem(refreshed)) {
      throw codeError(
        'NOT_LAB_ELIGIBLE_ITEM',
        'Bu ürün laboratuvar sürecine tabi değil. Cam/lens kalemini seçin; çerçeve kalemleri laboratuvara gönderilemez.',
      );
    }

    const atolyeBranchId = options?.atolyeBranchId?.trim();
    if (!atolyeBranchId) {
      throw codeError('ATOLYE_BRANCH_REQUIRED', 'Laboratuvara gönderim için atölye şubesi seçilmelidir.');
    }

    const branch = await prisma.branch.findUnique({ where: { id: atolyeBranchId } });
    if (!branch?.hasAtolye) {
      throw codeError('ATOLYE_BRANCH_INVALID', 'Seçilen şubenin atölyesi yok.');
    }

    data.atolyeBranchId = atolyeBranchId;
    data.sentToLabAt = new Date();
    data.sentToLabByUserId = options?.userId ?? null;
  }

  const saleItem = await prisma.$transaction(async (tx) => {
    const updated = await tx.saleItem.update({
      where: { id: saleItemId },
      data,
    });
    if (status === ItemStatus.READY) {
      await tx.sale.update({
        where: { id: existing.saleId },
        data: { updatedAt: new Date() },
      });
    }
    return updated;
  });

  // Depo Yönetimi > Özel Siparişler ekranıyla senkron kalsın: bu kalem bir özel
  // siparişe bağlıysa ve teslim edildiyse, siparişin durumunu da güncelle.
  if (status === ItemStatus.DELIVERED) {
    try {
      const baglıSiparis = await prisma.ozelSiparis.findFirst({ where: { saleItemId } });
      if (baglıSiparis && baglıSiparis.durum !== 'TESLIM_EDILDI' && baglıSiparis.durum !== 'IPTAL') {
        await updateOzelSiparisDurum(baglıSiparis.id, {
          durum: 'TESLIM_EDILDI',
          userId: options?.userId,
          bildirimGonder: false,
        });
      }
    } catch (err) {
      console.error('[updateSaleItemStatus] Özel sipariş senkron hatası:', err);
    }
  }

  return saleItem;
}

const ATOLYE_PANEL_ROLES: Role[] = [
  Role.WORKSHOP_STAFF,
  Role.STORE_MANAGER,
  Role.ADMIN,
  Role.WAREHOUSE_MANAGER,
];

function hasAtolyePanelAccess(user: JwtPayload): boolean {
  if (user.canWorkAtolye) return true;
  return ATOLYE_PANEL_ROLES.includes(user.role);
}

function assertAtolyeKuyrukAccess(user: JwtPayload, branchId: string): void {
  if (!hasAtolyePanelAccess(user)) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const crossBranchRoles: Role[] = [Role.ADMIN, Role.STORE_MANAGER];
  if (!crossBranchRoles.includes(user.role) && branchId !== user.branchId) {
    throw codeError('FORBIDDEN_ATOLYE_BRANCH', 'Bu atölye kuyruğuna erişim yetkiniz yok.');
  }
}

export function assertAtolyePanelAccess(user: JwtPayload, branchId: string): void {
  assertAtolyeKuyrukAccess(user, branchId);
}

function istanbulDayBounds(now = new Date()): { start: Date; end: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  const start = new Date(`${y}-${m}-${d}T00:00:00+03:00`);
  const end = new Date(`${y}-${m}-${d}T23:59:59.999+03:00`);
  return { start, end };
}

export async function getAtolyeKuyruk(
  user: JwtPayload,
  branchId: string,
  durum: 'IN_LAB' | 'READY',
) {
  assertAtolyeKuyrukAccess(user, branchId);

  const where: Prisma.SaleItemWhereInput = {
    atolyeBranchId: branchId,
    status: durum,
    sale: { status: SaleStatus.PAID },
  };

  if (durum === 'READY') {
    const { start, end } = istanbulDayBounds();
    where.OR = [
      { sentToLabAt: { gte: start, lte: end } },
      { sale: { updatedAt: { gte: start, lte: end } } },
    ];
  }

  return prisma.saleItem.findMany({
    where,
    include: {
      product: { select: { name: true, category: true } },
      sale: {
        select: {
          id: true,
          createdAt: true,
          customer: { select: { name: true, phone: true } },
        },
      },
    },
    orderBy: durum === 'IN_LAB'
      ? [{ sentToLabAt: 'asc' }, { sale: { createdAt: 'asc' } }]
      : [{ sale: { updatedAt: 'desc' } }, { sentToLabAt: 'desc' }],
  });
}

/** Mağazaların yapamadığı işlerin gittiği merkez atölye (15.12.2026). */
export const MERKEZ_ATOLYE_KODU = 'GVN2';

/**
 * Laboratuvara gönderimde seçilebilecek atölyeler.
 * 15.12.2026: şubenin öncelikli atölyesi (Branch.varsayilanAtolyeId) tanımlıysa liste
 * [öncelikli atölye, GVN2] olur ve öncelikli olan İLK sırada gelir (ekran ilkini seçili açar).
 * Tanımlı değilse (ör. merkez/admin kullanıcısı) eskisi gibi bütün atölyeler.
 */
export async function getAtolyeBranches(subeId?: string | null) {
  const hepsi = await prisma.branch.findMany({
    where: { hasAtolye: true, isActive: true },
    select: { id: true, name: true, code: true },
    orderBy: { name: 'asc' },
  });
  if (!subeId) return hepsi;
  const sube = (await (prisma as any).branch.findUnique({ where: { id: subeId }, select: { varsayilanAtolyeId: true } })) as { varsayilanAtolyeId: string | null } | null;
  const oncelikli = hepsi.find((b) => b.id === sube?.varsayilanAtolyeId);
  if (!oncelikli) return hepsi;
  const merkez = hepsi.find((b) => b.code === MERKEZ_ATOLYE_KODU);
  return merkez && merkez.id !== oncelikli.id ? [oncelikli, merkez] : [oncelikli];
}

/**
 * 15.12.2026 — Atölye (GVN3/GVN6 …) kendisine gelen işi yapamıyorsa işi GVN2 atölyesine yönlendirir.
 * Sadece atölyede bekleyen (IN_LAB) kalem; işi yapan atölyenin kuyruğuna erişimi olan kullanıcı.
 */
export async function atolyeMerkezeYonlendir(user: JwtPayload, saleItemId: string, not?: string) {
  const item = await prisma.saleItem.findUnique({ where: { id: saleItemId }, select: { id: true, status: true, atolyeBranchId: true, saleId: true } });
  if (!item) throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  if (item.status !== ItemStatus.IN_LAB || !item.atolyeBranchId) throw codeError('NOT_IN_ATOLYE', 'Kalem atölye kuyruğunda değil.');
  assertAtolyePanelAccess(user, item.atolyeBranchId);
  const merkez = await prisma.branch.findUnique({ where: { code: MERKEZ_ATOLYE_KODU } });
  if (!merkez?.hasAtolye || !merkez.isActive) throw codeError('ATOLYE_BRANCH_INVALID', 'GVN2 atölyesi tanımlı değil.');
  if (merkez.id === item.atolyeBranchId) throw codeError('ATOLYE_ZATEN_MERKEZ', 'İş zaten GVN2 atölyesinde.');
  await prisma.$transaction([
    prisma.saleItem.update({ where: { id: item.id }, data: { atolyeBranchId: merkez.id } }),
    prisma.auditLog.create({
      data: {
        userId: user.userId, action: 'ATOLYE_YONLENDIR', entity: 'SaleItem', entityId: item.id,
        payload: { saleId: item.saleId, eskiAtolyeId: item.atolyeBranchId, yeniAtolyeId: merkez.id, not: not?.trim() || null },
      },
    }),
  ]);
  return { ok: true, atolyeBranchId: merkez.id };
}

// Personel Fiyat Listesi: Fiyat = (maliyet × (1 + KDV oranı)) × 1.20
// Maliyet Odoo standard_price'tan (iskontosuz alış fiyatı), KDV oranı ürünün Odoo satış vergisinden okunur.
export async function hesaplaPersonelFiyati(odooProductIdRaw: string) {
  const odooProductId = Number(String(odooProductIdRaw).replace(/^odoo_/, ''));
  if (!odooProductId) {
    throw codeError('PRODUCT_ID_MISSING', 'Odoo ürün ID bulunamadı.');
  }

  const { price: maliyet } = await resolveStandardPriceAcrossCompanies('product.product', odooProductId);
  const kdvOrani = await readProductSaleTaxRate(odooProductId);
  const fiyat = maliyet * (1 + kdvOrani / 100) * 1.2;

  return {
    maliyet: Math.round(maliyet * 100) / 100,
    kdvOrani,
    fiyat: Math.round(fiyat * 100) / 100,
  };
}

// Satış akışında KDV oranı artık personelin ELLE seçtiği bir alan DEĞİL —
// (16.10.2026, %20 yerine %10 girilmesi hatası sonrası) ürün Odoo'da
// hangi vergiye bağlıysa o oran burada okunup frontend'e salt-okunur olarak
// gösteriliyor. Personel artık bu oranı DEĞİŞTİREMİYOR; yanlış/eksik
// olduğu sonradan fark edilirse düzeltme yolu duzenleSaleItemKdv'dir
// (admin-only, bkz. yukarı).
export async function getUrunKdvOrani(odooProductIdRaw: string): Promise<number> {
  const odooProductId = Number(String(odooProductIdRaw).replace(/^odoo_/, ''));
  if (!odooProductId) {
    throw codeError('PRODUCT_ID_MISSING', 'Odoo ürün ID bulunamadı.');
  }
  return readProductSaleTaxRate(odooProductId);
}

export async function confirmSale(saleId: string, userId: string, role: Role, input: ConfirmSaleInputType) {
  let sale = await prisma.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  if (sale.status !== SaleStatus.DRAFT) throw codeError('SALE_NOT_EDITABLE', 'Satış düzenlenemez.');

  await recalcSaleTotals(prisma, saleId);
  sale = await prisma.sale.findUniqueOrThrow({ where: { id: saleId } });

  const now = new Date();

  // 09.11.2026 — Önceki günden kalan taslak bugün tamamlanıyorsa satış BUGÜNE ve bugünün açık
  // vardiyasına yazılır. Önceden taslağın açıldığı güne/vardiyaya (kapanmış kasaya) yazılıyordu:
  // günlük kasa raporunda satış yanlış güne düşüyor, nakit ödeme kapanmış vardiyaya giriyordu
  // (Habip Bekar: taslak 07.11, satış 09.11).
  const taslakVardiya = await prisma.shift.findUnique({ where: { id: sale.shiftId }, select: { status: true } });
  if (!taslakVardiya || taslakVardiya.status !== ShiftStatus.OPEN) {
    const acikVardiya = await ensureOpenShift(userId, sale.branchId);
    sale = await prisma.sale.update({
      where: { id: saleId },
      data: { shiftId: acikVardiya.id, createdAt: now },
    });
  }

  const paymentsToCreate: Array<{
    saleId: string;
    paymentType: PaymentType;
    bankId: string | null;
    posDeviceId: string | null;
    installment: number | null;
    grossAmount: Prisma.Decimal;
    commissionRate: Prisma.Decimal | null;
    commissionAmount: Prisma.Decimal | null;
    netAmount: Prisma.Decimal;
  }> = [];
  const cashMovementsToCreate: Array<{
    branchId: string;
    shiftId: string;
    userId: string;
    type: CashMovementType;
    amount: Prisma.Decimal;
    description: string;
  }> = [];

  for (const p of input.payments) {
    if (p.paymentType === PaymentType.CARD) {
      if (!p.bankId || !p.posDeviceId || !p.installment) {
        throw codeError('CARD_PAYMENT_FIELDS_REQUIRED', 'Kart ödemesi için bankId, posDeviceId ve installment zorunludur.');
      }
      const commission = await calculateCommission(p.bankId, p.installment, p.grossAmount, now);
      paymentsToCreate.push({
        saleId,
        paymentType: p.paymentType,
        bankId: p.bankId,
        posDeviceId: p.posDeviceId,
        installment: p.installment,
        grossAmount: new Prisma.Decimal(p.grossAmount),
        commissionRate: new Prisma.Decimal(commission.commissionRate),
        commissionAmount: new Prisma.Decimal(commission.commissionAmount),
        netAmount: new Prisma.Decimal(commission.netAmount),
      });
    } else {
      paymentsToCreate.push({
        saleId,
        paymentType: p.paymentType,
        bankId: null,
        posDeviceId: null,
        installment: null,
        grossAmount: new Prisma.Decimal(p.grossAmount),
        commissionRate: null,
        commissionAmount: null,
        netAmount: new Prisma.Decimal(p.grossAmount),
      });

      if (p.paymentType === PaymentType.CASH) {
        cashMovementsToCreate.push({
          branchId: sale.branchId,
          shiftId: sale.shiftId,
          userId,
          type: CashMovementType.CASH_IN,
          amount: new Prisma.Decimal(p.grossAmount),
          description: `SALE_CASH_PAYMENT:${saleId}`,
        });
      }
    }
  }

  if (input.sgkAmount > 0) {
    paymentsToCreate.push({
      saleId,
      paymentType: PaymentType.SGK,
      bankId: null,
      posDeviceId: null,
      installment: null,
      grossAmount: new Prisma.Decimal(input.sgkAmount),
      commissionRate: null,
      commissionAmount: null,
      netAmount: new Prisma.Decimal(input.sgkAmount),
    });
  }
  if (input.vakifAmount > 0) {
    paymentsToCreate.push({
      saleId,
      paymentType: PaymentType.VAKIF,
      bankId: null,
      posDeviceId: null,
      installment: null,
      grossAmount: new Prisma.Decimal(input.vakifAmount),
      commissionRate: null,
      commissionAmount: null,
      netAmount: new Prisma.Decimal(input.vakifAmount),
    });
  }

  const totalPayments = paymentsToCreate.reduce(
    (acc, p) => acc.plus(p.netAmount),
    new Prisma.Decimal(0),
  );

  if (!totalPayments.equals(sale.netTotal)) {
    console.warn('[confirmSale] Payment toplamı sale.netTotal ile eşleşmiyor', {
      saleId,
      saleNetTotal: sale.netTotal.toString(),
      paymentSum: totalPayments.toString(),
      sgkAmount: input.sgkAmount,
      vakifAmount: input.vakifAmount,
    });
  }

  const thirdParty = new Prisma.Decimal(input.thirdPartyAmount ?? 0);
  const expectedTotal = sale.netTotal.minus(thirdParty);

  const result = await prisma.$transaction(async (tx) => {
    const claim = await tx.sale.updateMany({
      where: { id: saleId, status: SaleStatus.DRAFT },
      data: {
        status: SaleStatus.PAID,
        sgkAmount: input.sgkAmount > 0 ? new Prisma.Decimal(input.sgkAmount) : undefined,
        prescriptionAmount: input.vakifAmount > 0 ? new Prisma.Decimal(input.vakifAmount) : undefined,
      },
    });
    if (claim.count === 0) {
      throw codeError('SALE_ALREADY_PROCESSING', 'Satış zaten işleniyor veya onaylanmış.');
    }

    await tx.payment.createMany({ data: paymentsToCreate });
    if (cashMovementsToCreate.length) {
      await tx.cashMovement.createMany({ data: cashMovementsToCreate });
    }
    const updatedSale = await tx.sale.findUniqueOrThrow({ where: { id: saleId } });
    const payments = await tx.payment.findMany({ where: { saleId } });
    return { sale: updatedSale, payments };
  });

  if (!result.sale.referansNo) {
    const branchRow = await prisma.branch.findUnique({
      where: { id: sale.branchId },
      select: { code: true },
    });
    const referansNo = await generateSatisReferansNo(branchRow?.code ?? 'GVN1');
    result.sale = await prisma.sale.update({
      where: { id: saleId },
      data: { referansNo },
    });
  }

  let deliveryWarning: string | null = null;

  try {
    // 1. Müşteriyi bul
    const customer = sale.customerId
      ? await prisma.customer.findUnique({ where: { id: sale.customerId } })
      : null;

    // 2. Odoo partner ID al veya oluştur
    let odooPartnerId = customer?.odooPartnerId ?? null;
    if (!odooPartnerId && customer) {
      odooPartnerId = await execute('res.partner', 'create', [
        {
          name: customer.name,
          phone: customer.phone ?? '',
          customer_rank: 1,
        },
      ]);
      await prisma.customer.update({
        where: { id: customer.id },
        data: { odooPartnerId },
      });
    }

    if (odooPartnerId && input.pricingInvoiceNote?.trim()) {
      try {
        await appendPartnerNote(odooPartnerId, input.pricingInvoiceNote.trim());
      } catch (e) {
        console.error('[Odoo] appendPartnerNote hatası:', e);
      }
    }

    // 3. Satış kalemlerini al
    const saleItems = await prisma.saleItem.findMany({
      where: { saleId, status: { not: ItemStatus.VOID } },
      include: { product: true },
    });

    if (input.kasaIndirimTutar > 0) {
      const indirimliToplam = saleItems.reduce(
        (s, it) => s + (Number(it.unitPrice) * it.qty - Number(it.discount)),
        0,
      );

      if (indirimliToplam > 0) {
        for (const item of saleItems) {
          const itemNet = Number(item.unitPrice) * item.qty - Number(item.discount);
          const pay = itemNet / indirimliToplam;
          const ekstraIndirim = input.kasaIndirimTutar * pay;
          const yeniDiscount = new Prisma.Decimal(Number(item.discount) + ekstraIndirim);
          await prisma.saleItem.update({
            where: { id: item.id },
            data: { discount: yeniDiscount },
          });
          item.discount = yeniDiscount;
        }
        await recalcSaleTotals(prisma, saleId);
      }
    }

    // 4. Ödeme journal map
    const JOURNAL_MAP: Record<string, number> = {
      CASH: 17,
      CARD: 18,
      BANK_TRANSFER: 19,
      SGK: 20,
      VAKIF: 21,
    };

    // 5. order_line oluştur
    for (const item of saleItems) {
      const m = (input.lensOrderMeasurements ?? []).find((x: any) => x.saleItemId === item.id);
      if (m) {
        await prisma.saleItem.update({
          where: { id: item.id },
          data: { lensOrderMeasurement: m },
        });
      }
    }

    const branch = await prisma.branch.findUnique({
      where: { id: sale.branchId },
      select: { code: true, odooLocationId: true },
    });
    const branchCode = branch?.code ?? 'GVN1';
    const odooCompanyId = getCompanyIdFromLokasyon(branchCode) ?? ODOO_TAX_CHART_COMPANY_ID;
    const taxCompanyId = ODOO_TAX_CHART_COMPANY_ID;

    const orderLines: Array<[0, 0, Record<string, unknown>]> = [];
    for (const item of saleItems.filter((it) => it.odooProductId)) {
      const odooProductId = parseInt(item.odooProductId!, 10);
      // 16.10.2026 — ÖNEMLİ KÖK NEDEN DÜZELTMESİ: burada önceden HER ZAMAN
      // Odoo'daki ürünün KENDİ vergi tanımı (readProductSaleTaxRate) okunup
      // kullanılıyordu — personelin satış ekranında seçtiği/sistemin kategori
      // varsayılanıyla doldurduğu SaleItem.taxRate tamamen YOK SAYILIYORDU.
      // Bu yüzden ekranda %10 görünse bile, satış onaylanıp Odoo'ya
      // gönderilirken Odoo'daki ürün kaydı %20'ye sabitse fatura %20 kesiliyordu
      // (orijinal "KDV yi yanlış girmişiz" şikayetinin GERÇEK kök nedeni bu).
      // Artık önce yerelde (kategori varsayılanı ya da elle seçilmiş) kayıtlı
      // SaleItem.taxRate kullanılıyor; sadece o hiç yoksa/0 ise Odoo'daki ürün
      // vergisine geri dönülüyor.
      const localTaxRate = item.taxRate != null ? Number(item.taxRate) : null;
      const taxRate =
        localTaxRate != null && localTaxRate > 0
          ? localTaxRate
          : await readProductSaleTaxRate(odooProductId, taxCompanyId);
      const { taxId: odooTaxId, priceUnit } = await resolvePosLineTax({
        companyId: odooCompanyId,
        taxRate,
        unitPriceInclusive: Number(item.unitPrice),
      });
      const base = item.odooProductName ?? item.product?.name ?? 'Ürün';
      const m = (input.lensOrderMeasurements ?? []).find((x: any) => x.saleItemId === item.id);
      let name = base;
      if (m) {
        const parts: string[] = [];
        if (m.rph) parts.push(`RPH:${m.rph}`);
        if (m.lph) parts.push(`LPH:${m.lph}`);
        if (m.corridor) parts.push(`Kor:${m.corridor}`);
        if (m.rightDia) parts.push(`RDia:${m.rightDia}`);
        if (m.leftDia) parts.push(`LDia:${m.leftDia}`);
        if (m.vertex) parts.push(`Vtx:${m.vertex}`);
        if (m.pantoscopic) parts.push(`Pan:${m.pantoscopic}`);
        if (m.frameBow) parts.push(`FBow:${m.frameBow}`);
        if (parts.length > 0) name = `${base} | ${parts.join(', ')}`;
      }
      orderLines.push([
        0,
        0,
        {
          ...(odooTaxId ? { tax_id: [[6, 0, [odooTaxId]]] } : {}),
          product_id: parseInt(item.odooProductId!, 10),
          product_uom_qty: item.qty,
          // resolvePosLineTax: dahil vergi varsa fiyat aynı; yoksa matraha çevrilir — toplam değişmez
          price_unit: priceUnit,
          discount:
            Number(item.unitPrice) * item.qty > 0
              ? Math.min(100, (Number(item.discount) / (Number(item.unitPrice) * item.qty)) * 100)
              : 0,
          name,
        },
      ]);
    }

    if (orderLines.length === 0) {
      const fallback = await resolvePosLineTax({
        companyId: odooCompanyId,
        taxRate: 20,
        unitPriceInclusive: Number(sale.netTotal),
      });
      orderLines.push([
        0,
        0,
        {
          ...(fallback.taxId ? { tax_id: [[6, 0, [fallback.taxId]]] } : {}),
          product_id: 1,
          product_uom_qty: 1,
          price_unit: fallback.priceUnit,
          discount: 0,
          name: 'POS Satışı',
        },
      ]);
    }

    const warehouseId = await resolveWarehouseIdForCompany(odooCompanyId);
    const odooOrderVals: Record<string, unknown> = {
      partner_id: odooPartnerId ?? 1,
      note: `POS Satış ID: ${saleId}`,
      order_line: orderLines,
      company_id: odooCompanyId,
      ...(warehouseId ? { warehouse_id: warehouseId } : {}),
    };

    const odooOrderId = await execute(
      'sale.order',
      'create',
      [odooOrderVals],
      {},
      odooCompanyId,
    );
    await execute('sale.order', 'action_confirm', [[odooOrderId]], {}, odooCompanyId);

    const stockLocationId = branch?.odooLocationId ?? resolveBranchStockLocationId(branchCode);
    // 03.11.2026 — satılan lot/UTS Odoo'ya gönderilir; stok yoksa bile düşülür (eksiye) ve uyarı verilir.
    const satilanLotlar = saleItems
      .filter((it) => it.odooProductId)
      .map((it) => ({ productId: parseInt(it.odooProductId!, 10), lotNo: it.lotNo ?? null, qty: it.qty }));
    const pickingResult = await validateSalePickingsFromBranch(odooOrderId, stockLocationId, odooCompanyId, satilanLotlar);
    if (!pickingResult.ok) {
      deliveryWarning = `Stok teslimatı tamamlanamadı: ${pickingResult.errors.join('; ')}`;
    } else if (pickingResult.stoksuz.length) {
      deliveryWarning = `Stok düşüldü ama şubede kayıtlı stok yoktu (eksiye düştü): ${pickingResult.stoksuz.join('; ')}`;
    }
    // 15.12.2026 — kasadaki "Firmadan sipariş mi?" cevabı: FIRMA → sipariş edildi, MAGAZA → eksi stok sıfırla + teslim edildi
    if (pickingResult.ok) {
      const lensUyari = await stoksuzKaynakUygula(saleId, odooOrderId, odooCompanyId, branchCode).catch((e) => [String(e)]);
      if (lensUyari.length) deliveryWarning = [deliveryWarning, `Lens/solüsyon: ${lensUyari.join('; ')}`].filter(Boolean).join(' | ');
    }

    try {
      await execute(
        'sale.advance.payment.inv',
        'create_invoices',
        [
          [
            await execute(
              'sale.advance.payment.inv',
              'create',
              [{ advance_payment_method: 'delivered' }],
              { context: { active_ids: [odooOrderId], active_model: 'sale.order', active_id: odooOrderId } },
            ),
          ],
        ],
        { context: { active_ids: [odooOrderId], active_model: 'sale.order', active_id: odooOrderId } },
      ).catch(() => {});

      await new Promise((r) => setTimeout(r, 2000));

      const invoiceFields = ['id', 'state', 'name'];
      const [orderData] = await execute('sale.order', 'read', [[odooOrderId]], {
        fields: ['name', 'invoice_ids'],
      });
      const orderName = orderData?.name ?? '';
      let invoiceIds: number[] = orderData?.invoice_ids ?? [];

      console.log('[Odoo] Fatura aranıyor:', orderName, 'invoice_ids:', invoiceIds);

      let invoices: Array<{ id: number; state: string; name: string }> = [];
      if (invoiceIds.length > 0) {
        invoices = await execute('account.move', 'read', [invoiceIds], { fields: invoiceFields });
      } else if (orderName) {
        invoices = await execute(
          'account.move',
          'search_read',
          [
            [
              ['invoice_origin', '=', orderName],
              ['move_type', '=', 'out_invoice'],
            ],
          ],
          { fields: invoiceFields, limit: 1 },
        );
      }

      console.log('[Odoo] Bulunan faturalar:', JSON.stringify(invoices), 'invoice found:', invoices.length > 0);

      if (invoices && invoices.length > 0) {
        const invoiceId = invoices[0].id;
        if (invoices[0].state === 'draft') {
          await execute('account.move', 'write', [
            [invoiceId],
            {
              invoice_date: new Date().toISOString().split('T')[0],
            },
          ]);
          await execute('account.move', 'action_post', [[invoiceId]]).catch((e) =>
            console.error('[Odoo] Fatura onay hatası:', e),
          );
        }

        // 19.11.2026 — tahsilat faturanın şirketinde açılır (bkz. odoo-tahsilat.ts)
        const faturaSirketId = await faturaSirketi(invoiceId);
        const faturaAlacak = await faturaAlacakHesabi(invoiceId);
        const createdPaymentIds: Array<{ id: number; companyId: number; tip: string; tutar: number }> = [];
        for (let i = 0; i < result.payments.length; i++) {
          const payment = result.payments[i];
          const inputPayment = input.payments[i];
          const bankName = inputPayment?.bankName ?? null;

          // OPEN_ACCOUNT Odoo'ya ödeme olarak gönderilmez — borç kaydıdır
          if (payment.paymentType === PaymentType.OPEN_ACCOUNT) continue;

          const yev = await tahsilatYevmiyesi(faturaSirketId, payment.paymentType);
          if (yev.yedek && faturaSirketId && faturaSirketId !== 1) {
            console.warn(`[Odoo] Şirket ${faturaSirketId} için ${payment.paymentType} yevmiyesi yok — eski (1959) yevmiye kullanıldı, faturaya bağlanamayabilir`);
          }
          try {
            const paymentId = await odooTahsilatOlustur({
              companyId: yev.companyId,
              journalId: yev.journalId,
              partnerId: odooPartnerId ?? 1,
              amount: Number(payment.grossAmount),
              alacakHesapId: yev.yedek ? null : faturaAlacak,
              ref:
                payment.paymentType === PaymentType.TRANSFER && bankName
                  ? `POS HAVALE ${bankName} - ${saleId}`
                  : `POS ${payment.paymentType} - ${saleId}`,
            });
            createdPaymentIds.push({ id: paymentId, companyId: yev.companyId, tip: payment.paymentType, tutar: Number(payment.grossAmount) });
            console.log('[Odoo] Ödeme oluşturuldu:', paymentId, payment.paymentType, 'şirket', yev.companyId);
          } catch (e) {
            console.error('[Odoo] Ödeme hatası:', e);
          }
        }

        for (const p of createdPaymentIds) {
          const sonuc = await odooTahsilatiFaturayaBagla(p.id, invoiceId, p.companyId);
          if (!sonuc.ok) {
            // 19.11.2026 — artık yutulmaz: kayda düşer (Muhasebe → bağlanmamış tahsilatlar)
            console.error(`[Odoo] Tahsilat faturaya bağlanamadı (ödeme ${p.id}, fatura ${invoiceId}):`, sonuc.hata);
            await prisma.auditLog
              .create({
                data: {
                  userId,
                  action: 'ODOO_TAHSILAT_BAGLANAMADI',
                  entity: 'Sale',
                  entityId: saleId,
                  payload: { odooOdemeId: p.id, odooFaturaId: invoiceId, sirketId: p.companyId, tip: p.tip, tutar: p.tutar, hata: sonuc.hata ?? null },
                },
              })
              .catch(() => {});
          }
        }
      }
    } catch (invErr) {
      console.error('[Odoo] Fatura/ödeme hatası:', invErr);
    }

    // 10. PostgreSQL güncelle
    await prisma.sale.update({
      where: { id: saleId },
      data: {
        odooSaleOrderId: odooOrderId,
        odooSynced: true,
        odooSyncError: deliveryWarning,
      },
    });
  } catch (err) {
    console.error('[Odoo] Satış sync hatası:', err);
    deliveryWarning = String(err);
    await prisma.sale
      .update({
        where: { id: saleId },
        data: { odooSyncError: String(err) },
      })
      .catch(() => {});
  }

  if (input.faturaKesilsin !== false) {
    tetikleSatisEFatura(saleId).catch((err) => {
      console.error('[e-Fatura] Satış onay tetikleme hatası:', err);
    });
  }

  // Kasiyer ekranında görünür olsun diye stok/Odoo senkron uyarısını cevaba ekle
  result.sale = { ...result.sale, odooSyncError: deliveryWarning ?? result.sale.odooSyncError };

  return result;
}

export async function voidSale(saleId: string, userId: string, role: Role, input: VoidSaleInputType) {
  if (role !== Role.STORE_MANAGER && role !== Role.ADMIN) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const sale = await prisma.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  if (sale.status === SaleStatus.VOID) throw codeError('SALE_ALREADY_VOID', 'Satış zaten iptal.');

  let odooCancelled = false;
  let odooCancelError: string | null = null;

  if (sale.odooSaleOrderId) {
    try {
      const [orderData] = await execute('sale.order', 'read', [[sale.odooSaleOrderId]], {
        fields: ['invoice_ids', 'invoice_status'],
      });
      const hasInvoice = (orderData?.invoice_ids ?? []).length > 0;

      if (!hasInvoice) {
        try {
          await execute('sale.order', 'action_cancel', [[sale.odooSaleOrderId]], {
            context: { disable_cancel_warning: true },
          });
          odooCancelled = true;
        } catch (e) {
          odooCancelled = false;
          odooCancelError = String(e);
        }
      } else {
        odooCancelled = false;
        odooCancelError = 'Fatura zaten kesilmiş — Odoo iptali için resmi iade süreci gerekiyor';

        const alicilar = await prisma.user.findMany({
          where: { role: { in: [Role.ADMIN, Role.ACCOUNTANT] }, isActive: true },
          select: { id: true },
        });
        if (alicilar.length) {
          await createBildirimler(
            alicilar.map((u) => u.id),
            {
              baslik: 'Satış iptal edildi — Odoo\'da manuel işlem gerekli',
              mesaj: `Satış #${saleId} POS'ta iptal edildi ancak Odoo'da zaten fatura/ödeme kaydı var. Lütfen resmi iade faturası (credit note) sürecini Odoo/Uyumsoft üzerinden başlatın.`,
              link: `/admin/satislar/${saleId}`,
              tip: 'GENEL',
            },
          );
        }
      }
    } catch (e) {
      odooCancelled = false;
      odooCancelError = String(e);
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const s = await tx.sale.update({
      where: { id: saleId },
      data: {
        status: SaleStatus.VOID,
        voidReason: input.voidReason,
        voidUserId: userId,
        voidAt: new Date(),
        odooCancelled,
        odooCancelError,
      },
    });
    await tx.saleItem.updateMany({
      where: { saleId },
      data: { status: ItemStatus.VOID },
    });
    return s;
  });

  return updated;
}

export async function getSales(branchId: string | null, filters?: any) {
  const q = typeof filters?.q === 'string' ? filters.q.trim() : '';
  // Metin arama (müşteri adı/telefon/referans no) yapılıyorsa, satış hangi şubede
  // yapılmış olursa olsun bulunabilmeli — bu yüzden şube kapsaması kaldırılıyor
  // (customerId filtresiyle aynı mantık). branchId=null (16.10.2026) ise ADMIN/
  // REGIONAL_MANAGER TÜM şubeleri görmek istiyor demektir (bkz. sale.controller.ts
  // GET '/' — "yönetim panelinde tüm mağazaların satışlarını görmek" ihtiyacı).
  const where: any = filters?.customerId || q || branchId === null ? {} : { branchId };
  if (filters?.status) where.status = filters.status;
  if (filters?.customerId) where.customerId = filters.customerId;
  if (filters?.satisUserId) where.userId = filters.satisUserId;
  if (filters?.dateFrom || filters?.dateTo) {
    where.createdAt = {};
    if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
    if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
  }
  if (q) {
    where.OR = [
      { customer: { name: { contains: q, mode: 'insensitive' } } },
      { customer: { phone: { contains: q, mode: 'insensitive' } } },
      { referansNo: { contains: q, mode: 'insensitive' } },
      { id: { contains: q, mode: 'insensitive' } },
    ];
  }

  const sales = await prisma.sale.findMany({
    where,
    include: {
      customer: { select: { name: true, phone: true } },
      items: { select: { status: true } },
      _count: { select: { items: true } },
      user: { select: { id: true, name: true } },
      // 14.11.2026 — listede "açık hesap kalan" gösterimi için (sadece tür/tutar/tarih)
      payments: { select: { paymentType: true, grossAmount: true, createdAt: true } },
    },
    orderBy: { createdAt: 'desc' },
    // Arama (q) yapılırken sonuç sayısı sınırlanmaz — eşleşen TÜM satışlar döner.
    // Arama yokken (düz liste) performans için son 100 kayıtla sınırlı kalır.
    ...(q ? {} : { take: 100 }),
  });

  // Sale modelinde Branch'e Prisma ilişkisi tanımlı değil (sadece branchId
  // scalar) — şube adını listede göstermek için (16.10.2026, yönetim paneli
  // tüm şubeler görünümü) ayrıca tekil branchId'leri toplu çekiyoruz.
  const branchIds = Array.from(new Set(sales.map((s) => s.branchId)));
  const branches = branchIds.length
    ? await prisma.branch.findMany({
        where: { id: { in: branchIds } },
        select: { id: true, name: true, code: true },
      })
    : [];
  const branchMap = new Map(branches.map((b) => [b.id, b]));

  // Sürecin en gerisindeki kalem durumu satış listesine "süreç durumu" olarak yansır
  // (PENDING/ORDERED en öncelikli — henüz bitmemiş olanı gösterir).
  const ITEM_STATUS_PRIORITY: Record<string, number> = {
    PENDING: 0,
    ORDERED: 1,
    IN_LAB: 2,
    READY: 3,
    DELIVERED: 4,
  };
  function rollupItemStatus(items: { status: string }[]): string | null {
    const active = items.filter((i) => i.status !== 'VOID');
    if (!active.length) return null;
    return active.reduce((worst, it) => {
      const wp = ITEM_STATUS_PRIORITY[worst] ?? 0;
      const ip = ITEM_STATUS_PRIORITY[it.status] ?? 0;
      return ip < wp ? it.status : worst;
    }, active[0].status);
  }

  // 14.11.2026 — satış detayındaki openAccountRemaining ile aynı hesap: açık hesap toplamı −
  // ilk açık hesap kaydından SONRA gelen diğer ödemeler (tahsilatlar).
  function acikHesapKalan(pays: { paymentType: string; grossAmount: unknown; createdAt: Date }[]): number {
    const acik = pays.filter((p) => p.paymentType === 'OPEN_ACCOUNT');
    const toplam = acik.reduce((a, p) => a + Number(p.grossAmount), 0);
    if (!toplam) return 0;
    const ilk = Math.min(...acik.map((p) => p.createdAt.getTime()));
    const kapanan = pays
      // 22.12.2026 — sadece tahsilat türleri borcu kapatır (SGK/Vakıf/E-ticaret satışın kendi ödemesi)
      .filter((p) => ['CASH', 'CARD', 'TRANSFER', 'CIRO_DUZELTME'].includes(p.paymentType) && p.createdAt.getTime() > ilk)
      .reduce((a, p) => a + Number(p.grossAmount), 0);
    return Math.max(0, Math.round((toplam - kapanan) * 100) / 100);
  }

  return sales.map((s) => ({
    ...s,
    // 03.12.2026 — iptal (VOID) kalemler sayılmaz; satış detayıyla aynı sayı
    itemsCount: s.items.filter((i) => i.status !== 'VOID').length,
    totalAmount: s.netTotal,
    itemDurum: rollupItemStatus(s.items),
    acikHesapKalan: acikHesapKalan(s.payments),
    payments: undefined,
    branch: branchMap.get(s.branchId) ?? null,
    items: undefined,
    _count: undefined,
  }));
}

export async function updateDraftMeta(saleId: string, input: UpdateDraftMetaInputType) {
  const sale = await prisma.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  if (sale.status !== SaleStatus.DRAFT) {
    throw codeError('SALE_NOT_EDITABLE', 'Satış düzenlenemez.');
  }

  const existing =
    sale.draftMeta && typeof sale.draftMeta === 'object' && !Array.isArray(sale.draftMeta)
      ? (sale.draftMeta as Record<string, unknown>)
      : {};

  const draftMeta: Record<string, unknown> = { ...existing };
  if (input.step !== undefined) draftMeta.step = input.step;
  if (input.pricing !== undefined) draftMeta.pricing = input.pricing;
  if (input.payments !== undefined) draftMeta.payments = input.payments;
  if (input.measurements !== undefined) draftMeta.measurements = input.measurements;
  draftMeta.updatedAt = new Date().toISOString();

  return prisma.sale.update({
    where: { id: saleId },
    data: { draftMeta: draftMeta as Prisma.InputJsonValue },
  });
}

export async function getSaleById(saleId: string) {
  const existing = await prisma.sale.findUnique({
    where: { id: saleId },
    select: { status: true },
  });
  if (!existing) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  if (existing.status === SaleStatus.DRAFT) {
    await recalcSaleTotals(prisma, saleId);
  }

  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    include: {
      customer: true,
      items: {
        where: { status: { not: ItemStatus.VOID } },
        include: { prescription: true, frames: true, product: true },
      },
      payments: true,
    },
  });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  return {
    ...sale,
    items: sale.items.map((item) => ({
      ...item,
      name:
        item.product?.name === '__ODOO_PLACEHOLDER__'
          ? (item.odooProductName ?? 'Odoo Ürünü')
          : (item.product?.name ?? 'Ürün'),
    })),
  };
}

/**
 * Satış temsilcisini sonradan düzeltme (23.09.2026).
 *
 * Neden gerekli: bazı personel kendi satışını unutup başka bir çalışan
 * adına ya da tamamen yanlışlıkla kendi hesabıyla bitiriyor. Prim/performans
 * raporları (report.service.ts) sale.userId'yi HER ZAMAN o an güncel
 * değeriyle canlı okuyup gruplandığı için (saklı/anlık görüntü bir alan
 * DEĞİL), burada userId'yi düzeltmek raporları da otomatik doğru hale
 * getiriyor — ayrıca prim tablolarını yeniden hesaplamaya gerek yok.
 *
 * Yetki: STORE_MANAGER kendi şubesindeki satışları düzeltebilir;
 * REGIONAL_MANAGER/ADMIN şube sınırı olmadan düzeltebilir. Yeni temsilci de
 * satışla AYNI şubeden, aktif bir kullanıcı olmak zorunda — aksi halde
 * şube bazlı prim/ciro istatistikleri karışır.
 */
export async function reassignSaleUser(
  saleId: string,
  actingUser: { userId: string; role: Role; branchId: string | null },
  input: ReassignSaleUserInputType,
) {
  const { role, branchId: actingBranchId } = actingUser;
  if (role !== Role.STORE_MANAGER && role !== Role.REGIONAL_MANAGER && role !== Role.ADMIN) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    include: { user: { select: { id: true, name: true } } },
  });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');

  if (role === Role.STORE_MANAGER && sale.branchId !== actingBranchId) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Sadece kendi şubenizdeki satışları düzenleyebilirsiniz.');
  }

  const yeniUser = await prisma.user.findUnique({
    where: { id: input.yeniUserId },
    select: { id: true, name: true, isActive: true, branchId: true, role: true },
  });
  if (!yeniUser) throw codeError('USER_NOT_FOUND', 'Seçilen personel bulunamadı.');
  if (!yeniUser.isActive) throw codeError('USER_NOT_FOUND', 'Seçilen personel pasif durumda.');
  // 05.11.2026: şube kısıtı KALDIRILDI (kullanıcı isteği) — başka mağazadan gelip satış yapan
  // personel (patron dahil) temsilci olarak seçilebilir. Satışın cirosu yine satışın yapıldığı
  // şubede kalır (sale.branchId değişmez); sadece prim/temsilci sahibi değişir.

  const eskiUserId = sale.userId;
  const eskiUserName = sale.user?.name ?? eskiUserId;

  if (eskiUserId === yeniUser.id) {
    return { ...sale, user: yeniUser };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const guncel = await tx.sale.update({
      where: { id: saleId },
      data: { userId: yeniUser.id },
      include: { user: { select: { id: true, name: true } } },
    });
    await tx.auditLog.create({
      data: {
        userId: actingUser.userId,
        action: 'SALE_REASSIGN_USER',
        entity: 'Sale',
        entityId: saleId,
        payload: {
          eskiUserId,
          eskiUserName,
          yeniUserId: yeniUser.id,
          yeniUserName: yeniUser.name,
          yeniUserBranchId: yeniUser.branchId,
          not: input.not ?? null,
        },
      },
    });
    return guncel;
  });

  return updated;
}

// Onaylanmış/tamamlanmış (DRAFT dışı) bir satış kaleminde SONRADAN keşfedilen
// KDV oranı hatasını düzeltir (16.10.2026). addSaleItem/updateSaleItem gibi
// normal kalem güncelleme rotaları satış DRAFT'tan çıktıktan sonra tamamen
// kapalı (bkz. SALE_NOT_EDITABLE) — bu fonksiyon KASITLI olarak o kısıtlamayı
// atlar, ÇÜNKÜ Odoo'da fatura zaten kesinleşmiş (posted) durumda ve ona
// dokunmak muhasebesel olarak mümkün değil (resmi düzeltme = iade faturası +
// yeni fatura, elle yapılmalı). Burada SADECE yerel kayıt (raporlarda doğru
// görünmesi için) düzeltilir; bilerek sadece ADMIN'e açık, her işlem
// AuditLog'a yazılır.
export async function duzenleSaleItemKdv(
  saleId: string,
  itemId: string,
  actingUser: { userId: string; role: Role },
  input: DuzenleSaleItemKdvInputType,
) {
  if (actingUser.role !== Role.ADMIN) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const item = await prisma.saleItem.findUnique({ where: { id: itemId } });
  if (!item || item.saleId !== saleId) {
    throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  }

  const eskiTaxRate = item.taxRate != null ? Number(item.taxRate) : null;
  const eskiTaxAmount = Number(item.taxAmount);

  const { taxAmount: yeniTaxAmount } = calcInclusiveLineAmounts({
    unitPrice: item.unitPrice,
    qty: item.qty,
    discount: item.discount,
    taxRate: input.taxRate,
  });

  const sonuc = await prisma.$transaction(async (tx) => {
    const guncelItem = await tx.saleItem.update({
      where: { id: itemId },
      data: { taxRate: input.taxRate, taxAmount: yeniTaxAmount },
    });

    const tumKalemler = await tx.saleItem.findMany({ where: { saleId } });
    const yeniTaxTotal = tumKalemler.reduce(
      (toplam, k) => toplam.plus(k.taxAmount),
      new Prisma.Decimal(0),
    );
    const guncelSale = await tx.sale.update({
      where: { id: saleId },
      data: { taxTotal: yeniTaxTotal },
    });

    await tx.auditLog.create({
      data: {
        userId: actingUser.userId,
        action: 'SALE_ITEM_KDV_DUZELT',
        entity: 'SaleItem',
        entityId: itemId,
        payload: {
          saleId,
          eskiTaxRate,
          eskiTaxAmount,
          yeniTaxRate: input.taxRate,
          yeniTaxAmount: yeniTaxAmount.toString(),
          sebep: input.sebep,
          not: 'Odoo faturasına dokunulmadı — sadece yerel kayıt düzeltildi.',
        },
      },
    });

    return { item: guncelItem, sale: guncelSale };
  });

  return sonuc;
}

// Onaylanmış/tamamlanmış bir satış kaleminde SONRADAN keşfedilen BRÜT TUTAR
// (birim fiyat) hatasını düzeltir (22.10.2026) — duzenleSaleItemKdv'nin aynı
// mantığı: Odoo'da fatura zaten kesinleşmiş (posted) olduğundan buradaki
// düzeltme SADECE yerel kayıt (raporlarda doğru görünmesi için) içindir;
// bilerek sadece ADMIN'e açık, her işlem AuditLog'a yazılır. KDV oranı
// DEĞİŞTİRİLMEZ — kalemin zaten sahip olduğu taxRate korunur, sadece
// unitPrice'a göre taxAmount/lineTotal yeniden hesaplanır (fiyat KDV dahil
// mantığıyla çalıştığı için oran sabit kalınca KDV tutarı da yeni fiyata
// göre orantılı değişir).
export async function duzenleSaleItemFiyat(
  saleId: string,
  itemId: string,
  actingUser: { userId: string; role: Role },
  input: DuzenleSaleItemFiyatInputType,
) {
  if (actingUser.role !== Role.ADMIN) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const item = await prisma.saleItem.findUnique({
    where: { id: itemId },
    include: { product: { select: { taxRate: true } } },
  });
  if (!item || item.saleId !== saleId) {
    throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  }

  const eskiUnitPrice = Number(item.unitPrice);
  const eskiTaxAmount = Number(item.taxAmount);
  const eskiLineTotal = Number(item.lineTotal);

  const taxRateNum = await resolveSaleItemTaxRate({
    inputTaxRate: item.taxRate != null ? Number(item.taxRate) : null,
    odooProductId: item.odooProductId,
    productTaxRate: item.product.taxRate,
  });
  const taxRate = new Prisma.Decimal(taxRateNum);

  const { taxAmount: yeniTaxAmount, lineTotal: yeniLineTotal } = calcInclusiveLineAmounts({
    unitPrice: input.unitPrice,
    qty: item.qty,
    discount: item.discount,
    taxRate,
  });

  const sonuc = await prisma.$transaction(async (tx) => {
    const guncelItem = await tx.saleItem.update({
      where: { id: itemId },
      data: {
        unitPrice: new Prisma.Decimal(input.unitPrice),
        taxRate,
        taxAmount: yeniTaxAmount,
        lineTotal: yeniLineTotal,
      },
    });

    const tumKalemler = await tx.saleItem.findMany({
      where: { saleId, status: { not: ItemStatus.VOID } },
    });
    let grossTotal = new Prisma.Decimal(0);
    let discountTotal = new Prisma.Decimal(0);
    let taxTotal = new Prisma.Decimal(0);
    for (const k of tumKalemler) {
      grossTotal = grossTotal.plus(k.unitPrice.times(k.qty));
      discountTotal = discountTotal.plus(k.discount);
      taxTotal = taxTotal.plus(k.taxAmount);
    }
    const netTotal = grossTotal.minus(discountTotal);

    const guncelSale = await tx.sale.update({
      where: { id: saleId },
      data: { grossTotal, discountTotal, netTotal, taxTotal },
    });

    await tx.auditLog.create({
      data: {
        userId: actingUser.userId,
        action: 'SALE_ITEM_FIYAT_DUZELT',
        entity: 'SaleItem',
        entityId: itemId,
        payload: {
          saleId,
          eskiUnitPrice,
          yeniUnitPrice: input.unitPrice,
          eskiTaxAmount,
          yeniTaxAmount: yeniTaxAmount.toString(),
          eskiLineTotal,
          yeniLineTotal: yeniLineTotal.toString(),
          sebep: input.sebep,
          not: 'Odoo faturasına dokunulmadı — sadece yerel kayıt düzeltildi.',
        },
      },
    });

    return { item: guncelItem, sale: guncelSale };
  });

  return sonuc;
}

// Onaylanmış satışlarda sonradan keşfedilen reçete hatasını (SPH/CYL/AKS/ADD)
// düzeltir (16.10.2026). Aynı gerekçeyle sadece ADMIN'e açık ve AuditLog'a
// yazılır — reçete kaydı Odoo'ya senkronize olmadığı için burada Odoo
// tarafında bir kısıt yok, ama hatalı camın müşteriye verilmiş olabileceği
// göz önünde bulundurularak dikkatli kullanılmalı.
export async function duzenleSaleItemPrescription(
  saleId: string,
  itemId: string,
  actingUser: { userId: string; role: Role },
  input: DuzenleSaleItemPrescriptionInputType,
) {
  if (actingUser.role !== Role.ADMIN) {
    throw codeError('INSUFFICIENT_PERMISSION', 'Bu işlem için yetkiniz yok.');
  }

  const item = await prisma.saleItem.findUnique({
    where: { id: itemId },
    include: { prescription: true },
  });
  if (!item || item.saleId !== saleId) {
    throw codeError('SALE_ITEM_NOT_FOUND', 'Kalem bulunamadı.');
  }
  if (!item.prescription) {
    throw codeError('PRESCRIPTION_NOT_FOUND', 'Bu kalemde reçete kaydı yok.');
  }

  const eskiDeger: Record<string, unknown> = {};
  for (const alan of Object.keys(input.degisiklikler) as Array<keyof typeof input.degisiklikler>) {
    const mevcut = (item.prescription as any)[alan];
    eskiDeger[alan] = mevcut != null ? Number(mevcut) : null;
  }

  const sonuc = await prisma.$transaction(async (tx) => {
    const guncelPrescription = await tx.prescription.update({
      where: { saleItemId: itemId },
      data: input.degisiklikler,
    });

    await tx.auditLog.create({
      data: {
        userId: actingUser.userId,
        action: 'SALE_ITEM_RECETE_DUZELT',
        entity: 'Prescription',
        entityId: guncelPrescription.id,
        payload: {
          saleId,
          saleItemId: itemId,
          eskiDeger,
          yeniDeger: input.degisiklikler,
          sebep: input.sebep,
        } as Prisma.InputJsonValue,
      },
    });

    return guncelPrescription;
  });

  return sonuc;
}



/**
 * 05.11.2026 — Satış temsilcisi değişiklik geçmişi. "Kaydı giren" = ilk değişiklikteki eski
 * kullanıcı (hiç değişiklik yoksa satışın kendi userId'si). Ayrı bir alan tutulmuyor: tüm
 * raporlar sale.userId'yi temsilci olarak okuduğu için onlara dokunulmadı.
 */
export async function getSaleTemsilciGecmisi(saleId: string) {
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    select: { id: true, userId: true, user: { select: { id: true, name: true } } },
  });
  if (!sale) throw codeError('SALE_NOT_FOUND', 'Satış bulunamadı.');
  const loglar = await prisma.auditLog.findMany({
    where: { entity: 'Sale', entityId: saleId, action: 'SALE_REASSIGN_USER' },
    orderBy: { createdAt: 'asc' },
  });
  const degistirenIds = Array.from(new Set(loglar.map((l) => l.userId)));
  const degistirenler = degistirenIds.length
    ? await prisma.user.findMany({ where: { id: { in: degistirenIds } }, select: { id: true, name: true } })
    : [];
  const ad = new Map(degistirenler.map((u) => [u.id, u.name]));
  const gecmis = loglar.map((l) => {
    const p = (l.payload ?? {}) as Record<string, unknown>;
    return {
      tarih: l.createdAt.toISOString(),
      eskiUserName: String(p.eskiUserName ?? '—'),
      yeniUserName: String(p.yeniUserName ?? '—'),
      degistiren: ad.get(l.userId) ?? '—',
      not: (p.not as string | null) ?? null,
    };
  });
  const ilk = loglar[0]?.payload as Record<string, unknown> | undefined;
  return {
    kaydiGiren: ilk ? String(ilk.eskiUserName ?? '—') : (sale.user?.name ?? '—'),
    temsilci: sale.user?.name ?? '—',
    gecmis,
  };
}
