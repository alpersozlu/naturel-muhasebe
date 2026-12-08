import { describe, expect, it } from "vitest";
import { dayPaidBase, dayRate, overtimeBaseFor, workedDaysInPeriod } from "@/server/services/payroll/rules";
import { lineUpdateSchema } from "@/lib/zod-schemas/payroll";
import { computeLine, type LineInput } from "@/server/services/payroll/compute";

describe("günle ödenen personel", () => {
  it("gün ücreti kuruşa yuvarlanır, baz = gün × gün ücreti", () => {
    expect(dayRate(70893)).toBe(2726.65);
    // Neçirvan Ekim 2026: 14 gün
    expect(dayPaidBase(70893, 14)).toBe(38173.1);
    expect(dayPaidBase(70893, 0)).toBe(0);
  });

  it("satır güncellemesi gün sayısını alır, gönderilmezse dokunmaz", () => {
    const id = "f6fc255f-92eb-415e-91e8-1003854f552a";
    expect(lineUpdateSchema.parse({ id, worked_days: 14 }).worked_days).toBe(14);
    expect(lineUpdateSchema.parse({ id, worked_days: null }).worked_days).toBeNull();
    expect("worked_days" in lineUpdateSchema.parse({ id })).toBe(false);
    expect(() => lineUpdateSchema.parse({ id, worked_days: 32 })).toThrow();
  });

  it("gün ücreti maaştır: Maaş adımında (Ödeme 1) ödenir, Ödeme 2'de yalnız mesai + prim kalır", () => {
    const line: LineInput = {
      base_salary: 0, commission_profile: "none", overtime_hours: 0, day_pay: dayPaidBase(70893, 14),
      own_revenue_nd: null, own_revenue_denim: null, own_revenue: null, own_target: null,
      achievement_accepted: null, commission_override: null, commission_note: null,
      perfume_units: 0, garment_units: 0, top_seller: false, extra_premium: 0, extra_premium_note: null,
      paid_month_early: false, status: "active",
    };
    const c = computeLine(line, { revenue: null, target: null }, []);
    expect(c.day_pay_amount).toBe(38173.1);
    expect(c.overtime_amount).toBe(38173.1);
    expect(c.payment1_due).toBe(38173.1);
    expect(c.payment2_due).toBe(0);
    expect(c.base_paid).toBe(false);
    expect(c.extras_total).toBe(0);

    // Necirvan Sik, Kasım 2026: 19 gün + 4 saat ek mesai. Maaş ödenince Ödeme 2'de yalnız mesai kalır.
    const nov: LineInput = { ...line, day_pay: dayPaidBase(70893, 19), overtime_hours: 4, overtime_base: 70893 };
    const before = computeLine(nov, { revenue: null, target: null }, []);
    expect(before.payment1_due).toBe(51806.35);
    expect(before.payment2_due).toBe(1363.33);
    const pay = { id: "p", kind: "payment" as const, category: "payment1", channel: "cash" as const, amount: 51806.35, entry_date: "2026-12-07", note: null, reference: null, voided_at: null, batch: null, carry_id: null };
    const after = computeLine(nov, { revenue: null, target: null }, [pay as never]);
    expect(after.payment1_due).toBe(0);
    expect(after.base_paid).toBe(true);
    expect(after.payment2_due).toBe(1363.33);

    // Eski ay (Ekim): tek nakit ödeme Ödeme 2 olarak kayıtlıydı — bakiye yine 0, maaş ödenmiş sayılır.
    const oct = computeLine(line, { revenue: null, target: null }, [{ ...pay, category: "payment2", amount: 38173.1 } as never]);
    expect(oct.payment1_due).toBe(0);
    expect(oct.payment2_due).toBe(0);
    expect(oct.base_paid).toBe(true);
  });

  it("kısmi ayda mesai saat ücreti kart bazından: ay içinde giren yarı fiyatına ödenmez", () => {
    // Elçin, Kasım 2026: 17.11'de başladı, satır bazı 12 gün × 2.726,65 = 32.719,80; kart 70.893,00
    expect(overtimeBaseFor({ paidByDay: false, workedDays: 12, cardBase: 70893 })).toBe(70893);
    expect(overtimeBaseFor({ paidByDay: true, workedDays: null, cardBase: 70893 })).toBe(70893);
    // tam ay: satır bazı kullanılır
    expect(overtimeBaseFor({ paidByDay: false, workedDays: null, cardBase: 65001.45 })).toBeUndefined();
    const line: LineInput = {
      base_salary: dayPaidBase(70893, 12), commission_profile: "none", overtime_hours: 4.5,
      overtime_base: overtimeBaseFor({ paidByDay: false, workedDays: 12, cardBase: 70893 }),
      own_revenue_nd: null, own_revenue_denim: null, own_revenue: null, own_target: null,
      achievement_accepted: null, commission_override: null, commission_note: null,
      perfume_units: 0, garment_units: 0, top_seller: false, extra_premium: 0, extra_premium_note: null,
      paid_month_early: false, status: "active",
    };
    const c = computeLine(line, { revenue: null, target: null }, []);
    expect(c.hourly_rate).toBe(340.83);
    expect(c.overtime_amount).toBe(1533.74);
    // baz verilmeseydi: 32.719,80 ÷ 208 = 157,31 → 707,89
    expect(computeLine({ ...line, overtime_base: undefined }, { revenue: null, target: null }, []).hourly_rate).toBe(157.31);
  });

  it("kısmi ay: giriş/çıkış aralığında pazarsız gün sayısı", () => {
    expect(workedDaysInPeriod(2026, 10, "2026-10-05", null)).toBe(24); // Semanur
    expect(workedDaysInPeriod(2026, 10, "2026-10-12", null)).toBe(18); // Büşra
    expect(workedDaysInPeriod(2026, 10, null, "2026-10-23")).toBe(20); // Ali: 1–23, pazar 4/11/18 hariç
    expect(workedDaysInPeriod(2026, 10, "2026-09-01", null)).toBeNull(); // tam ay
    expect(workedDaysInPeriod(2026, 10, null, null)).toBeNull();
    expect(dayPaidBase(70893, 24)).toBe(65439.6);
  });

  it("dönemden sonra işe giren / dönemden önce ayrılan o ay 0 gün çalışmıştır", () => {
    expect(workedDaysInPeriod(2026, 11, "2026-12-03", null)).toBe(0); // 3 Aralık girişi Kasım'da 24 gün sayılmaz
    expect(workedDaysInPeriod(2026, 12, "2026-11-03", "2026-11-23")).toBe(0); // 23 Kasım'da ayrılan Aralık'ta yok
    expect(workedDaysInPeriod(2026, 12, "2026-12-03", null)).toBe(25); // kendi ayında değişmedi
  });
});
