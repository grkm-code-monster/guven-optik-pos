import { Role } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { CHATBOT_CONFIG, systemPromptOlustur } from './chatbot-system-prompt';

// Google Gemini REST API (ücretsiz katman) — SDK yok, sadece GEMINI_API_KEY gerekir.
// 05.12.2026: "This model is currently experiencing high demand" hatası sık geldiği için
// birden fazla model sırayla denenir (CHATBOT_CONFIG.modeller) ve her model 1 kez yeniden denenir.
const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function bugunBasi(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export async function kullanimiKontrolEt(
  userId: string,
  role?: Role,
): Promise<{ kullanabilir: boolean; kalanHak: number; toplamKullanim: number; yenilemeTarihi?: Date }> {
  const limit = CHATBOT_CONFIG.gunlukLimit;
  if (role === Role.ADMIN) return { kullanabilir: true, kalanHak: limit, toplamKullanim: 0 };

  const kayit = await prisma.chatbotKullanim.findUnique({ where: { userId } });
  if (!kayit) return { kullanabilir: true, kalanHak: limit, toplamKullanim: 0 };

  // Günlük hak: kayıt bugünden önce başladıysa sıfırla
  if (kayit.ilkKullanimAt < bugunBasi()) {
    await prisma.chatbotKullanim.update({
      where: { userId },
      data: { kullanimSayisi: 0, ilkKullanimAt: new Date() },
    });
    return { kullanabilir: true, kalanHak: limit, toplamKullanim: 0 };
  }

  const kalan = limit - kayit.kullanimSayisi;
  const yarin = bugunBasi();
  yarin.setDate(yarin.getDate() + 1);
  return { kullanabilir: kalan > 0, kalanHak: Math.max(0, kalan), toplamKullanim: kayit.kullanimSayisi, yenilemeTarihi: yarin };
}

async function kullanimiArtir(userId: string) {
  await prisma.chatbotKullanim.upsert({
    where: { userId },
    create: { userId, kullanimSayisi: 1, ilkKullanimAt: new Date() },
    update: { kullanimSayisi: { increment: 1 } },
  });
}

interface GeminiPart { text: string }
interface GeminiContent { role: 'user' | 'model'; parts: GeminiPart[] }

const bekle = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Modelleri sırayla dener; yoğunluk/geçici hatada sonrakine geçer */
async function geminiCagir(
  apiKey: string,
  systemText: string,
  contents: GeminiContent[],
): Promise<{ yanit?: string; hata?: string; model?: string }> {
  let sonHata = '';
  const baslangic = Date.now();
  for (const model of CHATBOT_CONFIG.modeller) {
    for (let deneme = 0; deneme < 2; deneme++) {
      const kalanSure = CHATBOT_CONFIG.toplamSureMs - (Date.now() - baslangic);
      if (kalanSure < 3000) return { hata: sonHata || 'zaman aşımı' };
      try {
        const res = await fetch(`${GEMINI_API_URL}/${model}:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemText }] },
            contents,
            generationConfig: { maxOutputTokens: CHATBOT_CONFIG.maxTokens, temperature: 0.2 },
          }),
          signal: AbortSignal.timeout(Math.min(CHATBOT_CONFIG.istekZamanAsimiMs, kalanSure)),
        });
        const data: any = await res.json().catch(() => ({}));
        if (res.ok) {
          const yanit: string = data?.candidates?.[0]?.content?.parts?.map((p: GeminiPart) => p.text).join('') ?? '';
          if (yanit.trim()) {
            console.log(`[chatbot] ${model} ${Date.now() - baslangic} ms`);
            return { yanit, model };
          }
          sonHata = `boş yanıt (${data?.candidates?.[0]?.finishReason ?? '-'})`;
          break; // boş yanıtta aynı modeli tekrar deneme, sonrakine geç
        }
        sonHata = data?.error?.message ?? `HTTP ${res.status}`;
        // 404/400: model yok ya da istek hatalı → sonraki modele geç
        if (res.status === 404 || res.status === 400 || res.status === 403) break;
        // 429/500/503: yoğunluk → kısa bekleyip bir kez daha, sonra sonraki model
        await bekle(deneme === 0 ? 1200 : 0);
      } catch (err) {
        sonHata = err instanceof Error ? err.message : String(err);
        // Zaman aşımında aynı modeli tekrar bekleme; sıradaki modele geç
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) break;
        await bekle(deneme === 0 ? 800 : 0);
      }
    }
  }
  return { hata: sonHata };
}

export async function mesajGonder(
  userId: string,
  userRole: string,
  userBranch: string,
  mesaj: string,
  gecmisMesajlar: { role: 'user' | 'assistant'; content: string }[] = [],
  yol = '/',
): Promise<{ basarili: boolean; yanit?: string; kalanHak?: number; hata?: string; mesajId?: string }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { basarili: false, hata: 'Asistan ayarı eksik (GEMINI_API_KEY). Yöneticiye bildirin.' };

  const kullanim = await kullanimiKontrolEt(userId, userRole as Role);
  if (!kullanim.kullanabilir) {
    return { basarili: false, hata: `Bugünkü mesaj hakkınız doldu (${CHATBOT_CONFIG.gunlukLimit} mesaj). Yarın yenilenecek.` };
  }

  const contents: GeminiContent[] = [
    ...gecmisMesajlar
      .filter((m) => m?.content && !String(m.content).startsWith('⚠️'))
      .slice(-10)
      .map((m) => ({ role: (m.role === 'assistant' ? 'model' : 'user') as 'user' | 'model', parts: [{ text: String(m.content) }] })),
    { role: 'user', parts: [{ text: mesaj }] },
  ];
  // Gemini ilk mesajın "user" olmasını ister
  while (contents.length && contents[0].role !== 'user') contents.shift();

  const sonuc = await geminiCagir(apiKey, systemPromptOlustur(userRole, userBranch, yol), contents);
  if (!sonuc.yanit) {
    return { basarili: false, hata: `Asistan şu an yanıt veremedi, lütfen birazdan tekrar deneyin. (${sonuc.hata ?? 'bilinmeyen hata'})` };
  }

  const bilgiYok = sonuc.yanit.includes('[BILGI_YOK]');
  const yanit = sonuc.yanit.replace(/\s*\[BILGI_YOK\]\s*/g, '').trim();

  if (userRole !== Role.ADMIN) await kullanimiArtir(userId);

  // Her soru-cevap kaydedilir; cevapsız kalanlar (puan 0) kılavuzu tamamlamak için listelenir
  let mesajId: string | undefined;
  try {
    const kayit = await prisma.chatbotGeriBildirim.create({
      data: {
        userId, rol: userRole, sube: userBranch || null, sayfa: yol.slice(0, 200),
        soru: mesaj.slice(0, 2000), yanit: yanit.slice(0, 8000), model: sonuc.model ?? null,
        puan: bilgiYok ? 0 : null,
      },
      select: { id: true },
    });
    mesajId = kayit.id;
  } catch (err) {
    console.error('[chatbot] kayıt yazılamadı:', err instanceof Error ? err.message : err);
  }

  const yeni = await kullanimiKontrolEt(userId, userRole as Role);
  return { basarili: true, yanit, kalanHak: yeni.kalanHak, mesajId };
}

/** 👍 (1) / 👎 (-1) */
export async function geriBildirimKaydet(userId: string, mesajId: string, puan: number, not?: string) {
  const p = puan > 0 ? 1 : -1;
  const r = await prisma.chatbotGeriBildirim.updateMany({
    where: { id: mesajId, userId },
    data: { puan: p, not: not ? String(not).slice(0, 1000) : undefined },
  });
  return r.count > 0;
}

/** Yönetici: olumsuz ve cevapsız kalan sorular */
export async function geriBildirimListesi(gun = 30) {
  const bas = new Date(Date.now() - gun * 86400000);
  return prisma.chatbotGeriBildirim.findMany({
    where: { createdAt: { gte: bas }, OR: [{ puan: { lte: 0 } }] },
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
}
