import { execute, ODOO_ALL_COMPANY_IDS } from '../odoo/odoo.service';

/**
 * 08.12.2026 — Stok aramalarında Türkçe/İngilizce harf ve büyük/küçük harf farkı yok sayılır.
 * "alligatör", "Alligator", "ALLIGATOR" aynı; "gunes" = "GÜNEŞ"; "optik" = "OPTİK".
 * Odoo'nun ilike'ı Türkçe harfleri eşlemediği için şablon adları ve nitelik değerleri
 * (model/renk/ölçü) kısa süreli önbelleğe alınır, eşleşme burada (katlanmış metinde) yapılır.
 * Önbellek 3 dk; yeni açılan ürünler bu sürede düz ilike koşuluyla zaten bulunur.
 */
export function katla(s: unknown): string {
  return String(s ?? '')
    .toLocaleUpperCase('tr-TR')
    .replace(/İ/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ü/g, 'U')
    .replace(/Ş/g, 'S')
    .replace(/Ğ/g, 'G')
    .replace(/Ç/g, 'C')
    .replace(/Â/g, 'A')
    .replace(/Î/g, 'I')
    .replace(/Û/g, 'U');
}

const TTL = 3 * 60 * 1000;
const CTX = { context: { allowed_company_ids: ODOO_ALL_COMPANY_IDS, active_test: false } };

type Sablon = { id: number; ad: string };
type Deger = { id: number; ad: string; model: boolean };

let sablonOnbellek: { t: number; p: Promise<Sablon[]> } | null = null;
let degerOnbellek: { t: number; p: Promise<Deger[]> } | null = null;

function sablonlar(): Promise<Sablon[]> {
  if (sablonOnbellek && Date.now() - sablonOnbellek.t < TTL) return sablonOnbellek.p;
  const p = (async () => {
    const rows = ((await execute('product.template', 'search_read', [[['type', 'in', ['product', 'consu', 'service']]]], {
      fields: ['id', 'name'], limit: 100000, ...CTX,
    })) ?? []) as { id: number; name: string }[];
    return rows.map((r) => ({ id: r.id, ad: katla(r.name) }));
  })();
  sablonOnbellek = { t: Date.now(), p };
  p.catch(() => { sablonOnbellek = null; });
  return p;
}

function degerler(): Promise<Deger[]> {
  if (degerOnbellek && Date.now() - degerOnbellek.t < TTL) return degerOnbellek.p;
  const p = (async () => {
    const rows = ((await execute('product.attribute.value', 'search_read', [[]], {
      fields: ['id', 'name', 'attribute_id'], limit: 200000, ...CTX,
    })) ?? []) as { id: number; name: string; attribute_id: [number, string] | false }[];
    return rows.map((r) => ({
      id: r.id,
      ad: katla(r.name),
      // 08.12.2026 — model niteliği birden çok adla var: "MODEL", "MODEL (Çoklu)" (değerlerin çoğu burada),
      // "FAZ1_DYN_…_MODEL". Adında MODEL geçen hepsi model sayılır.
      model: Array.isArray(r.attribute_id) && katla(r.attribute_id[1]).includes('MODEL'),
    }));
  })();
  degerOnbellek = { t: Date.now(), p };
  p.catch(() => { degerOnbellek = null; });
  return p;
}

/** Adında (katlanmış) kelime geçen şablon id'leri */
export async function sablonIdleriKatlanmis(kelime: string, sinir = 20000): Promise<number[]> {
  const k = katla(kelime).trim();
  if (!k) return [];
  try {
    const out: number[] = [];
    for (const s of await sablonlar()) {
      if (s.ad.includes(k)) { out.push(s.id); if (out.length >= sinir) break; }
    }
    return out;
  } catch {
    return [];
  }
}

/** Değerinde (katlanmış) kelime geçen nitelik değeri (product.attribute.value) id'leri.
 *  sadeceModel: yalnızca "Model" niteliği (renk/ölçü hariç). */
export async function degerIdleriKatlanmis(kelime: string, sadeceModel = false, sinir = 5000): Promise<number[]> {
  const k = katla(kelime).trim();
  if (!k) return [];
  try {
    const hepsi = await degerler();
    // "Model" adlı nitelik bulunamazsa (ad farklıysa) kısıt uygulanmaz
    const modelVar = sadeceModel && hepsi.some((d) => d.model);
    const out: number[] = [];
    for (const d of hepsi) {
      if (modelVar && !d.model) continue;
      if (d.ad.includes(k)) { out.push(d.id); if (out.length >= sinir) break; }
    }
    return out;
  } catch {
    return [];
  }
}
