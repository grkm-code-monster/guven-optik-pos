import { Router, type Request, type Response, type NextFunction } from 'express';
import { ItemStatus, PaymentType, Role, SaleStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/authenticate';
import { authorize } from '../../middleware/authorize';
import {
  AddSaleItemInput,
  ConfirmSaleInput,
  CreateSaleInput,
  DuzenleSaleItemFiyatInput,
  DuzenleSaleItemKdvInput,
  DuzenleSaleItemPrescriptionInput,
  PersonelFiyatHesaplaInput,
  ReassignSaleUserInput,
  UpdateDraftMetaInput,
  VoidSaleInput,
} from './sale.types';
import * as saleService from './sale.service';
import * as labIncidentService from './lab-incident.service';
import { listHazirGunesCamlari, listOzelIslemUrunleri } from './ozel-islem';
import { getMusteriSatisDetaylari } from './musteri-satis-detay.service';
import { subeToSirketAyarId } from '../efatura/uyumsoft-efatura.service';
import { getOutboxInvoicePdf } from '../uyumsoft/uyumsoft.service';
import { z } from 'zod';
import * as mudahale from './satis-mudahale.service';

const router = Router();
router.use(authenticate);

function handleSaleError(err: unknown, res: Response): boolean {
  if (!(err instanceof Error) || !('code' in err)) return false;
  const code = (err as Error & { code: string }).code;

  const map: Record<string, { status: number; message: string }> = {
    SHIFT_NOT_OPEN: { status: 400, message: 'Vardiya açık olmalı.' },
    SALE_NOT_FOUND: { status: 404, message: 'Satış bulunamadı.' },
    SALE_ITEM_NOT_FOUND: { status: 404, message: 'Kalem bulunamadı.' },
    PRODUCT_NOT_FOUND: { status: 404, message: 'Ürün bulunamadı.' },
    SALE_NOT_EDITABLE: { status: 409, message: 'Satış düzenlenemez.' },
    SALE_ALREADY_PROCESSING: { status: 409, message: 'Satış zaten işleniyor veya onaylanmış.' },
    LENS_REQUIRES_FRAME_LINK: { status: 400, message: 'Cam kalemi bir çerçeveye bağlı olmalı.' },
    PAYMENT_AMOUNT_MISMATCH: { status: 400, message: 'Ödeme tutarı satış toplamı ile eşleşmiyor.' },
    PRODUCT_BARCODE_EXISTS: { status: 409, message: 'Bu barkod zaten kayıtlı.' },
    SALE_ALREADY_VOID: { status: 409, message: 'Satış zaten iptal.' },
    PRESCRIPTION_NOT_FOUND: { status: 404, message: 'Bu kalemde reçete kaydı yok.' },
    INSUFFICIENT_PERMISSION: { status: 403, message: 'Bu işlem için yetkiniz yok.' },
    FORBIDDEN_STATUS_TRANSITION: { status: 403, message: 'Bu durum geçişi için yetkiniz yok.' },
    ATOLYE_BRANCH_REQUIRED: { status: 400, message: 'Laboratuvara gönderim için atölye şubesi seçilmelidir.' },
    ATOLYE_BRANCH_INVALID: { status: 400, message: 'Seçilen şubenin atölyesi yok.' },
    NOT_LAB_ELIGIBLE_ITEM: { status: 400, message: 'Bu ürün laboratuvar sürecine tabi değil.' },
    FORBIDDEN_ATOLYE_BRANCH: { status: 403, message: 'Bu atölye kuyruğuna erişim yetkiniz yok.' },
    NOT_IN_ATOLYE: { status: 400, message: 'Kalem atölye kuyruğunda değil.' },
    ATOLYE_ZATEN_MERKEZ: { status: 409, message: 'İş zaten GVN2 atölyesinde.' },
    INVALID_ITEM_STATUS: { status: 400, message: 'Kalem durumu sorun bildirimi için uygun değil.' },
    PRODUCT_ID_MISSING: { status: 400, message: 'Odoo ürün ID bulunamadı.' },
    LAB_INCIDENT_NOT_FOUND: { status: 404, message: 'Olay kaydı bulunamadı.' },
    INVALID_INCIDENT_TYPE: { status: 400, message: 'Geçersiz olay tipi.' },
    INCIDENT_ALREADY_RESOLVED: { status: 409, message: 'Olay zaten çözümlenmiş.' },
    ATOLYE_LOCATION_MISSING: { status: 400, message: 'Atölye lokasyonu tanımsız.' },
    TRANSFER_FAILED: { status: 502, message: 'Transfer başarısız.' },
    CARD_PAYMENT_FIELDS_REQUIRED: { status: 400, message: 'Kart ödemesi için bankId, posDeviceId ve installment zorunludur.' },
    COMMISSION_RATE_NOT_FOUND: { status: 400, message: 'Komisyon oranı bulunamadı.' },
    USER_NOT_FOUND: { status: 404, message: 'Seçilen personel bulunamadı.' },
    USER_BRANCH_MISMATCH: { status: 400, message: 'Seçilen personel bu satışın şubesinde değil.' },
  };

  if (code === 'MUDAHALE_HATASI') {
    res.status(409).json({ error: code, message: (err as Error).message });
    return true;
  }
  const m = map[code];
  if (!m) return false;
  res.status(m.status).json({ error: code, message: m.message });
  return true;
}

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = CreateSaleInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const sale = await saleService.createSale(req.user!.userId, req.user!.branchId, parsed.data);
    return res.status(200).json(sale);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.post('/:id/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = AddSaleItemInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const result = await saleService.addSaleItem(req.params.id, parsed.data);
    return res.status(200).json(result);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.put('/:id/items/:itemId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = AddSaleItemInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const updated = await saleService.updateSaleItem(req.params.itemId, parsed.data);
    return res.status(200).json(updated);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.delete('/:id/items/:itemId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await saleService.removeSaleItem(req.params.itemId);
    return res.status(200).json(result);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.patch('/:id/items/:itemId/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = (req.body?.status ?? req.query?.status) as ItemStatus | undefined;
    if (!status || !(Object.values(ItemStatus) as string[]).includes(status)) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Geçersiz status.' });
    }

    const deliveryDateRaw = req.body?.deliveryDate;
    let deliveryDate: Date | null | undefined = undefined;
    if (deliveryDateRaw === null) {
      deliveryDate = null;
    } else if (typeof deliveryDateRaw === 'string' && deliveryDateRaw) {
      const parsed = new Date(deliveryDateRaw);
      deliveryDate = Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }

    const updated = await saleService.updateSaleItemStatus(
      req.params.itemId,
      status,
      req.user!.role,
      req.user!.canWorkAtolye ?? false,
      {
        deliveryDate,
        atolyeBranchId: typeof req.body?.atolyeBranchId === 'string' ? req.body.atolyeBranchId : undefined,
        userId: req.user!.userId,
      },
    );
    return res.status(200).json(updated);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.patch('/:id/draft-meta', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = UpdateDraftMetaInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const sale = await saleService.updateDraftMeta(req.params.id, parsed.data);
    return res.status(200).json(sale);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.post('/:id/confirm', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = ConfirmSaleInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const result = await saleService.confirmSale(req.params.id, req.user!.userId, req.user!.role, parsed.data);
    return res.status(200).json(result);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

// Satış akışında KDV artık personelin elle seçtiği bir alan değil — ürün
// Odoo'da hangi vergiye bağlıysa frontend o oranı buradan okuyup salt-okunur
// gösterir (16.10.2026, bkz. sale.service.ts getUrunKdvOrani açıklaması).
router.get('/urun-kdv-orani', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const odooProductId = typeof req.query.odooProductId === 'string' ? req.query.odooProductId : '';
    if (!odooProductId) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'odooProductId gerekli.' });
    }
    const kdvOrani = await saleService.getUrunKdvOrani(odooProductId);
    return res.status(200).json({ kdvOrani });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

// 18.11.2026 — Cam "Özel İşlem" butonu: Odoo BAKIM / ÖZEL İŞLEM kategorisindeki
// hizmet ürünleri (renklendirme, odak kaydırma…). Bkz. ozel-islem.ts.
router.get('/ozel-islem-urunleri', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    return res.status(200).json(await listOzelIslemUrunleri());
  } catch (err) {
    next(err);
  }
});

// 18.11.2026 — "Hazır Güneş Camı" seçicisi: BAKIM / Güneş Camları (#83) kartları
router.get('/hazir-gunes-camlari', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    return res.status(200).json({ urunler: await listHazirGunesCamlari() });
  } catch (err) {
    next(err);
  }
});

// Personel Fiyat Listesi: sadece Mağaza Müdürü ve üstü rolüyle giriş yapan kullanıcılar hesaplayabilir.
router.post(
  '/personel-fiyat-hesapla',
  authorize(Role.STORE_MANAGER, Role.REGIONAL_MANAGER, Role.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = PersonelFiyatHesaplaInput.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Geçersiz istek gövdesi.',
        details: parsed.error.errors,
      });
      const result = await saleService.hesaplaPersonelFiyati(parsed.data.odooProductId);
      return res.status(200).json(result);
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  },
);

router.post('/:id/void', authorize(Role.STORE_MANAGER, Role.ADMIN), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = VoidSaleInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Geçersiz istek gövdesi.',
      details: parsed.error.errors,
    });
    const sale = await saleService.voidSale(req.params.id, req.user!.userId, req.user!.role, parsed.data);
    return res.status(200).json(sale);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

// Satış temsilcisini düzeltme (23.09.2026) — bkz. sale.service.ts
// reassignSaleUser üzerindeki açıklama.
router.post(
  '/:id/temsilci-degistir',
  authorize(Role.STORE_MANAGER, Role.REGIONAL_MANAGER, Role.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ReassignSaleUserInput.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Geçersiz istek gövdesi.',
        details: parsed.error.errors,
      });
      const sale = await saleService.reassignSaleUser(
        req.params.id,
        { userId: req.user!.userId, role: req.user!.role, branchId: req.user!.branchId },
        parsed.data,
      );
      return res.status(200).json(sale);
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  },
);

// Onaylanmış satışta sonradan keşfedilen KDV hatasını düzeltme (16.10.2026) —
// bkz. sale.service.ts duzenleSaleItemKdv üzerindeki açıklama. Odoo'daki
// kesinleşmiş faturaya DOKUNMAZ, sadece yerel kaydı düzeltir.
router.patch(
  '/:id/kalemler/:itemId/kdv-duzelt',
  authorize(Role.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = DuzenleSaleItemKdvInput.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Geçersiz istek gövdesi.',
        details: parsed.error.errors,
      });
      const sonuc = await saleService.duzenleSaleItemKdv(
        req.params.id,
        req.params.itemId,
        { userId: req.user!.userId, role: req.user!.role },
        parsed.data,
      );
      return res.status(200).json(sonuc);
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  },
);

// Onaylanmış satışta sonradan keşfedilen reçete hatasını düzeltme
// (16.10.2026) — bkz. sale.service.ts duzenleSaleItemPrescription.
router.patch(
  '/:id/kalemler/:itemId/recete-duzelt',
  authorize(Role.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = DuzenleSaleItemPrescriptionInput.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Geçersiz istek gövdesi.',
        details: parsed.error.errors,
      });
      const sonuc = await saleService.duzenleSaleItemPrescription(
        req.params.id,
        req.params.itemId,
        { userId: req.user!.userId, role: req.user!.role },
        parsed.data,
      );
      return res.status(200).json(sonuc);
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  },
);

// Onaylanmış satışta sonradan keşfedilen BRÜT TUTAR (birim fiyat) hatasını
// düzeltme (22.10.2026) — bkz. sale.service.ts duzenleSaleItemFiyat. KDV
// düzeltmesiyle aynı mantık: Odoo'daki kesinleşmiş faturaya DOKUNMAZ, sadece
// yerel kaydı düzeltir.
router.patch(
  '/:id/kalemler/:itemId/fiyat-duzelt',
  authorize(Role.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = DuzenleSaleItemFiyatInput.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'Geçersiz istek gövdesi.',
        details: parsed.error.errors,
      });
      const sonuc = await saleService.duzenleSaleItemFiyat(
        req.params.id,
        req.params.itemId,
        { userId: req.user!.userId, role: req.user!.role },
        parsed.data,
      );
      return res.status(200).json(sonuc);
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  },
);

// Satış temsilcisi seçici için: aynı şubedeki aktif, satış yapabilecek
// personel listesi. POS_ROLES kapsamındaki herkes görebilir (sadece
// yukarıdaki değiştirme rotası STORE_MANAGER+ ile sınırlı).
router.get('/branch-staff', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const canPickOtherBranch = req.user!.role === Role.REGIONAL_MANAGER || req.user!.role === Role.ADMIN;
    const branchId = canPickOtherBranch && typeof req.query.branchId === 'string' && req.query.branchId
      ? req.query.branchId
      : req.user!.branchId;

    const users = await prisma.user.findMany({
      where: { branchId, isActive: true },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
    return res.status(200).json({ success: true, data: users });
  } catch (err) {
    next(err);
  }
});

// 05.11.2026 — Satış temsilcisi seçici: TÜM şubelerin aktif personeli (şube adıyla).
// Başka mağazadan gelip satış yapan personeli (patron dahil) seçebilmek için.
router.get(
  '/tum-personel',
  authorize(Role.STORE_MANAGER, Role.REGIONAL_MANAGER, Role.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const users = await prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, name: true, role: true, branch: { select: { id: true, code: true, name: true } } },
        orderBy: [{ name: 'asc' }],
      });
      return res.status(200).json({
        success: true,
        data: users.map((u) => ({
          id: u.id,
          name: u.name,
          role: u.role,
          branchId: u.branch?.id ?? null,
          branchCode: u.branch?.code ?? null,
          branchName: u.branch?.name ?? null,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.get('/:id/temsilci-gecmisi', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await saleService.getSaleTemsilciGecmisi(req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.get('/payment-banks', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // 19.11.2026 — ?tumu=1: pasif bankalar da (geçmiş ödemelerde banka ADINI göstermek için)
    const tumu = req.query.tumu === '1';
    const banks = await prisma.bank.findMany({
      where: tumu ? {} : { isActive: true },
      include: { posDevices: { where: { isActive: true } } },
      orderBy: { name: 'asc' },
    });
    return res.status(200).json({ success: true, data: banks });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.get('/atolye-branches', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // 15.12.2026: şubenin öncelikli atölyesi + GVN2 (bkz. getAtolyeBranches)
    const subeId = typeof req.query.subeId === 'string' && req.query.subeId.trim() ? req.query.subeId.trim() : req.user?.branchId ?? null;
    const branches = await saleService.getAtolyeBranches(subeId);
    return res.status(200).json({ success: true, data: branches });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.get('/atolye-kuyruk', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
    if (!branchId) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'branchId zorunludur.' });
    }

    const durumRaw = typeof req.query.durum === 'string' ? req.query.durum.toUpperCase() : '';
    if (durumRaw !== ItemStatus.IN_LAB && durumRaw !== ItemStatus.READY) {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'durum IN_LAB veya READY olmalıdır.',
      });
    }

    const items = await saleService.getAtolyeKuyruk(req.user!, branchId, durumRaw);
    return res.status(200).json({ success: true, data: items });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.post('/atolye/:itemId/merkeze-yonlendir', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const not = typeof req.body?.not === 'string' ? req.body.not : undefined;
    const result = await saleService.atolyeMerkezeYonlendir(req.user!, req.params.itemId, not);
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.post('/lab-incident', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const saleItemId = typeof req.body?.saleItemId === 'string' ? req.body.saleItemId.trim() : '';
    const incidentType = typeof req.body?.incidentType === 'string' ? req.body.incidentType.trim().toUpperCase() : '';
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;

    if (!saleItemId || !incidentType) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'saleItemId ve incidentType zorunludur.' });
    }

    const result = await labIncidentService.reportLabIncident(req.user!, {
      saleItemId,
      incidentType: incidentType as labIncidentService.LabIncidentType,
      note,
    });
    return res.status(200).json(result);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.post('/lab-incident/:id/confirm-transfer', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const kaynakLokasyonId = Number(req.body?.kaynakLokasyonId);
    if (!Number.isFinite(kaynakLokasyonId) || kaynakLokasyonId <= 0) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'kaynakLokasyonId zorunludur.' });
    }

    const result = await labIncidentService.confirmLabIncidentTransfer(
      req.user!,
      req.params.id,
      kaynakLokasyonId,
    );
    return res.status(200).json(result);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.get('/delivery', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { branchId } = req.query;
    const sales = await prisma.sale.findMany({
      where: {
        status: SaleStatus.PAID,
        ...(branchId ? { branchId: String(branchId) } : {}),
        items: {
          some: {
            status: { in: [ItemStatus.ORDERED, ItemStatus.IN_LAB, ItemStatus.READY] },
          },
        },
      },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        items: {
          include: { product: { select: { name: true, category: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return res.json({ success: true, data: sales });
  } catch (err: any) {
    next(err);
  }
});

// (16.10.2026) ADMIN/REGIONAL_MANAGER yönetim panelinden TÜM şubelerin
// satışlarını görüp müdahale edebilsin diye (bkz. kdv-duzelt/recete-duzelt
// rotaları) branch kısıtlaması bu roller için kaldırıldı — query'de ?branchId=
// verilirse o şubeye daraltılır, verilmezse tüm şubeler döner. Diğer roller
// (STORE_MANAGER vb.) öncekiyle aynı şekilde SADECE kendi şubesini görür,
// ?branchId query'si onlar için dikkate alınmaz.
const CROSS_BRANCH_SALE_ROLES: Role[] = [Role.ADMIN, Role.REGIONAL_MANAGER];
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const canCrossBranch = CROSS_BRANCH_SALE_ROLES.includes(req.user!.role);
    const branchIdFilter = canCrossBranch
      ? (typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null)
      : req.user!.branchId;
    const sales = await saleService.getSales(branchIdFilter, {
      status: req.query.status,
      customerId: req.query.customerId,
      dateFrom: req.query.dateFrom,
      dateTo: req.query.dateTo,
      q: req.query.q,
      satisUserId: canCrossBranch ? req.query.satisUserId : undefined,
    });
    return res.status(200).json(sales);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

// 18.11.2026 — Müşteri Satış Detayları: satış kalemleri + firma tarafı (firma, firma ürün adı,
// sipariş/fatura, lot girişi). Kapsam Satışlar listesiyle aynı (GET '/'). Maliyet dönmez.
router.get('/musteri-satis-detaylari', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const canCrossBranch = CROSS_BRANCH_SALE_ROLES.includes(req.user!.role);
    const branchIdFilter = canCrossBranch
      ? (typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null)
      : req.user!.branchId;
    const sonuc = await getMusteriSatisDetaylari({
      branchId: branchIdFilter,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    });
    return res.status(200).json(sonuc);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

router.get('/:id/fatura-pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sale = await prisma.sale.findUnique({
      where: { id: req.params.id },
    });
    if (!sale) {
      return res.status(404).json({ error: 'SALE_NOT_FOUND', message: 'Satış bulunamadı.' });
    }
    if (sale.eFaturaDurum !== 'GONDERILDI' || !sale.eFaturaId) {
      return res.status(400).json({
        error: 'FATURA_NOT_READY',
        message: 'Fatura henüz hazır değil.',
      });
    }

    const fatura = await prisma.fatura.findUnique({ where: { id: sale.eFaturaId } });
    if (!fatura?.uuid) {
      return res.status(400).json({
        error: 'FATURA_NOT_READY',
        message: 'Fatura henüz hazır değil.',
      });
    }

    const branch = await prisma.branch.findUnique({
      where: { id: sale.branchId },
      select: { code: true },
    });
    const branchCode = branch?.code ?? 'GVN1';
    const sirketId = subeToSirketAyarId(branchCode);
    const base64 = await getOutboxInvoicePdf(sirketId, fatura.uuid);
    const pdfBuffer = Buffer.from(base64, 'base64');

    if (!pdfBuffer.length) {
      return res.status(502).json({
        error: 'FATURA_PDF_EMPTY',
        message: 'Fatura PDF içeriği alınamadı.',
      });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="fatura-${fatura.faturaNo || fatura.uuid}.pdf"`,
    );
    return res.send(pdfBuffer);
  } catch (err) {
    if (err instanceof Error && err.message.includes('PDF')) {
      return res.status(502).json({ error: 'FATURA_PDF_ERROR', message: err.message });
    }
    next(err);
  }
});

// ───────── 27.11.2026 Müdahale Paneli Faz 1 — SADECE ADMIN (bkz. satis-mudahale.service.ts) ─────────
const MudahaleOdemeInput = z.object({
  paymentId: z.string().min(1),
  yeniler: z.array(z.object({
    tur: z.nativeEnum(PaymentType),
    tutar: z.number().positive(),
    tarih: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    bankId: z.string().nullish(),
    posDeviceId: z.string().nullish(),
    taksit: z.number().int().min(1).max(36).nullish(),
  })).min(1).max(4),
  sebep: z.string().trim().max(300).optional(),
});
const MudahaleTarihInput = z.object({
  tarih: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  saat: z.string().regex(/^\d{2}:\d{2}$/).nullish(),
  odemeIdler: z.array(z.string()).max(20),
  sebep: z.string().trim().max(300).optional(),
});

function mudahaleRota(
  schema: z.ZodTypeAny,
  calistir: (req: Request, body: any, uygula: boolean) => Promise<unknown>,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Geçersiz istek gövdesi.', details: parsed.error.errors });
      const uygula = req.path.endsWith('/uygula');
      if (uygula && String(parsed.data.sebep ?? '').trim().length < 5) {
        return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Düzeltme sebebini en az 5 karakter yazın.' });
      }
      return res.status(200).json(await calistir(req, parsed.data, uygula));
    } catch (err) {
      if (handleSaleError(err, res)) return;
      next(err);
    }
  };
}

const odemeRota = mudahaleRota(MudahaleOdemeInput, (req, b, uygula) =>
  uygula
    ? mudahale.odemeDuzeltUygula(req.params.id, b.paymentId, b.yeniler, b.sebep.trim(), req.user!.userId)
    : mudahale.odemeDuzeltPlan(req.params.id, b.paymentId, b.yeniler),
);
router.post('/:id/mudahale/odeme/onizle', authorize(Role.ADMIN), odemeRota);
router.post('/:id/mudahale/odeme/uygula', authorize(Role.ADMIN), odemeRota);

const tarihRota = mudahaleRota(MudahaleTarihInput, (req, b, uygula) =>
  uygula
    ? mudahale.tarihDuzeltUygula(req.params.id, { tarih: b.tarih, saat: b.saat ?? null, odemeIdler: b.odemeIdler }, b.sebep.trim(), req.user!.userId)
    : mudahale.tarihDuzeltPlan(req.params.id, { tarih: b.tarih, saat: b.saat ?? null, odemeIdler: b.odemeIdler }),
);
router.post('/:id/mudahale/tarih/onizle', authorize(Role.ADMIN), tarihRota);
router.post('/:id/mudahale/tarih/uygula', authorize(Role.ADMIN), tarihRota);

// Faz 2a — lot / UTS düzeltme
router.get('/:id/mudahale/kalem/:itemId/lot-ara', authorize(Role.ADMIN), async (req: Request, res: Response, next: NextFunction) => {
  try {
    return res.status(200).json(await mudahale.lotAra(req.params.id, req.params.itemId, String(req.query.q ?? '')));
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});
const MudahaleLotInput = z.object({
  itemId: z.string().min(1),
  mlId: z.number().int().positive(),
  lotId: z.number().int().positive(),
  sebep: z.string().trim().max(300).optional(),
});
const lotRota = mudahaleRota(MudahaleLotInput, (req, b, uygula) =>
  uygula
    ? mudahale.lotDuzeltUygula(req.params.id, { itemId: b.itemId, mlId: b.mlId, lotId: b.lotId }, b.sebep.trim(), req.user!.userId)
    : mudahale.lotDuzeltPlan(req.params.id, { itemId: b.itemId, mlId: b.mlId, lotId: b.lotId }),
);
router.post('/:id/mudahale/lot/onizle', authorize(Role.ADMIN), lotRota);
router.post('/:id/mudahale/lot/uygula', authorize(Role.ADMIN), lotRota);

// Faz 2b-1 — fiyat / indirim / KDV düzeltme
const MudahaleFiyatInput = z.object({
  kalemler: z.array(z.object({
    itemId: z.string().min(1),
    unitPrice: z.number().min(0),
    discount: z.number().min(0),
    taxRate: z.number().min(0).max(100),
  })).min(1).max(30),
  farkEkle: z.object({
    tur: z.nativeEnum(PaymentType),
    tutar: z.number().positive(),
    tarih: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    bankId: z.string().nullish(),
    posDeviceId: z.string().nullish(),
    taksit: z.number().int().min(1).max(36).nullish(),
  }).nullish(),
  farkAzaltPaymentId: z.string().nullish(),
  farkAlinmadi: z.boolean().optional(), // 26.12.2026 — fark zaten hiç alınmamıştı (kayda geçmemiş indirim)
  sebep: z.string().trim().max(300).optional(),
});
const fiyatRota = mudahaleRota(MudahaleFiyatInput, (req, b, uygula) => {
  const g = { kalemler: b.kalemler, farkEkle: b.farkEkle ?? null, farkAzaltPaymentId: b.farkAzaltPaymentId ?? null, farkAlinmadi: b.farkAlinmadi === true };
  return uygula ? mudahale.fiyatDuzeltUygula(req.params.id, g, b.sebep.trim(), req.user!.userId) : mudahale.fiyatDuzeltPlan(req.params.id, g);
});
router.post('/:id/mudahale/fiyat/onizle', authorize(Role.ADMIN), fiyatRota);
router.post('/:id/mudahale/fiyat/uygula', authorize(Role.ADMIN), fiyatRota);

// Faz 2b-2 — kalem ekle / çıkar / değiştir
router.get('/:id/mudahale/urun-ara', authorize(Role.ADMIN), async (req: Request, res: Response, next: NextFunction) => {
  try {
    return res.status(200).json(await mudahale.urunAra(req.params.id, String(req.query.q ?? '')));
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});
const YeniKalem = { productId: z.number().int().positive(), lotId: z.number().int().positive().nullish(), unitPrice: z.number().min(0), discount: z.number().min(0), taxRate: z.number().min(0).max(100) };
const MudahaleKalemInput = z.object({
  islemler: z.array(z.discriminatedUnion('tip', [
    z.object({ tip: z.literal('CIKAR'), itemId: z.string().min(1) }),
    z.object({ tip: z.literal('DEGISTIR'), itemId: z.string().min(1), ...YeniKalem }),
    z.object({ tip: z.literal('EKLE'), ...YeniKalem, qty: z.number().int().min(1).max(10).optional() }),
  ])).min(1).max(5),
  farkEkle: z.object({
    tur: z.nativeEnum(PaymentType), tutar: z.number().positive(), tarih: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    bankId: z.string().nullish(), posDeviceId: z.string().nullish(), taksit: z.number().int().min(1).max(36).nullish(),
  }).nullish(),
  farkAzaltPaymentId: z.string().nullish(),
  farkAlinmadi: z.boolean().optional(), // 26.12.2026 — fark zaten hiç alınmamıştı (kayda geçmemiş indirim)
  sebep: z.string().trim().max(300).optional(),
});
const kalemRota = mudahaleRota(MudahaleKalemInput, (req, b, uygula) => {
  const g = { islemler: b.islemler, farkEkle: b.farkEkle ?? null, farkAzaltPaymentId: b.farkAzaltPaymentId ?? null, farkAlinmadi: b.farkAlinmadi === true };
  return uygula ? mudahale.kalemDuzeltUygula(req.params.id, g, b.sebep.trim(), req.user!.userId) : mudahale.kalemDuzeltPlan(req.params.id, g);
});
router.post('/:id/mudahale/kalem/onizle', authorize(Role.ADMIN), kalemRota);
router.post('/:id/mudahale/kalem/uygula', authorize(Role.ADMIN), kalemRota);

router.get('/:id/mudahale/gecmis', authorize(Role.ADMIN), async (req: Request, res: Response, next: NextFunction) => {
  try {
    return res.status(200).json({ success: true, data: await mudahale.duzeltmeGecmisi(req.params.id) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sale = await saleService.getSaleById(req.params.id);
    return res.status(200).json(sale);
  } catch (err) {
    if (handleSaleError(err, res)) return;
    next(err);
  }
});

export default router;

