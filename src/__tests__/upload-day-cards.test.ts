import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * "Tek Gün" sayfası ve "Gün Birleşmesi" sihirbazı aynı kart listesini
 * (DayCards) kullanmak zorunda. Sihirbaz kartları ayrıca sayarken sonradan
 * eklenen Kurumsal Alışveriş kartı oraya girmemiş, birleştirilen günlerde
 * mağaza kurumsal alışverişi girememişti (07.12.2026).
 */
const src = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf8");

const DAY_CARDS = [
  "CorporatePurchaseCard",
  "StaffPayCard",
  "CashAdvanceCard",
  "DailyCashCard",
  "GiftVoucherCard",
  "ManualInvoiceCard",
  "MasrafFaturaCard",
  "MaviGiftVoucherCard",
  "HotelCardUpload",
  "PosFaultCard",
  "UploadCard",
];

describe("yükleme sayfası gün kartları", () => {
  const dayCards = src("components/upload/day-cards.tsx");
  const wizard = src("components/upload/merge-wizard.tsx");
  const page = src("app/[locale]/(app)/upload/page.tsx");

  it("ortak liste bütün gün kartlarını çizer", () => {
    for (const c of DAY_CARDS) expect(dayCards, c).toContain(`<${c}`);
    for (const t of ["z_report", "pos_slip", "store_summary", "bank_receipt", "cheque"]) {
      expect(dayCards, t).toContain(`type="${t}"`);
    }
  });

  it("sihirbaz ve tek gün sayfası kartları kendisi saymaz, ortak listeyi kullanır", () => {
    for (const [name, file] of [["sihirbaz", wizard], ["sayfa", page]] as const) {
      expect(file, name).toContain("<DayCards");
      for (const c of DAY_CARDS) expect(file, `${name}: ${c}`).not.toContain(`<${c}`);
    }
  });
});
