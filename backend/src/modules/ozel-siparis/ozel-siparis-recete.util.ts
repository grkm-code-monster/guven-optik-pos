type RxLike = Record<string, unknown> | null | undefined;

function hasValue(v: unknown): boolean {
  return v != null && v !== '';
}

function pick(...vals: unknown[]): string | number | undefined {
  for (const v of vals) {
    if (hasValue(v)) return v as string | number;
  }
  return undefined;
}

function dec(v: unknown): string | number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'object' && v !== null && 'toString' in v) {
    const s = String(v);
    return s === '' ? undefined : s;
  }
  return hasValue(v) ? (v as string | number) : undefined;
}

export type OzelSiparisReceteFields = {
  sagSph?: string | number;
  sagCyl?: string | number;
  sagAks?: string | number;
  sagAdd?: string | number;
  sagPd?: string | number;
  solSph?: string | number;
  solCyl?: string | number;
  solAks?: string | number;
  solAdd?: string | number;
  solPd?: string | number;
};

/** Frontend buildOzelSiparisReceteFields ile aynı öncelik sırası */
export function buildOzelSiparisReceteFields(sources: {
  saleItemPrescription?: RxLike;
  customerPrescription?: RxLike;
  customer?: RxLike;
}): OzelSiparisReceteFields {
  const item = sources.saleItemPrescription;
  const rx = sources.customerPrescription;
  const cust = sources.customer;

  const fields: OzelSiparisReceteFields = {};
  const sagSph = pick(dec(item?.r_sph), rx?.far_r_sph, rx?.r_sph, rx?.lens_r_sph, cust?.far_r_sph, cust?.lens_r_sph);
  const sagCyl = pick(dec(item?.r_cyl), rx?.far_r_cyl, rx?.r_cyl, rx?.lens_r_cyl, cust?.far_r_cyl, cust?.lens_r_cyl);
  const sagAks = pick(dec(item?.r_aks), rx?.far_r_aks, rx?.r_aks, rx?.lens_r_aks, cust?.far_r_aks, cust?.lens_r_aks);
  const sagAdd = pick(dec(item?.r_add), rx?.far_r_add, rx?.r_add, rx?.lens_r_add, cust?.lens_r_add);
  const sagPd = pick(dec(item?.r_pd), rx?.far_r_pd, rx?.r_pd, cust?.far_r_pd);
  const solSph = pick(dec(item?.l_sph), rx?.far_l_sph, rx?.l_sph, rx?.lens_l_sph, cust?.far_l_sph, cust?.lens_l_sph);
  const solCyl = pick(dec(item?.l_cyl), rx?.far_l_cyl, rx?.l_cyl, rx?.lens_l_cyl, cust?.far_l_cyl, cust?.lens_l_cyl);
  const solAks = pick(dec(item?.l_aks), rx?.far_l_aks, rx?.l_aks, rx?.lens_l_aks, cust?.far_l_aks, cust?.lens_l_aks);
  const solAdd = pick(dec(item?.l_add), rx?.far_l_add, rx?.l_add, rx?.lens_l_add, cust?.lens_l_add);
  const solPd = pick(dec(item?.l_pd), rx?.far_l_pd, rx?.l_pd, cust?.far_l_pd);

  if (hasValue(sagSph)) fields.sagSph = sagSph;
  if (hasValue(sagCyl)) fields.sagCyl = sagCyl;
  if (hasValue(sagAks)) fields.sagAks = sagAks;
  if (hasValue(sagAdd)) fields.sagAdd = sagAdd;
  if (hasValue(sagPd)) fields.sagPd = sagPd;
  if (hasValue(solSph)) fields.solSph = solSph;
  if (hasValue(solCyl)) fields.solCyl = solCyl;
  if (hasValue(solAks)) fields.solAks = solAks;
  if (hasValue(solAdd)) fields.solAdd = solAdd;
  if (hasValue(solPd)) fields.solPd = solPd;

  return fields;
}

/* ------------------------------------------------------------------------------------------------
 * 16.12.2026 — Reçetenin TAMAMI (Daimi / Yakın / Lens) ayrı başlıklarla taşınır.
 * Önceden siparişe/atölyeye tek takım (genelde daimi) geçiyordu; yakın ve lens numaraları kayboluyordu.
 * Kaynak: satış kaleminin reçetesi (r_*, near_*, lens_*) + müşterinin reçetesi (far_*, near_*, lens_*).
 * ---------------------------------------------------------------------------------------------- */
export type ReceteGoz = Partial<Record<'sph' | 'cyl' | 'aks' | 'add' | 'pd' | 'bc' | 'dia', string>>;
export type ReceteDetay = Partial<Record<'daimi' | 'yakin' | 'lens', { sag?: ReceteGoz; sol?: ReceteGoz }>>;

function s(v: unknown): string | undefined {
  const d = dec(v);
  if (d == null || d === '') return undefined;
  return String(d);
}
function goz(alanlar: Record<string, unknown>): ReceteGoz | undefined {
  const o: ReceteGoz = {};
  for (const [k, v] of Object.entries(alanlar)) { const x = s(v); if (x != null) (o as any)[k] = x; }
  return Object.keys(o).length ? o : undefined;
}
function topla(a: unknown, b: unknown): string | undefined {
  const x = Number(s(a)), y = Number(s(b));
  return Number.isFinite(x) && Number.isFinite(y) && s(a) != null && s(b) != null ? (Math.round((x + y) * 100) / 100).toFixed(2) : undefined;
}

export function buildReceteDetay(item?: RxLike, musteri?: RxLike): ReceteDetay | null {
  const d: ReceteDetay = {};
  const taraf = (t: 'r' | 'l') => {
    const daimi = goz({
      sph: pick(dec(item?.[`${t}_sph`]), musteri?.[`far_${t}_sph`]), cyl: pick(dec(item?.[`${t}_cyl`]), musteri?.[`far_${t}_cyl`]),
      aks: pick(dec(item?.[`${t}_aks`]), musteri?.[`far_${t}_aks`]), add: pick(dec(item?.[`${t}_add`]), musteri?.[`far_${t}_add`]),
      pd: pick(dec(item?.[`${t}_pd`]), musteri?.[`far_${t}_pd`]),
    });
    const yakinSph = pick(musteri?.[`near_${t}_sph`], dec(item?.[`near_${t}_sph`]), topla(daimi?.sph, daimi?.add));
    const yakin = yakinSph != null ? goz({
      sph: yakinSph,
      cyl: pick(musteri?.[`near_${t}_cyl`], daimi?.cyl), aks: pick(musteri?.[`near_${t}_aks`], daimi?.aks),
      pd: pick(musteri?.[`near_${t}_pd`]),
    }) : undefined;
    const lens = goz({
      bc: pick(dec(item?.[`lens_${t}_bc`]), musteri?.[`lens_${t}_bc`]), sph: pick(dec(item?.[`lens_${t}_sph`]), musteri?.[`lens_${t}_sph`]),
      cyl: pick(dec(item?.[`lens_${t}_cyl`]), musteri?.[`lens_${t}_cyl`]), aks: pick(dec(item?.[`lens_${t}_aks`]), musteri?.[`lens_${t}_aks`]),
      dia: pick(dec(item?.[`lens_${t}_dia`]), musteri?.[`lens_${t}_dia`]), add: pick(dec(item?.[`lens_${t}_add`]), musteri?.[`lens_${t}_add`]),
    });
    return { daimi, yakin, lens };
  };
  const r = taraf('r'), l = taraf('l');
  for (const k of ['daimi', 'yakin', 'lens'] as const) if (r[k] || l[k]) d[k] = { ...(r[k] ? { sag: r[k] } : {}), ...(l[k] ? { sol: l[k] } : {}) };
  return Object.keys(d).length ? d : null;
}
