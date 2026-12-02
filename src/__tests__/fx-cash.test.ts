import { describe, expect, it } from "vitest";
import {
  buildFxLines,
  cashBreakdownText,
  cashTotalTry,
  parseFxLines,
  ratesForDay,
  type FxRateRow,
} from "@/lib/fx-cash";
import { setReportedCashSchema } from "@/lib/zod-schemas/verification";

const RATES: FxRateRow[] = [
  { currency: "EUR", rate: 55, valid_from: "2026-10-19" },
  { currency: "GBP", rate: 65, valid_from: "2026-10-19" },
];

describe("dövizli günlük nakit (sahibi, 02.12.2026)", () => {
  it("sahibinin kurları: Euro 55, Sterlin 65 — toplam TL nakit", () => {
    const day = ratesForDay(RATES, "2026-12-02");
    const { lines, missing } = buildFxLines(
      [
        { currency: "EUR", amount: 100 },
        { currency: "GBP", amount: 250 },
      ],
      day
    );
    expect(missing).toEqual([]);
    expect(lines).toEqual([
      { currency: "EUR", amount: 100, rate: 55, try: 5500 },
      { currency: "GBP", amount: 250, rate: 65, try: 16250 },
    ]);
    expect(cashTotalTry(12000, lines)).toBe(33750);
    expect(cashBreakdownText(12000, lines)).toBe(
      "TL 12.000,00 ₺ · 100,00 € × 55,00 = 5.500,00 ₺ · 250,00 £ × 65,00 = 16.250,00 ₺"
    );
  });

  it("kur 19.10'da başlar: önceki günde döviz alanı yok; başlangıç günü dahil", () => {
    expect(ratesForDay(RATES, "2026-10-18")).toEqual([]);
    expect(ratesForDay(RATES, "2026-10-19").map((r) => r.currency)).toEqual(["EUR", "GBP"]);
  });

  it("kur değişince: eski gün eski kurla, yeni gün yeni kurla", () => {
    const rows: FxRateRow[] = [...RATES, { currency: "EUR", rate: 57.5, valid_from: "2026-12-10" }];
    expect(ratesForDay(rows, "2026-12-09").find((r) => r.currency === "EUR")?.rate).toBe(55);
    expect(ratesForDay(rows, "2026-12-10").find((r) => r.currency === "EUR")?.rate).toBe(57.5);
    expect(ratesForDay(rows, "2026-12-10").find((r) => r.currency === "GBP")?.rate).toBe(65);
  });

  it("kuru olmayan döviz reddedilir (sistem kur uydurmaz); 0 adet satır üretmez", () => {
    const day = ratesForDay(RATES, "2026-12-02");
    expect(buildFxLines([{ currency: "USD", amount: 50 }], day)).toEqual({ lines: [], missing: ["USD"] });
    expect(buildFxLines([{ currency: "EUR", amount: 0 }, { currency: "USD", amount: 0 }], day)).toEqual({ lines: [], missing: [] });
  });

  it("kuruş: her döviz satırı ayrı yuvarlanır, toplam satırların toplamıdır", () => {
    const { lines } = buildFxLines(
      [{ currency: "EUR", amount: 12.35 }, { currency: "GBP", amount: 7.77 }],
      [
        { currency: "EUR", rate: 55.25, valid_from: "2026-01-01" },
        { currency: "GBP", rate: 65.15, valid_from: "2026-01-01" },
      ]
    );
    expect(lines.map((l) => l.try)).toEqual([682.34, 506.22]);
    expect(cashTotalTry(0.1, lines)).toBe(1188.66);
  });

  it("yalnız TL: döküm yok, toplam = TL (eski davranış)", () => {
    expect(cashTotalTry(48208.91, [])).toBe(48208.91);
    expect(cashBreakdownText(48208.91, [])).toBeNull();
    expect(cashBreakdownText(null, parseFxLines(null))).toBeNull();
  });

  it("bozuk kayıt güvenle okunur", () => {
    expect(parseFxLines([{ currency: "XXX", amount: 1, rate: 1, try: 1 }, "x", null, { currency: "EUR", amount: 5, rate: 55, try: 275 }])).toEqual([
      { currency: "EUR", amount: 5, rate: 55, try: 275 },
    ]);
  });

  it("kayıt şeması: fx isteğe bağlı (eski istemci çalışır), kur istemciden alınmaz", () => {
    const base = { store_id: "3f2b1c9e-8a44-4f55-9d0e-1c2b3a4d5e6f", date: "2026-12-02", amount: 1000 };
    expect(setReportedCashSchema.safeParse(base).success).toBe(true);
    const withFx = setReportedCashSchema.parse({ ...base, fx: [{ currency: "EUR", amount: 10, rate: 999 }] });
    expect(withFx.fx).toEqual([{ currency: "EUR", amount: 10 }]);
    expect(setReportedCashSchema.safeParse({ ...base, fx: [{ currency: "CHF", amount: 10 }] }).success).toBe(false);
  });
});
