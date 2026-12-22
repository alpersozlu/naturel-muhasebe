import { describe, expect, it } from "vitest";
import {
  assessChequeAmount,
  assessChequeCurrency,
  assessChequeDate,
  assessChequeNo,
  chequeNoFromMicr,
  parseChequeWords,
  plausibleChequeDate,
} from "@/server/services/ocr/cheque-check";

/**
 * Mavi Mağusa 21.12.2026: MEZ-KOOP, üç çek, her biri 18.140,00 (21.12.2026 /
 * 21.01.2027 / 21.02.2027). Yan okununca 18.467,00 ve 18.402,00, tarihler
 * 2032 / 2025 / 2023 çıktı. Aşağıdaki okumalar gerçek çeklerden ölçülenlerdir.
 */
describe("banka çeki — iki okumanın sağlaması", () => {
  it("iki okumada kutu ve yazı aynıysa tutar kesinleşir", () => {
    const a = assessChequeAmount([
      { amount: 18140, amount_raw: "#18.140#", amount_in_words: "On Sekiz Bin Yüz Kırk TL" },
      { amount: 18140, amount_raw: "TL-18.140-", amount_in_words: "on sekiz bin yüz kırk lira" },
    ]);
    expect(a).toMatchObject({ confirmed: true, amount: 18140, candidates: [18140], note: null });
  });

  it("yazı okunamadıysa kutudaki rakam TEK BAŞINA kesinleşmez (18.467 vakası)", () => {
    const a = assessChequeAmount([
      { amount: 18467, amount_raw: "TL- 18. 1467", amount_in_words: null },
      { amount: 18467, amount_raw: "TL-18.467", amount_in_words: null },
    ]);
    expect(a.confirmed).toBe(false);
    expect(a.amount).toBe(18467);
    expect(a.note).toContain("yazıyla tutar okunamadığı");
  });

  it("kutu ile yazı çelişirse sistem seçmez, ikisi de aday olur (3127362: 18.160 ↔ yüz kırk)", () => {
    const a = assessChequeAmount([
      { amount: 18160, amount_raw: "TL-18.160R", amount_in_words: "on sekiz Bin Yüz Kırk R" },
      { amount: 18140, amount_raw: "TL-18.140R", amount_in_words: "on sekiz Bin Yüz Kırk R" },
    ]);
    expect(a.confirmed).toBe(false);
    expect(a.candidates).toEqual([18140, 18160]);
    expect(a.amount).toBe(18140); // en çok okumada geçen
    expect(a.note).toContain("18.140,00 / 18.160,00");
  });

  it("kendi içinde tutarlı iki okuma birbirini tutmuyorsa da sorulur (14.825 ↔ 14.625)", () => {
    const a = assessChequeAmount([
      { amount: 14825, amount_raw: "TL 14.825,-", amount_in_words: "ONDÖRTBINSEKIZYÜZYIRMIBEŞ TL" },
      { amount: 14625, amount_raw: "TL 14.625,-", amount_in_words: "ONDÖRTBİNALTIYÜZYİRMİBEŞ TL" },
    ]);
    expect(a.confirmed).toBe(false);
    expect(a.candidates).toEqual([14625, 14825]);
  });

  it("tek okuma (ikinci okuma başarısız, PDF) tutarı kesinleştirmez", () => {
    const a = assessChequeAmount([{ amount: 2000, amount_raw: "TL-2000 TL", amount_in_words: "İki Bin TL" }]);
    expect(a.confirmed).toBe(false);
    expect(a.amount).toBe(2000);
  });

  it("hiç tutar okunamadıysa aday yoktur", () => {
    const a = assessChequeAmount([{ amount: null }, { amount: null }]);
    expect(a).toMatchObject({ confirmed: false, amount: null, candidates: [] });
  });

  it("koruma çizgisinden doğan küsurat aday olmaz; biçim hatası yakalanır", () => {
    const a = assessChequeAmount([
      { amount: 18140, amount_raw: "TL-18.140 2", amount_in_words: "on sekiz bin yüz kırk TL" },
      { amount: 18140, amount_raw: "18.140", amount_in_words: "on sekiz bin yüz kırk TL" },
    ]);
    expect(a.confirmed).toBe(true);
    const b = assessChequeAmount([
      { amount: 2, amount_raw: "2.000,00", amount_in_words: "İki Bin TL" },
      { amount: 2000, amount_raw: "2.000,00", amount_in_words: "İki Bin TL" },
    ]);
    expect(b.confirmed).toBe(false);
    expect(b.candidates).toEqual([2, 2000]);
  });
});

describe("yazıyla tutar — sondaki artık harf", () => {
  it("el yazısı TL işareti 'R' okunsa da yazı çözülür", () => {
    expect(parseChequeWords("on sekiz Bin Yüz Kırk R")).toBe(18140);
    expect(parseChequeWords("Yüz iki bin TL")).toBe(102000);
    expect(parseChequeWords("Onbin Türk Lirası")).toBe(10000);
  });
  it("gövdesi bozuk yazı çözülmez", () => {
    expect(parseChequeWords("ONDÖRTBİNSEKİZYÜZOTUZMİBEŞ TL")).toBeNull();
    expect(parseChequeWords("Onlu bin beş yüz Toncüdü")).toBeNull();
    expect(parseChequeWords(null)).toBeNull();
  });
});

describe("çek tarihi", () => {
  const day = "2026-12-21";
  it("ileri tarihli taksit çekleri akla yatkındır", () => {
    expect(plausibleChequeDate("2026-12-21", day)).toBe(true);
    expect(plausibleChequeDate("2027-01-21", day)).toBe(true);
    expect(plausibleChequeDate("2027-02-21", day)).toBe(true);
    expect(plausibleChequeDate("2026-11-29", day)).toBe(true);
  });
  it("yanlış okunan yıllar reddedilir (2032, 2025, 2023, 2016)", () => {
    for (const d of ["2032-10-21", "2025-12-21", "2023-11-21", "2016-12-21", "2022-01-21"]) {
      expect(plausibleChequeDate(d, day)).toBe(false);
    }
    expect(plausibleChequeDate("2027-02-31", day)).toBe(false);
    expect(plausibleChequeDate(null, day)).toBe(false);
  });
  it("iki okuma aynı akla yatkın tarihi veriyorsa odur", () => {
    expect(assessChequeDate([{ amount: 1, cheque_date: "2027-01-21" }, { amount: 1, cheque_date: "2027-01-21" }], day)).toEqual({
      date: "2027-01-21",
      note: null,
    });
  });
  it("bir okuma saçma yıl verdiyse öteki kazanır", () => {
    const d = assessChequeDate([{ amount: 1, cheque_date: "2022-01-21" }, { amount: 1, cheque_date: "2027-01-21" }], day);
    expect(d.date).toBe("2027-01-21");
  });
  it("iki akla yatkın tarih çelişirse boş bırakılır", () => {
    const d = assessChequeDate([{ amount: 1, cheque_date: "2027-01-21" }, { amount: 1, cheque_date: "2027-02-21" }], day);
    expect(d.date).toBeNull();
    expect(d.note).toContain("21.01.2027 / 21.02.2027");
  });
  it("hiçbiri akla yatkın değilse boş bırakılır, uydurulmaz", () => {
    const d = assessChequeDate([{ amount: 1, cheque_date: "2032-10-21" }, { amount: 1, cheque_date: null }], day);
    expect(d.date).toBeNull();
    expect(d.note).toContain("21.10.2032");
  });
});

describe("çek numarası ve para birimi", () => {
  it("MICR şeridinin ilk grubu çek numarasıdır", () => {
    expect(chequeNoFromMicr("3127360 120 0078 000000000362")).toBe("3127360");
    expect(chequeNoFromMicr("⑈1483576⑈ 120⑉0073⑆ 300000004609⑈")).toBe("1483576");
    expect(chequeNoFromMicr(null)).toBeNull();
  });
  it("basılı numarada hane eksikse MICR ve ikinci okuma düzeltir (148376 → 1483576)", () => {
    const n = assessChequeNo([
      { amount: 1, cheque_no: "148376", micr_line: "1483576 120 0073 300000004609" },
      { amount: 1, cheque_no: "1483576", micr_line: "1483576 120 00731 300000004609" },
    ]);
    expect(n).toEqual({ cheque_no: "1483576", note: null });
  });
  it("numara okumaları ikiye bölünürse not düşülür", () => {
    const n = assessChequeNo([
      { amount: 1, cheque_no: "3123350", micr_line: null },
      { amount: 1, cheque_no: "3127360", micr_line: null },
    ]);
    expect(n.cheque_no).toBe("3123350");
    expect(n.note).toContain("farklı okundu");
  });
  it("yazıda Türk Lirası geçiyorsa GBP okuması TRY'ye döner (12.500 TL çek)", () => {
    expect(
      assessChequeCurrency([
        { amount: 12500, currency: "GBP", amount_in_words: "Oniki bin beş yüz Türk Lirası" },
        { amount: 12500, currency: "GBP", amount_in_words: null },
      ])
    ).toBe("TRY");
    expect(assessChequeCurrency([{ amount: 1, currency: "GBP" }, { amount: 1, currency: "TRY" }])).toBe("TRY");
    expect(assessChequeCurrency([{ amount: 1, currency: "EUR" }, { amount: 1, currency: "EUR" }])).toBe("EUR");
  });
});
