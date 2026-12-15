import { describe, it, expect } from "vitest";
import { farkLevel, farkTone } from "@/components/verification/fark-tone";

describe("fark rengi — işaret ve büyüklük", () => {
  it("fazla yeşil, eksik kırmızı; durumdan bağımsız", () => {
    expect(farkTone(3.2)).toBe(farkTone(3.18)); // ekran görüntüsündeki çelişki
    expect(farkTone(3.2)).toContain("emerald");
    expect(farkTone(-3.2)).toContain("red");
    expect(farkTone(12.76)).toContain("emerald");
    expect(farkTone(0)).toContain("emerald");
  });
  it("fark büyüdükçe basamak artar (5 / 50 / 500)", () => {
    expect([0, 0.004, 1.42, 5, 5.01, 33.17, 50, 50.01, 500, 500.01, 26444.29].map(farkLevel)).toEqual([0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 4]);
    expect(farkLevel(-33.17)).toBe(farkLevel(33.17));
  });
  it("her basamak bir öncekinden koyu: sınıflar hepsi farklı", () => {
    const plus = [1, 10, 100, 1000].map(farkTone); const minus = [-1, -10, -100, -1000].map(farkTone);
    expect(new Set(plus).size).toBe(4); expect(new Set(minus).size).toBe(4);
    expect(plus.every((c) => c.includes("emerald"))).toBe(true); expect(minus.every((c) => c.includes("red"))).toBe(true);
  });
});
