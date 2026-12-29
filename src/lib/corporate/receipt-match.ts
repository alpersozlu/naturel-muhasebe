/**
 * Kurumsal alışveriş ↔ Mavi satış dosyasındaki fiş (saf mantık, 29.12.2026).
 *
 * Bilgi fişinin fotoğrafından okunan Fatura No sık sık bir iki rakam yanlış
 * çıkar (ölçüldü: 6 firma alışverişinin 5'inde — "9400…" yerine "8400…",
 * "…518481" yerine "…818481"). Bu yüzden numara tek başına anahtar değildir:
 * aynı mağazada, ±2 gün içinde, tutarı (±1 ₺) tutan fiş aranır; birden çok
 * aday varsa okunan numaraya rakam rakam en yakın olan seçilir.
 */
export type ReceiptCandidate = { ref: string; date: string; net: number; line_count: number };

/** İki numaranın kaç rakamı farklı (uzunluk farkı da sayılır). */
export function digitDistance(a: string, b: string): number {
  const x = a.replace(/\D/g, "");
  const y = b.replace(/\D/g, "");
  // Eksik okunan rakam çoğu kez baştadır / ortadadır; sondan hizalamak en az yanıltır.
  let d = Math.abs(x.length - y.length);
  for (let i = 1; i <= Math.min(x.length, y.length); i++) if (x[x.length - i] !== y[y.length - i]) d++;
  return d;
}

export function pickReceipt(
  candidates: ReceiptCandidate[],
  want: { ocr_no: string | null; date: string; amount: number }
): ReceiptCandidate | null {
  const ocr = want.ocr_no?.replace(/\D/g, "") || null;
  if (ocr) {
    const exact = candidates.find((c) => c.ref === ocr);
    if (exact) return exact;
  }
  const byAmount = candidates.filter((c) => Math.abs(c.net - want.amount) <= 1);
  if (byAmount.length === 0) return null;
  if (byAmount.length === 1) return byAmount[0]!;
  const dayGap = (c: ReceiptCandidate) => Math.abs(Date.parse(c.date) - Date.parse(want.date));
  return [...byAmount].sort((a, b) => (ocr ? digitDistance(a.ref, ocr) - digitDistance(b.ref, ocr) : 0) || dayGap(a) - dayGap(b))[0]!;
}
