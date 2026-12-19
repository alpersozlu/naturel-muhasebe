import { describe, expect, it } from "vitest";
import { isGenericCustomerName, returnedShares, type ReturnLine, type SoldLine } from "@/server/services/merit/revenue";

const sale = (date: string, customer: string | null, item: string, qty = 1): SoldLine => ({ date, customer, item, qty });
const ret = (date: string, customer: string | null, item: string, qty = -1): ReturnLine => ({ date, customer, item, qty });

describe("Otel geliri — iade edilen satış satırı gelirden düşer", () => {
  it("aynı müşteri aynı ürünü sonradan iade ettiyse satır tamamen düşer", () => {
    const sold = [sale("2026-03-30", "C1", "26SFD602718|10|38"), sale("2026-03-30", "C1", "26SFD100000|10|38")];
    expect(returnedShares(sold, [ret("2026-04-01", "C1", "26SFD602718|10|38")])).toEqual([1, 0]);
  });

  it("başka müşterinin, başka bedenin ya da satıştan ÖNCEKİ iadesi sayılmaz", () => {
    const sold = [sale("2026-05-09", "C1", "A|10|38")];
    expect(returnedShares(sold, [ret("2026-05-10", "C2", "A|10|38")])).toEqual([0]);
    expect(returnedShares(sold, [ret("2026-05-10", "C1", "A|10|40")])).toEqual([0]);
    expect(returnedShares(sold, [ret("2026-05-08", "C1", "A|10|38")])).toEqual([0]);
  });

  it("aynı gün iade (değişim) sayılır", () => {
    expect(returnedShares([sale("2026-06-23", "C1", "A|1|S")], [ret("2026-06-23", "C1", "A|1|S")])).toEqual([1]);
  });

  it("değişim: iade eski satışa yazılır, yeniden alınan ikinci kez iade edilirse ikinci satışa", () => {
    // 07.05 aldı → 23.06 iade etti ve aynı ürünü yeniden aldı → 05.09 yine iade etti (ölçüm: Girne, 2026)
    const sold = [sale("2026-05-07", "C1", "A|1|S"), sale("2026-06-23", "C1", "A|1|S")];
    // ilk iade ESKİ satışındır; aynı gün yeniden alınan gelirde kalır
    expect(returnedShares(sold, [ret("2026-06-23", "C1", "A|1|S")])).toEqual([1, 0]);
    expect(returnedShares(sold, [ret("2026-09-05", "C1", "A|1|S"), ret("2026-06-23", "C1", "A|1|S")])).toEqual([1, 1]);
  });

  it("tek iade tek satışı tüketir; fazla iade başka satıra taşmaz", () => {
    const sold = [sale("2026-01-10", "C1", "A|1|S")];
    expect(returnedShares(sold, [ret("2026-01-12", "C1", "A|1|S"), ret("2026-01-13", "C1", "A|1|S")])).toEqual([1]);
  });

  it("çok adetli satırda kısmi iade oranla düşer", () => {
    expect(returnedShares([sale("2026-01-10", "C1", "A|1|S", 4)], [ret("2026-01-12", "C1", "A|1|S", -1)])).toEqual([0.25]);
  });

  it("ortak 'yabancı' müşteri kartı eşleştirilmez (anahtar null)", () => {
    expect(returnedShares([sale("2026-01-10", null, "A|1|S")], [ret("2026-01-12", null, "A|1|S")])).toEqual([0]);
    expect(isGenericCustomerName("YABANCI GİRNE")).toBe(true);
    expect(isGenericCustomerName("MAĞUSA YABANCI 2025")).toBe(true);
    expect(isGenericCustomerName("YABANCİ")).toBe(true);
    expect(isGenericCustomerName(null)).toBe(true);
    expect(isGenericCustomerName("HÜLYA BOZDAĞ")).toBe(false);
  });
});
