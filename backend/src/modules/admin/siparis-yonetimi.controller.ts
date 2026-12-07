import { Router, type Request, type Response, type NextFunction } from 'express';
import { Role } from '@prisma/client';
import { authorize } from '../../middleware/authorize';
import {
  barkodSorgula, kategoriListesi, kullaniciAdi, markaListesi, otomatikBarkodUret, siparisFormlari, siparisFormu,
  siparisFormuDurum, siparisFormuKaydet, urunAgaci,
} from './siparis-yonetimi.service';

// 07.12.2026 — Sipariş Yönetimi (Yönetim Paneli → Depo). Bu ekranda STOK GİRİLMEZ:
// sipariş formu tutulur, bilgisi tam yeni ürünlerin kartı açılır. Stok girişi faturalı Ürün Girişi'nde.
const router = Router();
router.use(authorize(Role.ADMIN, Role.WAREHOUSE_MANAGER));

router.get('/markalar', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await markaListesi(req.query.yenile === '1');
    return res.json({ data, kategoriler: await kategoriListesi() });
  } catch (e) { next(e); }
});

router.get('/urun-agaci', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const marka = String(req.query.marka ?? '').trim();
    if (!marka) return res.status(400).json({ error: 'marka zorunlu' });
    const tur = req.query.tur === 'GUNES' ? 'GUNES' : req.query.tur === 'OPTIK' ? 'OPTIK' : undefined;
    return res.json(await urunAgaci(marka, tur));
  } catch (e) { next(e); }
});

router.get('/barkod', async (req: Request, res: Response, next: NextFunction) => {
  try { return res.json({ urun: await barkodSorgula(String(req.query.b ?? '')) }); } catch (e) { next(e); }
});

router.post('/otomatik-barkod', async (req: Request, res: Response, next: NextFunction) => {
  try { return res.json({ barkodlar: await otomatikBarkodUret(Number(req.body?.adet) || 1) }); } catch (e) { next(e); }
});

router.get('/formlar', async (req: Request, res: Response, next: NextFunction) => {
  try { return res.json({ data: await siparisFormlari({ durum: req.query.durum ? String(req.query.durum) : undefined }) }); } catch (e) { next(e); }
});

router.get('/formlar/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const f = await siparisFormu(String(req.params.id));
    if (!f) return res.status(404).json({ error: 'Sipariş formu bulunamadı' });
    return res.json({ data: f });
  } catch (e) { next(e); }
});

router.post('/formlar', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ad = await kullaniciAdi((req as any).user?.userId);
    const kayit = await siparisFormuKaydet(req.body ?? {}, ad);
    return res.json({ success: true, data: kayit });
  } catch (e) {
    if (e instanceof Error && /zorunlu|seçin|bulunamadı|olmalı|değiştirilemez/.test(e.message)) return res.status(400).json({ error: e.message });
    next(e);
  }
});

router.post('/formlar/:id/durum', async (req: Request, res: Response, next: NextFunction) => {
  try { return res.json({ success: true, data: await siparisFormuDurum(String(req.params.id), String(req.body?.durum ?? '')) }); } catch (e) {
    if (e instanceof Error) return res.status(400).json({ error: e.message });
    next(e);
  }
});

export default router;
