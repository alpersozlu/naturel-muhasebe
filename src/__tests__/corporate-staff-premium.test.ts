import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("server-only", () => ({}));

import { corporateSummary } from "@/server/services/analytics/corporate";
import { corporatePurchaseTypeLabel, corporatePurchaseFormSchema } from "@/lib/zod-schemas/corporate-purchase";

/**
 * 23.12.2026 — Semanur Ağca'nın 10.650,00'lik alışverişi "Yönetim" altında
 * görünüyordu. Sahibi: "kurumsal alışveriş değil; ilk ayında çalışanlara
 * prim olarak kıyafet veririz — alışveriş primi". Ayrı tür: Personel primi.
 */
const dec = (n: number) => ({ toNumber: () => n });
const row = (type: string, person: string, amount: number, date: string, is_paid = false, company: string | null = null) => ({
  id: `${type}-${person}-${date}`,
  type,
  company_name: company,
  person_name: person,
  gift_recipient_name: null,
  amount_try: dec(amount),
  is_paid,
  note: null,
  daily_record: { date: new Date(`${date}T00:00:00.000Z`), store: { name: "Mavi Magusa" } },
});
const db = (rows: unknown[]) =>
  ({ corporatePurchase: { findMany: async () => rows }, store: { findMany: async () => [] } }) as unknown as PrismaClient;

describe("personel primi (kıyafetle ödenen prim)", () => {
  const rows = [
    row("staff_premium", "Semanur Ağca", 10650, "2026-11-12", true),
    row("staff_premium", "Büşra Kaçmaz", 8440, "2026-11-10", true),
    row("management", "Mine Ersözlü", 5000, "2026-11-15"),
    row("management", "Mine Ersözlü", 2000, "2026-12-03", true),
    row("corporate", "kaan bey", 51000, "2026-11-20", false, "kanerler"),
  ];

  it("yönetim listesinde görünmez, kendi bölümünde kişi kişi durur", async () => {
    const s = await corporateSummary(db(rows), { year: 2026, month: 11 } as never);
    expect(s.management.map((p) => p.name)).toEqual(["Mine Ersözlü"]);
    expect(s.staff_premium.map((p) => p.name)).toEqual(["Semanur Ağca", "Büşra Kaçmaz"]);
    expect(s.staff_premium[0]!.month_total).toBe(10650);
    expect(s.staff_premium_month_total).toBe(19090);
    expect(s.staff_premium_year_total).toBe(19090);
  });

  it("üstteki toplam ve borç rakamlarına girmez", async () => {
    const s = await corporateSummary(db(rows), { year: 2026, month: 11 } as never);
    expect(s.month_total).toBe(56000); // 5.000 yönetim + 51.000 kurumsal
    expect(s.month_debt).toBe(56000);
    expect(s.year_total).toBe(58000);
    expect(s.entry_count).toBe(2);
  });

  it("alım başka aydaysa kişi yine listede, o ay 0 — ama dönem toplamına yansımaz", async () => {
    const s = await corporateSummary(db(rows), { year: 2026, month: 12 } as never);
    expect(s.staff_premium).toHaveLength(2);
    expect(s.staff_premium_month_total).toBe(0);
    expect(s.staff_premium_year_total).toBe(19090);
  });

  it("tür adları", () => {
    expect(corporatePurchaseTypeLabel("staff_premium")).toBe("Personel primi");
    expect(corporatePurchaseTypeLabel("management")).toBe("Yönetim");
    expect(corporatePurchaseTypeLabel("corporate")).toBe("Kurumsal");
    expect(corporatePurchaseFormSchema.safeParse({ type: "staff_premium", person_name: "Semanur Ağca", amount: 10650 }).success).toBe(true);
  });
});
