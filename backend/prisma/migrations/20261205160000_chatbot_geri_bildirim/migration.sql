-- CreateTable
CREATE TABLE "ChatbotGeriBildirim" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rol" TEXT NOT NULL,
    "sube" TEXT,
    "sayfa" TEXT NOT NULL,
    "soru" TEXT NOT NULL,
    "yanit" TEXT NOT NULL,
    "model" TEXT,
    "puan" INTEGER,
    "not" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatbotGeriBildirim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatbotGeriBildirim_createdAt_idx" ON "ChatbotGeriBildirim"("createdAt");

-- CreateIndex
CREATE INDEX "ChatbotGeriBildirim_puan_idx" ON "ChatbotGeriBildirim"("puan");
