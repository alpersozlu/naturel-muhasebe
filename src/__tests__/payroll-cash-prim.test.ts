import { describe, expect, it } from "vitest";
import { cashEntryShape, isCashAward, mergePrimNote } from "@/server/services/payroll/cash-link";
import { CASH_PRIM_REFERENCE, computeLine, type EntryLike, type LineInput } from "@/server/services/payroll/compute";

describe("kasadan prim ve ödül ayrı (30.11 + 11.12.2026)", () => {
  it("prim → Ödeme 2 nakit; ödül → Ödeme 2 nakit + ek prim; avans → avans; tür boşsa avans (eski kayıt)", () => {
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", description: "Kasım primi", pay_kind: "prim" })).toEqual({
      kind: "payment", category: "payment2",
      note: "Kasadan nakit prim (Mavi Girne) — Kasım primi",
      reference: CASH_PRIM_REFERENCE,
    });
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", description: "1. BASAMAK ÖDÜL", pay_kind: "odul" })).toEqual({
      kind: "payment", category: "payment2",
      note: "Kasadan nakit ödül (Mavi Girne) — 1. BASAMAK ÖDÜL",
      reference: "DocuFlow kasa ödülü",
    });
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", pay_kind: "advance" }).kind).toBe("advance");
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", pay_kind: null }).kind).toBe("advance");
    // Maaş kategorisinde tür önemsiz
    expect(cashEntryShape({ category: "salary", storeName: "X", pay_kind: "prim" }).category).toBe("single");
  });

  it("yalnız ödül ek prime yazılır; prim yazılmaz", () => {
    expect(isCashAward({ category: "bonus", pay_kind: "odul" })).toBe(true);
    expect(isCashAward({ category: "bonus", pay_kind: "prim" })).toBe(false);
    expect(isCashAward({ category: "bonus", pay_kind: "advance" })).toBe(false);
    expect(isCashAward({ category: "salary", pay_kind: "odul" })).toBe(false);
  });

  it("ek prim notu: satır eklenir, kural cümlesi tek kez ve sonda; silinince ikisi de gider, diğer notlar kalır", () => {
    const a = "Kasadan ödül 18.11 1.000,00 ₺ — 1. BASAMAK [k:aaaaaaaa]";
    const b = "Kasadan ödül 25.11 2.000,00 ₺ — denim [k:bbbbbbbb]";
    const n1 = mergePrimNote("Eylül hedef primi", a, null)!;
    expect(n1.split(" · ")).toEqual(["Eylül hedef primi", a, expect.stringMatching(/^Ay sonu ödül toplamı/)]);
    const n2 = mergePrimNote(n1, b, null)!;
    expect(n2.split(" · ").filter((x) => x.startsWith("Ay sonu")).length).toBe(1);
    expect(n2.split(" · ").at(-1)).toMatch(/^Ay sonu/);
    const n3 = mergePrimNote(n2, null, "aaaaaaaa-1111")!;
    expect(n3).not.toContain("[k:aaaaaaaa]");
    expect(n3).toContain("[k:bbbbbbbb]");
    expect(mergePrimNote(mergePrimNote(n3, null, "bbbbbbbb-2222"), null, null)).toBe("Eylül hedef primi");
    expect(mergePrimNote(null, null, "zzzzzzzz")).toBeNull();
  });
});

describe("kasadan prim ön ödemesi maaşı küçültmez (11.12.2026)", () => {
  const line: LineInput = {
    base_salary: 60_000,
    commission_profile: "none",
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
  };
  const store = { revenue: null, target: null };
  const pay = (over: Partial<EntryLike>): EntryLike => ({
    id: Math.random().toString(36).slice(2),
    kind: "payment",
    category: "payment2",
    channel: "cash",
    entry_date: "2026-12-10",
    amount: 5_000,
    note: null,
    reference: CASH_PRIM_REFERENCE,
    voided_at: null,
    batch: null,
    carry_id: null,
    ...over,
  });

  it("prim hesaplanmadan kasadan ödenen prim: maaş tam kalır, bilgi notu çıkar", () => {
    const c = computeLine(line, store, [pay({})]);
    expect(c.payment1_due).toBe(60_000);
    expect(c.payment2_due).toBe(0);
    expect(c.flags.some((f) => f.code === "prim_prepaid")).toBe(true);
  });

  it("prim hesaplanınca kasadan ödenen ondan düşer", () => {
    const c = computeLine({ ...line, extra_premium: 12_000, extra_premium_note: "prim" }, store, [pay({})]);
    expect(c.payment1_due).toBe(60_000);
    expect(c.payment2_due).toBe(7_000);
    expect(c.flags.some((f) => f.code === "prim_prepaid")).toBe(false);
  });

  it("kasa primi olmayan Ödeme 2 fazlası eskisi gibi maaştan düşer", () => {
    const c = computeLine(line, store, [pay({ reference: null })]);
    expect(c.payment1_due).toBe(55_000);
  });
});
