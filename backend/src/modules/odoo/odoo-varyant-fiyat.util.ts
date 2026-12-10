import { execute, ODOO_ALL_COMPANY_IDS } from './odoo.service';
import { katla } from '../admin/arama-katlama';

/**
 * 10.12.2026 — Varyant (kart) satış fiyatını MODEL bazında yazar.
 *
 * Odoo'da product.product.lst_price = şablon list_price + niteliklerin price_extra toplamı.
 * lst_price'a doğrudan yazmak Odoo'da ŞABLON fiyatını değiştirir; o şablondaki BÜTÜN kartların
 * fiyatı değişir (Tom Ford'un tüm modelleri 18.801'e düştü). Bu yüzden:
 *  - Şablonda tek kart varsa: şablon fiyatı yazılır (eskisi gibi).
 *  - Birden çok kart varsa: kartın MODEL niteliğinin fiyat farkı (price_extra) ayarlanır.
 *    Aynı modelin bütün renk/ölçüleri birlikte değişir, başka modeller etkilenmez.
 *    Renk/ölçü fiyat farkı varsa korunur.
 *  - Şablonda model niteliği yoksa (ör. stok cam) eski davranış: şablon fiyatı yazılır, uyarı döner.
 * Fiyatlar KDV dahil (Optik POS standardı).
 */

const CTX = { context: { active_test: false, allowed_company_ids: ODOO_ALL_COMPANY_IDS } };

type Ptav = { id: number; attribute_id: [number, string] | false; price_extra: number };

export type FiyatYazSonuc = {
  variantId: number;
  yazildi: boolean;
  yontem: 'ayni' | 'sablon' | 'model' | 'sablon-modelsiz';
  uyari?: string;
};

function yuvarla(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Şablonda (renk/ölçü/model) sıfırdan farklı fiyat farkı var mı — varsa şablon fiyatı tek başına değiştirilemez. */
export async function sablonModelFiyatliMi(tmplIds: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (!tmplIds.length) return out;
  const rows = (await execute('product.template.attribute.value', 'search_read',
    [[['product_tmpl_id', 'in', tmplIds], ['price_extra', '!=', 0]]],
    { fields: ['product_tmpl_id'], ...CTX })) as Array<{ product_tmpl_id: [number, string] }>;
  for (const r of rows ?? []) out.add(r.product_tmpl_id[0]);
  return out;
}

/** Tek kartın satış fiyatını (KDV dahil) yazar. */
export async function varyantSatisFiyatiYaz(variantId: number, fiyat: number): Promise<FiyatYazSonuc> {
  const hedef = yuvarla(Number(fiyat) || 0);
  const v = ((await execute('product.product', 'read', [[variantId]], {
    fields: ['id', 'product_tmpl_id', 'lst_price', 'product_template_attribute_value_ids'], ...CTX,
  })) as any[])?.[0];
  if (!v) throw new Error(`Kart bulunamadı: ${variantId}`);
  if (Math.abs((Number(v.lst_price) || 0) - hedef) < 0.005) return { variantId, yazildi: false, yontem: 'ayni' };

  const tmplId = v.product_tmpl_id[0] as number;
  const tmpl = ((await execute('product.template', 'read', [[tmplId]], { fields: ['list_price'], ...CTX })) as any[])[0];
  const listPrice = Number(tmpl?.list_price) || 0;
  const kartSayisi = (await execute('product.product', 'search_count', [[['product_tmpl_id', '=', tmplId]]], CTX)) as number;

  const ptavIds: number[] = v.product_template_attribute_value_ids ?? [];
  const ptavs = (ptavIds.length
    ? await execute('product.template.attribute.value', 'read', [ptavIds], { fields: ['id', 'attribute_id', 'price_extra'], ...CTX })
    : []) as Ptav[];
  // Bazı şablonlarda iki model niteliği var: eski "MODEL" (bütün kartlarda AYNI tek değer, ör. OSSE'de 176 kartta "OS13256")
  // ve gerçek "MODEL (Çoklu)". Yanlışını seçmek bütün kartların fiyatını değiştirir; bu yüzden model niteliklerinden
  // EN AZ kartın kullandığı değer seçilir (gerçek model değeri).
  let modelPtav: Ptav | undefined;
  let enAz = Infinity;
  for (const p of ptavs.filter((x) => x.attribute_id && katla(x.attribute_id[1]).includes('MODEL'))) {
    const n = (await execute('product.product', 'search_count', [[['product_tmpl_id', '=', tmplId], ['product_template_attribute_value_ids', 'in', [p.id]]]], CTX)) as number;
    if (n < enAz) { enAz = n; modelPtav = p; }
  }
  if (modelPtav && enAz >= kartSayisi && kartSayisi > 1) modelPtav = undefined; // bütün kartlarda ortak → model ayırt etmiyor

  if (kartSayisi > 1 && !modelPtav && (await sablonModelFiyatliMi([tmplId])).has(tmplId)) {
    throw new Error('Bu üründe kartlara ayrı fiyat verilmiş ama model niteliği bulunamadı; fiyat şablona yazılamaz (diğer kartlar bozulur).');
  }
  if (kartSayisi <= 1 || !modelPtav) {
    const digerFark = ptavs.reduce((s, p) => s + (Number(p.price_extra) || 0), 0);
    await execute('product.template', 'write', [[tmplId], { list_price: yuvarla(hedef - digerFark) }]);
    return kartSayisi <= 1
      ? { variantId, yazildi: true, yontem: 'sablon' }
      : { variantId, yazildi: true, yontem: 'sablon-modelsiz', uyari: 'Şablonda model niteliği yok; fiyat şablondaki bütün kartlara yazıldı.' };
  }

  const digerFark = ptavs.filter((p) => p.id !== modelPtav.id).reduce((s, p) => s + (Number(p.price_extra) || 0), 0);
  await execute('product.template.attribute.value', 'write', [[modelPtav.id], { price_extra: yuvarla(hedef - listPrice - digerFark) }]);
  return { variantId, yazildi: true, yontem: 'model' };
}

/** Birden çok kartı sırayla yazar (aynı modeldeki kartlar aynı fiyatı alır; son yazılan geçerli olur). */
export async function varyantSatisFiyatlariYaz(kalemler: Array<{ variantId: number; fiyat: number }>): Promise<FiyatYazSonuc[]> {
  const out: FiyatYazSonuc[] = [];
  for (const k of kalemler) out.push(await varyantSatisFiyatiYaz(k.variantId, k.fiyat));
  return out;
}
