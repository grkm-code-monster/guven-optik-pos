-- 14.12.2026 — Servis Kaydı alanları (yalnızca yeni, boş bırakılabilir kolonlar; mevcut kayıtlara dokunmaz)
ALTER TABLE "WarrantyClaim" ADD COLUMN "servisTuru" TEXT,
ADD COLUMN "asama" TEXT,
ADD COLUMN "asamaAt" TIMESTAMP(3),
ADD COLUMN "asamaGecmisi" JSONB,
ADD COLUMN "marka" TEXT,
ADD COLUMN "model" TEXT,
ADD COLUMN "renk" TEXT,
ADD COLUMN "istenenler" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "firmaCevabi" TEXT,
ADD COLUMN "fotoGonderildiAt" TIMESTAMP(3),
ADD COLUMN "teslimAt" TIMESTAMP(3),
ADD COLUMN "teslimEdenId" TEXT,
ADD COLUMN "ozelSiparisId" TEXT;
