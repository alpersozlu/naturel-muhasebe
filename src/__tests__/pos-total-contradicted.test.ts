import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/anthropic", () => ({ getAnthropic: () => ({}), OCR_MODEL: "x" }));
import { totalContradicted } from "@/server/services/ocr/parsers/pos-slip";

const row = (label: string, count: number, amount: number) => ({ label, count, amount });

describe("POS toplamı doğrulanamadı (Derimod Lefkoşa 27.11.2026)", () => {
  it("tek okunan toplamı döküm satırları yalanlıyorsa çelişki", () => {
    // Sistem 209.900 okudu; döküm satırları (yanlış okunmuş) 263.980 veriyordu.
    expect(
      totalContradicted({
        net_amount: 209900,
        total_candidates: [209900],
        breakdown: [row("SATIŞ", 5, 87895), row("SATIŞ İPTAL", 0, 0), row("DEBİT SATIŞ", 5, 43160), row("DİĞER BANKA SAT-İP", 0, 94325), row("TAKSİTLİ SATIŞ", 21, 38600)],
        transaction_amounts: [],
      })
    ).toBe(true);
  });
  it("döküm toplamı tutuyorsa çelişki yok", () => {
    expect(
      totalContradicted({ net_amount: 203900, breakdown: [row("SATIŞ", 5, 87835), row("DEBİT SATIŞ", 5, 43140), row("DİĞER BANKA SATIŞ", 4, 34325), row("TAKSİTLİ SATIŞ", 2, 38600)] })
    ).toBe(false);
  });
  it("işlem listesi toplamı tutuyorsa, iade varsa, döküm tam iki katıysa ya da tek satırsa çelişki sayılmaz", () => {
    expect(totalContradicted({ net_amount: 300, breakdown: [row("SATIŞ", 1, 100), row("DEBİT", 1, 150)], transaction_amounts: [100, 150, 50] })).toBe(false);
    expect(totalContradicted({ net_amount: 900, breakdown: [row("SATIŞ", 2, 600), row("DEBİT", 1, 400), row("İADE", 1, 100)] })).toBe(false);
    expect(totalContradicted({ net_amount: 9570, breakdown: [row("PEŞİN", 3, 9570), row("KREDİ", 3, 9570)] })).toBe(false);
    expect(totalContradicted({ net_amount: 500, breakdown: [row("SATIŞ", 1, 700)] })).toBe(false);
    expect(totalContradicted({ net_amount: null, breakdown: [row("SATIŞ", 1, 700), row("DEBİT", 1, 5)] })).toBe(false);
  });
});
