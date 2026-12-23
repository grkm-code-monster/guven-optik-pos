-- 23.12.2026 — UTS gece eşitleme
CREATE TABLE "UtsEsitlemeBekleyen" (
    "id" TEXT NOT NULL,
    "transferRef" TEXT,
    "lotId" INTEGER,
    "lotAdi" TEXT,
    "utsKodu" TEXT NOT NULL,
    "uno" TEXT NOT NULL,
    "seriNo" TEXT,
    "lotNo" TEXT,
    "kaynakSube" TEXT,
    "hedefSube" TEXT,
    "neden" TEXT,
    "durum" TEXT NOT NULL DEFAULT 'BEKLIYOR',
    "deneme" INTEGER NOT NULL DEFAULT 0,
    "sonHata" TEXT,
    "sonDeneme" TIMESTAMP(3),
    "cozum" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UtsEsitlemeBekleyen_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UtsEsitlemeBekleyen_durum_idx" ON "UtsEsitlemeBekleyen"("durum");

CREATE TABLE "UtsEsitlemeCalisma" (
    "id" TEXT NOT NULL,
    "tetikleyen" TEXT NOT NULL,
    "baslangic" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bitis" TIMESTAMP(3),
    "ozet" JSONB NOT NULL,
    "satirlar" JSONB NOT NULL,
    CONSTRAINT "UtsEsitlemeCalisma_pkey" PRIMARY KEY ("id")
);
