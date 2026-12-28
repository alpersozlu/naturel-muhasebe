import { describe, expect, it } from "vitest";
import {
  giftVoucherCheckWaived,
  giftVoucherLockBlocker,
  giftVoucherOffSummary,
  giftVoucherOverRedeemed,
  giftVoucherSummaryMatch,
} from "@/server/services/gift-voucher/summary-match";

const LEFKOSA = "58d1f3b2-e057-4b3e-9a06-0de8474b20b0";
const OTHER = "11111111-1111-4111-8111-111111111111";

/**
 * Yalnız bu servisin kullandığı sorguları taklit eden istemci. `off`: Nebim'e
 * elle işlenen barkodlu çeklerin tutarı — `barcoded` toplamının İÇİNDEDİR.
 */
function fakePrisma(opts: { used: number | null; barcoded: number; manual: number; off?: number }) {
  return {
    storeSummary: {
      findFirst: async () =>
        opts.used === null ? null : { upload: { parsed_data_json: { gift_voucher_used: opts.used } }, period_start: null, period_end: null },
    },
    giftVoucherClaim: {
      groupBy: async () =>
        [
          { is_manual: false, _sum: { amount: { toNumber: () => opts.barcoded } }, _count: opts.barcoded > 0 ? 1 : 0 },
          { is_manual: true, _sum: { amount: { toNumber: () => opts.manual } }, _count: opts.manual > 0 ? 1 : 0 },
        ].filter((g) => g._count > 0),
      findMany: async () => (opts.off ? [{ amount: { toNumber: () => opts.off } }] : []),
    },
  } as never;
}

describe("hediye çeki ↔ mağaza özeti (sahibi, 02.12.2026)", () => {
  it("barkodsuz eski çek karşılaştırmaya girmez: özet 1.500 + barkodlu 1.500 + eski 750 → tutuyor", async () => {
    const m = await giftVoucherSummaryMatch(fakePrisma({ used: 1500, barcoded: 1500, manual: 750 }), OTHER, "2026-11-27");
    expect(m.state).toBe("match");
    expect(m.scanned_total).toBe(1500);
    expect(m.manual_total).toBe(750);
    expect(m.diff).toBe(0);
  });

  it("özette satır yok + yalnız eski çek → uyuşmazlık değil", async () => {
    const m = await giftVoucherSummaryMatch(fakePrisma({ used: 0, barcoded: 0, manual: 750 }), OTHER, "2026-11-24");
    expect(m.state).toBe("no_row");
  });

  it("barkodlu çek eksikse hâlâ uyarır", async () => {
    const m = await giftVoucherSummaryMatch(fakePrisma({ used: 4750, barcoded: 1000, manual: 0 }), OTHER, "2026-11-28");
    expect(m.state).toBe("missing");
    expect(m.diff).toBe(3750);
  });

  it("Derimod Lefkoşa 27–29.11.2026: kontrol yok; 26.11 ve 30.11 ile başka mağaza kontrol edilir", async () => {
    for (const d of ["2026-11-27", "2026-11-28", "2026-11-29"]) {
      expect((await giftVoucherSummaryMatch(fakePrisma({ used: 4750, barcoded: 0, manual: 0 }), LEFKOSA, d)).state).toBe("waived");
    }
    expect(giftVoucherCheckWaived(LEFKOSA, "2026-11-26", "2026-11-26")).toBe(false);
    expect(giftVoucherCheckWaived(LEFKOSA, "2026-11-30", "2026-11-30")).toBe(false);
    expect(giftVoucherCheckWaived(OTHER, "2026-11-28", "2026-11-28")).toBe(false);
    // Derimod Mağusa 25.11.2026: çekler ve fiş kayboldu (sahibi, 03.12.2026) — yalnız o gün.
    expect(giftVoucherCheckWaived("7ea8fe28-7cf6-4ae1-be0c-615ccea07ceb", "2026-11-25", "2026-11-25")).toBe(true);
    expect(giftVoucherCheckWaived("7ea8fe28-7cf6-4ae1-be0c-615ccea07ceb", "2026-11-26", "2026-11-26")).toBe(false);
    expect(giftVoucherCheckWaived("7ea8fe28-7cf6-4ae1-be0c-615ccea07ceb", "2026-11-24", "2026-11-24")).toBe(false);
    // Derimod Girne 01.12.2026: bir defalık, çek okutulmadan kilitlenir (sahibi, 07.12.2026) — yalnız o gün.
    const GIRNE = "84d78d60-1bfe-4317-bf02-66171030fa6a";
    expect(giftVoucherCheckWaived(GIRNE, "2026-12-01", "2026-12-01")).toBe(true);
    expect(giftVoucherCheckWaived(GIRNE, "2026-11-30", "2026-11-30")).toBe(false);
    expect(giftVoucherCheckWaived(GIRNE, "2026-12-02", "2026-12-02")).toBe(false);
    expect((await giftVoucherSummaryMatch(fakePrisma({ used: 1000, barcoded: 0, manual: 0 }), GIRNE, "2026-12-01")).state).toBe("waived");
    // birleşik özet aralığı istisna gününe değiyorsa karşılaştırılmaz
    expect(giftVoucherCheckWaived(LEFKOSA, "2026-11-29", "2026-11-30")).toBe(true);
    expect((await giftVoucherSummaryMatch(fakePrisma({ used: 4750, barcoded: 0, manual: 0 }), LEFKOSA, "2026-11-30")).state).toBe("missing");
  });

  it("kilit engeli: yalnız okutulmamış barkodlu çek engeller", async () => {
    const missing = await giftVoucherSummaryMatch(fakePrisma({ used: 4750, barcoded: 1000, manual: 500 }), OTHER, "2026-11-28");
    expect(giftVoucherLockBlocker(missing)).toBe(
      "Mağaza özetinde 4.750,00 ₺ hediye çeki var, okutulan barkodlu çek 1.000,00 ₺ — 3.750,00 ₺ okutulmamış. Çekleri Mavi Hediye Çeki kartından okutun, sonra günü kilitleyin."
    );
    // tutuyor / satır yok / fazla okutma / özet yok / istisna günü → engel değil
    const free = [
      await giftVoucherSummaryMatch(fakePrisma({ used: 1500, barcoded: 1500, manual: 750 }), OTHER, "2026-11-27"),
      await giftVoucherSummaryMatch(fakePrisma({ used: 0, barcoded: 0, manual: 750 }), OTHER, "2026-11-24"),
      await giftVoucherSummaryMatch(fakePrisma({ used: 4500, barcoded: 5000, manual: 0 }), OTHER, "2026-11-24"),
      await giftVoucherSummaryMatch(fakePrisma({ used: null, barcoded: 0, manual: 0 }), OTHER, "2026-11-24"),
      await giftVoucherSummaryMatch(fakePrisma({ used: 4750, barcoded: 0, manual: 0 }), LEFKOSA, "2026-11-28"),
    ];
    expect(free.map((m) => m.state)).toEqual(["match", "no_row", "extra", "no_summary", "waived"]);
    expect(free.map(giftVoucherLockBlocker)).toEqual([null, null, null, null, null]);
  });

  describe("Nebim'e elle işlenen çek özete yansımaz (sahibi, 24.12.2026)", () => {
    it("listede yalnız sahibinin söylediği çek var", () => {
      expect(giftVoucherOffSummary("2900528157058")).toBe(true);
      expect(giftVoucherOffSummary("2900528157059")).toBe(false);
      expect(giftVoucherOffSummary(null)).toBe(false);
    });

    it("özet 2.250 + okutulan 2.750 (500'ü elle işlenen) → tutuyor, 500 ayrı gösterilir", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 2250, barcoded: 2750, manual: 0, off: 500 }), LEFKOSA, "2026-12-24");
      expect(m.state).toBe("match");
      expect(m.scanned_total).toBe(2250);
      expect(m.off_summary_total).toBe(500);
      expect(m.off_summary_count).toBe(1);
      expect(m.diff).toBe(0);
    });

    it("günün öbür çekleri denetlenmeye devam eder: biri okutulmadıysa mağaza kilitleyemez", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 2250, barcoded: 2000, manual: 0, off: 500 }), LEFKOSA, "2026-12-24");
      expect(m.state).toBe("missing");
      expect(m.diff).toBe(750);
      expect(giftVoucherLockBlocker(m)).toContain("750,00 ₺ okutulmamış");
    });

    it("özette satır yok + yalnız elle işlenen çek → uyuşmazlık değil", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 0, barcoded: 500, manual: 0, off: 500 }), LEFKOSA, "2026-12-24");
      expect(m.state).toBe("no_row");
      expect(m.off_summary_total).toBe(500);
    });

    it("elle işlenen çek yokken eski davranış aynı: 500 fazla okutma uyarı verir", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 2250, barcoded: 2750, manual: 0 }), LEFKOSA, "2026-12-24");
      expect(m.state).toBe("extra");
      expect(m.off_summary_total).toBe(0);
    });
  });

  describe("kasada kayıtlı çekten yüksek küpür okutuldu (sahibi, 28.12.2026)", () => {
    it("listede yalnız Derimod Lefkoşa 26.12.2026 var: 250,00", () => {
      expect(giftVoucherOverRedeemed(LEFKOSA, "2026-12-26", "2026-12-26")).toBe(250);
      expect(giftVoucherOverRedeemed(LEFKOSA, "2026-12-25", "2026-12-25")).toBe(0);
      expect(giftVoucherOverRedeemed(LEFKOSA, "2026-12-27", "2026-12-27")).toBe(0);
      expect(giftVoucherOverRedeemed(OTHER, "2026-12-26", "2026-12-26")).toBe(0);
      // Birleşik günlerde aralık 26.12'yi içeriyorsa fark sayılır.
      expect(giftVoucherOverRedeemed(LEFKOSA, "2026-12-25", "2026-12-27")).toBe(250);
    });

    it("özet 13.000 + okutulan 12.750 → tutuyor, 250 ayrı gösterilir, mağaza kilitleyebilir", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 13000, barcoded: 12750, manual: 0 }), LEFKOSA, "2026-12-26");
      expect(m.state).toBe("match");
      expect(m.summary_total).toBe(13000);
      expect(m.scanned_total).toBe(12750);
      expect(m.over_redeemed_total).toBe(250);
      expect(m.diff).toBe(0);
      expect(giftVoucherLockBlocker(m)).toBeNull();
    });

    it("günün öbür çekleri denetlenmeye devam eder: bir 750'lik daha okutulmadıysa engel sürer", async () => {
      const m = await giftVoucherSummaryMatch(fakePrisma({ used: 13000, barcoded: 12000, manual: 0 }), LEFKOSA, "2026-12-26");
      expect(m.state).toBe("missing");
      expect(m.diff).toBe(750);
      expect(giftVoucherLockBlocker(m)).toContain("750,00 ₺ okutulmamış");
    });

    it("başka gün ve başka mağaza etkilenmez: 250 eksik yine engeldir", async () => {
      for (const [store, d] of [[LEFKOSA, "2026-12-27"], [OTHER, "2026-12-26"]] as const) {
        const m = await giftVoucherSummaryMatch(fakePrisma({ used: 13000, barcoded: 12750, manual: 0 }), store, d);
        expect(m.state).toBe("missing");
        expect(m.over_redeemed_total).toBe(0);
        expect(m.diff).toBe(250);
      }
    });
  });
});
