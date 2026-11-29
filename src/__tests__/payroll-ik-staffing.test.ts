import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/services/payroll/period", () => ({ ensureLines: vi.fn(), isoDate: (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)) }));

import { partialNote, starterProfile } from "@/server/services/payroll/ik-staffing";
import { MIN_WAGE, dayPaidBase, dayRate, workedDaysInPeriod } from "@/server/services/payroll/rules";

describe("İK'dan işe alım / çıkış — brüt asgari, çalışılan gün", () => {
  test("gün ücreti 70.893 ÷ 26 = 2.726,65", () => {
    expect(dayRate(MIN_WAGE.gross)).toBe(2726.65);
  });

  test("ay ortasında başlayan: pazarsız gün × gün ücreti", () => {
    // 16 Kasım 2026 Pazartesi başladı → 16–30 Kasım, pazarlar (22, 29) hariç 13 gün
    const days = workedDaysInPeriod(2026, 11, "2026-11-16", null);
    expect(days).toBe(13);
    expect(dayPaidBase(MIN_WAGE.gross, days!)).toBe(35446.45);
  });

  test("1 hafta çalışıp ayrılan: giriş ve çıkış aynı ayda", () => {
    // 9 Kasım Pzt başladı, 14 Kasım Cmt ayrıldı → 6 gün
    const days = workedDaysInPeriod(2026, 11, "2026-11-09", "2026-11-14");
    expect(days).toBe(6);
    expect(dayPaidBase(MIN_WAGE.gross, days!)).toBe(16359.9);
  });

  test("3. haftada ayrılan (ay başından beri çalışıyor) ve sonraki aya sarkan", () => {
    expect(workedDaysInPeriod(2026, 11, "2026-10-26", "2026-11-18")).toBe(15);
    // Ekim'de başladı, Kasım'ın tamamı çalıştı → tam ay (null = tam baz)
    expect(workedDaysInPeriod(2026, 11, "2026-10-26", null)).toBe(null);
    // ayın 1'inde başlayan tam ay sayılır
    expect(workedDaysInPeriod(2026, 12, "2026-12-01", null)).toBe(null);
  });

  test("satır notu girişi, çıkışı ve hesabı yazar", () => {
    const n = partialNote({ start: "2026-11-09", end: "2026-11-14", days: 6, base: MIN_WAGE.gross, year: 2026, month: 11 });
    expect(n).toContain("işe giriş 09.11.2026");
    expect(n).toContain("çıkış 14.11.2026");
    expect(n).toContain("6 gün × 2726.65");
    expect(n).toContain("= 16359.90");
    // Ekim'de girip Kasım'da çıkan: yalnız çıkış yazılır
    expect(partialNote({ start: "2026-10-26", end: "2026-11-18", days: 15, base: MIN_WAGE.gross, year: 2026, month: 11 })).not.toContain("işe giriş");
  });

  test("prim profili markaya ve göreve göre", () => {
    expect(starterProfile("Mavi", "Satış Asistanı")).toBe("mavi_asistan");
    expect(starterProfile("Derimod", "Satış Asistanı")).toBe("deri_asistan");
    expect(starterProfile("Mavi", "Kasiyer")).toBe("none");
    expect(starterProfile("Derimod", "Depo")).toBe("none");
  });
});
