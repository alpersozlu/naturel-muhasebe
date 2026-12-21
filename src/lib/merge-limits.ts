/**
 * GÜN BİRLEŞMESİNDE EN ÇOK KAÇ GÜN?
 *
 * Her mağazada 5 gün (sahibi, 21.12.2026 — Derimod Mağusa 18–19.12 birleşmesi
 * 20 ve 21'e uzadı; "5 güne kadar gün ekleyebilsin"). Önceki kural: varsayılan
 * 3, Derimod Lefkoşa 4 (14.11.2026). Mağazaya özel sınır düzeni duruyor:
 * BY_STORE'a yazılan mağaza kendi sınırını alır.
 *
 * Mağaza adıyla eşleşir (büyük/küçük harf ve Türkçe karakter farkı önemsiz),
 * çünkü mağaza kimlikleri ortamdan ortama değişir.
 */
export const MERGE_DAYS_DEFAULT = 5;

/** Normalize edilmiş mağaza adı → kendi sınırı (şu an hepsi varsayılanda). */
const BY_STORE: Record<string, number> = {};

/** Herhangi bir mağazanın alabileceği en büyük sınır (şema üst sınırı). */
export const MERGE_DAYS_MAX = Math.max(MERGE_DAYS_DEFAULT, ...Object.values(BY_STORE));

/** Birleşen günlerin ilki ile sonuncusu arasındaki en geniş aralık (gün). */
export const MERGE_SPAN_MAX = 7;

function normalize(s: string): string {
  return s
    .replace(/İ/g, "i")
    .toLocaleLowerCase("tr")
    // "ı" bir harftir, aksan değil: NFD onu ayırmaz, a-z süzgeci silerdi
    // ("DERIMOD LEFKOSA" → "der mod lefkosa").
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function maxMergeDays(storeName: string | null | undefined): number {
  if (!storeName) return MERGE_DAYS_DEFAULT;
  return BY_STORE[normalize(storeName)] ?? MERGE_DAYS_DEFAULT;
}

/** "En fazla 3 gün birleştirilebilir." — mağazaya göre. */
export function mergeLimitMessage(max: number): string {
  return `En fazla ${max} gün birleştirilebilir.`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const trDate = (iso: string) => iso.split("-").reverse().join(".");

export type MergeExtension =
  | { ok: true; dates: string[]; start: string; end: string; lastChanged: boolean }
  | { ok: false; message: string };

/**
 * AÇIK BİR BİRLEŞMEYE GÜN EKLEME (sahibi, 21.12.2026: "hiç silmesinler, gün
 * birleştirmeye devam etsinler"). Yalnız tarih kurallarını söyler — günün
 * kilidi, başka gruba aitliği, özeti sunucuda ayrıca bakılır.
 *
 *   dates        grubun şimdiki günleri (YYYY-MM-DD)
 *   lastChanged  eklenen gün sona geldi → mağaza özeti artık ONA yüklenir
 */
export function planMergeExtension(dates: string[], add: string, max: number, today: string): MergeExtension {
  if (dates.includes(add)) return { ok: false, message: `${trDate(add)} zaten bu birleşmede.` };
  if (add > today) return { ok: false, message: "Henüz gelmemiş bir gün birleşmeye eklenemez." };
  if (dates.length + 1 > max) return { ok: false, message: mergeLimitMessage(max) };
  const next = [...dates, add].sort();
  const start = next[0]!;
  const end = next[next.length - 1]!;
  const span = Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / DAY_MS) + 1;
  if (span > MERGE_SPAN_MAX) {
    return { ok: false, message: `Birleşen günler en fazla ${MERGE_SPAN_MAX} günlük bir aralıkta olmalı.` };
  }
  const oldEnd = [...dates].sort()[dates.length - 1];
  return { ok: true, dates: next, start, end, lastChanged: end !== oldEnd };
}
