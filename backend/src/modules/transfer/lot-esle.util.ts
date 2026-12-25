import { execute } from '../odoo/odoo.service';

/**
 * 02.12.2026 — Transfer hareket satırlarına LOT'u hareket (move) bazında yazar.
 *
 * Önceden satırlar kalem listesiyle SIRA NUMARASI ile eşleştiriliyordu (moveLines[i] ↔ kalemler[i]).
 * Odoo hareket satırlarını ürün/lot sırasına göre döndürdüğü için sıra kayıyor; ayrıca action_assign
 * istenen lot yerine FIFO ile başka bir lotu rezerve ediyordu ve kod bunu ezmiyordu. Sonuç: Ana Depo'dan
 * istenen seri numaraları yerine aynı modelin başka seri numaraları çıkıyor, hedefte lot adları yanlış
 * ürünlere yazılıyordu (02.12.2026, 21 OTTO GVN6 transferi).
 *
 * Artık her kalem kendi hareketine (moveId) bağlanır; istenen lot farklıysa rezerve satır silinip
 * istenen lotla yeniden oluşturulur.
 */
export type LotEsleKalem = { miktar?: number; lotId?: number | null; productId?: number; resolvedProductId?: number };

/**
 * 24.12.2026 — Odoo `action_confirm` aynı ürünün hareketlerini BİRLEŞTİRİR (100 kalem → 15 hareket).
 * Önceki sürüm her kalemi kendi moveId'sine bağlıyordu; birleşen hareketler silindiği için aynı üründen
 * 2+ lot içeren transferlerde lotların çoğu yazılamıyor ve transfer "istenen lot yazılamadı" ile duruyordu
 * (24.12.2026, NG/IN/00216 → GVN2, 100 lens). Artık eşleştirme ÜRÜN bazında yapılır: transferdeki o ürünün
 * hareket(ler)ine, istenen her lot için ayrı satır yazılır; istenmeyen rezervasyonlar silinir.
 */
type Satir = { id: number; move_id?: [number, string] | false; product_id?: [number, string]; lot_id?: [number, string] | false; quantity?: number };

export async function lotlariHareketlereYaz(opts: {
  pickingId: number;
  companyId: number;
  kalemler: LotEsleKalem[];
  moveIds: number[];
  locationId: number;
  locationDestId: number;
  /** Hedef şirkette lot farklıysa (şirketler arası giriş) — kalem için yazılacak lot id'sini döndürür */
  lotCoz?: (kalem: LotEsleKalem, productId: number) => Promise<number | undefined>;
}): Promise<void> {
  const { pickingId, companyId, kalemler, moveIds, locationId, locationDestId, lotCoz } = opts;
  const satirOku = async () => (await execute(
    'stock.move.line',
    'search_read',
    [[['picking_id', '=', pickingId]]],
    { fields: ['id', 'move_id', 'product_id', 'lot_id', 'quantity'], limit: 2000 },
    companyId,
  )) as Satir[];

  // Transferdeki (birleşmiş olabilecek) hareketler
  const hareketler = (await execute(
    'stock.move',
    'search_read',
    [[['picking_id', '=', pickingId], ['state', 'not in', ['cancel', 'done']]]],
    { fields: ['id', 'product_id'], limit: 2000 },
    companyId,
  )) as Array<{ id: number; product_id: [number, string] }>;
  const urunHareketleri = new Map<number, number[]>();
  for (const m of hareketler) {
    const l = urunHareketleri.get(m.product_id[0]) ?? [];
    l.push(m.id);
    urunHareketleri.set(m.product_id[0], l);
  }
  const urunByMove = new Map(hareketler.map((m) => [m.id, m.product_id[0]]));

  // Kalem → ürün (önce kalemin kendi ürünü, yoksa oluşturulan hareketin ürünü)
  const kalemUrun = (k: number): number | undefined => {
    const kl = kalemler[k];
    return kl.resolvedProductId ?? kl.productId ?? urunByMove.get(moveIds[k]);
  };

  // Ürün bazında gruplama: her ürün için istenen lot listesi
  const gruplar = new Map<number, Array<{ lot?: number; miktar: number }>>();
  for (let k = 0; k < kalemler.length; k++) {
    const urun = kalemUrun(k);
    if (!urun || !urunHareketleri.has(urun)) continue;
    const hedefLot = lotCoz ? await lotCoz(kalemler[k], urun) : (kalemler[k].lotId ?? undefined);
    const g = gruplar.get(urun) ?? [];
    g.push({ lot: hedefLot || undefined, miktar: kalemler[k].miktar || 1 });
    gruplar.set(urun, g);
  }

  // Seri takipli ürünler (1 seri no = 1 adet). Lot takipli ürünlerde (lens) aynı lot birden fazla kaleme yazılabilir.
  const seriTakipli = new Set<number>();
  if (gruplar.size) {
    const tr = (await execute('product.product', 'read', [[...gruplar.keys()], ['id', 'tracking']], {}, companyId)) as Array<{ id: number; tracking?: string }>;
    for (const t of tr) if (t.tracking === 'serial') seriTakipli.add(t.id);
  }

  const satirlar = await satirOku();
  for (const [urun, istenen] of gruplar) {
    const mids = urunHareketleri.get(urun)!;
    const anaMove = mids[0];
    const mevcut = satirlar.filter((s) => s.move_id && mids.includes(s.move_id[0]));

    if (lotCoz) {
      // Hedef (giriş) tarafı: rezervasyon yok — her lot için bir satır
      for (let i = 0; i < istenen.length; i++) {
        const vals: Record<string, unknown> = { quantity: istenen[i].miktar };
        if (istenen[i].lot) vals.lot_id = istenen[i].lot;
        if (mevcut[i]) {
          await execute('stock.move.line', 'write', [[mevcut[i].id], vals], {}, companyId);
        } else {
          await execute('stock.move.line', 'create', [{
            ...vals, move_id: anaMove, picking_id: pickingId, product_id: urun,
            location_id: locationId, location_dest_id: locationDestId, product_uom_id: 1,
          }], {}, companyId);
        }
      }
      const fazla = mevcut.slice(istenen.length).map((s) => s.id);
      if (fazla.length) await execute('stock.move.line', 'unlink', [fazla], {}, companyId);
      continue;
    }

    // Kaynak (çıkış) tarafı: doğru lotla rezerve satırlar korunur, diğerleri silinir, eksik lotlar eklenir
    // 25.12.2026 — aynı seri no birden fazla kaleme istendiyse (ekrandan aynı lot 3 kez seçilmiş — NG/INT2/00197)
    // fazlası "herhangi bir boşta lot" sayılır; aynı lot iki satıra yazılıp kabulde "Seri numarası kullanılmaktadır" olmaz.
    const istenenLot = new Set<number>();
    const kalanIstek: Array<{ lot?: number; miktar: number; herhangi?: boolean }> = [];
    for (const x of istenen) {
      if (x.lot && istenenLot.has(x.lot) && seriTakipli.has(urun)) kalanIstek.push({ miktar: x.miktar, herhangi: true });
      else { if (x.lot) istenenLot.add(x.lot); kalanIstek.push({ ...x }); }
    }
    const tut: Array<{ id: number; miktar: number }> = [];
    const sil: number[] = [];
    const kullanilan = new Set<number>(istenenLot);
    for (const s of mevcut) {
      const lot = s.lot_id ? s.lot_id[0] : undefined;
      const idx = kalanIstek.findIndex((x) => !x.herhangi && x.lot === lot); // lotsuz ürün: lotsuz satır korunur
      if (idx >= 0) {
        tut.push({ id: s.id, miktar: kalanIstek[idx].miktar });
        kalanIstek.splice(idx, 1);
        continue;
      }
      // Herhangi bir lot isteyen kalem varsa Odoo'nun rezerve ettiği (başka kalemin istemediği) lot kullanılır
      const h = lot && !kullanilan.has(lot) ? kalanIstek.findIndex((x) => x.herhangi) : -1;
      if (h >= 0) {
        kullanilan.add(lot!);
        tut.push({ id: s.id, miktar: kalanIstek[h].miktar });
        kalanIstek.splice(h, 1);
      } else {
        sil.push(s.id);
      }
    }
    if (sil.length) await execute('stock.move.line', 'unlink', [sil], {}, companyId);
    for (const t of tut) await execute('stock.move.line', 'write', [[t.id], { quantity: t.miktar }], {}, companyId);
    if (kalanIstek.some((x) => x.herhangi)) {
      // Rezervasyondan yetmediyse kaynak lokasyonda boşta duran başka lotlar
      const q = (await execute('stock.quant', 'search_read',
        [[['product_id', '=', urun], ['location_id', '=', locationId], ['quantity', '>', 0], ['lot_id', '!=', false]]],
        { fields: ['lot_id', 'quantity', 'reserved_quantity'], limit: 500 }, companyId)) as Array<{ lot_id: [number, string]; quantity: number; reserved_quantity: number }>;
      for (const x of kalanIstek.filter((y) => y.herhangi)) {
        const bos = q.find((z) => !kullanilan.has(z.lot_id[0]) && z.reserved_quantity < z.quantity);
        if (!bos) throw new Error(`Transfer: aynı seri no birden fazla kaleme seçilmiş ve yerine konacak başka seri no yok (ürün #${urun}) — transfer durduruldu`);
        kullanilan.add(bos.lot_id[0]);
        x.lot = bos.lot_id[0];
        x.herhangi = false;
      }
    }
    for (const x of kalanIstek) {
      const vals: Record<string, unknown> = {
        move_id: anaMove, picking_id: pickingId, product_id: urun, quantity: x.miktar,
        location_id: locationId, location_dest_id: locationDestId, product_uom_id: 1,
      };
      if (x.lot) vals.lot_id = x.lot;
      await execute('stock.move.line', 'create', [vals], {}, companyId);
    }
  }

  // Doğrulama: her lotlu kalemin lotu, kendi ürününün hareketinde bir satırda olmalı
  if (!lotCoz) {
    const son = await satirOku();
    for (let k = 0; k < kalemler.length; k++) {
      const lot = kalemler[k].lotId;
      if (!lot) continue;
      const mids = urunHareketleri.get(kalemUrun(k) ?? -1) ?? [];
      const ok = son.some((s) => s.move_id && mids.includes(s.move_id[0]) && s.lot_id && s.lot_id[0] === lot);
      if (!ok) throw new Error(`Transfer satırına istenen lot (#${lot}) yazılamadı — transfer durduruldu`);
    }
    const lotSay = new Map<number, number>();
    for (const s of son) if (s.lot_id && s.product_id && seriTakipli.has(s.product_id[0])) lotSay.set(s.lot_id[0], (lotSay.get(s.lot_id[0]) ?? 0) + 1);
    const cift = [...lotSay].filter(([, n]) => n > 1);
    if (cift.length) throw new Error(`Transfer: aynı seri no (#${cift[0][0]}) birden fazla satırda — transfer durduruldu`);
  }
}
