-- 15.12.2026 — Servis Kaydı 2. aşama alanları (yalnızca yeni kolonlar; mevcut kayıtlara dokunmaz)
ALTER TABLE "WarrantyClaim" ADD COLUMN "maliyet" DECIMAL(12,2),
ADD COLUMN "musteriFiyati" DECIMAL(12,2),
ADD COLUMN "kargoAlinacak" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "kargoUcreti" DECIMAL(12,2),
ADD COLUMN "ucretsiz" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "ucretSaleId" TEXT,
ADD COLUMN "firmaTutar" DECIMAL(12,2),
ADD COLUMN "firmaFaturaNo" TEXT,
ADD COLUMN "eskiCamGonderildiAt" TIMESTAMP(3),
ADD COLUMN "yeniSaleId" TEXT,
ADD COLUMN "kaynak" TEXT,
ADD COLUMN "labIncidentId" TEXT;
