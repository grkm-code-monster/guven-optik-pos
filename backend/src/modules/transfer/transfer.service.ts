// @ts-nocheck
import * as odooService from '../odoo/odoo.service';
import * as odooLocations from '../odoo/odooLocations';
import { GUNES_CAMLARI_KATEGORI_ID, getOzelIslemKategoriId, ozelIslemKategoriIdOnbellek } from '../sales/ozel-islem';
import { normalizeTransferSearchTerm, utsKosullari, veyaDomain } from '../odoo/gs1-parser.util';
import { kabulEtTransfer, baslatTransfer } from './transfer-core.service';
import { isDevMockEnabled } from './transfer.mock';
import { mapWithConcurrency } from '../../utils/map-with-concurrency';

const ODOO_SEARCH_CONCURRENCY = 6;
const SIRKET_SEARCH_IDS = [1, 2, 3, 4];
function transferUrunDedupKey(u) {
    return `${u.id}|${u.lotId ?? ''}|${u.lotNo ?? ''}|${u.varyant ?? ''}`;
}
function dedupeTransferUrunResults(list) {
    const seen = new Set();
    const out = [];
    for (const u of list ?? []) {
        const key = transferUrunDedupKey(u);
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(u);
    }
    return out;
}
function dedupeVariantEntries(variants) {
    const seen = new Set();
    const out = [];
    for (const v of variants ?? []) {
        const key = stokMapKey(v.id, v._cid);
        if (seen.has(key))
            continue;
        seen.add(key);
        out.push(v);
    }
    return out;
}
/** "RAYBAN GÜNEŞ GÖZLÜĞÜ (2140, C101, 50)" → şablon adı + varyant değerleri */
function branchCodeFromLocationId(locId) {
    for (const [code, id] of Object.entries(odooLocations.LOKASYON_ID_MAP)) {
        if (id === locId)
            return code;
    }
    return 'GVN1';
}
function parseVariantDisplayName(displayName) {
    const dn = displayName.trim();
    const match = dn.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (match) {
        return {
            ad: match[1].trim(),
            varyant: match[2]
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
                .join(' / '),
        };
    }
    return { ad: dn, varyant: '' };
}
function ptavValueLabel(ptav) {
    const name = String(ptav?.name ?? '').trim();
    if (name)
        return name;
    const full = m2oName(ptav?.product_attribute_value_id);
    if (full.includes(':'))
        return full.split(':').slice(1).join(':').trim();
    return full;
}
function buildVaryantFromPtav(ptavIds, ptavMap) {
    if (!ptavIds?.length || !ptavMap?.size)
        return '';
    const parts = [];
    for (const id of ptavIds) {
        const ptav = ptavMap.get(id);
        if (!ptav)
            continue;
        const label = ptavValueLabel(ptav);
        if (label)
            parts.push(label);
    }
    return parts.join(' / ');
}
async function fetchPtavMap(ptavIds, companyId) {
    const uniqueIds = [...new Set((ptavIds ?? []).filter((id) => Number.isFinite(id) && id > 0))];
    if (!uniqueIds.length)
        return new Map();
    try {
        const ptavs = (await odooService.execute('product.template.attribute.value', 'read', [uniqueIds], {
            fields: ['id', 'name', 'attribute_id', 'product_attribute_value_id'],
        }, companyId)) ?? [];
        const map = new Map();
        for (const p of ptavs) {
            map.set(p.id, p);
        }
        return map;
    }
    catch (err) {
        logOdooError('PTAV read', err);
        return new Map();
    }
}
async function fetchPtavMapForVariants(variants, defaultCompanyId) {
    const idsByCompany = new Map();
    for (const entry of variants) {
        const cid = entry._cid ?? defaultCompanyId;
        for (const id of entry.product_template_attribute_value_ids ?? []) {
            if (!idsByCompany.has(cid))
                idsByCompany.set(cid, new Set());
            idsByCompany.get(cid).add(id);
        }
    }
    const ptavMap = new Map();
    for (const [cid, idSet] of idsByCompany) {
        const sub = await fetchPtavMap([...idSet], cid);
        for (const [k, v] of sub)
            ptavMap.set(k, v);
    }
    return ptavMap;
}
function stokMapKey(productId, companyId) {
    return companyId != null ? `${companyId}:${productId}` : String(productId);
}
function readStokFromMap(stokMap, productId, companyId) {
    if (!stokMap?.size)
        return null;
    const composite = stokMapKey(productId, companyId);
    if (stokMap.has(composite))
        return stokMap.get(composite);
    if (stokMap.has(productId))
        return stokMap.get(productId);
    return null;
}
async function fetchStokMapForProducts(entries, lokasyon) {
    const stokMap = new Map();
    if (!lokasyon || !entries?.length)
        return stokMap;
    const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
    if (!lokasyonId)
        return stokMap;
    const idsByCompany = new Map();
    for (const entry of entries) {
        const productId = entry?.id;
        const companyId = entry?._cid;
        if (!productId || !companyId)
            continue;
        if (!idsByCompany.has(companyId))
            idsByCompany.set(companyId, new Set());
        idsByCompany.get(companyId).add(productId);
    }
    for (const [companyId, idSet] of idsByCompany) {
        const productIds = [...idSet];
        if (!productIds.length)
            continue;
        try {
            const quantDomain = [
                ['location_id', '=', lokasyonId],
                ['product_id', 'in', productIds],
            ];
            const quantFields = ['product_id', 'quantity', 'available_quantity'];
            // Not: stock.quant kaydı, ürünün arandığı şirketten (companyId) FARKLI bir
            // company_id altında Odoo'da kayıtlı olabilir (örn. şirketler arası ortak depo/ürün).
            // allowed_company_ids'i tüm şirketlere açarak bu kaydın görünmesini sağlıyoruz —
            // aksi halde stok burada "0" görünürken başka ekranlarda (tüm-şirket context
            // kullananlar) doğru şekilde "mevcut" görünüyor.
            const allCompaniesContext = { allowed_company_ids: [...odooService.ODOO_ALL_COMPANY_IDS] };
            let quantlar = [];
            try {
                quantlar = (await odooService.execute('stock.quant', 'search_read', [quantDomain], {
                    fields: quantFields,
                    limit: productIds.length * 10,
                    context: allCompaniesContext,
                }, companyId)) ?? [];
            }
            catch {
                quantlar = (await odooService.execute('stock.quant', 'search_read', [quantDomain], {
                    fields: ['product_id', 'quantity'],
                    limit: productIds.length * 10,
                    context: allCompaniesContext,
                }, companyId)) ?? [];
            }
            for (const row of quantlar) {
                const productId = m2oId(row.product_id);
                if (!productId)
                    continue;
                const qty = Number(row.available_quantity ?? row.quantity ?? 0);
                const key = stokMapKey(productId, companyId);
                stokMap.set(key, (stokMap.get(key) ?? 0) + qty);
            }
        }
        catch (err) {
            logOdooError('stok quant', err);
        }
    }
    return stokMap;
}
function mapVariantToTransferUrun(v, ptavMap, stokMap, defaultStokZero = false) {
    const parsed = parseVariantDisplayName(v.display_name ?? v.name ?? '');
    let varyant = buildVaryantFromPtav(v.product_template_attribute_value_ids, ptavMap);
    if (!varyant)
        varyant = parsed.varyant;
    const stokVal = readStokFromMap(stokMap, v.id, v._cid);
    return {
        id: v.id,
        ad: parsed.ad,
        varyant,
        fiyat: v.lst_price ?? null,
        lotId: null,
        lotNo: null,
        tracking: v.tracking ?? 'none',
        utsKodu: null,
        utsDurumu: 'BILINMIYOR',
        stok: defaultStokZero ? (stokVal ?? 0) : (stokVal ?? null),
        kaynakFatura: null,
    };
}
async function mapVariantsBatchToTransferUrun(variants, defaultCompanyId, lokasyon) {
    const ptavMap = await fetchPtavMapForVariants(variants, defaultCompanyId);
    const enrichStok = Boolean(lokasyon);
    const stokMap = enrichStok ? await fetchStokMapForProducts(variants, lokasyon) : null;
    return variants.map((v) => mapVariantToTransferUrun(v, ptavMap, stokMap, enrichStok));
}
function odooErrMessage(err) {
    if (err instanceof Error)
        return err.message;
    if (typeof err === 'object' && err && 'faultString' in err)
        return String(err.faultString);
    return String(err);
}
function logOdooError(label, err) {
    console.error(`[Odoo Hatası] ${label}:`, odooErrMessage(err), err);
}
const BEKLEYEN_PICKING_STATES = ['confirmed', 'assigned'];
const TAMAMLANAN_GUN = 14;
const PICKING_LIST_FIELDS = [
    'id', 'name', 'location_id', 'location_dest_id', 'scheduled_date', 'origin', 'note', 'state',
    'create_date', 'date_done',
];

function recentDoneCutoffIso() {
    const d = new Date();
    d.setDate(d.getDate() - TAMAMLANAN_GUN);
    return d.toISOString().slice(0, 19).replace('T', ' ');
}

/** Bekleyen + son 14 günde tamamlanan picking'ler */
function pickingListStateDomain() {
    return [
        '|',
        ['state', 'in', BEKLEYEN_PICKING_STATES],
        '&',
        ['state', '=', 'done'],
        ['date_done', '>=', recentDoneCutoffIso()],
    ];
}

export async function getPickingDestBranchCode(pickingId: string | number): Promise<string> {
    const id = Number(pickingId);
    if (!Number.isFinite(id)) {
        throw new Error(`Geçersiz picking id: ${pickingId}`);
    }
    const rows = (await odooService.execute('stock.picking', 'read', [[id]], { fields: ['location_dest_id'] }));
    const locId = m2oId(rows?.[0]?.location_dest_id) ?? 0;
    if (!locId) {
        throw new Error('Picking hedef lokasyon bulunamadı');
    }
    return branchCodeFromLocationId(locId);
}
async function withOdoo(label, fn, mockFallback) {
    try {
        return await fn();
    }
    catch (err) {
        logOdooError(label, err);
        if (isDevMockEnabled() && mockFallback !== undefined) {
            return mockFallback;
        }
        throw err;
    }
}
function m2oId(field) {
    if (Array.isArray(field) && typeof field[0] === 'number')
        return field[0];
    if (typeof field === 'number')
        return field;
    return null;
}
function m2oName(field) {
    if (Array.isArray(field) && typeof field[1] === 'string')
        return field[1];
    if (typeof field === 'string')
        return field;
    return '';
}
/** Çıkış deposunun Odoo "Teslimatlar" (outgoing) stock.picking.type id */
const OUTGOING_PICKING_TYPE = {
    // ADESE warehouse (id:3) → picking type id:12
    GVN1: 12,
    GVN3: 12,
    GVN4: 12,
    GVN6: 12,
    GVN8: 12,
    GVN9: 12,
    GVNP: 12,
    // NG warehouse (id:2) → picking type id:7
    GVN2: 7,
    GVN7: 7,
    GVN10: 7,
    ANADEPO: 7,
    ETICARET: 7,
    GUVENP2: 7,
    // POTENTIAL warehouse (id:4) → picking type id:17
    GVN5: 17,
};
function buildPickingNote(personel, userNote) {
    const trimmed = (userNote ?? '').trim();
    return trimmed ? `Personel: ${personel}\nNot: ${trimmed}` : `Personel: ${personel}`;
}
function parsePersonelFromNote(note) {
    if (!note)
        return 'Bilinmiyor';
    const clean = String(note)
        .replace(/<[^>]+>/g, '')
        .trim();
    const match = clean.match(/Personel:\s*(.+?)(\n|$)/i);
    return match ? match[1].trim() : 'Bilinmiyor';
}
function extractTransferRef(p) {
    const haystack = [p?.origin, p?.note, p?.name].filter(Boolean).join(' ');
    return haystack.match(/TRANSFER-\d+/)?.[0] ?? null;
}
function getPickingTypeId(cikisLokasyon) {
    const key = String(cikisLokasyon ?? '').trim();
    const pickingTypeId = OUTGOING_PICKING_TYPE[key] ?? OUTGOING_PICKING_TYPE[key.toUpperCase()];
    if (!pickingTypeId) {
        throw new Error(`Picking type bulunamadı: ${cikisLokasyon}`);
    }
    return pickingTypeId;
}
async function getLotId(lotNo, productId, companyId) {
    const name = lotNo.trim();
    if (!name)
        return null;
    const lots = (await odooService.execute('stock.lot', 'search_read', [[['name', '=', name], ['product_id', '=', productId]]], { fields: ['id'], limit: 1 }, companyId));
    if (lots?.length)
        return lots[0].id;
    return odooService.execute('stock.lot', 'create', [{ name, product_id: productId }], {}, companyId);
}
async function resolveProductId(rawId, companyId) {
    const id = Number(rawId);
    if (!Number.isFinite(id))
        throw new Error(`Geçersiz ürün id: ${rawId}`);
    // Ürün kimliği: şirket kısıtı olmadan çöz (paylaşımlı veya tutarsız company_id kayıtları)
    const asProduct = (await odooService.execute('product.product', 'search_read', [[['id', '=', id]]], { fields: ['id'], limit: 1 }));
    if (asProduct?.length)
        return asProduct[0].id;
    const variants = (await odooService.execute('product.product', 'search_read', [[['product_tmpl_id', '=', id]]], { fields: ['id'], limit: 1 }));
    if (variants?.length)
        return variants[0].id;
    throw new Error(`Ürün bulunamadı (id=${id}, lokasyon şirketi=${companyId})`);
}
async function getProductUomId(productId, companyId) {
    const rows = (await odooService.execute('product.product', 'read', [[productId]], { fields: ['uom_id'] }, companyId));
    const uomId = m2oId(rows?.[0]?.uom_id);
    if (!uomId)
        throw new Error(`Ürün UoM bulunamadı (product=${productId})`);
    return uomId;
}
function odooStrVal(v) {
    return typeof v === 'string' && v.trim() ? v.trim() : null;
}
async function mapQuantToUrun(q, companyId) {
    const productId = m2oId(q.product_id) ?? 0;
    const lotId = m2oId(q.lot_id);
    let tracking = 'none';
    try {
        const products = (await odooService.execute('product.product', 'read', [[productId]], {
            fields: ['tracking'],
        }, companyId));
        tracking = products?.[0]?.tracking ?? 'none';
    }
    catch {
        tracking = 'none';
    }
    let kaynakFatura = null;
    if (lotId) {
        try {
            const moveLines = (await odooService.execute('stock.move.line', 'search_read', [[['lot_id', '=', lotId], ['state', '=', 'done']]], { fields: ['move_id'], limit: 1, order: 'id asc' }, companyId));
            const moveId = m2oId(moveLines?.[0]?.move_id);
            if (moveId) {
                const moves = (await odooService.execute('stock.move', 'read', [[moveId]], { fields: ['origin'] }, companyId));
                kaynakFatura = moves?.[0]?.origin ?? null;
            }
        }
        catch {
            kaynakFatura = null;
        }
    }
    let utsKodu = odooStrVal(q.x_uts_kodu);
    let utsDurumu = odooStrVal(q.x_uts_durumu) ?? 'BEKLEMEDE';
    if (lotId && (!utsKodu || utsDurumu === 'BEKLEMEDE')) {
        try {
            const lots = (await odooService.execute('stock.lot', 'read', [[lotId]], { fields: ['x_uts_kodu', 'x_uts_durumu', 'x_uts_mi'] }, companyId));
            const lot = lots?.[0];
            if (lot) {
                utsKodu = odooStrVal(lot.x_uts_kodu) ?? utsKodu;
                utsDurumu = odooStrVal(lot.x_uts_durumu) ?? (lot.x_uts_mi ? 'ALINDI' : utsDurumu);
            }
        }
        catch {
            // optional custom fields
        }
    }
    return {
        id: productId,
        ad: m2oName(q.product_id),
        varyant: lotId ? m2oName(q.lot_id) : '',
        lotId: lotId ?? null,
        lotNo: lotId ? m2oName(q.lot_id) : null,
        tracking,
        utsKodu,
        utsDurumu,
        stok: Number(q.quantity ?? q.available_quantity ?? 0),
        kaynakFatura,
    };
}
/** Etiket basımı için varsayılan seçim — cam hariç */
const CAM_KATEGORI_ID = 4;
const ETİKET_VARSAYILAN_KATEGORI_IDS = [6, 7, 8]; // çerçeve, güneş, aksesuar

function etiketVarsayilanSecili(categId: number | null, categAdi: string, urunAdi: string): boolean {
    if (categId === CAM_KATEGORI_ID) return false;
    const upper = `${categAdi} ${urunAdi}`.toUpperCase();
    if (upper.includes('OPTİK CAM') || upper.includes('OPTIK CAM') || /\bCAM\b/.test(upper)) return false;
    if (categId && ETİKET_VARSAYILAN_KATEGORI_IDS.includes(categId)) return true;
    if (upper.includes('AKSESUAR') || upper.includes('GÜNEŞ') || upper.includes('GUNEŞ') || upper.includes('ÇERÇEVE')) return true;
    return false;
}

async function mapMoveLinesToUrunler(moveLines: any[], companyId: number) {
    const productIds = [...new Set((moveLines ?? []).map((ml) => m2oId(ml.product_id)).filter(Boolean))];
    let productMap = new Map<number, any>();
    if (productIds.length) {
        const products = (await odooService.execute('product.product', 'read', [productIds], {
            fields: ['id', 'categ_id', 'lst_price', 'barcode', 'default_code'],
        }, companyId)) ?? [];
        productMap = new Map(products.map((p: any) => [p.id, p]));
    }

    return (moveLines ?? []).map((ml) => {
        const pid = m2oId(ml.product_id) ?? 0;
        const prod = productMap.get(pid);
        const categId = m2oId(prod?.categ_id);
        const categAdi = m2oName(prod?.categ_id);
        const qty = Number(ml.quantity ?? 0) || 1;
        const ad = m2oName(ml.product_id);
        return {
            moveLineId: ml.id,
            id: pid,
            ad,
            varyant: '',
            lotNo: ml.lot_id ? m2oName(ml.lot_id) : null,
            seriNo: ml.lot_id ? m2oName(ml.lot_id) : null,
            beklenenAdet: qty,
            sayilanAdet: qty,
            utsKodu: null,
            utsDurumu: 'BEKLEMEDE',
            fiyat: prod?.lst_price ?? 0,
            barkod: prod?.barcode ?? prod?.default_code ?? null,
            categId,
            categAdi,
            etiketSecili: etiketVarsayilanSecili(categId, categAdi, ad),
        };
    });
}

/** Odoo lokasyon id → şube kodu (GVN1, ANADEPO…); bilinmiyorsa null */
function subeKoduLokasyondan(locId: number | null): string | null {
    if (!locId) return null;
    for (const [code, id] of Object.entries(odooLocations.LOKASYON_ID_MAP)) {
        if (id === locId) return code;
    }
    return null;
}
/**
 * 04.12.2026 — Liste için TOPLU okuma. Önceden her transfer için ayrı ayrı (paralel) 2-3 Odoo çağrısı
 * yapılıyordu; 50+50 transferde yüzlerce eşzamanlı istek Odoo bağlantı havuzunu dolduruyordu
 * ("The Connection Pool Is Full" → "Unknown XML-RPC tag 'TITLE'"). Artık tüm liste için 3 çağrı.
 */
async function mapPickingsToTransfers(pickings: any[], companyId: number) {
    const ids = (pickings ?? []).map((p) => p.id).filter(Boolean);
    if (!ids.length) return [];
    const moveLines = ((await odooService.execute('stock.move.line', 'search_read', [[['picking_id', 'in', ids]]], {
        fields: ['id', 'picking_id', 'product_id', 'lot_id', 'quantity', 'product_uom_id'],
    }, companyId)) ?? []) as any[];
    const satirli = new Set(moveLines.map((ml) => m2oId(ml.picking_id)));
    const satirsiz = ids.filter((id) => !satirli.has(id));
    // Satırı (move line) henüz olmayanlarda ürünler hareketlerden (stock.move) gösterilir — "0 ürün" görünmesin
    const moves = satirsiz.length
        ? ((await odooService.execute('stock.move', 'search_read', [[['picking_id', 'in', satirsiz]]], {
            fields: ['picking_id', 'product_id', 'product_uom_qty'],
        }, companyId)) ?? []) as any[]
        : [];
    const tumSatirlar = [
        ...moveLines,
        ...moves.map((m) => ({ id: null, picking_id: m.picking_id, product_id: m.product_id, lot_id: false, quantity: m.product_uom_qty })),
    ];
    const urunler = await mapMoveLinesToUrunler(tumSatirlar, companyId);
    const grup = new Map<number, any[]>();
    tumSatirlar.forEach((ml, i) => {
        const pid = m2oId(ml.picking_id) ?? 0;
        if (!grup.has(pid)) grup.set(pid, []);
        grup.get(pid)!.push(urunler[i]);
    });
    return pickings.map((p) => {
        // Okunur gönderen/alıcı: şirketler arası girişte kaynak "Partners/Vendors" görünür;
        // gerçek şube origin içindeki src/dst'den okunur.
        const originStr = String(p.origin ?? '');
        const srcId = Number(originStr.match(/\|src:(\d+)/)?.[1]) || m2oId(p.location_id);
        const dstId = Number(originStr.match(/\|dst:(\d+)/)?.[1]) || m2oId(p.location_dest_id);
        return {
            kaynakSube: subeKoduLokasyondan(srcId),
            hedefSube: subeKoduLokasyondan(dstId),
            transferId: p.id,
            transferRef: extractTransferRef(p),
            refNo: p.name,
            tarih: p.scheduled_date,
            atanmaTarihi: p.create_date ?? null,
            kabulTarihi: p.state === 'done' ? (p.date_done || null) : null,
            gonderen: m2oName(p.location_id),
            alici: m2oName(p.location_dest_id),
            personel: parsePersonelFromNote(p.note),
            durum: p.state,
            urunler: grup.get(p.id) ?? [],
        };
    });
}
/** Frontend kategori kodu → Odoo product.category id */
export const KATEGORI_ID_MAP: Record<string, number> = {
    gunes_gozlugu: 7,
    optik_cerceve: 6,
    optik_cam: 4,
    lens: 5,
    aksesuar: 8,
    solusyon: 51,
    solüsyon: 51,
};
export function resolveKategoriId(kategori) {
    const key = String(kategori ?? '').trim().toLowerCase();
    if (!key)
        return null;
    return KATEGORI_ID_MAP[key] ?? null;
}
export function resolveSearchKategoriId(options) {
    const rawId = options?.kategoriId;
    if (rawId != null && Number.isFinite(rawId) && rawId > 0) {
        return rawId;
    }
    return resolveKategoriId(options?.kategori);
}
/** Odoo BAKIM kategorisi — hizmet (service) tipi ürünler yalnızca burada aranır */
const BAKIM_KATEGORI_ID = 63;
/** Stok cam kategorileri — reçeteye göre öneri paneli, terim yazılmadan da (kategori
 *  seçilir seçilmez) kataloğu stoktan bağımsız taramalı (bkz. searchUrun minLen). */
const STOK_CAM_KATEGORI_IDS = [35, 36, 37, 39, 40, 41];
/** BAKIM/Stok Cam kategorileri çok büyük (400+ şablon) — bu kategorilerde arama
 *  TERİMLE yapılsa bile (ör. reçete önerisinin "0000 -0150" gibi saf sayısal
 *  terimi) 50'lik sınır yetersiz kalıyordu: "1.56 Blue" gibi TEK bir marka/şablon
 *  kendi içindeki onlarca SPH/CYL varyantıyla 50 kotasının TAMAMINI doldurup
 *  döngüyü erken kesiyor (bkz. collected.length >= RESULT_LIMIT break), alfabetik
 *  sırada sonra gelen "Org Et 1.56" gibi başka markalar hiç işlenmeden kalıyordu
 *  (15.10.2026 — "sadece Blue çıkıyor, Org Et hiç çıkmıyor" şikayeti). */
function katalogBuyukKategoriMi(options) {
    const tekId = resolveSearchKategoriId(options);
    const idList = Array.isArray(options?.kategoriIds) ? options.kategoriIds : [];
    const hepsi = tekId != null ? [...idList, tekId] : idList;
    return hepsi.some((id) => id === BAKIM_KATEGORI_ID || STOK_CAM_KATEGORI_IDS.includes(id));
}
function catalogProductTypes(options) {
    const kategoriId = resolveSearchKategoriId(options);
    if (kategoriId === BAKIM_KATEGORI_ID) {
        return ['product', 'consu', 'service'];
    }
    return ['product', 'consu'];
}
function applyKategoriToDomain(domain, options) {
    const kategoriId = resolveSearchKategoriId(options);
    const ids = options?.kategoriIds;
    if (ids?.length) {
        if (ids.length === 1)
            domain.push(['categ_id', 'child_of', ids[0]]);
        else
            domain.push(['categ_id', 'in', ids]);
    }
    else if (kategoriId != null) {
        domain.push(['categ_id', 'child_of', kategoriId]);
    }
    // 18.11.2026 — BAKIM araması, alt kategori ÖZEL İŞLEM'i (renklendirme vb.)
    // göstermesin: bunlar sadece cam satırındaki "Özel İşlem" butonundan seçilir.
    const tekBakim = ids?.length ? (ids.length === 1 && ids[0] === BAKIM_KATEGORI_ID) : kategoriId === BAKIM_KATEGORI_ID;
    const ozelId = ozelIslemKategoriIdOnbellek();
    if (tekBakim && ozelId) {
        domain.push(['categ_id', '!=', ozelId]);
    }
    // 18.11.2026 — Güneş camları (stoklu, seri takipli) Bakım'dan satılmasın: lot/stok adımı
    // atlanırdı. Satışta "Hazır Güneş Camı" seçicisinden eklenir.
    if (tekBakim) {
        domain.push(['categ_id', '!=', GUNES_CAMLARI_KATEGORI_ID]);
    }
    return domain;
}
async function searchVariantsByPtav(term, options, limit) {
    const trimmed = String(term ?? '').trim();
    if (!trimmed || limit <= 0)
        return [];
    const collected = [];
    const seenVariantKeys = new Set();
    const companyResults = await mapWithConcurrency(SIRKET_SEARCH_IDS, 3, async (cid) => {
        const ptavs = (await odooService.execute('product.template.attribute.value', 'search_read', [[['name', 'ilike', trimmed]]], {
            fields: ['id'],
            limit: 30,
        }, cid)) ?? [];
        if (!ptavs.length)
            return [];
        const ptavIds = ptavs.map((p) => p.id).filter(Boolean);
        const variantDomain = applyKategoriToDomain([
            ['active', '=', true],
            ['product_template_attribute_value_ids', 'in', ptavIds],
        ], options);
        return (await odooService.execute('product.product', 'search_read', [variantDomain], {
            fields: ['id', 'display_name', 'name', 'lst_price', 'list_price', 'product_template_attribute_value_ids', 'tracking'],
            limit,
            order: 'display_name asc',
        }, cid)) ?? [];
    });
    for (let i = 0; i < SIRKET_SEARCH_IDS.length; i++) {
        const cid = SIRKET_SEARCH_IDS[i];
        for (const v of companyResults[i] ?? []) {
            const key = stokMapKey(v.id, cid);
            if (seenVariantKeys.has(key))
                continue;
            seenVariantKeys.add(key);
            collected.push({ ...v, _cid: cid });
            if (collected.length >= limit)
                return collected;
        }
    }
    return collected;
}
function mergeCatalogVariants(existing, incoming, limit) {
    const seen = new Set(existing.map((v) => stokMapKey(v.id, v._cid)));
    for (const v of incoming) {
        const key = stokMapKey(v.id, v._cid);
        if (seen.has(key))
            continue;
        seen.add(key);
        existing.push(v);
        if (existing.length >= limit)
            break;
    }
    return existing;
}
/** JS tarafında Türkçe karakter/büyük-küçük harf farkı gözetmeyen "içerir" kontrolü için. */
function turkishFoldBackend(s) {
    return String(s ?? '')
        .replace(/İ/g, 'i').replace(/I/g, 'ı').replace(/ı/g, 'i')
        .replace(/Ğ/g, 'g').replace(/ğ/g, 'g')
        .replace(/Ş/g, 's').replace(/ş/g, 's')
        .replace(/Ç/g, 'c').replace(/ç/g, 'c')
        .replace(/Ö/g, 'o').replace(/ö/g, 'o')
        .replace(/Ü/g, 'u').replace(/ü/g, 'u')
        .replace(/W/g, 'v').replace(/w/g, 'v')
        .toLowerCase().trim();
}
/** N kelimeden en az birinin name/default_code'da geçtiği (OR) Odoo domain'i üretir — geniş aday
 *  havuzu çekmek için; kesin "hepsi geçsin" (AND) kontrolü mapleme sonrası JS'de yapılır (bkz.
 *  tokenlarınTumuGeciyorMu), çünkü model kodu (örn. "203OO") şablon adında değil varyant
 *  nitelik değerinde yaşıyor ve Odoo domain'inde tek seferde ikisini birleştirip aratamıyoruz. */
function buildAnyTokenDomain(tokens) {
    const conditions = [];
    for (const t of tokens) {
        conditions.push(['name', 'ilike', t]);
        conditions.push(['default_code', 'ilike', t]);
    }
    if (conditions.length <= 1)
        return conditions;
    const ors = Array(conditions.length - 1).fill('|');
    return [...ors, ...conditions];
}
/** HER kelimenin (sırası önemsiz) name/default_code'da geçmesini zorunlu kılan (AND)
 *  domain — her kelime kendi içinde name-OR-default_code, kelimeler arası AND.
 *  "Et", "1.56" gibi KISA/yaygın tek kelimeler OR domaininde (buildAnyTokenDomain)
 *  binlerce alakasız şablonu eşleştirip 300'lük limiti doldurup asıl markayı
 *  alfabetik sırada dışarıda bırakabiliyordu (15.10.2026 — "Org Et 1.56" markası
 *  "Ürün adı" kutusunda hiç çıkmıyor şikayeti). Marka adının TAMAMI genelde şablon
 *  adında geçtiği için önce bu sıkı AND domaini deniyoruz; model kodu gibi sadece
 *  varyant niteliğinde yaşayan kelimeler için (ör. "OTTO 203") bu domain boş
 *  sonuç verirse OR domainine (buildAnyTokenDomain) geri düşülüyor. */
function buildAllTokenDomain(tokens) {
    let domain = [];
    for (const t of tokens) {
        domain = [...domain, '|', ['name', 'ilike', t], ['default_code', 'ilike', t]];
    }
    return domain;
}
function searchTokenlariAyikla(term) {
    return String(term ?? '').trim().split(/\s+/).filter(Boolean);
}
/** 08.12.2026 — Stok cam numarası kelimesi: 4 haneli, işaretli/işaretsiz ("-0200", "0200", "+0050"). */
const STOK_CAM_SAYI_RE = /^[+-]?\d{4}$/;
/** Ürün adındaki stok cam SPH/CYL'si ("1.56 Blue -0200 -0000" → -2.00 / 0.00); son geçen çift alınır. */
function stokCamDegerleri(ad) {
    const hepsi = [...String(ad ?? '').matchAll(/(?<!\d)([+-]?\d{4})[\s/,]+([+-]?\d{4})(?!\d)/g)];
    if (!hepsi.length)
        return null;
    const m = hepsi[hepsi.length - 1];
    return { sph: parseInt(m[1], 10) / 100, cyl: parseInt(m[2], 10) / 100 };
}
/** Stok cam numara kuralı:
 *  - İki numara yazılırsa (SPH CYL): sadece BİREBİR o cam ("-0200 0000" = -2.00 / 0.00; "0000" ile "-0000" aynı).
 *  - Tek numara yazılırsa: SPH'de ya da CYL'de o numara olan tüm camlar. İşaretsiz ("0200") → +/- ikisi de;
 *    işaretli ("-0200") → sadece o işaret.
 *  Numarası okunamayan (stok cam olmayan) ürünlerde eski "metinde geçsin" kuralı geçerli. */
/** Stok cam tipi: addan numaralar atılmış hali ("1.56 Blue -0200 -0000" → "1.56 Blue") */
function stokCamTipi(ad) {
    return String(ad ?? '').replace(/\s*(?<!\d)[+-]?\d{4}[\s/,]+[+-]?\d{4}(?!\d).*$/, '').trim();
}
function stokCamNumaraUyar(sayiTokenlari, ad) {
    if (!sayiTokenlari.length)
        return null;
    const d = stokCamDegerleri(ad);
    if (!d)
        return null;
    const esit = (a, b) => Math.abs(a - b) < 0.001;
    const deger = (t) => parseInt(t, 10) / 100;
    if (sayiTokenlari.length >= 2) {
        return esit(d.sph, deger(sayiTokenlari[0])) && esit(d.cyl, deger(sayiTokenlari[1]));
    }
    const t = sayiTokenlari[0];
    const v = deger(t);
    if (/^[+-]/.test(t))
        return esit(d.sph, v) || esit(d.cyl, v);
    return esit(Math.abs(d.sph), v) || esit(Math.abs(d.cyl), v);
}
/** "OTTO 203" gibi çok kelimeli aramada HER kelimenin (sırası önemsiz) ürün adı + varyant
 *  metninde (örn. "OTTO OPTİK ÇERÇEVE" + "203OO / C79M / 50") geçmesini zorunlu kılar. */
function tokenlarinTumuGeciyorMu(tokens, ad, varyant) {
    if (tokens.length <= 1)
        return true;
    const hay = turkishFoldBackend(`${ad ?? ''} ${varyant ?? ''}`);
    return tokens.every((t) => hay.includes(turkishFoldBackend(t)));
}
async function searchUrunByNameCatalog(term, companyId, lokasyon, options) {
    const hasTerm = Boolean(term && String(term).trim());
    const hamTokenlar = searchTokenlariAyikla(term);
    // 08.12.2026 — stok cam numaraları: Odoo'da işaretsiz aranır ("-0200" yazılsa da "0200"; "0000" → "-0000"
    // adlarını da bulsun), kesin kural (işaret, SPH/CYL sırası) aşağıda stokCamNumaraUyar ile uygulanır.
    const sayiTokenlari = hamTokenlar.filter((t) => STOK_CAM_SAYI_RE.test(t));
    const tokens = hamTokenlar.map((t) => (STOK_CAM_SAYI_RE.test(t) ? t.replace(/^[+-]/, '') : t));
    const metinTokenlari = hamTokenlar.filter((t) => !STOK_CAM_SAYI_RE.test(t));
    // Terim boşken (sadece kategori seçilerek "kataloğu tara" modunda — örn. BAKIM ve
    // stok cam kategorileri) 50'lik sınır yetersiz kalıyordu: bir kategoride yüzlerce
    // şablon olabiliyor (bkz. toplu stok cam açma özelliği — tek kategoride 400+ ürün),
    // ve sadece isim sırasına göre ilk 50'si dönüyordu. Reçeteye göre öneri paneli bu
    // listeyi FİLTRELİYOR, yani aranan SPH/CYL kombinasyonu ilk 50'de değilse hiç
    // görünmüyordu (stokta olsun olmasın fark etmeksizin). Terim yazılı bir aramada
    // (kullanıcı bir şey yazdı) 50 sınırı makul kalmaya devam ediyor.
    // ACİL DÜZELTME (15.10.2026): 2000'lik sınır, zenginleştirme adımlarında
    // (ptav + stok eşleme) Odoo XML-RPC üzerinden o kadar büyük istek/yanıt
    // ürettiriyordu ki arama 150-370 SANİYE sürüyor, pratikte site çalışmaz
    // hale geliyordu (backend loglarında "results=1523 ... 333707ms" gibi
    // kayıtlar). 300'e düşürüldü — "1.56 Blue" gibi tek markanın 50 kotasını
    // tek başına doldurup diğer markaları (Org Et 1.56 vb.) gizlemesini
    // önlemeye yetecek kadar yüksek, ama enrichment'ı saniyeler içinde
    // bitirecek kadar düşük.
    // 08.12.2026 — tek numara ("0200") tüm stok cam tiplerinde SPH+CYL aranınca 300 yetmeyebiliyor
    // (6 tip × ~60 cam); numaralı stok cam aramasında 600.
    const RESULT_LIMIT = katalogBuyukKategoriMi(options) ? (sayiTokenlari.length ? 600 : 300) : (hasTerm ? 50 : 300);
    const baseDomain = [
        ['type', 'in', catalogProductTypes(options)],
        ['active', '=', true],
        ['sale_ok', '=', true],
    ];
    async function sablonAra(tokenDomainEkle) {
        const d = applyKategoriToDomain(
            hasTerm ? [...baseDomain, ...tokenDomainEkle(tokens)] : baseDomain,
            options,
        );
        const seen = new Set();
        const batches = await mapWithConcurrency(SIRKET_SEARCH_IDS, 3, async (cid) => {
            const rows = (await odooService.execute('product.template', 'search_read', [d], {
                fields: ['id', 'name', 'list_price'],
                limit: RESULT_LIMIT,
                order: 'name asc',
            }, cid)) ?? [];
            return rows.map((r) => ({ ...r, _cid: cid }));
        });
        const out = [];
        for (const batch of batches) {
            for (const r of batch) {
                if (!seen.has(r.id)) {
                    seen.add(r.id);
                    out.push(r);
                }
            }
        }
        return out;
    }
    // Önce HER kelimenin geçmesini zorunlu kılan sıkı (AND) domainle dene — marka
    // adının tamamı genelde şablon adında geçtiği için bu çoğu zaman yeterli ve
    // "Et"/"1.56" gibi kısa kelimelerin OR domaininde binlerce alakasız sonucu
    // 300'lük limite doldurup asıl markayı dışarıda bırakmasını önler. Sonuç boş
    // çıkarsa (ör. model kodu sadece varyant niteliğinde yaşıyorsa) eski geniş
    // OR domainine geri düş.
    let allTemplates = hasTerm && tokens.length > 1 ? await sablonAra(buildAllTokenDomain) : [];
    if (!allTemplates.length) {
        allTemplates = await sablonAra(buildAnyTokenDomain);
    }
    const templates = allTemplates.slice(0, RESULT_LIMIT);
    // PERFORMANS DÜZELTMESİ (15.10.2026): önceden her şablon için AYRI bir Odoo
    // çağrısı yapılıyordu (N+1 sorgu) — RESULT_LIMIT 50 iken bu zaten yavaştı,
    // Stok Cam/Bakım kategorilerinde 2000'e çıkarılınca (bkz. katalogBuyukKategoriMi)
    // binlerce sıralı/az-concurrency'li çağrı isteği dakikalarca sürüp "arama asla
    // bitmiyor" şikayetine yol açtı. Artık şablon başına değil, ŞİRKET başına TEK
    // sorgu atılıyor (product_tmpl_id IN [...]) — sonuç kümesi birebir aynı, ama
    // sorgu sayısı şablon sayısından bağımsız, sadece şirket sayısı kadar.
    const templatesByCid = new Map();
    for (const tmpl of templates) {
        const cid = tmpl._cid ?? companyId;
        if (!templatesByCid.has(cid)) templatesByCid.set(cid, []);
        templatesByCid.get(cid).push(tmpl);
    }
    const variantsByTmplId = new Map();
    await mapWithConcurrency([...templatesByCid.entries()], ODOO_SEARCH_CONCURRENCY, async ([cid, tmplsForCid]) => {
        const rows = (await odooService.execute('product.product', 'search_read', [
            [['product_tmpl_id', 'in', tmplsForCid.map((t) => t.id)], ['active', '=', true]],
        ], {
            fields: ['id', 'display_name', 'name', 'lst_price', 'list_price', 'product_template_attribute_value_ids', 'tracking', 'product_tmpl_id'],
            limit: RESULT_LIMIT,
            order: 'display_name asc',
        }, cid)) ?? [];
        for (const v of rows) {
            const tmplId = m2oId(v.product_tmpl_id);
            if (tmplId == null) continue;
            if (!variantsByTmplId.has(tmplId)) variantsByTmplId.set(tmplId, []);
            variantsByTmplId.get(tmplId).push(v);
        }
    });
    const collected = [];
    for (const tmpl of templates) {
        for (const v of variantsByTmplId.get(tmpl.id) ?? []) {
            collected.push({
                ...v,
                display_name: v.display_name ?? v.name ?? tmpl.name,
                lst_price: v.lst_price ?? v.list_price ?? tmpl.list_price,
                _cid: tmpl._cid ?? companyId,
            });
            if (collected.length >= RESULT_LIMIT)
                break;
        }
        if (collected.length >= RESULT_LIMIT)
            break;
    }
    if (!collected.length) {
        const variantDomain = applyKategoriToDomain([
            ['active', '=', true],
            ...buildAnyTokenDomain(tokens),
        ], options);
        const directVariants = (await odooService.execute('product.product', 'search_read', [variantDomain], {
            fields: ['id', 'display_name', 'name', 'lst_price', 'list_price', 'product_template_attribute_value_ids', 'tracking'],
            limit: RESULT_LIMIT,
            order: 'display_name asc',
        }, companyId)) ?? [];
        for (const v of directVariants) {
            collected.push({ ...v, _cid: companyId });
        }
    }
    let merged = dedupeVariantEntries(collected);
    if (term && String(term).trim()) {
        const ptavVariants = await searchVariantsByPtav(term, options, RESULT_LIMIT);
        merged = dedupeVariantEntries(mergeCatalogVariants(ptavVariants, merged, RESULT_LIMIT));
    }
    if (!merged.length) {
        // Fallback (13.08.2026): kategori filtresiyle hiç sonuç bulunamadıysa, Odoo'da
        // kategorisi hiç atanmamış/yanlış atanmış ürünleri (örn. OTTO OPTİK ÇERÇEVE —
        // bkz. Not #49) kaçırmamak için kategori kısıtı olmadan bir kez daha dene.
        // _kategoriFallbackDone bayrağı sonsuz döngüyü engeller.
        const hasKategoriFiltre = resolveSearchKategoriId(options) != null || Boolean(options?.kategoriIds?.length);
        if (hasKategoriFiltre && !options?._kategoriFallbackDone && term && String(term).trim()) {
            return searchUrunByNameCatalog(term, companyId, lokasyon, {
                ...options,
                kategori: undefined,
                kategoriId: undefined,
                kategoriIds: undefined,
                _kategoriFallbackDone: true,
            });
        }
        return [];
    }
    const mapped = await mapVariantsBatchToTransferUrun(merged.slice(0, RESULT_LIMIT), companyId, lokasyon);
    // Yazılan cam tipi ("1.56 Blue") birebir bir tipse yalnız o tip gelir ("Plus 1.56 Blue" gelmez);
    // birebir tip yoksa ("Blue", "Org") kelimeleri geçen tüm tipler gelir.
    const metinKatli = turkishFoldBackend(metinTokenlari.join(' '));
    const birebirTipVar = sayiTokenlari.length > 0 && metinKatli !== ''
        && mapped.some((u) => stokCamDegerleri(u.ad) && turkishFoldBackend(stokCamTipi(u.ad)) === metinKatli);
    const sonFiltreli = mapped.filter((u) => {
        const camAd = stokCamDegerleri(u.ad) ? u.ad : `${u.ad ?? ''} ${u.varyant ?? ''}`;
        const cam = stokCamNumaraUyar(sayiTokenlari, camAd);
        if (cam === null)
            return tokens.length > 1 ? tokenlarinTumuGeciyorMu(tokens, u.ad, u.varyant) : true;
        if (!cam)
            return false;
        if (!metinTokenlari.length)
            return true;
        if (birebirTipVar)
            return turkishFoldBackend(stokCamTipi(u.ad)) === metinKatli;
        const hay = turkishFoldBackend(`${u.ad ?? ''} ${u.varyant ?? ''}`);
        return metinTokenlari.every((t) => hay.includes(turkishFoldBackend(t)));
    });
    return dedupeTransferUrunResults(sonFiltreli);
}
async function mapProductsKatalog(productIds, lotRows, companyId, lokasyon) {
    const sonuclar = [];
    if (lotRows?.length) {
        const withVariant = [];
        for (const lot of lotRows) {
            const productId = m2oId(lot.product_id);
            if (!productId)
                continue;
            const products = (await odooService.execute('product.product', 'read', [[productId]], {
                fields: ['id', 'display_name', 'name', 'lst_price', 'list_price', 'tracking'],
            }, companyId));
            const v = products?.[0];
            if (!v)
                continue;
            withVariant.push({ lot, v: { ...v, _cid: companyId } });
        }
        // Bug fix (13.08.2026): daha önce stokMap hiç hesaplanmıyordu, bu yüzden Kalem
        // Ekle'de Lot/Seri/UTS ile arama yapıldığında stok her zaman "0" görünüyordu
        // (gerçek stok var olsa bile). Barkod/UTS/Lot aramaları da "ad" araması gibi
        // gerçek stok bilgisiyle zenginleştirilmeli.
        const stokMap = lokasyon ? await fetchStokMapForProducts(withVariant.map((x) => x.v), lokasyon) : null;
        for (const { lot, v } of withVariant) {
            const mapped = mapVariantToTransferUrun(v, undefined, stokMap, Boolean(lokasyon));
            mapped.lotId = lot.id ?? null;
            // Bug fix: m2oName(lot.id) burada yanlıştı (lot.id bir sayı, many2one tuple
            // değil) — her zaman '' dönüyor ve lot numarası hiç görünmüyordu.
            mapped.lotNo = lot.name ?? null;
            if (lot.x_uts_kodu)
                mapped.utsKodu = lot.x_uts_kodu;
            sonuclar.push(mapped);
        }
        return dedupeTransferUrunResults(sonuclar);
    }
    if (!productIds.length)
        return [];
    const variants = (await odooService.execute('product.product', 'read', [productIds], {
        fields: ['id', 'display_name', 'name', 'lst_price', 'list_price', 'tracking'],
    }, companyId)) ?? [];
    const withCid = variants.map((v) => ({ ...v, _cid: companyId }));
    const stokMap = lokasyon ? await fetchStokMapForProducts(withCid, lokasyon) : null;
    return dedupeTransferUrunResults(withCid.map((v) => mapVariantToTransferUrun(v, undefined, stokMap, Boolean(lokasyon))));
}
export async function searchUrun(q, yontem, lokasyon, options) {
    await getOzelIslemKategoriId();
    const rawTerm = q.trim();
    const term = normalizeTransferSearchTerm(rawTerm, yontem);
    const katalog = options?.katalog === true;
    const searchKategoriId = resolveSearchKategoriId(options);
    const kategoriIdsIcinde = Array.isArray(options?.kategoriIds) && options.kategoriIds.length > 0
        ? options.kategoriIds
        : (searchKategoriId != null ? [searchKategoriId] : []);
    const bosTerimliKatalogIzinli =
        katalog && kategoriIdsIcinde.some((id) => id === BAKIM_KATEGORI_ID || STOK_CAM_KATEGORI_IDS.includes(id));
    const minLen = yontem === 'ad' ? (bosTerimliKatalogIzinli ? 0 : 1) : 3;
    if (!term || term.length < minLen)
        return [];
    return withOdoo('urun-ara', async () => {
        const t0 = Date.now();
        const companyId = odooLocations.getCompanyIdFromLokasyon(lokasyon);
        if (!companyId)
            throw new Error(`Lokasyon şirketi tanımsız: ${lokasyon}`);
        let sonuclar;
        if (yontem === 'ad') {
            sonuclar = await searchUrunByNameCatalog(term, companyId, lokasyon, options);
        }
        else {
            const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
            if (!katalog && !lokasyonId)
                throw new Error(`Lokasyon bulunamadı: ${lokasyon}`);
            let productIds = [];
            let lotIds = [];
            let lotRows = [];
            if (yontem === 'barkod') {
                const products = (await odooService.execute('product.product', 'search_read', [[['barcode', '=', term]]], { fields: ['id'], limit: 5 }, companyId));
                productIds = (products ?? []).map((p) => p.id);
            }
            else if (yontem === 'uts') {
                // Bug fix (13.08.2026): önceden '=' (tam eşleşme) kullanılıyordu — UTS
                // kodları uzun GS1 kodları olduğu için kullanıcı kodun tamamını hatırlayıp
                // yazamıyordu, bu yüzden arama hep "sonuç bulunamadı" dönüyordu. Diğer
                // aramalar (lot, ref, ad) gibi kısmi eşleşmeye (ilike) çevrildi.
                const lots = (await odooService.execute('stock.lot', 'search_read', [veyaDomain(utsKosullari(term))], { fields: ['id', 'name', 'product_id', 'x_uts_kodu'], limit: 20 }, companyId));
                lotRows = lots ?? [];
                lotIds = lotRows.map((l) => l.id);
                productIds = lotRows.map((l) => m2oId(l.product_id)).filter((x) => x !== null);
            }
            else if (yontem === 'lot') {
                const lots = (await odooService.execute('stock.lot', 'search_read', [[['name', 'ilike', term]]], { fields: ['id', 'name', 'product_id', 'x_uts_kodu'], limit: 20 }, companyId));
                lotRows = lots ?? [];
                lotIds = lotRows.map((l) => l.id);
                productIds = lotRows.map((l) => m2oId(l.product_id)).filter((x) => x !== null);
            }
            else if (yontem === 'ref') {
                const lots = (await odooService.execute('stock.lot', 'search_read', [[['ref', 'ilike', term]]], { fields: ['id', 'name', 'product_id'], limit: 20 }, companyId));
                lotRows = lots ?? [];
                lotIds = lotRows.map((l) => l.id);
                productIds = lotRows.map((l) => m2oId(l.product_id)).filter((x) => x !== null);
                if (!productIds.length) {
                    const products = (await odooService.execute('product.product', 'search_read', [[['default_code', 'ilike', term]]], { fields: ['id'], limit: 10 }, companyId));
                    productIds = (products ?? []).map((p) => p.id);
                }
            }
            else {
                const products = (await odooService.execute('product.product', 'search_read', [[['name', 'ilike', term]]], { fields: ['id'], limit: 10 }, companyId));
                productIds = (products ?? []).map((p) => p.id);
            }
            if (katalog) {
                sonuclar = await mapProductsKatalog(productIds, lotRows, companyId, lokasyon);
            }
            else {
                const quantlar = await fetchQuantsAtLocation(lokasyonId, companyId, {
                    lotIds: lotIds.length ? lotIds : undefined,
                    productIds: !lotIds.length && productIds.length ? productIds : undefined,
                    limit: 10,
                });
                sonuclar = [];
                for (const row of quantlar) {
                    sonuclar.push(await mapQuantToUrun(row, companyId));
                }
            }
        }
        const deduped = dedupeTransferUrunResults(sonuclar ?? []);
        const ms = Date.now() - t0;
        if (term !== rawTerm) {
            console.log(`[transfer urun-ara] GS1 normalize: rawLen=${rawTerm.length} → term="${term.slice(0, 40)}" yontem=${yontem}`);
        }
        console.log(`[transfer urun-ara] yontem=${yontem} qLen=${term.length} results=${deduped.length} ${ms}ms`);
        return deduped;
    });
}
async function fetchQuantsAtLocation(lokasyonId, companyId, filters) {
    const quantDomain = [
        ['location_id', '=', lokasyonId],
        ['quantity', '>', 0],
    ];
    if (filters?.lotIds?.length) {
        quantDomain.push(['lot_id', 'in', filters.lotIds]);
    }
    else if (filters?.productIds?.length) {
        quantDomain.push(['product_id', 'in', filters.productIds]);
    }
    else if (filters?.productId) {
        quantDomain.push(['product_id', '=', filters.productId]);
    }
    else {
        return [];
    }
    const quantFields = ['product_id', 'lot_id', 'quantity', 'available_quantity'];
    // Aynı çok-şirket görünürlük nedeniyle (bkz. fetchStokMapForProducts) burada da
    // tüm şirketlerin quant kayıtlarını görebilmek için context'i genişletiyoruz.
    const allCompaniesContext = { allowed_company_ids: [...odooService.ODOO_ALL_COMPANY_IDS] };
    try {
        return (await odooService.execute('stock.quant', 'search_read', [quantDomain], {
            fields: [...quantFields, 'x_uts_kodu', 'x_uts_durumu'],
            limit: filters?.limit ?? 50,
            context: allCompaniesContext,
        }, companyId)) ?? [];
    }
    catch {
        return (await odooService.execute('stock.quant', 'search_read', [quantDomain], {
            fields: quantFields,
            limit: filters?.limit ?? 50,
            context: allCompaniesContext,
        }, companyId)) ?? [];
    }
}
/** Ürün adı aramasından sonra: seçili lokasyondaki lot/seri kayıtları */
/**
 * 18.11.2026 — Kalem Ekle › Optik Gözlük / Güneş Gözlüğü › "Ürün adı" için ayrı alanlı arama:
 * ürün adı (marka) + model + renk + ölçü. Şablonların TÜM varyantlarını çekip elemek yerine
 * doğrudan eşleşen varyantlar alınır (stoklu modda doğrudan mağaza stoğundan) → hızlı.
 * Ad ve model SIKI filtredir; renk ve ölçü sıralama puanıdır ("en çok uyan" üstte).
 */
const TR_UP = (s) => String(s ?? '').trim().toLocaleUpperCase('tr-TR');
function eslesmePuani(deger, aranan) {
    const d = TR_UP(deger);
    const a = TR_UP(aranan);
    if (!a || !d)
        return 0;
    if (d === a)
        return 3;
    if (d.startsWith(a) || d.endsWith(a))
        return 2;
    return d.includes(a) ? 1 : 0;
}
export async function searchCerceve(params) {
    const ad = String(params?.ad ?? '').trim();
    const model = String(params?.model ?? '').trim();
    const renk = String(params?.renk ?? '').trim();
    const olcu = String(params?.olcu ?? '').trim();
    const lokasyon = String(params?.lokasyon ?? '').trim();
    const sadeceStok = params?.sadeceStok !== false;
    if (!ad && !model && !renk)
        return [];
    return withOdoo('urun-ara-cerceve', async () => {
        const t0 = Date.now();
        const companyId = odooLocations.getCompanyIdFromLokasyon(lokasyon);
        if (!companyId)
            throw new Error(`Lokasyon şirketi tanımsız: ${lokasyon}`);
        // Ürün (product.product) üzerinde koşullar
        const kosul = [];
        if (ad)
            kosul.push(['product_tmpl_id.name', 'ilike', ad]);
        if (model)
            kosul.push('|', '|',
                ['product_tmpl_id.name', 'ilike', model],
                ['default_code', 'ilike', model],
                ['product_template_attribute_value_ids', 'any', [['attribute_id.name', '=ilike', 'MODEL%'], ['name', 'ilike', model]]]);
        // Ad ve model boşsa (sadece renk yazılmışsa) renk sıkı filtre olur
        if (!ad && !model && renk)
            kosul.push(['product_template_attribute_value_ids', 'any', [['attribute_id.name', '=ilike', 'RENK%'], ['name', 'ilike', renk]]]);
        const kategoriKosulu = applyKategoriToDomain([], params);
        const urunAlanlari = ['id', 'display_name', 'name', 'lst_price', 'list_price', 'tracking', 'product_template_attribute_value_ids', 'product_tmpl_id', 'default_code'];
        let variants = [];
        if (sadeceStok) {
            const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
            if (!lokasyonId)
                throw new Error(`Lokasyon bulunamadı: ${lokasyon}`);
            const onekli = (d) => d.map((x) => (Array.isArray(x) ? [`product_id.${x[0]}`, x[1], x[2]] : x));
            const quantlar = (await odooService.execute('stock.quant', 'search_read', [[
                    ['location_id', '=', lokasyonId],
                    ['quantity', '>', 0],
                    ...onekli(kategoriKosulu),
                    ...onekli(kosul),
                ]], { fields: ['product_id'], limit: 3000, context: { allowed_company_ids: [...odooService.ODOO_ALL_COMPANY_IDS] } }, companyId)) ?? [];
            const ids = [...new Set(quantlar.map((q) => m2oId(q.product_id)).filter((x) => x))].slice(0, 400);
            if (ids.length) {
                const rows = (await odooService.execute('product.product', 'read', [ids], {
                    fields: urunAlanlari,
                    context: { allowed_company_ids: [...odooService.ODOO_ALL_COMPANY_IDS] },
                }, companyId)) ?? [];
                variants = rows.map((v) => ({ ...v, _cid: companyId }));
            }
        }
        else {
            const domain = [
                ['type', 'in', ['product', 'consu']],
                ['active', '=', true],
                ['sale_ok', '=', true],
                ...kategoriKosulu,
                ...kosul,
            ];
            const seen = new Set();
            const batches = await mapWithConcurrency(SIRKET_SEARCH_IDS, 3, async (cid) => {
                const rows = (await odooService.execute('product.product', 'search_read', [domain], {
                    fields: urunAlanlari, limit: 400, order: 'display_name asc',
                }, cid)) ?? [];
                return rows.map((r) => ({ ...r, _cid: cid }));
            });
            for (const b of batches)
                for (const r of b)
                    if (!seen.has(r.id)) {
                        seen.add(r.id);
                        variants.push(r);
                    }
        }
        const ptavMap = await fetchPtavMapForVariants(variants, companyId);
        const stokMap = await fetchStokMapForProducts(variants, lokasyon);
        const sonuc = [];
        for (const v of variants) {
            const row = mapVariantToTransferUrun(v, ptavMap, stokMap, true);
            let vModel = '';
            let vRenk = '';
            let vOlcu = '';
            for (const pid of v.product_template_attribute_value_ids ?? []) {
                const p = ptavMap.get(pid);
                if (!p)
                    continue;
                const attr = TR_UP(m2oName(p.attribute_id));
                const deger = ptavValueLabel(p);
                // 25.11.2026 — (Çoklu) değer öncelikli (sıra bağımsız).
                const cok = /ÇOKLU/i.test(attr);
                if (attr.startsWith('MODEL')) { if (cok || !vModel) vModel = deger; }
                else if (attr.startsWith('RENK')) { if (cok || !vRenk) vRenk = deger; }
                else if (attr.startsWith('ÖLÇÜ') || attr.startsWith('OLCU')) { if (cok || !vOlcu) vOlcu = deger; }
            }
            const sablonAdi = m2oName(v.product_tmpl_id) || row.ad;
            if (!vModel) {
                const m = String(sablonAdi).match(/(?:ÇERÇEVE|ÇERCEVE|GÖZLÜĞÜ|GÖZLÜGÜ)\s+(.+)$/i);
                vModel = m ? m[1].trim() : (v.default_code || '');
            }
            const puan = (ad ? Math.max(eslesmePuani(sablonAdi, ad), eslesmePuani(String(sablonAdi).split(' ')[0], ad)) : 0)
                + (model ? Math.max(eslesmePuani(vModel, model), eslesmePuani(v.default_code, model)) * 2 : 0)
                + (renk ? eslesmePuani(vRenk, renk) * 2 : 0)
                + (olcu ? eslesmePuani(vOlcu, olcu) : 0);
            if (sadeceStok && !(Number(row.stok) > 0))
                continue;
            sonuc.push({ ...row, model: vModel || null, renk: vRenk || null, olcu: vOlcu || null, puan });
        }
        sonuc.sort((a, b) => b.puan - a.puan || (Number(b.stok) || 0) - (Number(a.stok) || 0) || String(a.ad).localeCompare(String(b.ad), 'tr') || String(a.model ?? '').localeCompare(String(b.model ?? ''), 'tr'));
        const out = sonuc.slice(0, 150);
        console.log(`[transfer urun-ara-cerceve] ad="${ad}" model="${model}" renk="${renk}" olcu="${olcu}" stok=${sadeceStok} aday=${variants.length} sonuc=${out.length} ${Date.now() - t0}ms`);
        return out;
    });
}
export async function searchUrunLotsByProduct(productId, lokasyon) {
    const pid = Number(productId);
    if (!Number.isFinite(pid) || pid <= 0) {
        throw new Error('Geçersiz productId');
    }
    return withOdoo('urun-lotlari', async () => {
        const companyId = odooLocations.getCompanyIdFromLokasyon(lokasyon);
        if (!companyId) {
            throw new Error(`Lokasyon şirketi tanımsız: ${lokasyon}`);
        }
        const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
        if (!lokasyonId) {
            throw new Error(`Lokasyon bulunamadı: ${lokasyon}`);
        }
        const resolvedProductId = await resolveProductId(pid, companyId);
        const quantlar = await fetchQuantsAtLocation(lokasyonId, companyId, {
            productId: resolvedProductId,
            limit: 100,
        });
        console.log(`[urun-lotlari] productId=${pid} lokasyon=${lokasyon} company=${companyId} resolved=${resolvedProductId} quant=${quantlar.length}`);
        const sonuclar = [];
        for (const row of quantlar) {
            sonuclar.push(await mapQuantToUrun(row, companyId));
        }
        return dedupeTransferUrunResults(sonuclar);
    }, []);
}
export async function searchUrunAkilli(term: string, lokasyon: string, companyId?: number) {
  const yontemler = ['barkod', 'uts', 'lot', 'ref', 'ad']
  for (const yontem of yontemler) {
    const results = await searchUrun(term, yontem, lokasyon, {}, companyId)
    if (results && results.length > 0) {
      return { results, yontem }
    }
  }
  return { results: [], yontem: null }
}
export async function createTransfer(input) {
    const cikisSirket = odooLocations.getLokasyonSirket(input.cikisLokasyon);
    const girisSirket = odooLocations.getLokasyonSirket(input.girisLokasyon);
    if (!cikisSirket || !girisSirket) {
        return {
            success: false,
            error: 'LOKASYON_SIRKET',
            message: `Lokasyon şirketi tanımsız: ${!cikisSirket ? input.cikisLokasyon : input.girisLokasyon}`,
        };
    }
    const companyId = odooLocations.getCompanyIdFromLokasyon(input.cikisLokasyon);
    if (!companyId) {
        return {
            success: false,
            error: 'LOKASYON_SIRKET',
            message: `Çıkış lokasyonu şirketi tanımsız: ${input.cikisLokasyon}`,
        };
    }
    return withOdoo('olustur', async () => {
        const cikisId = await odooLocations.getLokasyonId(input.cikisLokasyon);
        const girisId = await odooLocations.getLokasyonId(input.girisLokasyon);
        if (!cikisId || !girisId) {
            return { success: false, message: 'Lokasyon bulunamadı', error: 'LOKASYON_BULUNAMADI' };
        }

        const kalemler = [];
        for (const urun of input.urunler ?? []) {
            const productId = await resolveProductId(urun.id, companyId);
            let lotId = urun.lotId ? Number(urun.lotId) : null;
            if (!lotId && urun.lotNo) {
                lotId = await getLotId(urun.lotNo, productId, companyId);
            }
            kalemler.push({
                productId,
                resolvedProductId: productId,
                miktar: Math.max(1, Number(urun.adet ?? 1)),
                urunAdi: urun.ad,
                lotId,
            });
        }

        const notParts = [input.referans, buildPickingNote(input.personel, input.not)].filter(Boolean);
        const sonuc = await baslatTransfer({
            kaynakLocationId: cikisId,
            hedefLocationId: girisId,
            kalemler,
            notlar: notParts.join(' — ') || undefined,
        });

        if (!sonuc.success) {
            return { success: false, message: sonuc.message, error: 'TRANSFER_BASLATILAMADI' };
        }

        return {
            success: true,
            transferId: sonuc.kabulPickingId,
            refNo: sonuc.pickingName ?? String(sonuc.kabulPickingId),
            odooPickingId: sonuc.kabulPickingId,
            transferRef: sonuc.transferRef,
            durum: sonuc.durum,
            message: sonuc.message,
        };
    });
}
export async function listBekleyen(lokasyon) {
    return withOdoo('bekleyen', async () => {
        const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
        if (!lokasyonId)
            throw new Error(`Lokasyon bulunamadı: ${lokasyon}`);
        const companyId = odooLocations.getCompanyIdFromLokasyon(lokasyon);
        if (!companyId)
            throw new Error(`Lokasyon şirketi tanımsız: ${lokasyon}`);
        const pickinglar = (await odooService.execute('stock.picking', 'search_read', [
            [
                '&',
                '&',
                ['location_dest_id', '=', lokasyonId],
                ['location_id', '!=', lokasyonId],
                ...pickingListStateDomain(),
            ],
        ], { fields: PICKING_LIST_FIELDS, limit: 50, order: 'create_date desc' }, companyId));
        const transferler = await mapPickingsToTransfers(pickinglar ?? [], companyId);
        return transferler;
    });
}

export async function listGonderilen(lokasyon) {
    return withOdoo('gonderilen', async () => {
        const lokasyonId = await odooLocations.getLokasyonId(lokasyon);
        if (!lokasyonId)
            throw new Error(`Lokasyon bulunamadı: ${lokasyon}`);
        const companyId = odooLocations.getCompanyIdFromLokasyon(lokasyon);
        if (!companyId)
            throw new Error(`Lokasyon şirketi tanımsız: ${lokasyon}`);
        const pickinglar = (await odooService.execute('stock.picking', 'search_read', [
            [
                '&',
                '&',
                ['location_id', '=', lokasyonId],
                ['location_dest_id', '!=', lokasyonId],
                ...pickingListStateDomain(),
            ],
        ], { fields: PICKING_LIST_FIELDS, limit: 50, order: 'create_date desc' }, companyId));
        const transferler = await mapPickingsToTransfers(pickinglar ?? [], companyId);
        return transferler;
    });
}
function validatePickingKwargs(companyId) {
    return {
        context: {
            skip_backorder: true,
            skip_immediate: true,
            allowed_company_ids: [...odooService.ODOO_ALL_COMPANY_IDS],
            force_company: companyId,
        },
    };
}
async function validatePicking(pickingId, companyId) {
    const validateKwargs = validatePickingKwargs(companyId);
    try {
        console.log('[kabul] button_validate companyId:', companyId);
        await odooService.execute('stock.picking', 'button_validate', [[pickingId]], validateKwargs, companyId);
        return;
    }
    catch (err) {
        const msg = odooErrMessage(err).toLowerCase();
        if (!msg.includes('immediate') && !msg.includes('backorder') && !msg.includes('wizard')) {
            throw err;
        }
    }
    try {
        const wizId = await odooService.execute('stock.immediate.transfer', 'create', [{ pick_ids: [[6, 0, [pickingId]]] }], {}, companyId);
        await odooService.execute('stock.immediate.transfer', 'process', [[wizId]], {}, companyId);
        return;
    }
    catch {
        // fallback: skip wizard via context if supported
    }
    await odooService.execute('stock.picking', 'button_validate', [[pickingId]], validateKwargs, companyId);
}
export async function acceptTransfer(transferId, sayimlar) {
    const pickingId = Number(transferId);
    if (!Number.isFinite(pickingId)) {
        return { success: false, message: `Geçersiz transfer id: ${transferId}` };
    }
    return withOdoo('kabul', async () => {
        const result = await kabulEtTransfer({
            kabulPickingId: pickingId,
            sayimlar: sayimlar ?? [],
        });
        if (!result.success) {
            return { success: false, message: result.message };
        }
        return { success: true, transferId: pickingId, transferRef: result.transferRef };
    });
}
export async function reportTransferIssue(transferId, not) {
    const pickingId = Number(transferId);
    if (!Number.isFinite(pickingId)) {
        return { success: false, message: `Geçersiz transfer id: ${transferId}` };
    }
    return withOdoo('sorun', async () => {
        await odooService.execute('stock.picking', 'message_post', [[pickingId]], {
            body: `SORUN BİLDİRİLDİ: ${not || '(not yok)'}`,
            message_type: 'comment',
        });
        try {
            await odooService.execute('stock.picking', 'write', [[pickingId], { x_transfer_durum: 'sorunlu' }]);
        }
        catch {
            // optional custom field
        }
        return { success: true };
    });
}
export async function debugLokasyonMap() {
    const map = await odooLocations.getLokasyonMap(true);
    return map;
}
