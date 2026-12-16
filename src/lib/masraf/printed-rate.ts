/**
 * KİRA faturasının ÜSTÜNDE YAZAN KUR (sahibi, 16.12.2026).
 *
 * Orange Park Mall kira ve ortak katkı faturaları Euro keser ve açıklamaya kuru
 * yazar ("KASIM 2026 ORTAK KATKI BEDELİ KUR:56.00"; fatura tarihinden sonraki
 * 10 gün içinde bu kurla ödenir). Sahibinin kararı: bu faturalarda Merkez Bankası
 * günlük kuru değil, faturadaki yazılı kur geçerlidir.
 *
 * Yazı OCR'dan gelir; yanlış okunmuş bir sayı tutarı bozmasın diye yazılı kur
 * ancak günün kuruna yakınsa (±%10) kabul edilir, değilse günün kuru kalır.
 */
const RATE_RE = /kur[a-zçğıöşü]*\s*[:=]?\s*(\d{1,3}(?:[.,]\d{1,4})?)/i;

export function printedRateFromText(text: string | null | undefined, marketRate: number): number | null {
  if (!text || !(marketRate > 0)) return null;
  const m = RATE_RE.exec(text);
  if (!m) return null;
  const rate = Number(m[1]!.replace(",", "."));
  if (!Number.isFinite(rate) || rate <= 0) return null;
  if (Math.abs(rate - marketRate) / marketRate > 0.1) return null;
  return rate;
}

/** Tutar × kur, kuruşa tam yuvarlanır (2.772,09 × 55,50 = 153.851,00; kayan nokta 153.850,99 verir). */
export function tryAtRate(amount: number, rate: number): number {
  return Math.round((Math.round(amount * 100) * Math.round(rate * 10000)) / 10000) / 100;
}
