import { describe, expect, it } from "vitest";
import { cashEntryShape, mergePrimNote } from "@/server/services/payroll/cash-link";

describe("kasadan prim/ödül (30.11.2026)", () => {
  it("prim → Ödeme 2 nakit ödeme; avans → avans; tür boşsa avans (eski kayıt)", () => {
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", description: "1. BASAMAK ÖDÜL", pay_kind: "prim" })).toEqual({
      kind: "payment", category: "payment2",
      note: "Kasadan nakit prim/ödül (Mavi Girne) — 1. BASAMAK ÖDÜL",
      reference: "DocuFlow kasa primi",
    });
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", pay_kind: "advance" }).kind).toBe("advance");
    expect(cashEntryShape({ category: "bonus", storeName: "Mavi Girne", pay_kind: null }).kind).toBe("advance");
    // Maaş kategorisinde tür önemsiz
    expect(cashEntryShape({ category: "salary", storeName: "X", pay_kind: "prim" }).category).toBe("single");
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
