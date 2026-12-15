import { describe, it, expect } from "vitest";
import { farkHex, farkLevel, farkTone, FARK_STEPS_MONTH } from "@/components/shared/fark-tone";

describe("fark rengi — işaret ve büyüklük", () => {
  it("fazla yeşil, eksik kırmızı; durumdan bağımsız", () => {
    expect(farkTone(3.2)).toBe(farkTone(3.18)); // ekran görüntüsündeki çelişki
    expect(farkTone(3.2)).toContain("emerald");
    expect(farkTone(-3.2)).toContain("red");
    expect(farkTone(12.76)).toContain("emerald");
    expect(farkTone(0)).toContain("emerald");
  });
  it("fark büyüdükçe basamak artar (5 / 50 / 500)", () => {
    expect([0, 0.004, 1.42, 5, 5.01, 33.17, 50, 50.01, 500, 500.01, 26444.29].map((v) => farkLevel(v))).toEqual([0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 4]);
    expect(farkLevel(-33.17)).toBe(farkLevel(33.17));
  });
  it("her basamak bir öncekinden koyu: sınıflar hepsi farklı", () => {
    const plus = [1, 10, 100, 1000].map((v) => farkTone(v)); const minus = [-1, -10, -100, -1000].map((v) => farkTone(v));
    expect(new Set(plus).size).toBe(4); expect(new Set(minus).size).toBe(4);
    expect(plus.every((c) => c.includes("emerald"))).toBe(true); expect(minus.every((c) => c.includes("red"))).toBe(true);
  });
  it("ay toplamı on kat büyük basamak kullanır (50 / 500 / 5.000); çubuk rengi yazıyla aynı ton", () => {
    expect([1.99, 38.27, 89.38, 151.82, 3404.55, -2787.81, -28204.97].map((v) => farkLevel(v, FARK_STEPS_MONTH))).toEqual([1, 1, 2, 2, 3, 3, 4]);
    expect(farkTone(38.27)).not.toBe(farkTone(38.27, FARK_STEPS_MONTH));
    expect(farkHex(3404.55, FARK_STEPS_MONTH)).toBe("#065f46");
    expect(farkHex(-28204.97, FARK_STEPS_MONTH)).toBe("#7f1d1d");
    expect(new Set([1, 100, 1000, 10000].map((v) => farkHex(-v, FARK_STEPS_MONTH))).size).toBe(4);
  });
});
