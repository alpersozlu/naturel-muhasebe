/**
 * Z below Visa — the hard rule: the day's total Z (Z report + manual
 * invoices) may never be lower than the card sales of the same day.
 * Card sales = the total of the POS slips the store UPLOADED (owner,
 * 01.10.2026: "look at the slips they uploaded, not the card figure in
 * Mavi's system"); the summary's card line is the bar only when no slip
 * was uploaded at all.
 *
 * Measured 2026-09-23: Mavi Girne 22.09.2026 was locked with Z 105.000,00
 * against Visa 106.486,89 — the lock gate checked that a Z existed, never
 * its amount. The Visa × 1.05 cushion when cash is present stays a
 * warning (business rule), this floor blocks.
 */
export type ZFloorShortfall = {
  combined: number;
  z_report: number;
  manual_invoice: number;
  visa: number;
  pos_total: number;
  summary_card: number;
  shortfall: number;
};

type Row = {
  z_compliance?: {
    z_report_total: number;
    manual_invoice_total: number;
    visa_total: number;
    summary_card?: number;
    hard_floor?: number;
    sales_ceiling?: number;
  };
};

export function zBelowVisa(rows: Row[]): ZFloorShortfall | null {
  const z = rows.find((r) => r.z_compliance)?.z_compliance;
  if (!z) return null;
  const combined = z.z_report_total + z.manual_invoice_total;
  const visa = z.hard_floor ?? z.visa_total;
  if (combined <= 0.005 || visa <= 0.005) return null; // no Z yet / no card sales: other gates speak
  if (combined >= visa - 1) return null; // kuruş rounding between slip and summary
  return {
    combined,
    z_report: z.z_report_total,
    manual_invoice: z.manual_invoice_total,
    visa,
    pos_total: z.visa_total,
    summary_card: z.summary_card ?? z.visa_total,
    shortfall: Math.round((visa - combined) * 100) / 100,
  };
}

/**
 * YIL SONU KURALI (sahibi, 26.12.2026: "25–31 Aralık arası toplam satış ve
 * toplam Z aynı olsun"). Bu günlerde her günün Toplam Z'si (Z raporu + El
 * Faturası) o günün toplam satışına EŞİT olmalı — eksik de fazla da olmaz.
 * Kararlar (sahibi, aynı gün): her gün ayrı ayrı (günler arası telafi yok),
 * tutmazsa mağaza günü kilitleyemez, yedi mağazanın hepsi. Yönetici, Visa
 * kuralındaki gibi, onay vererek yine de kapatabilir.
 * Pay 5,00 TL (sahibi, 30.12.2026; önce 1,00 idi): mağazalar Z'yi tam liraya
 * keser (25.12 Derimod Lefkoşa 626.216,00 ↔ 626.216,44), kart ödemeleri de
 * cihazdan fiş fiş tam lira çekilir — yuvarlama gün içinde birikir. Derimod
 * Mağusa 29.12.2026: Z 280.610,00 ↔ satış 280.608,86, fark 1,14 TL yüzünden
 * gün kilitlenemedi (kart 1,07 + nakit 0,07 yuvarlama).
 */
export const Z_EQUAL_FROM = "2026-12-25";
export const Z_EQUAL_TO = "2026-12-31";
export const Z_EQUAL_TOLERANCE_TL = 5;

/** Gün (ya da birleşik günlerin aralığı) kural dönemine giriyor mu. Tarihler YYYY-AA-GG. */
export function zMustEqualSales(startIso: string, endIso: string = startIso): boolean {
  return startIso <= Z_EQUAL_TO && endIso >= Z_EQUAL_FROM;
}

export type ZSalesMismatch = {
  combined: number;
  z_report: number;
  manual_invoice: number;
  sales: number;
  /** Toplam Z − satış: eksi = Z eksik, artı = Z fazla. */
  diff: number;
};

export function zSalesMismatch(rows: Row[], startIso: string, endIso: string = startIso): ZSalesMismatch | null {
  if (!zMustEqualSales(startIso, endIso)) return null;
  const z = rows.find((r) => r.z_compliance)?.z_compliance;
  if (!z) return null;
  const sales = z.sales_ceiling ?? 0;
  if (sales <= 0.005) return null; // özet yok / satışsız gün: başka kapılar konuşur
  const combined = z.z_report_total + z.manual_invoice_total;
  const diff = Math.round((combined - sales) * 100) / 100;
  if (Math.abs(diff) <= Z_EQUAL_TOLERANCE_TL) return null;
  return { combined, z_report: z.z_report_total, manual_invoice: z.manual_invoice_total, sales, diff };
}

const TRY = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function zEqualMessage(m: ZSalesMismatch): string {
  const head = `25–31 Aralık'ta Toplam Z, günün toplam satışına eşit olmalı — gün kapatılamaz. Toplam Z ${TRY.format(
    m.combined
  )} ₺, toplam satış ${TRY.format(m.sales)} ₺: `;
  return m.diff < 0
    ? head + `${TRY.format(-m.diff)} ₺ eksik. Kalan tutar için Z kesin ya da El Faturası ekleyin, sonra günü kilitleyin.`
    : head +
        `${TRY.format(m.diff)} ₺ fazla. Z raporunu ve El Faturalarını kontrol edin (aynı satış hem Z'de hem El Faturası'nda olabilir), sonra günü kilitleyin.`;
}

export function zFloorMessage(f: ZFloorShortfall): string {
  const basis =
    f.pos_total > 0.005
      ? `Visa (yüklenen POS fişleri toplamı) ${TRY.format(f.visa)} ₺` +
        (f.summary_card > f.pos_total + 1
          ? ` (mağaza özeti kart satışı ${TRY.format(f.summary_card)} ₺ — fişlerden ${TRY.format(
              f.summary_card - f.pos_total
            )} ₺ fazla; eksik POS fişi olabilir)`
          : "")
      : `Visa ${TRY.format(f.visa)} ₺ (POS fişi yüklenmedi — mağaza özeti kart satışı)`;
  return (
    `Z raporu Visa'nın altında — gün kapatılamaz. Toplam Z ${TRY.format(f.combined)} ₺, ` +
    `${basis}. Z en az Visa kadar olmalı: ` +
    `${TRY.format(f.shortfall)} ₺ eksik. Z raporunu kontrol edin; kartla yapılan satış ` +
    `yazar kasadan geçmediyse aradaki farkı El Faturası ile tamamlayın, sonra günü kilitleyin.`
  );
}
