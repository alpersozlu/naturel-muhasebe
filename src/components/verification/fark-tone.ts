import { TOLERANCE_TL } from "@/lib/constants";

/**
 * Fark rengi — yalnız işarete ve büyüklüğe bakar (sahibi, 15.12.2026):
 * fazla YEŞİL, eksik KIRMIZI; fark büyüdükçe renk koyulaşır ve yazı kalınlaşır.
 * Günün "eşleşti / eşleşmedi" durumu rengi belirlemez — aynı büyüklükte iki
 * fark (+3,20 ve +3,18) aynı renkte görünür.
 *
 * Basamaklar gerçek farkların dağılımına göre (Eylül–Aralık 2026, 515 gün):
 * %70'i tolerans içinde (≤ 5 ₺), %90'ı ≤ 100 ₺, %5'i 1.500 ₺ üstü.
 */
export const FARK_STEPS = [TOLERANCE_TL, 50, 500] as const;

/** 0 = fark yok · 1 = tolerans içinde · 2 = küçük · 3 = orta · 4 = büyük */
export function farkLevel(diff: number): 0 | 1 | 2 | 3 | 4 {
  const a = Math.abs(diff);
  if (a < 0.01) return 0;
  if (a <= FARK_STEPS[0]) return 1;
  if (a <= FARK_STEPS[1]) return 2;
  if (a <= FARK_STEPS[2]) return 3;
  return 4;
}

// Sınıflar Tailwind'in görebilmesi için açık yazılır (birleştirilerek üretilmez).
const SURPLUS = ["", "text-emerald-600 font-medium", "text-emerald-700 font-medium", "text-emerald-800 font-semibold", "text-emerald-900 font-bold"];
const DEFICIT = ["", "text-red-500 font-medium", "text-red-600 font-medium", "text-red-700 font-semibold", "text-red-900 font-bold"];

export function farkTone(diff: number): string {
  const level = farkLevel(diff);
  if (level === 0) return "text-emerald-600"; // tam tuttu
  return (diff > 0 ? SURPLUS : DEFICIT)[level];
}
