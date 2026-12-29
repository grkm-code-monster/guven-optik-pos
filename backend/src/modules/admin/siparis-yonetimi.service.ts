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
import { type ParsedEnvanterRow } from './envanter-import.service';
import { LOKASYON_ID_MAP } from '../odoo/odooLocations';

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

// ───────────────────────── sipariş formu ─────────────────────────
// 07.12.2026 — Bu ekranda STOK GİRİLMEZ. Form kaydedilir; bilgisi tam olan (marka/model/renk/ölçü/barkod)
// yeni ürünlerin kartı hemen açılır. Stok girişi faturalı Ürün Girişi'nde, bu formla eşleştirilerek yapılır.

export type FormKalem = {
  key: string;
  varyantId: number;          // 0 = henüz kart yok
  urunAdi: string;            // ekranda görünen ad (eski Satın Alma ekranıyla uyum)
  nitelik?: string;
  adet: number;
  marka?: string;
  kategori?: string;
  sablonAdi?: string;
  model?: string;
  renk?: string;
  olcu?: string;
  barkod?: string;
  /** 10.12.2026 — okutulan UTS karekodu (Ürün Girişi'nde UTS olarak kullanılır; KARTA YAZILMAZ) */
  uts?: string;
  fiyat?: number;
  maliyet?: number;
  tur?: Tur;
  tip?: 'MEVCUT' | 'YENI_VARYANT' | 'YENI_MODEL';
  kartDurum?: 'KART_VAR' | 'KART_ACILDI' | 'BILGI_EKSIK' | 'HATA';
  kartMesaj?: string;
  /** Ürün Girişi'nde bu kaleme bağlanıp gelen adetler (sunucu yazar; formdan değiştirilemez) */
  girisler?: { girisNo: string; faturaNo?: string; adet: number; tarih: string }[];
  gelen?: number;
};

const SIPARIS_DURUMLARI = ['TASLAK', 'VERILDI', 'TAMAMLANDI', 'IPTAL'];

function kalemTemizle(list: unknown): FormKalem[] {
  return (Array.isArray(list) ? list : []).map((x: any, i) => {
    const sayi = (v: unknown) => (Number(v) > 0 ? Number(v) : undefined);
    const k: FormKalem = {
      key: String(x?.key || `${Date.now()}-${i}`),
      varyantId: Number(x?.varyantId) > 0 ? Number(x.varyantId) : 0,
      urunAdi: String(x?.urunAdi ?? '').slice(0, 300),
      adet: Math.max(1, Math.round(Number(x?.adet) || 1)),
      marka: x?.marka ? String(x.marka).slice(0, 100) : undefined,
      kategori: x?.kategori ? String(x.kategori).slice(0, 200) : undefined,
      sablonAdi: x?.sablonAdi ? String(x.sablonAdi).slice(0, 200) : undefined,
      model: x?.model ? buyuk(String(x.model)).slice(0, 80) : undefined,
      renk: x?.renk ? buyuk(String(x.renk)).slice(0, 80) : undefined,
      olcu: x?.olcu ? String(x.olcu).trim().slice(0, 40) : undefined,
      barkod: x?.barkod ? String(x.barkod).trim().slice(0, 60) : undefined,
      uts: x?.uts ? String(x.uts).trim().slice(0, 120) : undefined,
      fiyat: sayi(x?.fiyat),
      maliyet: sayi(x?.maliyet),
      tur: x?.tur === 'GUNES' ? 'GUNES' : x?.tur === 'OPTIK' ? 'OPTIK' : undefined,
      tip: ['MEVCUT', 'YENI_VARYANT', 'YENI_MODEL'].includes(x?.tip) ? x.tip : undefined,
    };
    // 10.12.2026 — barkod alanına UTS karekodu okutulduysa: GTIN barkod olur, karekod UTS'ye taşınır
    const gs1 = k.barkod?.match(/^\(?01\)?(\d{14})\(?21\)?/);
    if (gs1 && k.barkod!.length > 20) { if (!k.uts) k.uts = k.barkod; k.barkod = gs1[1]; }
    k.nitelik = [k.model, k.renk, k.olcu].filter(Boolean).join(' ');
    if (!k.urunAdi) k.urunAdi = [k.marka, k.nitelik].filter(Boolean).join(' ') || 'Ürün';
    return k;
  });
}

const kartIcinTam = (k: FormKalem) => Boolean(k.sablonAdi && k.kategori && k.model && k.renk && k.olcu && k.barkod);

/** Kartı olmayan ama bilgisi tam kalemlerin kartını açar (stok girmeden) */
async function kartlariAc(lokasyon: string, kalemler: FormKalem[]): Promise<FormKalem[]> {
  const acilacak = kalemler.filter((k) => !k.varyantId && kartIcinTam(k));
  for (const k of kalemler) {
    if (k.varyantId) { k.kartDurum = 'KART_VAR'; k.kartMesaj = undefined; }
    else if (!kartIcinTam(k)) {
      k.kartDurum = 'BILGI_EKSIK';
      const eksik = [!k.model && 'model', !k.renk && 'renk', !k.olcu && 'ölçü', !k.barkod && 'barkod'].filter(Boolean).join(', ');
      k.kartMesaj = eksik ? `Kart açılmadı — eksik: ${eksik}` : 'Kart açılmadı — marka/kategori eksik';
    }
  }
  if (!acilacak.length) return kalemler;
  const { uygulaEnvanterImport } = await import('./envanter-import-uygula.service');
  // 10.12.2026 — aynı ürün (şablon/model/renk/ölçü) birden çok satırdaysa tek kart açılır, hepsi ona bağlanır
  const anahtar = (k: FormKalem) => [k.sablonAdi, k.model, k.renk, k.olcu].map((x) => String(x ?? '').toLocaleUpperCase('tr-TR')).join('|');
  const tekil = new Map<string, FormKalem>();
  for (const k of acilacak) if (!tekil.has(anahtar(k))) tekil.set(anahtar(k), k);
  const temsilciler = [...tekil.values()];
  const satirlar: ParsedEnvanterRow[] = temsilciler.map((k, i) => ({
    satirNo: i + 1, kategori: k.kategori!, urunAdi: k.sablonAdi!, model: k.model!, renk: k.renk!, olcu: k.olcu!,
    barkod: k.barkod!, utsKodu: '', adet: 1, satisFiyati: k.fiyat ?? 0, maliyetFiyati: k.maliyet ?? 0,
    kdvOrani: k.tur === 'GUNES' ? 20 : 10,
  }));
  const sonuc = await uygulaEnvanterImport({ lokasyonKodu: lokasyon, satirlar, sadeceKart: true, aktarimKimligi: `SIPARIS-FORMU-${Date.now()}` });
  acilacak.forEach((k) => {
    const t = tekil.get(anahtar(k))!;
    const i = temsilciler.indexOf(t);
    // 29.12.2026 — aynı ürünün diğer satırları temsilcinin barkodunu alır (kullanılmayan barkod formda kalmasın)
    if (t.barkod && k.barkod !== t.barkod) k.barkod = t.barkod;
    const r = sonuc.satirlar.find((x) => x.satirNo === i + 1);
    if (r?.durum === 'BASARILI' && r.olusturulanVaryantId) {
      k.varyantId = r.olusturulanVaryantId;
      k.kartDurum = 'KART_ACILDI';
      k.kartMesaj = 'Kart açıldı';
    } else {
      k.kartDurum = 'HATA';
      k.kartMesaj = r?.mesaj ?? 'Kart açılamadı';
    }
  });
  return kalemler;
}

export async function kullaniciAdi(userId?: string): Promise<string | null> {
  if (!userId) return null;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null);
  return u?.name ?? null;
}

export async function siparisFormuKaydet(g: {
  id?: string;
  lokasyon: string;
  tedarikciId?: number | null;
  tedarikciAdi?: string | null;
  aciklama?: string | null;
  beklenenTarih?: string | null;
  kalemler: unknown;
}, olusturanAdi: string | null) {
  if (!LOKASYON_ID_MAP[g.lokasyon]) throw new Error('Geçerli bir teslim yeri seçin');
  let kalemler = kalemTemizle(g.kalemler);
  if (!kalemler.length) throw new Error('Formda en az bir ürün olmalı');
  if (g.id) {
    const mevcut = await prisma.satinAlmaSiparis.findUnique({ where: { id: g.id } });
    if (!mevcut) throw new Error('Sipariş formu bulunamadı');
    if (['TAMAMLANDI', 'IPTAL'].includes(mevcut.durum)) throw new Error('Tamamlanan/iptal edilen form değiştirilemez');
    // Gelen adet bilgisi sunucudaki kayıttan korunur
    const eski = new Map(((mevcut.kalemler as any[]) ?? []).map((k) => [String(k?.key), k]));
    for (const k of kalemler) {
      const e = eski.get(k.key);
      if (e?.girisler?.length) { k.girisler = e.girisler; k.gelen = Number(e.gelen) || 0; }
    }
  }
  kalemler = await kartlariAc(g.lokasyon, kalemler);
  const aciklama = [g.aciklama?.trim(), g.beklenenTarih ? `[beklenen:${g.beklenenTarih}]` : ''].filter(Boolean).join(' ').slice(0, 500) || null;
  const data = {
    lokasyon: g.lokasyon,
    tedarikciId: g.tedarikciId ? Number(g.tedarikciId) : null,
    tedarikciAdi: g.tedarikciAdi?.slice(0, 300) || null,
    kalemler: kalemler as any,
    aciklama,
  };
  const kayit = g.id
    ? await prisma.satinAlmaSiparis.update({ where: { id: g.id }, data })
    : await prisma.satinAlmaSiparis.create({ data: { ...data, kaynak: 'FORM', olusturanAdi } });
  return kayit;
}

export async function siparisFormlari(f: { durum?: string } = {}) {
  return prisma.satinAlmaSiparis.findMany({
    where: f.durum ? { durum: f.durum } : {},
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
}

export async function siparisFormu(id: string) {
  return prisma.satinAlmaSiparis.findUnique({ where: { id } });
}

export async function siparisFormuDurum(id: string, durum: string) {
  if (!SIPARIS_DURUMLARI.includes(durum)) throw new Error('Geçersiz durum');
  const s = await prisma.satinAlmaSiparis.findUnique({ where: { id } });
  if (!s) throw new Error('Sipariş formu bulunamadı');
  return prisma.satinAlmaSiparis.update({
    where: { id },
    data: { durum, ...(durum === 'VERILDI' && !s.verildi ? { verildi: new Date() } : {}) },
  });
}

// ───────────────────────── Ürün Girişi ile eşleştirme ─────────────────────────
// 07.12.2026 — Ürün Girişi ekranında "📦 Bu firmadan beklenen sipariş formları" paneli.

export async function bekleyenFormlar() {
  const list = await prisma.satinAlmaSiparis.findMany({
    where: { durum: { in: ['TASLAK', 'VERILDI'] } },
    orderBy: { createdAt: 'desc' },
    take: 300,
  });
  const ids = [...new Set(list.flatMap((f) => ((f.kalemler as any[]) ?? []).map((k) => Number(k?.varyantId) || 0)).filter((x) => x > 0))];
  const urun = new Map<number, { tmplId: number; ad: string; barkod: string | null }>();
  for (let i = 0; i < ids.length; i += 300) {
    const r = (await execute('product.product', 'read', [ids.slice(i, i + 300)], { fields: ['id', 'product_tmpl_id', 'display_name', 'barcode'], ...CTX }).catch(() => [])) as any[];
    for (const p of r) urun.set(p.id, { tmplId: p.product_tmpl_id?.[0] ?? 0, ad: p.display_name, barkod: p.barcode || null });
  }
  return list.map((f) => ({
    id: f.id,
    no: f.no,
    lokasyon: f.lokasyon,
    tedarikciId: f.tedarikciId,
    tedarikciAdi: f.tedarikciAdi,
    durum: f.durum,
    kaynak: f.kaynak,
    createdAt: f.createdAt,
    kalemler: ((f.kalemler as any[]) ?? []).map((k, i) => {
      const vid = Number(k?.varyantId) || 0;
      const u = urun.get(vid);
      const adet = Number(k?.adet) || 0;
      const gelen = Number(k?.gelen) || 0;
      return {
        key: String(k?.key ?? `i${i}`),
        varyantId: vid,
        tmplId: u?.tmplId ?? null,
        odooAd: u?.ad ?? null,
        urunAdi: String(k?.urunAdi ?? ''),
        nitelik: String(k?.nitelik ?? ''),
        barkod: u?.barkod ?? (k?.barkod ? String(k.barkod) : null),
        adet,
        gelen,
        kalan: Math.max(0, adet - gelen),
      };
    }),
  }));
}

/** Ürün girişi başarılı olunca: forma bağlı satırların adedini forma işler. Aynı giriş no iki kez işlenmez. */
export async function formTeslimIsle(input: { girisNo: string; faturaNo?: string; satirlar: any[] }) {
  const girisNo = String(input.girisNo ?? '').trim();
  if (!girisNo) return [];
  const toplam = new Map<string, Map<string, number>>();
  for (const s of input.satirlar ?? []) {
    const b = s?.formBag;
    if (!b?.formId || !b?.kalemKey) continue;
    const m = toplam.get(String(b.formId)) ?? new Map<string, number>();
    m.set(String(b.kalemKey), (m.get(String(b.kalemKey)) ?? 0) + (Number(s.miktar) || 0));
    toplam.set(String(b.formId), m);
  }
  const sonuc: { formNo: number; adet: number; durum: string }[] = [];
  for (const [formId, kalemAdet] of toplam) {
    const f = await prisma.satinAlmaSiparis.findUnique({ where: { id: formId } });
    if (!f || f.durum === 'IPTAL') continue;
    const kalemler = ((f.kalemler as any[]) ?? []).map((k) => ({ ...k }));
    let islenen = 0;
    for (const k of kalemler) {
      const adet = kalemAdet.get(String(k.key));
      if (!adet) continue;
      const g: any[] = Array.isArray(k.girisler) ? k.girisler : [];
      if (g.some((x) => x?.girisNo === girisNo)) continue;
      g.push({ girisNo, faturaNo: input.faturaNo || undefined, adet, tarih: new Date().toISOString() });
      k.girisler = g;
      k.gelen = g.reduce((a, x) => a + (Number(x?.adet) || 0), 0);
      islenen += adet;
    }
    if (!islenen) continue;
    const hepsiGeldi = kalemler.every((k) => (Number(k.gelen) || 0) >= (Number(k.adet) || 0));
    const durum = hepsiGeldi ? 'TAMAMLANDI' : 'VERILDI';
    await prisma.satinAlmaSiparis.update({
      where: { id: formId },
      data: { kalemler: kalemler as any, durum, ...(f.verildi ? {} : { verildi: new Date() }) },
    });
    sonuc.push({ formNo: f.no, adet: islenen, durum });
  }
  return sonuc;
}
