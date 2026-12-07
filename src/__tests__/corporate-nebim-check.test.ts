import { describe, expect, it } from "vitest";
import { matchCorporateToInvoices } from "@/server/services/nebim/corporate-check";

const inv = (ref: string, name: string | null, net: number) => ({ invoice_ref: ref, customer_name: name, net, date: "2026-10-15" });

describe("Derimod kurumsal alışveriş ↔ Nebim fişi", () => {
  it("Mert Ersözlü 36.500 = iki fişin net toplamı (26.000 + 10.500)", () => {
    const r = matchCorporateToInvoices({ person_name: "Mert ersozlu", company_name: null, amount_try: 36_500 }, [inv("1-R-7-94725", "MERT ERSÖZLÜ", 26_000), inv("1-R-7-94730", "MERT ERSÖZLÜ", 10_500), inv("1-R-7-94736", "SİNEM D.", 4_999.99)]);
    expect(r.status).toBe("match");
    expect(r.invoice_refs).toEqual(["1-R-7-94725", "1-R-7-94730"]);
  });
  it("Mine Ersözlü 12.692 ↔ 12.691,98 (kuruş toleransı)", () => {
    const r = matchCorporateToInvoices({ person_name: "Mine Ersözlü", company_name: null, amount_try: 12_692 }, [inv("1-R-7-94587", "MİNE ERSÖZLÜ", 12_691.98)]);
    expect(r.status).toBe("match");
  });
  it("isim var tutar tutmuyor → amount_mismatch; alt küme tutuyorsa match", () => {
    const r = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 30_000 }, [inv("a", "MERT ERSÖZLÜ", 26_000), inv("b", "MERT ERSÖZLÜ", 10_500)]);
    expect(r.status).toBe("amount_mismatch");
    expect(r.nebim_net).toBe(36_500);
    const s = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 26_000 }, [inv("a", "MERT ERSÖZLÜ", 26_000), inv("b", "MERT ERSÖZLÜ", 10_500)]);
    expect(s.status).toBe("match");
    expect(s.invoice_refs).toEqual(["a"]);
  });
  it("isim yok → not_found; aynı tutarda isimsiz fiş ipucu", () => {
    const r = matchCorporateToInvoices({ person_name: "Kaner Ltd", company_name: "Kaner", amount_try: 5_000 }, [inv("x", null, 5_000), inv("y", "AYŞE", 7_000)]);
    expect(r.status).toBe("not_found");
    expect(r.amount_only_ref).toBe("x");
  });
  it("hediye: alışverişi Mert yaptı, Nebim'de satış ILGIM ÖZTÜRK adına (06.12.2026 Lefkoşa)", () => {
    const invs = [inv("1-R-7-97781", "ILGIM ÖZTÜRK", 9_999.99), inv("1-R-7-97838", "CEMAL SERPEK", 9_999.99)];
    const without = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 10_000 }, invs);
    expect(without.status).toBe("not_found");
    const r = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 10_000, gift_recipient_name: "ılgım öztürk" }, invs);
    expect(r.status).toBe("match");
    expect(r.invoice_refs).toEqual(["1-R-7-97781"]);
    expect(r.customer_name).toBe("ILGIM ÖZTÜRK");
    expect(r.via_gift_recipient).toBe(true);
  });
  it("hediye: aynı gün Mert'in kendi fişi de varsa hediye fişiyle karışmaz", () => {
    const invs = [inv("a", "MERT ERSÖZLÜ", 26_000), inv("b", "ILGIM ÖZTÜRK", 10_000)];
    const gift = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 10_000, gift_recipient_name: "Ilgım Öztürk" }, invs);
    expect(gift.invoice_refs).toEqual(["b"]);
    const own = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 26_000 }, invs);
    expect(own.invoice_refs).toEqual(["a"]);
  });
  it("hediye: hediye edilenin fişi var ama tutar tutmuyor → amount_mismatch (onun adıyla)", () => {
    const r = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 10_000, gift_recipient_name: "Ilgım Öztürk" }, [inv("b", "ILGIM ÖZTÜRK", 7_500)]);
    expect(r.status).toBe("amount_mismatch");
    expect(r.customer_name).toBe("ILGIM ÖZTÜRK");
    expect(r.nebim_net).toBe(7_500);
  });
  it("hediye: hediye edilenin fişi yok → alışverişi yapanın adına bakılır", () => {
    const r = matchCorporateToInvoices({ person_name: "Mert Ersözlü", company_name: null, amount_try: 10_000, gift_recipient_name: "Ilgım Öztürk" }, [inv("a", "MERT ERSÖZLÜ", 10_000)]);
    expect(r.status).toBe("match");
    expect(r.via_gift_recipient).toBeUndefined();
  });
});
