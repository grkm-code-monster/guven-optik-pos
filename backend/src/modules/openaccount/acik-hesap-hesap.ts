/**
 * 26.12.2026 — Açık hesap kalan borcunun TEK hesabı (önceden 7 ayrı kopya vardı).
 *
 * Borç      = satışın OPEN_ACCOUNT ödemeleri toplamı
 * Tahsilat  = acikHesapTahsilati = true olan ödemeler (Açık Hesap ekranından "Ödeme Gir" / "Toplu Ödeme Gir")
 * Kalan     = Borç − Tahsilat (0'ın altına düşmez)
 *
 * Saat sırasına BAKILMAZ: satışta (kasada) alınan peşinat, kart, SGK vb. işaretsizdir ve borcu
 * kapatmaz — tarih/ödeme düzeltmesi saatleri kaydırsa bile sonuç değişmez.
 * (Önceki kural "açık hesaptan sonra gelen ödeme = tahsilat" idi; tarih düzeltmesinde peşinat
 * açık hesaptan sonraya düşünce borçtan ikinci kez düşülüyordu — GVNS-20261216-GVN6-00003.)
 */
export type AcikHesapOdeme = {
  paymentType: string;
  grossAmount: unknown;
  createdAt: Date | string;
  acikHesapTahsilati?: boolean | null;
};

export type AcikHesapDurumu = {
  /** Açık hesaba yazılan toplam borç */
  toplam: number;
  /** Bu borca girilen tahsilatlar toplamı */
  odenen: number;
  /** Kalan borç */
  kalan: number;
  /** İlk açık hesap kaydının anı */
  ilk: Date | null;
  /** Son tahsilatın anı */
  sonOdeme: Date | null;
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const sayi = (v: unknown) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const an = (d: Date | string) => (d instanceof Date ? d : new Date(d));

export function acikHesapDurumu(pays: AcikHesapOdeme[]): AcikHesapDurumu {
  const acik = pays.filter((p) => p.paymentType === 'OPEN_ACCOUNT');
  const toplam = r2(acik.reduce((a, p) => a + sayi(p.grossAmount), 0));
  if (!toplam) return { toplam: 0, odenen: 0, kalan: 0, ilk: null, sonOdeme: null };
  const ilk = new Date(Math.min(...acik.map((p) => an(p.createdAt).getTime())));
  const tahsilatlar = pays.filter((p) => p.paymentType !== 'OPEN_ACCOUNT' && p.acikHesapTahsilati === true);
  const odenen = r2(tahsilatlar.reduce((a, p) => a + sayi(p.grossAmount), 0));
  const sonOdeme = tahsilatlar.length ? new Date(Math.max(...tahsilatlar.map((p) => an(p.createdAt).getTime()))) : null;
  return { toplam, odenen, kalan: Math.max(0, r2(toplam - odenen)), ilk, sonOdeme };
}

export function acikHesapKalani(pays: AcikHesapOdeme[]): number {
  return acikHesapDurumu(pays).kalan;
}
