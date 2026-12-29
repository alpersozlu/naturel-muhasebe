import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("server-only", () => ({}));
vi.mock("@/server/services/storage", () => ({ createSignedReadUrl: async () => null, downloadFromStorage: async () => Buffer.alloc(0) }));

import { corporateSummary } from "@/server/services/analytics/corporate";
import { corporatePurchaseTypeLabel, corporatePurchaseFormSchema } from "@/lib/zod-schemas/corporate-purchase";

/**
 * 23.12.2026 — Semanur Ağca'nın 10.650,00'lik alışverişi "Yönetim" altında
 * görünüyordu. Sahibi: "kurumsal alışveriş değil; ilk ayında çalışanlara
 * prim olarak kıyafet veririz — alışveriş primi". Ayrı tür: Personel primi.
 */
const dec = (n: number) => ({ toNumber: () => n });
type Row = ReturnType<typeof row>;
const row = (type: string, person: string, amount: number, date: string, is_paid = false, company: string | null = null, account_id: string | null = null) => ({
  id: `${type}-${person}-${date}`,
  type,
  company_name: company,
  person_name: person,
  gift_recipient_name: null,
  amount_try: dec(amount),
  is_paid,
  note: null,
  upload_id: null,
  account_id,
  created_at: new Date(`${date}T10:00:00.000Z`),
  daily_record: { date: new Date(`${date}T00:00:00.000Z`), store_id: "s1", store: { name: "Mavi Magusa" } },
});
type Payment = { id: string; date: string; amount: number; voided?: boolean };
type Account = { id: string; name: string; aliases: string[]; payments?: Payment[] };
/** Sahte veritabanı: üç sorguyu (hesaplar · hesapsız kurumsal · yönetim + prim) gerçek filtreleriyle taklit eder. */
const db = (rows: Row[], accounts: Account[] = []) =>
  ({
    corporateAccount: {
      findMany: async () =>
        accounts.map((a) => ({
          id: a.id,
          name: a.name,
          aliases: a.aliases,
          note: null,
          purchases: rows.filter((r) => r.account_id === a.id),
          payments: (a.payments ?? []).map((p) => ({
            id: p.id,
            date: new Date(`${p.date}T00:00:00.000Z`),
            amount: dec(p.amount),
            method: "transfer",
            note: null,
            void_note: null,
            created_by_name: "Alp",
            voided_at: p.voided ? new Date() : null,
            created_at: new Date(`${p.date}T12:00:00.000Z`),
          })),
        })),
    },
    corporatePurchase: {
      findMany: async ({ where }: { where: { type: string | { in: string[] }; daily_record?: { date: { gte: Date; lt: Date } } } }) =>
        rows
          .filter((r) => r.account_id === null)
          .filter((r) => (typeof where.type === "string" ? r.type === where.type : where.type.in.includes(r.type)))
          .filter((r) => !where.daily_record || (r.daily_record.date >= where.daily_record.date.gte && r.daily_record.date < where.daily_record.date.lt)),
    },
    maviReceipt: { findMany: async () => [] },
    store: { findMany: async () => [] },
  }) as unknown as PrismaClient;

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
    // Firma alışverişi ve borcu yalnız kurumsal kayıttan oluşur: yönetim de prim de girmez.
    expect(s.month_total).toBe(51000);
    expect(s.debt_total).toBe(51000);
    expect(s.management_month_total).toBe(5000);
    expect(s.management_year_total).toBe(7000);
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

/**
 * 29.12.2026 — sahibi: "alışveriş yaparlar ve ödemezler … orada birikmesi lazım,
 * ta ki ben ödendi olarak işaretleyeyim … ödemeleri kaydedeyim". Borç firma
 * hesabında birikir, ödeme (kısmi olabilir) düşer; yönetim alışverişi borç değildir.
 */
describe("firma hesabı — borç birikir, ödeme düşer", () => {
  const rows = [
    row("corporate", "kaan bey", 51000, "2026-09-21", false, "kanerler", "kaner"),
    // mağaza türü yanlış seçmiş (yönetim) ama hesaba bağlı: firma borcudur
    row("management", "kanerler serkan bey", 172040, "2026-10-14", false, null, "kaner"),
    row("management", "erbilek reklam doğuş erbilek", 21700, "2026-10-10", false, null, "erbilek"),
    row("corporate", "ayşe hanım", 9000, "2026-12-05", false, "tıp-iş"),
    row("management", "MERT ERSÖZLÜ", 5180, "2026-11-09"),
    row("management", "Mert ersozlu", 36500, "2026-10-15"),
  ];
  const accounts: Account[] = [
    { id: "kaner", name: "Kanerler", aliases: ["kaner"], payments: [{ id: "p1", date: "2026-10-01", amount: 30000 }, { id: "p2", date: "2026-12-10", amount: 1000, voided: true }] },
    { id: "erbilek", name: "Erbilek Reklam", aliases: ["erbilek"], payments: [{ id: "p3", date: "2026-12-29", amount: 21700 }] },
  ];

  it("hesap bakiyesi tüm zamanı kapsar; dökümde bakiye yürür", async () => {
    const s = await corporateSummary(db(rows, accounts), { year: 2026, month: 12 } as never);
    const kaner = s.accounts.find((a) => a.id === "kaner")!;
    expect(kaner.purchased).toBe(223040);
    expect(kaner.paid).toBe(30000); // iptal edilen 1.000 sayılmaz
    expect(kaner.balance).toBe(193040);
    expect(kaner.last_purchase_date).toBe("2026-10-14");
    expect(kaner.ledger.map((r) => [r.kind, r.balance])).toEqual([
      ["purchase", 51000],
      ["payment", 21000],
      ["purchase", 193040],
      ["payment", 193040],
    ]);
    const erbilek = s.accounts.find((a) => a.id === "erbilek")!;
    expect(erbilek.balance).toBe(0);
    // borcu olan üstte
    expect(s.accounts.map((a) => a.id)).toEqual(["kaner", "erbilek"]);
  });

  it("kalan borç = hesap bakiyeleri + hesaba bağlanmamış kurumsal; yönetim girmez", async () => {
    const s = await corporateSummary(db(rows, accounts), { year: 2026, month: 12 } as never);
    expect(s.unassigned.map((u) => [u.name, u.total])).toEqual([["Tıp-iş", 9000]]);
    expect(s.debt_total).toBe(193040 + 9000);
    expect(s.month_total).toBe(9000); // Aralık'ta yalnız Tıp-İş alışverişi
    expect(s.month_collected).toBe(21700); // Erbilek ödemesi; iptal edilen sayılmaz
  });

  it("yönetimde aynı kişinin farklı yazımları tek satırda toplanır", async () => {
    const s = await corporateSummary(db(rows, accounts), { year: 2026, month: 11 } as never);
    expect(s.management.map((p) => [p.name, p.month_total, p.year_total])).toEqual([["Mert Ersözlü", 5180, 41680]]);
  });
});
