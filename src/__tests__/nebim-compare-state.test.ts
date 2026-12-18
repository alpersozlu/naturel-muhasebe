import { describe, expect, it } from "vitest";
import { awaitingSyncText, nebimCompareState, storeClock } from "@/lib/nebim-compare-state";

/**
 * 17.12.2026 — Derimod Lefkoşa: köprü 18:58'de geldi, özet 19:26'da yüklendi,
 * arada iki satış (11.799,98) yapılmıştı. Kutu "Özet, server'dan FAZLA" diye
 * uyardı; 19:58 aktarımıyla fark kendiliğinden 0,00 oldu.
 */
const SYNC_1858 = "2026-12-17T16:58:56.904Z";
const OZET_1926 = "2026-12-17T17:26:40.000Z";
const SYNC_1958 = "2026-12-17T17:58:58.073Z";

describe("Nebim ↔ özet durumu", () => {
  it("özet son aktarımdan sonra yüklendiyse fazla görünen özet uyarı değildir", () => {
    expect(nebimCompareState({ difference: -11799.98, synced_at: SYNC_1858, summary_uploaded_at: OZET_1926 })).toBe("awaiting_sync");
  });

  it("aktarım özetten sonra geldiği hâlde özet fazlaysa uyarı sürer", () => {
    expect(nebimCompareState({ difference: -11799.98, synced_at: SYNC_1958, summary_uploaded_at: OZET_1926 })).toBe("summary_high");
  });

  it("özet server'dan AZ ise aktarım saati mazeret olmaz", () => {
    expect(nebimCompareState({ difference: 5000, synced_at: SYNC_1858, summary_uploaded_at: OZET_1926 })).toBe("summary_low");
  });

  it("1 TL'ye kadar fark uyumludur", () => {
    expect(nebimCompareState({ difference: -0.6, synced_at: SYNC_1858, summary_uploaded_at: OZET_1926 })).toBe("match");
    expect(nebimCompareState({ difference: 0, synced_at: SYNC_1958, summary_uploaded_at: OZET_1926 })).toBe("match");
  });

  it("zaman bilgisi yoksa eski davranış: fazla özet uyarıdır", () => {
    expect(nebimCompareState({ difference: -300 })).toBe("summary_high");
    expect(nebimCompareState({ difference: -300, synced_at: SYNC_1858, summary_uploaded_at: null })).toBe("summary_high");
  });

  it("saatler mağazanın saatiyle (Kıbrıs) yazılır", () => {
    expect(storeClock(SYNC_1858)).toBe("18:58");
    expect(storeClock(null)).toBeNull();
    expect(awaitingSyncText({ difference: -1, synced_at: SYNC_1858, summary_uploaded_at: OZET_1926 })).toContain(
      "son aktarımı 18:58, özetin yüklenmesi 19:26"
    );
  });

  it("iki an ayrı günlerdeyse gün de yazılır", () => {
    const t = awaitingSyncText({ difference: -1, synced_at: "2026-12-16T20:58:00.000Z", summary_uploaded_at: "2026-12-17T07:10:00.000Z" });
    expect(t).toContain("16.12 22:58");
    expect(t).toContain("17.12 09:10");
  });
});
