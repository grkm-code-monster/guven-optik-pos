-- 15.12.2026 — stoksuz lens/solüsyon satışında kasadaki "Firmadan sipariş mi?" cevabı (yalnız yeni kolon)
ALTER TABLE "SaleItem" ADD COLUMN "stoksuzKaynak" TEXT;
