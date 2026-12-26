-- 26.12.2026 Açık hesap tahsilatı işareti. Kalan borç artık saat sırasına göre değil, bu işarete göre hesaplanır.
ALTER TABLE "Payment" ADD COLUMN "acikHesapTahsilati" BOOLEAN NOT NULL DEFAULT false;

-- Mevcut kayıtlar: bugüne kadarki kural (açık hesap kaydından SONRA gelen nakit/kart/havale/ciro düzeltme = tahsilat)
-- ile tahsilat sayılan ödemeler işaretlenir. Böylece geçişte hiçbir satışın kalan borcu değişmez
-- (kontrol: komut/acik-hesap-isaret-kuru.sh).
UPDATE "Payment" p
SET "acikHesapTahsilati" = true
FROM (
  SELECT "saleId", MIN("createdAt") AS ilk
  FROM "Payment"
  WHERE "paymentType" = 'OPEN_ACCOUNT'
  GROUP BY "saleId"
) oa
WHERE p."saleId" = oa."saleId"
  AND p."paymentType" IN ('CASH', 'CARD', 'TRANSFER', 'CIRO_DUZELTME')
  AND p."createdAt" > oa.ilk;
