import { Router, type Request, type Response, type NextFunction } from 'express';
import { Role } from '@prisma/client';
import { authorize } from '../../middleware/authorize';
import { uygulaEnvanterImport } from './envanter-import-uygula.service';
import type { ParsedEnvanterRow } from './envanter-import.service';
import {
  barkodSorgula, kategoriListesi, malKabulKaydet, malKabulListesi, malKabulOnizle, markaListesi, otomatikBarkodUret, urunAgaci,
} from './siparis-yonetimi.service';

// 07.12.2026 — Sipariş Yönetimi (Yönetim Paneli → Depo). Stoğa giriş SADECE yönetici onayıyla.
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

router.post('/mal-kabul/onizle', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const satirlar = req.body?.satirlar;
    if (!Array.isArray(satirlar) || !satirlar.length) return res.status(400).json({ error: 'satirlar zorunlu' });
    return res.json(await malKabulOnizle(satirlar as ParsedEnvanterRow[]));
  } catch (e) { next(e); }
});

router.post('/mal-kabul/uygula', authorize(Role.ADMIN), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { lokasyonKodu, satirlar, tedarikciAdi, faturaNo, aciklama } = req.body ?? {};
    if (!String(lokasyonKodu ?? '').trim()) return res.status(400).json({ error: 'Teslim yeri zorunlu' });
    if (!Array.isArray(satirlar) || !satirlar.length) return res.status(400).json({ error: 'Satır yok' });
    const eksik = (satirlar as ParsedEnvanterRow[]).filter((s) => !s.satirNo || !String(s.barkod ?? '').trim());
    if (eksik.length) return res.status(400).json({ error: `${eksik.length} satırda barkod eksik` });
    const sonuc = await uygulaEnvanterImport({
      lokasyonKodu: String(lokasyonKodu),
      satirlar: satirlar as ParsedEnvanterRow[],
      aktarimKimligi: `MAL-KABUL-${Date.now()}`,
    });
    let kayit: { id: string; no: number } | null = null;
    try {
      kayit = await malKabulKaydet({
        lokasyon: String(lokasyonKodu), tedarikciAdi, faturaNo, aciklama, satirlar, sonuc,
        olusturanAdi: (req as any).user?.name ?? (req as any).user?.username ?? (req as any).user?.userId,
      });
    } catch (err) {
      console.error('[mal-kabul] kayıt yazılamadı:', err instanceof Error ? err.message : err);
    }
    return res.json({ success: true, kayit, ...sonuc });
  } catch (e) { next(e); }
});

router.get('/mal-kabul', async (_req: Request, res: Response, next: NextFunction) => {
  try { return res.json({ data: await malKabulListesi() }); } catch (e) { next(e); }
});

export default router;
