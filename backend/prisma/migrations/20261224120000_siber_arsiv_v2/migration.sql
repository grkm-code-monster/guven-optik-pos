-- 24.12.2026 Siber arşivi v2: satış/ürün/reçete detayları ve ödemeler (yalnızca arşiv tabloları)
ALTER TABLE "LegacySale" ADD COLUMN "belgeNo" TEXT,
  ADD COLUMN "subeAdi" TEXT,
  ADD COLUMN "tip" TEXT,
  ADD COLUMN "brutToplam" DECIMAL(12,2),
  ADD COLUMN "iskontoToplam" DECIMAL(12,2),
  ADD COLUMN "saticiAdi" TEXT,
  ADD COLUMN "kayitKullanici" TEXT,
  ADD COLUMN "notlar" TEXT,
  ADD COLUMN "kalanBorc" DECIMAL(12,2);

ALTER TABLE "LegacySaleItem" ADD COLUMN "siberStokHrkDtId" INTEGER,
  ADD COLUMN "grup" TEXT,
  ADD COLUMN "marka" TEXT,
  ADD COLUMN "barkod" TEXT,
  ADD COLUMN "tutar" DECIMAL(12,2);

ALTER TABLE "LegacyPrescription" ADD COLUMN "r_add" DECIMAL(5,2),
  ADD COLUMN "l_add" DECIMAL(5,2),
  ADD COLUMN "r_pd" TEXT,
  ADD COLUMN "l_pd" TEXT,
  ADD COLUMN "r_yukseklik" TEXT,
  ADD COLUMN "l_yukseklik" TEXT,
  ADD COLUMN "near_r_aks" INTEGER,
  ADD COLUMN "near_l_aks" INTEGER,
  ADD COLUMN "near_r_add" DECIMAL(5,2),
  ADD COLUMN "near_l_add" DECIMAL(5,2),
  ADD COLUMN "near_r_pd" TEXT,
  ADD COLUMN "near_l_pd" TEXT,
  ADD COLUMN "uzakCam" TEXT,
  ADD COLUMN "yakinCam" TEXT,
  ADD COLUMN "resmi" BOOLEAN,
  ADD COLUMN "doktor" TEXT,
  ADD COLUMN "hastane" TEXT,
  ADD COLUMN "eReceteNo" TEXT;

CREATE INDEX "LegacyPrescription_siberStokHrkId_idx" ON "LegacyPrescription"("siberStokHrkId");

CREATE TABLE "LegacyPayment" (
    "id" TEXT NOT NULL,
    "siberCariHrkId" INTEGER NOT NULL,
    "legacyCustomerId" TEXT NOT NULL,
    "legacySaleId" TEXT,
    "tarih" TIMESTAMP(3),
    "tutar" DECIMAL(12,2) NOT NULL,
    "tur" TEXT NOT NULL,
    "vadeTarih" TIMESTAMP(3),
    "kalan" DECIMAL(12,2),
    "sonradan" BOOLEAN NOT NULL DEFAULT false,
    "kapattigiTur" TEXT,
    "subeAdi" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LegacyPayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LegacyPayment_siberCariHrkId_key" ON "LegacyPayment"("siberCariHrkId");
CREATE INDEX "LegacyPayment_legacyCustomerId_idx" ON "LegacyPayment"("legacyCustomerId");
CREATE INDEX "LegacyPayment_legacySaleId_idx" ON "LegacyPayment"("legacySaleId");
ALTER TABLE "LegacyPayment" ADD CONSTRAINT "LegacyPayment_legacyCustomerId_fkey" FOREIGN KEY ("legacyCustomerId") REFERENCES "LegacyCustomer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LegacyPayment" ADD CONSTRAINT "LegacyPayment_legacySaleId_fkey" FOREIGN KEY ("legacySaleId") REFERENCES "LegacySale"("id") ON DELETE SET NULL ON UPDATE CASCADE;
