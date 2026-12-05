import { Router, type NextFunction, type Request, type Response } from 'express';
import { prisma } from '../../database/prisma';
import { geriBildirimKaydet, geriBildirimListesi, kullanimiKontrolEt, mesajGonder } from './chatbot.service';

const router = Router();

router.get('/durum', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Giriş gerekli' });
    }

    const durum = await kullanimiKontrolEt(userId, req.user?.role);
    return res.json(durum);
  } catch (err) {
    next(err);
  }
});

router.post('/mesaj', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Giriş gerekli' });
    }

    const { mesaj, gecmisMesajlar = [], sayfa } = req.body ?? {};
    if (!mesaj?.trim()) {
      return res.status(400).json({ error: 'Mesaj boş olamaz' });
    }

    const branch = req.user?.branchId
      ? await prisma.branch.findUnique({
          where: { id: req.user.branchId },
          select: { code: true },
        })
      : null;

    const sonuc = await mesajGonder(
      userId,
      req.user!.role,
      branch?.code ?? '',
      mesaj,
      Array.isArray(gecmisMesajlar) ? gecmisMesajlar : [],
      typeof sayfa === 'string' && sayfa.startsWith('/') ? sayfa : '/',
    );
    return res.json(sonuc);
  } catch (err) {
    next(err);
  }
});

router.post('/geri-bildirim', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Giriş gerekli' });
    const { mesajId, puan, not } = req.body ?? {};
    if (!mesajId || ![1, -1].includes(Number(puan))) return res.status(400).json({ error: 'Geçersiz geri bildirim' });
    const ok = await geriBildirimKaydet(userId, String(mesajId), Number(puan), not);
    return res.json({ basarili: ok });
  } catch (err) {
    next(err);
  }
});

// Yönetici: cevapsız kalan ve beğenilmeyen sorular (kılavuzu geliştirmek için)
router.get('/geri-bildirimler', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Yetkisiz' });
    const gun = Math.min(365, Math.max(1, Number(req.query.gun) || 30));
    return res.json(await geriBildirimListesi(gun));
  } catch (err) {
    next(err);
  }
});

export default router;
