import { describe, expect, it } from "vitest";
import {
  decideSecondLook,
  reconcileSectionTotal,
  SELF_CONTRADICTED,
  settleByFreshRead,
} from "@/server/services/ocr/parsers/pos-slip";

type Sec = Parameters<typeof reconcileSectionTotal>[0];

/** Derimod Lefkoşa 03.11.2026 — Yapı Kredi TechPOS "SLİP BİLGİ": 8 satır, basılı Toplam 48.040. */
function techpos(): Sec {
  const tx = [1500, 2500, 12940, 5000, 3900, 10200, 10000, 21000]; // 8. satır 2.000 iken 21.000 okundu
  return {
    net_amount: 67040,
    sales_amount: 67040,
    sales_count: 8,
    breakdown: tx.map((a, i) => ({ label: `SATIŞ ${i + 1}`, count: 1, amount: a })),
    total_candidates: [48040],
    transaction_amounts: tx,
  };
}

describe("POS slip total reconciliation", () => {
  it("işlem listesinin kopyası olan kırılım ikinci kanıt sayılmaz; basılı toplam kazanır (03.11.2026 vakası)", () => {
    const sec = techpos();
    const note = reconcileSectionTotal(sec);
    expect(sec.net_amount).toBe(48040);
    expect(sec.sales_amount).toBe(48040);
    expect(note).toContain("basılı toplam esas alındı");
    expect(note).toContain("satır 8 21000 okundu");
    expect(note).toContain("2000 olmalı");
  });

  it("kırılım yokken yalnız işlem listesi basılı toplamı ezemez", () => {
    const sec: Sec = { ...techpos(), breakdown: [] };
    reconcileSectionTotal(sec);
    expect(sec.net_amount).toBe(48040);
  });

  it("basılı toplam yanlış okunduysa gerçek kırılım + işlem listesi (iki ayrı kaynak) hâlâ kazanır (31.08.2026 vakası)", () => {
    const sec: Sec = {
      net_amount: 91610,
      sales_amount: 91610,
      sales_count: 38,
      breakdown: [
        { label: "VISA", count: 1, amount: 6700 },
        { label: "MASTER", count: 19, amount: 38149 },
        { label: "TROY", count: 17, amount: 39081 },
        { label: "DEBIT", count: 1, amount: 7600 },
      ],
      total_candidates: [91530, 91610],
      transaction_amounts: [6700, 38149, 39081, 7600, 0].filter((x) => x > 0).concat([]),
    };
    // transaction list genuinely different from the breakdown: 38 lines in the real slip; here 5 lines summing to 91530
    sec.transaction_amounts = [20000, 20000, 20000, 20000, 11530];
    reconcileSectionTotal(sec);
    expect(sec.net_amount).toBe(91530);
  });

  it("net basılı toplamla zaten aynıysa dokunmaz", () => {
    const sec: Sec = { ...techpos(), net_amount: 48040, sales_amount: 48040 };
    expect(reconcileSectionTotal(sec)).toBeNull();
    expect(sec.net_amount).toBe(48040);
  });

  it("ortak terminalde 0 işlemli bölüm (yalnız basılı genel toplam, satır yok) değişmez", () => {
    const sec: Sec = { net_amount: 0, sales_amount: 0, sales_count: 0, breakdown: [], total_candidates: [27768], transaction_amounts: [] };
    expect(reconcileSectionTotal(sec)).toBeNull();
    expect(sec.net_amount).toBe(0);
  });

  it("basılı toplam ile adetli kırılım tek rakam farklıysa karar ikinci bakışa bırakılır", () => {
    const sec: Sec = {
      net_amount: 43169.72,
      sales_amount: 43169.72,
      sales_count: 14,
      breakdown: Array.from({ length: 14 }, (_, i) => ({ label: `SATIŞ`, count: 1, amount: i === 0 ? 43159.72 - 13 * 1000 : 1000 })),
      total_candidates: [43169.72],
      transaction_amounts: [],
    };
    expect(reconcileSectionTotal(sec)).toBe("__tie__");
  });
});

/**
 * Mavi Lefkoşa 21.12.2026 — İş Bankası, NET SATIŞ 69.545,00 (SATIŞ 33.455 +
 * DEBİT 20.020 + DİĞER BANKA 15.180 + MAXİPUAN 890). İlk okuma: toplam 69.645,
 * satırlar 74.545. Büyütülmüş bakış: toplam yine 69.645, satırlar 69.545.
 */
describe("POS ikinci bakış kararı", () => {
  const incident = { printed: 69645, bdSum: 74545, newPrinted: [69645], newBd: 69545 };

  it("toplamı ile kendi satırları tek hane farklı olan bakış toplamı DOĞRULAMIŞ sayılmaz", () => {
    const d = decideSecondLook(incident);
    expect(d.why).toContain(SELF_CONTRADICTED);
    expect(d.why).not.toContain("doğruladı");
  });

  it("bakış kendi içinde tutuyorsa o değer kazanır", () => {
    const d = decideSecondLook({ printed: 69645, bdSum: 74545, newPrinted: [69545], newBd: 69545 });
    expect(d.winner).toBe(69545);
    expect(d.why).toContain("aynı");
  });

  it("satırlar alakasız bir toplam veriyorsa iki kez okunan basılı toplam kalır (27.11.2026 kuralı)", () => {
    const d = decideSecondLook({ printed: 203900, bdSum: 150000, newPrinted: [203900], newBd: 161200 });
    expect(d.winner).toBe(203900);
    expect(d.why).toContain("basılı toplamı doğruladı");
  });

  it("bakış ilk okumanın satır toplamını iki yönden destekliyorsa kırılım kazanır", () => {
    const d = decideSecondLook({ printed: 91630, bdSum: 91530, newPrinted: [91530], newBd: 91530 });
    expect(d.winner).toBe(91530);
  });
});

describe("POS taze okuma (ikinci bakış kendi içinde çeliştiğinde)", () => {
  const note = `net 69645 korundu — ikinci bakış ${SELF_CONTRADICTED}: toplam ile satırlar tek hane farklı`;
  const sec = () => ({
    bank_name: "Türkiye İş Bankası",
    net_amount: 69645 as number | null,
    sales_amount: 38455 as number | null,
    breakdown: [
      { label: "SATIŞ", count: 11, amount: 38455 },
      { label: "DEBİT SATIŞ", count: 7, amount: 20020 },
      { label: "DİĞER BANKA SATIŞ", count: 6, amount: 15180 },
      { label: "MAXİPUAN KUL.", count: 1, amount: 890 },
    ],
    total_candidates: [69645],
  });
  const fresh = (total: number, first: number) => async () => ({
    parsed_output: {
      sections: [
        {
          bank_name: "Türkiye İş Bankası",
          net_amount: total,
          breakdown: [
            { label: "SATIŞ", count: 11, amount: first },
            { label: "SATIŞ İPTAL", count: 0, amount: 0 },
            { label: "DEBİT SATIŞ", count: 7, amount: 20020 },
            { label: "DİĞER BANKA SATIŞ", count: 6, amount: 15180 },
            { label: "MAXİPUAN KUL.", count: 1, amount: 890 },
          ],
          total_candidates: [total],
        },
      ],
    },
  });

  it("taze okumada toplam = satırların toplamı ise o değer alınır", async () => {
    const s = sec();
    const unverified: string[] = [];
    const r = await settleByFreshRead(note, s, 0, fresh(69545, 33455), Date.now(), unverified);
    expect(s.net_amount).toBe(69545);
    expect(r).toContain("tuttu");
    expect(unverified).toEqual([]);
  });

  it("taze okuma da kapanmıyorsa toplam değişmez, mağazaya 'doğrulanamadı' denir", async () => {
    const s = sec();
    const unverified: string[] = [];
    await settleByFreshRead(note, s, 0, fresh(69645, 33455), Date.now(), unverified);
    expect(s.net_amount).toBe(69645);
    expect(unverified).toHaveLength(1);
    expect(unverified[0]).toContain("Türkiye İş Bankası");
  });

  it("süre bütçesi dolduysa model çağrılmaz", async () => {
    const s = sec();
    const unverified: string[] = [];
    let called = false;
    await settleByFreshRead(note, s, 0, async () => ((called = true), null), Date.now() - 40_000, unverified);
    expect(called).toBe(false);
    expect(unverified).toHaveLength(1);
  });

  it("başka sonuçlu ikinci bakışa dokunmaz", async () => {
    const s = sec();
    const unverified: string[] = [];
    const other = "net 69645 korundu — ikinci bakış basılı toplamı doğruladı";
    expect(await settleByFreshRead(other, s, 0, fresh(1, 1), Date.now(), unverified)).toBe(other);
    expect(await settleByFreshRead(null, s, 0, fresh(1, 1), Date.now(), unverified)).toBeNull();
    expect(unverified).toEqual([]);
  });
});
