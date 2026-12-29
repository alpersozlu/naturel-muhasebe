import { describe, expect, it } from "vitest";
import { buildLedger, cleanAliases, matchAccount, normalizeName } from "@/lib/corporate/accounts";

describe("firma hesabı — ad eşleştirme", () => {
  it("Türkçe harf ve büyük-küçük farkı adı ayırmaz", () => {
    expect(normalizeName("MERT ERSÖZLÜ")).toBe("mert ersozlu");
    expect(normalizeName("Mert ersozlu")).toBe("mert ersozlu");
    expect(normalizeName("DOĞUŞ ERBİLEK")).toBe("dogus erbilek");
    expect(normalizeName("Kanerler (Satı Hanım)")).toBe("kanerler sati hanim");
  });

  const accounts = [
    { id: "kaner", aliases: ["kaner"] },
    { id: "orhan", aliases: ["orhan sevket"] },
    { id: "erbilek", aliases: ["erbilek"] },
  ];

  it("mağazanın yazdığı farklı adlar aynı hesaba düşer", () => {
    expect(matchAccount(["kanerler", "kaan bey"], accounts)).toBe("kaner");
    expect(matchAccount([null, "kanerler serkan bey"], accounts)).toBe("kaner");
    expect(matchAccount([null, "kanerler (satı hanım abdullah bey)"], accounts)).toBe("kaner");
    expect(matchAccount([null, "orhan şevket grubu"], accounts)).toBe("orhan");
    expect(matchAccount([null, "erbilek reklam doğuş erbilek"], accounts)).toBe("erbilek");
  });

  it("yönetim alışverişi hiçbir hesaba düşmez", () => {
    expect(matchAccount([null, "mert ersözlü"], accounts)).toBeNull();
    expect(matchAccount([null, ""], accounts)).toBeNull();
  });

  it("sözcük kelimenin başında aranır, ortasında değil", () => {
    expect(matchAccount([null, "halil bey"], [{ id: "a", aliases: ["ali"] }])).toBeNull();
    expect(matchAccount([null, "ali bey"], [{ id: "a", aliases: ["ali"] }])).toBe("a");
  });

  it("iki hesap aynı güçte tutarsa seçim yapılmaz; daha uzun sözcük kazanır", () => {
    expect(matchAccount([null, "kaner erbilek"], [{ id: "a", aliases: ["kaner"] }, { id: "b", aliases: ["erbil"] }])).toBeNull();
    expect(matchAccount([null, "kaner cipro"], [{ id: "a", aliases: ["kaner"] }, { id: "b", aliases: ["kaner cipro"] }])).toBe("b");
  });

  it("eşleşme sözcükleri temizlenir: kısa ve tekrar edenler atılır", () => {
    expect(cleanAliases(["Kaner", " KANER ", "ab", "Orhan Şevket"])).toEqual(["kaner", "orhan sevket"]);
  });
});

describe("firma hesabı — döküm ve bakiye", () => {
  const buy = (id: string, date: string, amount: number) => ({
    id, date, amount, store_name: "Mavi Lefkosa", person_name: "x", company_name: null, gift_recipient_name: null, note: null, has_receipt: true,
  });
  const pay = (id: string, date: string, amount: number, voided = false) => ({
    id, date, amount, method: "transfer", note: null, created_by_name: null, voided,
  });

  it("borç birikir, kısmi ödeme düşer, bakiye her satırda yürür", () => {
    const l = buildLedger([buy("a", "2026-09-21", 51000), buy("b", "2026-10-14", 172040)], [pay("p", "2026-10-01", 30000)]);
    expect(l.rows.map((r) => [r.kind, r.balance])).toEqual([
      ["purchase", 51000],
      ["payment", 21000],
      ["purchase", 193040],
    ]);
    expect(l.purchased).toBe(223040);
    expect(l.paid).toBe(30000);
    expect(l.balance).toBe(193040);
  });

  it("aynı gün önce alışveriş, sonra ödeme gelir", () => {
    const l = buildLedger([buy("a", "2026-10-10", 21700)], [pay("p", "2026-10-10", 21700)]);
    expect(l.rows.map((r) => r.kind)).toEqual(["purchase", "payment"]);
    expect(l.balance).toBe(0);
  });

  it("iptal edilen ödeme dökümde görünür ama bakiyeyi değiştirmez", () => {
    const l = buildLedger([buy("a", "2026-10-10", 1000)], [pay("p", "2026-10-11", 400, true), pay("q", "2026-10-12", 250)]);
    expect(l.paid).toBe(250);
    expect(l.balance).toBe(750);
    expect(l.rows[1].balance).toBe(1000);
  });

  it("fazla ödeme eksi bakiye verir; kuruş birikmez", () => {
    const l = buildLedger([buy("a", "2026-11-18", 144304.88)], [pay("p", "2026-12-01", 144304.88), pay("q", "2026-12-02", 0.1)]);
    expect(l.balance).toBe(-0.1);
  });
});
