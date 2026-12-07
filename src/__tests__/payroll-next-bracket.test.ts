import { describe, expect, it } from "vitest";
import { computeCommission, type LineInput } from "@/server/services/payroll/compute";

/**
 * Prim adımında kişinin hangi orandan aldığı ve bir üst oranı yakalamak için
 * ne kadar daha ciro gerektiği görünür (sahibi, 07.12.2026). Yalnız bilgidir:
 * prim tutarını değiştirmez.
 */
const line = (over: Partial<LineInput> = {}): LineInput => ({
  base_salary: 61677,
  commission_profile: "deri_asistan",
  overtime_hours: 0,
  own_revenue_nd: null,
  own_revenue_denim: null,
  own_revenue: null,
  own_target: null,
  achievement_accepted: null,
  commission_override: null,
  commission_note: null,
  perfume_units: 0,
  garment_units: 0,
  top_seller: false,
  extra_premium: 0,
  extra_premium_note: null,
  paid_month_early: false,
  status: "active",
  ...over,
});
const STORE = { revenue: 6_133_951.38, target: 7_000_000 };

describe("bir üst dilim — oran ve eksik kalan ciro", () => {
  it("Derimod asistan: %90,2 → %1,00; %95 için 152.143,66 daha, oran %1,10", () => {
    const c = computeCommission(line({ own_revenue: 2_887_856.34, own_target: 3_200_000 }), STORE);
    expect(c.rate).toBe(0.01);
    expect(c.final).toBe(28878.56);
    expect(c.next).toEqual({ min: 0.95, rate: 0.011, rate_nd: null, rate_denim: null, missing: 152143.66 });
    expect(c.explanation.at(-1)).toBe("Bir üst dilim %95,0 → %1,10 · kendi cirosu 152.143,66 ₺ daha gerekirdi.");
  });

  it("eksik tutar kuruşa YUKARI yuvarlanır: o kadar daha satınca dilim gerçekten değişir", () => {
    const c = computeCommission(line({ own_revenue: 1_000_000.004, own_target: 1_111_111.11 }), STORE);
    const n = c.next!;
    const after = computeCommission(line({ own_revenue: 1_000_000.004 + n.missing, own_target: 1_111_111.11 }), STORE);
    expect(after.rate).toBe(n.rate);
  });

  it("en üst dilimde üst dilim yok", () => {
    const c = computeCommission(line({ own_revenue: 3_600_000, own_target: 3_200_000 }), STORE);
    expect(c.rate).toBe(0.014);
    expect(c.next).toBeNull();
  });

  it("Mavi asistan: iki oran birlikte gelir", () => {
    const c = computeCommission(
      line({ commission_profile: "mavi_asistan", own_revenue_nd: 1_605_265.5, own_revenue_denim: 660_662.46, own_target: 2_342_000 }),
      STORE
    );
    expect(c.rate_nd).toBe(0.004);
    expect(c.rate_denim).toBe(0.014);
    expect(c.next).toEqual({ min: 1, rate: null, rate_nd: 0.005, rate_denim: 0.015, missing: 76072.04 });
  });

  it("müdür: eksik tutar MAĞAZA cirosundandır; müdür yardımcısında oran × 0,75", () => {
    const m = computeCommission(line({ commission_profile: "deri_mudur" }), STORE);
    expect(m.rate).toBe(0.004); // %87,6
    expect(m.next).toEqual({ min: 0.9, rate: 0.005, rate_nd: null, rate_denim: null, missing: 166048.62 });
    const v = computeCommission(line({ commission_profile: "mavi_vice" }), { revenue: 940_000, target: 1_000_000 });
    expect(v.next?.min).toBe(0.95);
    expect(v.next?.rate).toBeCloseTo(0.0015, 10);
    expect(v.next?.missing).toBe(10000);
  });

  it("ÖZEL kabul: üst dilim kabul edilen orana göre, eksik tutar gerçek cirodan", () => {
    const c = computeCommission(line({ own_revenue: 2_887_856.34, own_target: 3_200_000, achievement_accepted: 0.95 }), STORE);
    expect(c.rate).toBe(0.011);
    expect(c.next?.min).toBe(1);
    expect(c.next?.missing).toBe(312143.66);
  });

  it("hedef yokken ve prim elle girilmişken gösterilmez", () => {
    expect(computeCommission(line({ own_revenue: 2_887_856.34 }), STORE).next).toBeNull();
    const o = computeCommission(line({ own_revenue: 2_887_856.34, own_target: 3_200_000, commission_override: 30000 }), STORE);
    expect(o.next).toBeNull();
    expect(o.explanation.some((t) => t.startsWith("Bir üst dilim"))).toBe(false);
  });
});
