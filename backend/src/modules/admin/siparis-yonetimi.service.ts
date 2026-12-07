/**
 * 07.12.2026 — Sipariş Yönetimi · 1. aşama: akıllı ürün girişi + siparişsiz mal kabul.
 *
 * - Marka → Model → Renk → Ölçü sırayla seçilir; her adımda sistemdeki BENZERLER gösterilir
 *   (145OO / OKK145OO / OKK145 aynı "çekirdek" = 145 altında toplanır) → mükerrer varyant açılmaz.
 * - Barkodu olmayan ürünlere otomatik barkod: YYYYMMDD + 6 haneli günlük sıra (14 hane),
 *   sayaç veritabanında atomik artırılır; Odoo'da var olan barkod asla verilmez.
 * - Stoğa giriş mevcut Excel envanter motoruyla (önizle + uygula) yapılır.
 */
import { prisma } from '../../database/prisma';
import { execute, ODOO_ALL_COMPANY_IDS } from '../odoo/odoo.service';
import { anahtar, katalogVaryantlari, markaAnahtar, modelKok, type KatalogVaryant } from './satin-alma-analiz.service';
import { previewEnvanterImport, type ParsedEnvanterRow } from './envanter-import.service';

const CTX = { context: { active_test: false, allowed_company_ids: ODOO_ALL_COMPANY_IDS } };

function buyuk(s: string): string {
  return String(s ?? '').toLocaleUpperCase('tr-TR').trim();
}

/** Renk karşılaştırma anahtarı: C01 / C0001 / 1 / c1 → C1 ; C7M → C7M */
export function renkAnahtar(r: string): string {
  let k = anahtar(r);
  if (/^\d/.test(k)) k = `C${k}`;
  const m = /^C0*(\d.*)$/.exec(k);
  return m ? `C${m[1]}` : k;
}

/** Ölçü: notun ilk sayısı (51-22-135 → 51) */
export function olcuAnahtar(o: string): string {
  const m = String(o ?? '').match(/\d+/);
  return m ? String(Number(m[0])) : buyuk(o);
}

/** Yeni renk yazımı kuralı: Üst Grup dışında C01/C0001 → C1 */
export function renkYaz(r: string, kategori: string): string {
  const ham = buyuk(r).replace(/\s+/g, '');
  if (!ham) return '';
  const ustGrup = /ÜST GRUP/.test(buyuk(kategori)) && !/ORTA ÜST/.test(buyuk(kategori));
  if (ustGrup) return /^\d/.test(ham) ? `C${ham}` : ham;
  return renkAnahtar(ham);
}

type Tur = 'OPTIK' | 'GUNES';

// ───────────────────────── markalar ─────────────────────────

export async function kategoriListesi(): Promise<{ kategori: string; tur: Tur; varyant: number }[]> {
  const { varyantlar } = await katalogVaryantlari();
  const m = new Map<string, { kategori: string; tur: Tur; varyant: number }>();
  for (const v of varyantlar.values()) {
    if (!v.aktif || !v.kategori) continue;
    const o = m.get(v.kategori) ?? { kategori: v.kategori, tur: v.tur as Tur, varyant: 0 };
    o.varyant++;
    m.set(v.kategori, o);
  }
  return [...m.values()].filter((k) => k.varyant >= 5).sort((a, b) => a.kategori.localeCompare(b.kategori, 'tr'));
}

export async function markaListesi(yenile = false) {
  const { varyantlar } = await katalogVaryantlari(yenile);
  const m = new Map<string, { marka: string; markaKey: string; varyant: number; turler: Set<Tur>; adlar: Map<string, number> }>();
  for (const v of varyantlar.values()) {
    if (!v.aktif) continue;
    const o = m.get(v.markaKey) ?? { marka: v.marka, markaKey: v.markaKey, varyant: 0, turler: new Set<Tur>(), adlar: new Map() };
    o.varyant++;
    o.turler.add(v.tur as Tur);
    o.adlar.set(v.marka, (o.adlar.get(v.marka) ?? 0) + 1);
    m.set(v.markaKey, o);
  }
  return [...m.values()]
    .map((o) => ({
      marka: [...o.adlar.entries()].sort((a, b) => b[1] - a[1])[0][0],
      markaKey: o.markaKey,
      varyantSayisi: o.varyant,
      turler: [...o.turler],
      yazimlar: [...o.adlar.keys()],
    }))
    .sort((a, b) => a.marka.localeCompare(b.marka, 'tr'));
}

// ───────────────────────── ürün ağacı (marka) ─────────────────────────

type AgacVaryant = {
  id: number; model: string; renk: string; olcu: string; barkod: string | null;
  fiyat: number; maliyet: number; stok: number; aktif: boolean; sablonAdi: string; kategori: string;
};

function stokTop(m?: Map<string, number>): number {
  let s = 0;
  for (const x of m?.values() ?? []) s += x;
  return s;
}

/** Markanın sık kullanılan model soneki (ör. OKKIALI → "OO", GYESSE → "GO") */
function sonekOner(liste: KatalogVaryant[]): string | null {
  const say = new Map<string, number>();
  for (const v of liste) {
    const m = /\d([A-Z]{1,4})$/.exec(anahtar(v.model));
    if (m) say.set(m[1], (say.get(m[1]) ?? 0) + 1);
  }
  const en = [...say.entries()].sort((a, b) => b[1] - a[1])[0];
  return en && en[1] / Math.max(1, liste.length) >= 0.5 ? en[0] : null;
}

export async function urunAgaci(markaGirdi: string, tur?: Tur) {
  const { varyantlar, stok } = await katalogVaryantlari();
  const key = markaAnahtar(markaGirdi);
  const liste = [...varyantlar.values()].filter((v) => v.markaKey === key && (!tur || v.tur === tur));

  // Şablonlar (ürün adı + kategori) — yeni varyant hangi şablona açılacak
  const sablonlar = new Map<string, { sablonAdi: string; kategori: string; tur: Tur; varyant: number; aktifVaryant: number }>();
  for (const v of liste) {
    const k = `${v.sablonAdi}|${v.kategori}`;
    const o = sablonlar.get(k) ?? { sablonAdi: v.sablonAdi, kategori: v.kategori, tur: v.tur as Tur, varyant: 0, aktifVaryant: 0 };
    o.varyant++;
    if (v.aktif) o.aktifVaryant++;
    sablonlar.set(k, o);
  }

  // Model çekirdeği → yazımlar → renkler → ölçüler
  type ModelGrup = {
    kok: string;
    yazimlar: Map<string, { model: string; varyant: number; stok: number; aktif: number }>;
    renkler: Map<string, { renk: string; yazimlar: Set<string>; olculer: Map<string, AgacVaryant[]> }>;
  };
  const gruplar = new Map<string, ModelGrup>();
  for (const v of liste) {
    const g = gruplar.get(v.kok) ?? { kok: v.kok, yazimlar: new Map(), renkler: new Map() };
    const st = stokTop(stok.get(v.id));
    const y = g.yazimlar.get(v.model) ?? { model: v.model, varyant: 0, stok: 0, aktif: 0 };
    y.varyant++;
    y.stok += st;
    if (v.aktif) y.aktif++;
    g.yazimlar.set(v.model, y);
    const rk = renkAnahtar(v.renk);
    const r = g.renkler.get(rk) ?? { renk: v.renk, yazimlar: new Set<string>(), olculer: new Map() };
    r.yazimlar.add(v.renk);
    const ok = olcuAnahtar(v.olcu);
    const ol = r.olculer.get(ok) ?? [];
    ol.push({ id: v.id, model: v.model, renk: v.renk, olcu: v.olcu, barkod: v.barkod, fiyat: v.fiyat, maliyet: v.maliyet, stok: st, aktif: v.aktif, sablonAdi: v.sablonAdi, kategori: v.kategori });
    r.olculer.set(ok, ol);
    g.renkler.set(rk, r);
    gruplar.set(v.kok, g);
  }

  return {
    marka: liste[0]?.marka ?? buyuk(markaGirdi),
    markaKey: key,
    sonekOptik: sonekOner(liste.filter((v) => v.tur === 'OPTIK')),
    sonekGunes: sonekOner(liste.filter((v) => v.tur === 'GUNES')),
    sablonlar: [...sablonlar.values()].sort((a, b) => b.aktifVaryant - a.aktifVaryant),
    modeller: [...gruplar.values()].map((g) => {
      const yazimlar = [...g.yazimlar.values()].sort((a, b) => b.aktif - a.aktif || b.varyant - a.varyant);
      return {
        kok: g.kok,
        onerilen: yazimlar[0]?.model ?? g.kok,
        yazimlar,
        renkler: [...g.renkler.entries()].map(([rk, r]) => ({
          anahtar: rk,
          renk: r.renk,
          yazimlar: [...r.yazimlar],
          olculer: [...r.olculer.entries()].map(([ok, vs]) => ({
            anahtar: ok,
            olcu: vs[0].olcu,
            varyantlar: vs.sort((a, b) => Number(b.aktif) - Number(a.aktif) || b.stok - a.stok),
          })).sort((a, b) => Number(a.anahtar) - Number(b.anahtar)),
        })).sort((a, b) => a.anahtar.localeCompare(b.anahtar, 'tr', { numeric: true })),
      };
    }).sort((a, b) => a.kok.localeCompare(b.kok, 'tr', { numeric: true })),
  };
}

// ───────────────────────── barkod sorgu + otomatik barkod ─────────────────────────

/** Barkod sistemde var mı (arşiv dahil)? Varsa ürünü döndür */
export async function barkodSorgula(barkod: string) {
  const b = String(barkod ?? '').trim();
  if (!b) return null;
  const sade = b.replace(/^0+/, '');
  const adaylar = [...new Set([b, sade, sade.padStart(13, '0'), sade.padStart(14, '0')])];
  const r = (await execute('product.product', 'search_read', [[['barcode', 'in', adaylar]]], {
    fields: ['id', 'display_name', 'barcode', 'active', 'lst_price', 'standard_price', 'categ_id'], limit: 5, ...CTX,
  })) as any[];
  if (!r?.length) return null;
  const { varyantlar } = await katalogVaryantlari();
  const p = r[0];
  const v = varyantlar.get(p.id);
  return {
    id: p.id, ad: p.display_name, barkod: p.barcode, aktif: p.active !== false,
    fiyat: Number(p.lst_price ?? 0), maliyet: Number(p.standard_price ?? 0),
    kategori: Array.isArray(p.categ_id) ? p.categ_id[1] : '',
    marka: v?.marka ?? null, model: v?.model ?? null, renk: v?.renk ?? null, olcu: v?.olcu ?? null,
    sablonAdi: v?.sablonAdi ?? null, kok: v?.kok ?? null,
  };
}

function bugunKodu(): string {
  const d = new Date(Date.now() + 3 * 3600000); // İstanbul
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

/** YYYYMMDD + 6 haneli günlük sıra → 14 haneli barkod. Odoo'da var olan atlanır. */
export async function otomatikBarkodUret(adet = 1): Promise<string[]> {
  const n = Math.max(1, Math.min(200, Math.floor(adet)));
  const gun = bugunKodu();
  const sonuc: string[] = [];
  let guvenlik = 0;
  while (sonuc.length < n && guvenlik++ < n + 50) {
    const rows = await prisma.$queryRaw<{ son: number }[]>`
      INSERT INTO "BarkodSayac" ("gun", "son", "updatedAt") VALUES (${gun}, 1, NOW())
      ON CONFLICT ("gun") DO UPDATE SET "son" = "BarkodSayac"."son" + 1, "updatedAt" = NOW()
      RETURNING "son"`;
    const sira = Number(rows[0]?.son ?? 0);
    if (!sira || sira > 999999) throw new Error('Bugünkü otomatik barkod sınırı doldu');
    const barkod = `${gun}${String(sira).padStart(6, '0')}`;
    if (await barkodSorgula(barkod)) continue; // sistemde varsa atla
    sonuc.push(barkod);
  }
  if (sonuc.length < n) throw new Error('Otomatik barkod üretilemedi');
  return sonuc;
}

// ───────────────────────── önizleme + mal kabul kaydı ─────────────────────────

export async function malKabulOnizle(satirlar: ParsedEnvanterRow[]) {
  return previewEnvanterImport(satirlar);
}

export async function malKabulKaydet(g: {
  lokasyon: string; tedarikciAdi?: string; faturaNo?: string; aciklama?: string;
  satirlar: unknown; sonuc: unknown; olusturanAdi?: string;
}) {
  return prisma.malKabul.create({
    data: {
      lokasyon: g.lokasyon,
      tedarikciAdi: g.tedarikciAdi || null,
      faturaNo: g.faturaNo || null,
      aciklama: g.aciklama || null,
      satirlar: g.satirlar as any,
      sonuc: g.sonuc as any,
      olusturanAdi: g.olusturanAdi || null,
    },
    select: { id: true, no: true },
  });
}

export async function malKabulListesi() {
  return prisma.malKabul.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
}
