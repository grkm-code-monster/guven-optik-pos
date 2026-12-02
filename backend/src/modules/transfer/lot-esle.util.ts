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
export type LotEsleKalem = { miktar?: number; lotId?: number | null };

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
  const satirlar = (await execute(
    'stock.move.line',
    'search_read',
    [[['picking_id', '=', pickingId]]],
    { fields: ['id', 'move_id', 'product_id', 'lot_id', 'quantity'], limit: 500 },
    companyId,
  )) as Array<{ id: number; move_id?: [number, string] | false; product_id?: [number, string]; lot_id?: [number, string] | false; quantity?: number }>;

  const hareketSatirlari = new Map<number, typeof satirlar>();
  for (const s of satirlar) {
    const mid = s.move_id ? s.move_id[0] : 0;
    const l = hareketSatirlari.get(mid) ?? [];
    l.push(s);
    hareketSatirlari.set(mid, l);
  }

  const hareketler = (await execute('stock.move', 'read', [moveIds, ['id', 'product_id']], {}, companyId)) as Array<{ id: number; product_id: [number, string] }>;
  const urunByMove = new Map(hareketler.map((m) => [m.id, m.product_id[0]]));

  for (let k = 0; k < kalemler.length; k++) {
    const kalem = kalemler[k];
    const moveId = moveIds[k];
    if (!moveId) continue;
    const productId = urunByMove.get(moveId);
    if (!productId) continue;
    const miktar = kalem.miktar || 1;
    const hedefLot = lotCoz ? await lotCoz(kalem, productId) : (kalem.lotId ?? undefined);
    const mevcut = hareketSatirlari.get(moveId) ?? [];

    const uygun = mevcut.find((s) => !hedefLot || (s.lot_id && s.lot_id[0] === hedefLot));
    if (uygun && !lotCoz) {
      // Kaynak taraf: doğru lot zaten rezerve — miktarı yaz, fazlalık satırları sil
      await execute('stock.move.line', 'write', [[uygun.id], { quantity: miktar }], {}, companyId);
      const fazla = mevcut.filter((s) => s.id !== uygun.id).map((s) => s.id);
      if (fazla.length) await execute('stock.move.line', 'unlink', [fazla], {}, companyId);
      continue;
    }
    if (lotCoz && mevcut.length) {
      // Hedef (tedarikçiden giriş): rezervasyon yok — ilk satıra lot ve miktarı yaz
      const vals: Record<string, unknown> = { quantity: miktar };
      if (hedefLot) vals.lot_id = hedefLot;
      await execute('stock.move.line', 'write', [[mevcut[0].id], vals], {}, companyId);
      const fazla = mevcut.slice(1).map((s) => s.id);
      if (fazla.length) await execute('stock.move.line', 'unlink', [fazla], {}, companyId);
      continue;
    }
    // Yanlış lot rezerve edilmiş ya da satır yok: rezerve satırları kaldır, istenen lotla oluştur
    if (mevcut.length) await execute('stock.move.line', 'unlink', [mevcut.map((s) => s.id)], {}, companyId);
    const vals: Record<string, unknown> = {
      move_id: moveId,
      picking_id: pickingId,
      product_id: productId,
      quantity: miktar,
      location_id: locationId,
      location_dest_id: locationDestId,
      product_uom_id: 1,
    };
    if (hedefLot) vals.lot_id = hedefLot;
    await execute('stock.move.line', 'create', [vals], {}, companyId);
  }

  // Doğrulama: her lotlu kalemin hareketinde istenen lot olmalı
  if (!lotCoz) {
    const son = (await execute(
      'stock.move.line',
      'search_read',
      [[['picking_id', '=', pickingId]]],
      { fields: ['move_id', 'lot_id'], limit: 500 },
      companyId,
    )) as Array<{ move_id?: [number, string] | false; lot_id?: [number, string] | false }>;
    for (let k = 0; k < kalemler.length; k++) {
      const lot = kalemler[k].lotId;
      if (!lot) continue;
      const ok = son.some((s) => s.move_id && s.move_id[0] === moveIds[k] && s.lot_id && s.lot_id[0] === lot);
      if (!ok) throw new Error(`Transfer satırına istenen lot (#${lot}) yazılamadı — transfer durduruldu`);
    }
  }
}
