import { TOLERANCE_TL } from "@/lib/constants";

/**
 * Fark rengi — yalnız işarete ve büyüklüğe bakar (sahibi, 15.12.2026):
 * fazla YEŞİL, eksik KIRMIZI; fark büyüdükçe renk koyulaşır ve yazı kalınlaşır.
 * Günün "eşleşti / eşleşmedi" durumu rengi belirlemez — aynı büyüklükte iki
 * fark (+3,20 ve +3,18) aynı renkte görünür. Turuncu kullanılmaz.
 *
 * Günlük basamaklar gerçek farkların dağılımına göre (Eylül–Aralık 2026,
 * 515 gün): %70'i tolerans içinde (≤ 5 ₺), %90'ı ≤ 100 ₺, %5'i 1.500 ₺ üstü.
 * Ay toplamları (Kasa Farkları ekranı) on kat büyük basamak kullanır.
 */
export type FarkSteps = readonly [number, number, number];
export const FARK_STEPS: FarkSteps = [TOLERANCE_TL, 50, 500];
export const FARK_STEPS_MONTH: FarkSteps = [50, 500, 5000];

/** 0 = fark yok · 1 = en küçük basamak · … · 4 = en büyük */
export function farkLevel(diff: number, steps: FarkSteps = FARK_STEPS): 0 | 1 | 2 | 3 | 4 {
  const a = Math.abs(diff);
  if (a < 0.01) return 0;
  if (a <= steps[0]) return 1;
  if (a <= steps[1]) return 2;
  if (a <= steps[2]) return 3;
  return 4;
}

// Sınıflar Tailwind'in görebilmesi için açık yazılır (birleştirilerek üretilmez).
// Bu dosya src/components altında KALMALI: Tailwind yalnız app / components / pages
// klasörlerini tarar; src/lib'e taşınınca sınıflar üretilmez, renkler siyah çıkar.
const SURPLUS = ["", "text-emerald-600 font-medium", "text-emerald-700 font-medium", "text-emerald-800 font-semibold", "text-emerald-900 font-bold"];
const DEFICIT = ["", "text-red-500 font-medium", "text-red-600 font-medium", "text-red-700 font-semibold", "text-red-900 font-bold"];
// Aynı tonların renk kodu — çubuk grafikler için (emerald / red 600 · 700 · 800 · 900; eksikte 500'den başlar).
const SURPLUS_HEX = ["#059669", "#059669", "#047857", "#065f46", "#064e3b"];
const DEFICIT_HEX = ["#ef4444", "#ef4444", "#dc2626", "#b91c1c", "#7f1d1d"];

/** Yazı rengi + kalınlık sınıfı. */
export function farkTone(diff: number, steps: FarkSteps = FARK_STEPS): string {
  const level = farkLevel(diff, steps);
  if (level === 0) return "text-emerald-600"; // tam tuttu
  return (diff > 0 ? SURPLUS : DEFICIT)[level];
}

/** Çubuk rengi (hex). */
export function farkHex(diff: number, steps: FarkSteps = FARK_STEPS): string {
  return (diff < 0 ? DEFICIT_HEX : SURPLUS_HEX)[farkLevel(diff, steps)];
}
