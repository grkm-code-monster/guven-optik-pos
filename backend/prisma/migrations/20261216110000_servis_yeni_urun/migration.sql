-- 16.12.2026: garanti değişimi — firmanın gönderdiği yeni ürün (GARANTİ deposu, faturasız teslim)
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunDurum" TEXT;
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunProductId" INTEGER;
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunLotId" INTEGER;
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunAd" TEXT;
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunUts" TEXT;
ALTER TABLE "WarrantyClaim" ADD COLUMN "yeniUrunHareketleri" JSONB;
