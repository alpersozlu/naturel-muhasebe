import { describe, expect, it } from "vitest";
import { reconcileExpenseAmount } from "@/server/services/ocr/expense-amount";

describe("el yazısı fatura tutarı (sahibi, 16.11.2026 — 2.200 ₺ terzi faturası)", () => {
  it("üç yer de aynıysa tutar kesindir, el yazısı olsa bile", () => {
    const r = reconcileExpenseAmount({
      amount: 2200, amount_raw: "=2200=", line_total: 2200, subtotal: 2200, grand_total: 2200, amount_ambiguous: true,
    });
    expect(r).toEqual({ amount: 2200, source: "model", needs_review: false, note: null });
  });

  it("bir yer yanlış okunduysa çoğunluk GEÇİCİ tutar olur, onay istenir (7.200 ↔ 2.200 vakası)", () => {
    const r = reconcileExpenseAmount({
      amount: 7200, amount_raw: null, line_total: 2200, subtotal: 2200, grand_total: 7200,
    });
    expect(r.amount).toBe(2200);
    expect(r.source).toBe("majority");
    expect(r.needs_review).toBe(true);
    expect(r.candidates).toEqual(expect.arrayContaining([2200, 7200]));
  });

  it("yazıyla tutar varsa rakamı ezer", () => {
    const r = reconcileExpenseAmount({ amount: 7200, amount_in_words: "İki Bin İki Yüz TL", grand_total: 7200 });
    expect(r.amount).toBe(2200);
    expect(r.source).toBe("words");
  });

  it("yazı rakamı doğruluyorsa dokunmaz", () => {
    const r = reconcileExpenseAmount({ amount: 2200, amount_in_words: "İki Bin İki Yüz", grand_total: 2200 });
    expect(r).toMatchObject({ amount: 2200, source: "model", needs_review: false });
  });

  it("belgedeki toplam, modelin kendi okumasını ezer", () => {
    const r = reconcileExpenseAmount({ amount: 7200, grand_total: 2200 });
    expect(r.amount).toBe(2200);
    expect(r.source).toBe("majority");
    expect(r.note).toContain("genel toplam");
  });

  it("iki yer eşit şekilde çelişiyorsa (berabere) gözden geçirilsin", () => {
    const r = reconcileExpenseAmount({ amount: 7200, line_total: 2200, grand_total: 7200 });
    expect(r.amount).toBe(7200);
    expect(r.needs_review).toBe(true);
    expect(r.note).toContain("çelişiyor");
    expect(r.candidates).toEqual(expect.arrayContaining([2200, 7200]));
  });

  it("modelin amount'u oya katılmaz: iki yer 2.200 derse 7.200 kazanamaz", () => {
    const r = reconcileExpenseAmount({ amount: 7200, line_total: 2200, subtotal: 2200, grand_total: 7200 });
    expect(r.amount).toBe(2200);
    expect(r.source).toBe("majority");
    expect(r.needs_review).toBe(true);
  });

  it("tek okuma + model emin değilse gözden geçirilsin", () => {
    const r = reconcileExpenseAmount({ amount: 2200, amount_ambiguous: true });
    expect(r.needs_review).toBe(true);
    expect(r.note).toContain("tek yerde");
  });

  it("olağan basılı fatura: tek okuma, model emin → uyarı yok", () => {
    const r = reconcileExpenseAmount({ amount: 1899.97, amount_ambiguous: false });
    expect(r).toEqual({ amount: 1899.97, source: "model", needs_review: false, note: null });
  });
});

describe("27.11.2026 vakaları — sistem çelişkide sessizce seçmez", () => {
  it("Erdal Fındık 470 ₺: kalem 470, toplamlar 620 okundu → onay istenir, 470 adaylarda", () => {
    const r = reconcileExpenseAmount({ amount: 620, amount_raw: "620", line_total: 470, subtotal: 620, grand_total: 620, amount_ambiguous: true });
    expect(r.needs_review).toBe(true);
    expect(r.candidates).toEqual(expect.arrayContaining([470, 620]));
  });
  it("Kemal Deniz 1.799,90: yazı (kuruş ayrı) rakamı doğrular → uyarı yok", () => {
    const r = reconcileExpenseAmount({ amount: 1799.9, amount_in_words: "YALNIZ BİNYEDİYÜZDOKSANDOKUZ TL DOKSAN Krş", line_total: 1799.9, grand_total: 1799.9 });
    expect(r).toMatchObject({ amount: 1799.9, source: "model", needs_review: false });
  });
  it("yazı iki yerin doğruladığı rakamla çelişirse yazı tek başına ezmez → onay", () => {
    const r = reconcileExpenseAmount({ amount: 1799.9, amount_in_words: "BİNSEKİZYÜZSEKSENDOKUZ", line_total: 1799.9, grand_total: 1799.9 });
    expect(r.needs_review).toBe(true);
    expect(r.candidates).toEqual(expect.arrayContaining([1889, 1799.9]));
  });
  it("yazı tek okunan rakamı düzeltir (bir yer, yazı farklı) → yazı kazanır", () => {
    const r = reconcileExpenseAmount({ amount: 7200, amount_in_words: "İki Bin İki Yüz TL", grand_total: 7200 });
    expect(r).toMatchObject({ amount: 2200, source: "words", needs_review: false });
  });
});

describe("uydurma / belirsiz yazı rakamı ezmez", () => {
  it("Erdal Fındık 1416: üç yerde 1.190, yazı satırı boşken model 'bin doksan' uydurdu → 1.190 kalır, onay", () => {
    const r = reconcileExpenseAmount({ amount: 1190, amount_in_words: "bin doksan", line_total: 1190, subtotal: 1190, grand_total: 1190 });
    expect(r).toMatchObject({ amount: 1190, source: "model", needs_review: true });
    expect(r.candidates).toEqual(expect.arrayContaining([1090, 1190]));
  });
  it("virgüllü yazı (Orange Park 2.772,09) çözülmez → rakam kalır", () => {
    const r = reconcileExpenseAmount({ amount: 2772.09, amount_in_words: "İKİBİNYEDİYÜZYETMİŞİKİ,DOKUZ", grand_total: 2772.09 });
    expect(r).toMatchObject({ amount: 2772.09, needs_review: false });
  });
});
