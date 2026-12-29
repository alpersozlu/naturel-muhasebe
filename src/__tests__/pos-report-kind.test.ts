import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { classifyPosReport, isPosReportKindRefusal, POS_GROUP_REPORT_MESSAGE, POS_INTERIM_MESSAGE } from "@/lib/pos-report-kind";
import { mentionsMaxipuan } from "@/lib/bank-names";

/**
 * 29.12.2026 — sahibi, Derimod Girne 17.12.2026 POS fişi için: "hem CardPlus
 * değil Maximum'dur yani İş Bankası, hem de grup raporu yazıyor, gün sonu
 * mutabakatı yazması gerek". Fiş CardPlus / gün sonu diye kabul edilmişti.
 */
describe("POS slibi günü kapatıyor mu", () => {
  it("İş Bankası GRUP RAPORU, kapanış satırı yoksa gün sonu değildir", () => {
    // Derimod Girne 17.12.2026 — canlıdaki okuma
    expect(classifyPosReport({ title_text: "GRUP RAPORU | RAPOR SONU", interim_marker: null, day_end_marker: null, report_kind: "gun_sonu" })).toBe("group_report");
    // Mavi Girne 25.09 / 01.10.2026 — "RAPOR SONU" kapanış sayılmaz
    expect(classifyPosReport({ title_text: "GRUP RAPORU (AYRINTILI) | RAPOR SONU", day_end_marker: "RAPOR SONU", report_kind: "gun_sonu" })).toBe("group_report");
  });

  it("GRUP RAPORU (AYRINTILI) + GÜNSONU MUTABAKATI gerçek kapanıştır", () => {
    expect(classifyPosReport({ title_text: "GRUP RAPORU (AYRINTILI) | RAPOR SONU", day_end_marker: "GÜNSONU MUTABAKATI", report_kind: "gun_sonu" })).toBe("day_end");
    expect(classifyPosReport({ title_text: "GRUP RAPORU (AYRINTILI) | GÜNSONU MUTABAKATI TOPLAMLAR TUTUYOR | RAPOR SONU", day_end_marker: "", report_kind: "ara_rapor" })).toBe("day_end");
    expect(classifyPosReport({ title_text: "GUNSONU MUTABAKATI | RAPOR SONU", day_end_marker: "GUNSONU MUTABAKATI" })).toBe("day_end");
  });

  it("öbür bankaların kapanışları eskisi gibi kabul edilir", () => {
    expect(classifyPosReport({ title_text: "KOOPBANK GRUP KAPAMA RAPORU | GRUP KAPAMA BAŞARILI", day_end_marker: "Yukarıdaki Toplam Üye İşyeri Hesabına Alacak Kaydedilecektir" })).toBe("day_end");
    expect(classifyPosReport({ title_text: "PARAMETRE YUKLEME TAMAMLANDI | GRUP BAŞARILI", day_end_marker: "GRUP BAŞARILI" })).toBe("day_end");
    expect(classifyPosReport({ title_text: "DİZİ GÖNDERİM RAPORU | GÜNSONU İŞLEMİ BAŞARILI OLARAK TAMAMLANMIŞTIR", day_end_marker: "GÜNSONU İŞLEMİ BAŞARILI OLARAK TAMAMLANMIŞTIR" })).toBe("day_end");
    // Başlık okunamadıysa ve model de ara rapor demediyse reddedilmez
    expect(classifyPosReport({ title_text: null, day_end_marker: null, report_kind: "gun_sonu" })).toBe("day_end");
  });

  it("ARA RAPOR her zaman reddedilir; model tek başına yalnız kapanış satırı yoksa", () => {
    expect(classifyPosReport({ title_text: "ARA RAPOR | ARA RAPOR SONU", day_end_marker: "GÜNSONU" })).toBe("interim");
    expect(classifyPosReport({ title_text: "TechPOS SLIP BILGI", interim_marker: "X RAPORU" })).toBe("interim");
    expect(classifyPosReport({ title_text: "TechPOS SLIP BILGI", report_kind: "ara_rapor" })).toBe("interim");
    expect(classifyPosReport({ title_text: "DETAY İŞLEMLER LİSTESİ | GRUP BAŞARILI", report_kind: "ara_rapor" })).toBe("day_end");
  });

  it("yöneticinin kabul düğmesi iki ret iletisinde de çıkar", () => {
    expect(isPosReportKindRefusal(POS_INTERIM_MESSAGE)).toBe(true);
    expect(isPosReportKindRefusal(POS_GROUP_REPORT_MESSAGE)).toBe(true);
    expect(isPosReportKindRefusal("Tarih uyuşmuyor")).toBe(false);
    expect(isPosReportKindRefusal(null)).toBe(false);
  });
});

describe("MAXİPUAN satırı olan fiş İş Bankası'dır", () => {
  const rows = (...labels: string[]) => labels.map((label) => ({ label }));

  it("yanlış okunan banka düzeltilir (kâğıt rulosundaki CardPlus logosu)", async () => {
    const { fixIsBankFromRows } = await import("@/server/services/ocr/parsers/pos-slip");
    const girne = [{ bank_name: "CardPlus", breakdown: rows("SATIŞ", "DEBİT SATIŞ", "DİĞER BANKA SATIŞ", "MAXİPUAN KUL.", "MAXİPUAN KUL.İPT") }];
    fixIsBankFromRows(girne);
    expect(girne[0]!.bank_name).toBe("Türkiye İş Bankası");
    const nova = [{ bank_name: "Nova Bank", breakdown: rows("SATIŞ", "MAXIPUAN KUL.") }];
    fixIsBankFromRows(nova);
    expect(nova[0]!.bank_name).toBe("Türkiye İş Bankası");
    const empty = [{ bank_name: "", breakdown: rows("MAXI PUAN KUL.") }];
    fixIsBankFromRows(empty);
    expect(empty[0]!.bank_name).toBe("Türkiye İş Bankası");
  });

  it("zaten İş Bankası okunan ad olduğu gibi kalır; satırı olmayan bankaya dokunulmaz", async () => {
    const { fixIsBankFromRows } = await import("@/server/services/ocr/parsers/pos-slip");
    const s = [
      { bank_name: "T. İş Bankası A.Ş.", breakdown: rows("MAXİPUAN KUL.") },
      { bank_name: "CardPlus", breakdown: rows("CardPlus SATIŞ (C)") },
      { bank_name: "Yapı Kredi", breakdown: rows("YKB KK", "BKM KK") },
      { bank_name: "Koopbank" },
    ];
    fixIsBankFromRows(s);
    expect(s.map((x) => x.bank_name)).toEqual(["T. İş Bankası A.Ş.", "CardPlus", "Yapı Kredi", "Koopbank"]);
  });

  it("yalnız MAXİPUAN satırı sayılır", () => {
    expect(mentionsMaxipuan(["MAXİPUAN KUL."])).toBe(true);
    expect(mentionsMaxipuan(["MAXIPUAN KUL.İPT"])).toBe(true);
    expect(mentionsMaxipuan(["SATIŞ", "TAKSİTLİ SATIŞ", null])).toBe(false);
  });
});
