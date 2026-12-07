-- CreateTable
CREATE TABLE "BarkodSayac" (
    "gun" TEXT NOT NULL,
    "son" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BarkodSayac_pkey" PRIMARY KEY ("gun")
);

-- CreateTable
CREATE TABLE "MalKabul" (
    "id" TEXT NOT NULL,
    "no" SERIAL NOT NULL,
    "lokasyon" TEXT NOT NULL,
    "tedarikciAdi" TEXT,
    "faturaNo" TEXT,
    "aciklama" TEXT,
    "satirlar" JSONB NOT NULL,
    "sonuc" JSONB,
    "olusturanAdi" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MalKabul_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MalKabul_createdAt_idx" ON "MalKabul"("createdAt");
