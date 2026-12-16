/**
 * KİRA faturası hangi yılın hangi ayına yazılır?
 *
 * Kira ve ortak katkı faturası çoğu zaman başka ayda kesilir: Aralık'ta gelen
 * fatura Kasım'ın kirasıdır, Ocak'ta gelen Aralık'ın (sahibi, 16.12.2026). Ay
 * faturanın üstündeki yazıdan okunur (`belongs_month`); yıl yazmaz, o yüzden
 * belge tarihinden çıkarılır:
 *  - yazıdaki ay belgenin ayı ya da bir sonrası → peşin/aynı ay (Aralık'ta kesilen
 *    "Ocak" faturası ertesi yılın Ocak'ı);
 *  - diğer her durumda geçmiş bir ay (Ocak'ta kesilen "Aralık" önceki yılın Aralık'ı).
 */
export function kiraPeriod(docYear: number, docMonth: number, belongsMonth: number | null | undefined): { year: number; month: number } {
  if (belongsMonth == null || belongsMonth < 1 || belongsMonth > 12) return { year: docYear, month: docMonth };
  const ahead = (belongsMonth - docMonth + 12) % 12; // 0 = aynı ay, 1 = bir sonraki ay
  if (ahead <= 1) return { year: belongsMonth < docMonth ? docYear + 1 : docYear, month: belongsMonth };
  return { year: belongsMonth > docMonth ? docYear - 1 : docYear, month: belongsMonth };
}
