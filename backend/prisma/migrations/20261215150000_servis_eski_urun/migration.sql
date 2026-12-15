-- 15.12.2026 — Servis Kaydı 2b: arızalı eski ürünün stok / ÜTS takibi (yalnız yeni kolonlar)
ALTER TABLE "WarrantyClaim" ADD COLUMN "eskiUrunDurum" TEXT,
ADD COLUMN "eskiUrunProductId" INTEGER,
ADD COLUMN "eskiUrunLotId" INTEGER,
ADD COLUMN "eskiUrunAd" TEXT,
ADD COLUMN "eskiUrunUts" TEXT,
ADD COLUMN "eskiUrunManuel" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "eskiUrunHareketleri" JSONB;
