/**
 * DÖVİZLİ GÜNLÜK NAKİT (sahibi, 02.12.2026).
 *
 * "Şirketin alış kurları var ve düzenli değişir. 19 Ekim'den beri 55,00 € /
 * 65,00 £. Poundu 65'ten, Euro'yu 55'ten alırız. Günlük Nakit'i TL / Euro /
 * Sterlin diye bölelim, o gün kaç TL kaç pound kaç euro varsa yazsınlar;
 * sistem verdiğim kurlarla TL karşılığını hesaplayıp toplam TL nakdi çıkarır."
 *
 * Kural: toplam nakit = TL + Σ (döviz adedi × o günün şirket alış kuru).
 * Her döviz satırının TL karşılığı AYRI ayrı kuruşa yuvarlanır, sonra toplanır
 * — mağazanın ekranda gördüğü satırların toplamı kaydedilen toplamla aynıdır.
 * Kur kayıt anında günün kaydına damgalanır (FxCashLine.rate); kur sonradan
 * değişse de kapanmış gün kendi kuruyla kalır.
 */

/** Kasada sayılabilen dövizler (TL hariç). Kur girilmemiş olan ekranda çıkmaz. */
export const FX_CASH_CURRENCIES = ["EUR", "GBP", "USD"] as const;
export type FxCashCurrency = (typeof FX_CASH_CURRENCIES)[number];

export const FX_META: Record<FxCashCurrency, { label: string; symbol: string }> = {
  EUR: { label: "Euro", symbol: "€" },
  GBP: { label: "Sterlin", symbol: "£" },
  USD: { label: "Dolar", symbol: "$" },
};

export type FxRateRow = { currency: FxCashCurrency; rate: number; valid_from: string };
export type FxCashLine = { currency: FxCashCurrency; amount: number; rate: number; try: number };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function isFxCashCurrency(c: unknown): c is FxCashCurrency {
  return typeof c === "string" && (FX_CASH_CURRENCIES as readonly string[]).includes(c);
}

/**
 * Bir günün geçerli kurları: her para biriminde valid_from ≤ gün olan en yeni
 * satır. Günden SONRA başlayan kur o güne uygulanmaz (19.10'dan önceki günde
 * döviz alanı hiç çıkmaz).
 */
export function ratesForDay(rows: FxRateRow[], dayIso: string): FxRateRow[] {
  const best = new Map<FxCashCurrency, FxRateRow>();
  for (const r of rows) {
    if (r.valid_from > dayIso) continue;
    const cur = best.get(r.currency);
    if (!cur || r.valid_from > cur.valid_from) best.set(r.currency, r);
  }
  return FX_CASH_CURRENCIES.filter((c) => best.has(c)).map((c) => best.get(c)!);
}

export function fxToTry(amount: number, rate: number): number {
  return round2(amount * rate);
}

/** TL + döviz satırları → toplam TL (kaydedilen `reported_cash_try`). */
export function cashTotalTry(tl: number, lines: Pick<FxCashLine, "try">[]): number {
  return round2(lines.reduce((s, l) => s + l.try, round2(tl)));
}

/**
 * Mağazanın yazdığı adetleri günün kuruyla satırlara çevirir. 0 / boş adet
 * satır üretmez. Kuru olmayan dövizde adet yazıldıysa `missing` döner —
 * çağıran reddeder (sistem kur uydurmaz).
 */
export function buildFxLines(
  input: { currency: FxCashCurrency; amount: number }[],
  dayRates: FxRateRow[]
): { lines: FxCashLine[]; missing: FxCashCurrency[] } {
  const lines: FxCashLine[] = [];
  const missing: FxCashCurrency[] = [];
  for (const c of FX_CASH_CURRENCIES) {
    const amount = round2(input.filter((i) => i.currency === c).reduce((s, i) => s + i.amount, 0));
    if (!(amount > 0)) continue;
    const rate = dayRates.find((r) => r.currency === c)?.rate;
    if (rate == null) {
      missing.push(c);
      continue;
    }
    lines.push({ currency: c, amount, rate, try: fxToTry(amount, rate) });
  }
  return { lines, missing };
}

/** Veritabanındaki Json'u güvenle okur (bozuk / eski biçim → boş liste). */
export function parseFxLines(raw: unknown): FxCashLine[] {
  if (!Array.isArray(raw)) return [];
  const out: FxCashLine[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const amount = Number(o.amount);
    const rate = Number(o.rate);
    const tryAmount = Number(o.try);
    if (!isFxCashCurrency(o.currency) || !Number.isFinite(amount) || !Number.isFinite(rate) || !Number.isFinite(tryAmount)) continue;
    out.push({ currency: o.currency, amount, rate, try: tryAmount });
  }
  return out;
}

const TR2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "100,00 € × 55,00 = 5.500,00 ₺" */
export function fxLineText(l: FxCashLine): string {
  return `${TR2.format(l.amount)} ${FX_META[l.currency].symbol} × ${TR2.format(l.rate)} = ${TR2.format(l.try)} ₺`;
}

/** Sayımın dökümü tek satırda: "TL 12.000,00 ₺ · 100,00 € × 55,00 = 5.500,00 ₺". Döviz yoksa null. */
export function cashBreakdownText(tl: number | null, lines: FxCashLine[]): string | null {
  if (lines.length === 0) return null;
  return [`TL ${TR2.format(tl ?? 0)} ₺`, ...lines.map(fxLineText)].join(" · ");
}
