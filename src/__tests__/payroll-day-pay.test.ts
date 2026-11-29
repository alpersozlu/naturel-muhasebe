import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { dayPayNote, mergeDayPayNote } from "@/server/services/payroll/day-pay";

describe("kasadan günlük ödeme — satır notu", () => {
  it("gün × (baz ÷ 26) yazar", () => {
    expect(dayPayNote(6, 70893)).toBe(
      "Kasadan günlük ödeme: 6 gün × 2.726,65 (baz 70.893,00 ÷ 26) = 16.359,90 ₺ (Yükle ve Analiz)."
    );
    expect(dayPayNote(5.5, 70893)).toContain("5,5 gün");
  });

  it("eski günlük ödeme parçasını değiştirir, diğer notları korur", () => {
    const first = mergeDayPayNote("Kısmi ay (işe giriş 03.11): 23 gün", dayPayNote(3, 70893));
    expect(first).toBe("Kısmi ay (işe giriş 03.11): 23 gün · " + dayPayNote(3, 70893));
    const second = mergeDayPayNote(first, dayPayNote(6, 70893));
    expect(second).toBe("Kısmi ay (işe giriş 03.11): 23 gün · " + dayPayNote(6, 70893));
    expect(mergeDayPayNote(second, null)).toBe("Kısmi ay (işe giriş 03.11): 23 gün");
    expect(mergeDayPayNote(dayPayNote(1, 70893), null)).toBeNull();
  });
});
