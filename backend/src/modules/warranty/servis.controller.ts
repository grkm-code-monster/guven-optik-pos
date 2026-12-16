// 14.12.2026 — Servis Kaydı uçları (/api/servis). Bkz. servis.service.ts
import { Router, type Request, type Response, type NextFunction } from 'express'
import { authenticate } from '../../middleware/authenticate'
import { WarrantyError } from './warranty.service'
import * as servis from './servis.service'
import * as stok from './servis-stok.service'

const router = Router()
router.use(authenticate)

function sar(fn: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await fn(req))
    } catch (e) {
      if (e instanceof WarrantyError) return res.status(e.statusCode).json({ error: e.code, message: e.message })
      next(e)
    }
  }
}
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

router.get('/', sar(async (req) => servis.servisListesi(req.user!, {
  durum: (str(req.query.durum) as any) ?? 'acik',
  branchId: str(req.query.branchId),
  firma: str(req.query.firma),
  marka: str(req.query.marka),
  q: str(req.query.q),
  tur: str(req.query.tur),
  geciken: req.query.geciken === '1',
})))
// 15.12.2026 — 2b eski ürün stok / ÜTS
router.get('/eski-urun-ara', sar(async (req) => stok.eskiUrunAra(str(req.query.q) ?? '')))
router.get('/uts-firmalar', sar(async () => stok.utsDisFirmalar()))
router.put('/:id/eski-urun', sar(async (req) => { await stok.eskiUrunAyarla(req.user!, req.params.id, req.body ?? {}); return servis.servisGetir(req.user!, req.params.id) }))
router.post('/:id/eski-urun/:islem', sar(async (req) => { await stok.eskiUrunIslem(req.user!, req.params.id, req.params.islem as any, req.body ?? {}); return servis.servisGetir(req.user!, req.params.id) }))
// 16.12.2026 — garanti değişimi: firmadan yeni ürün / müşteriye faturasız teslim
router.post('/:id/yeni-urun/:islem', sar(async (req) => { await stok.yeniUrunIslem(req.user!, req.params.id, req.params.islem as any, req.body ?? {}); return servis.servisGetir(req.user!, req.params.id) }))
router.get('/:id/satis-adaylari', sar(async (req) => servis.servisSatisAdaylari(req.user!, req.params.id)))
router.get('/:id', sar(async (req) => servis.servisGetir(req.user!, req.params.id)))
router.post('/', sar(async (req) => servis.servisOlustur(req.user!, req.body ?? {})))
router.patch('/:id/asama', sar(async (req) => servis.servisAsama(req.user!, req.params.id, req.body ?? {})))
router.patch('/:id', sar(async (req) => servis.servisGuncelle(req.user!, req.params.id, req.body ?? {})))

export default router
