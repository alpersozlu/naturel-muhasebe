import { describe, expect, it } from "vitest";
import { kiraPeriod } from "@/lib/masraf/kira-period";

describe("kiraPeriod — kira faturası hangi aya yazılır", () => {
  it("yazıda ay yoksa belgenin ayı", () => {
    expect(kiraPeriod(2026, 11, null)).toEqual({ year: 2026, month: 11 });
  });
  it("aynı ay: Kasım'da kesilen Kasım ortak katkısı", () => {
    expect(kiraPeriod(2026, 11, 11)).toEqual({ year: 2026, month: 11 });
  });
  it("Aralık faturasında Kasım'ın kirası", () => {
    expect(kiraPeriod(2026, 12, 11)).toEqual({ year: 2026, month: 11 });
  });
  it("Ekim'de kesilen Eylül ciro kirası", () => {
    expect(kiraPeriod(2026, 10, 9)).toEqual({ year: 2026, month: 9 });
  });
  it("Ocak'ta kesilen Aralık kirası ÖNCEKİ yılın Aralık'ıdır", () => {
    expect(kiraPeriod(2027, 1, 12)).toEqual({ year: 2026, month: 12 });
  });
  it("Şubat'ta ödenen Aralık kirası da önceki yıl", () => {
    expect(kiraPeriod(2026, 2, 12)).toEqual({ year: 2025, month: 12 });
  });
  it("aylar sonra gelen fatura aynı yılın geçmiş ayı", () => {
    expect(kiraPeriod(2026, 10, 2)).toEqual({ year: 2026, month: 2 });
  });
  it("peşin: Aralık'ta kesilen Ocak faturası ertesi yıl", () => {
    expect(kiraPeriod(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
  });
  it("peşin: Kasım sonunda kesilen Aralık faturası aynı yıl", () => {
    expect(kiraPeriod(2026, 11, 12)).toEqual({ year: 2026, month: 12 });
  });
});
