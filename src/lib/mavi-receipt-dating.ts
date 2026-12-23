/**
 * MAVİ FİŞ NUMARASINDAN TARİH — bulunamayan fiş "eski" mi, "yanlış" mı?
 *
 * 23.12.2026: üç hediye çeki "Bu numara Mavi kayıtlarında yok" diye kırmızıda
 * kaldı (Derimod Lefkoşa 21.12 ve 15.12, Derimod Mağusa 18.12). Numaralar
 * doğruydu; fişler Mayıs–Temmuz 2026'dandı ve o döneme ait Mavi bayi dosyası
 * sistemde hiç yoktu. Mağazaya "yeniden okutun" demek yanlış yönlendirmeydi.
 *
 * Fatura No = mağaza kodu (94xx) + 0000 + BLOK (5 hane) + SAYAÇ (3 hane).
 * Blok bütün Mavi mağazalarınca paylaşılır; farklı bloklar arasında sıra
 * yoktur (aynı gün 8,7 milyondan 13,2 milyona fiş çıkar — 18.11.2026'da
 * "numaradan tarih çıkmaz" denmesinin sebebi buydu). Ama blok İÇİNDE sayaç
 * tarihle artar. 95.462 fişte (09.2024 – 12.2026) ölçüldü:
 *   - aynı bloktaki 88.981 komşu çiftin 60'ı ters sırada (%0,07);
 *   - iki komşusu bilinen fişin %99,93'ü o iki tarihin arasında;
 *   - bloğun hızıyla geri uzatmada medyan hata 0,7 gün, %90'ı 6 gün içinde.
 * Yani bir numaranın ne zaman kesildiği, bloğundaki öteki fişlerden çıkar.
 *
 * Bu dosya saftır (veritabanı yok); sorgular gift-voucher/check.ts'te.
 */

export type FaturaNoParts = { store_code: string; block: string; counter: number };

/** 16 haneli Fatura No'yu parçala; biçim uymuyorsa null. */
export function splitFaturaNo(ref: string): FaturaNoParts | null {
  const m = /^(94\d{2})0000(\d{5})(\d{3})$/.exec(ref ?? "");
  return m ? { store_code: m[1]!, block: m[2]!, counter: Number(m[3]) } : null;
}

/** Bloktaki bilinen bir fiş: sayacı ve günü (YYYY-MM-DD). */
export type BlockPoint = { counter: number; date: string };

export type ReceiptDateWindow =
  /** İki bilinen fişin arasında: o iki günün arasında kesilmiş. */
  | { kind: "between"; from: string; to: string }
  /** Bloktaki bildiğimiz en eski fişten önce. `estimate`: bloğun hızıyla tahmin. */
  | { kind: "before"; to: string; estimate: string | null }
  /** Bloktaki bildiğimiz en yeni fişten sonra. */
  | { kind: "after"; from: string; estimate: string | null }
  /** Blok hiç görülmemiş. */
  | { kind: "unknown" };

const DAY = 86400000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00.000Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => toIso(toMs(iso) + n * DAY);
const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);

/** Hız tahmini için o yanda en az bu kadar fiş ve bu kadar gün gerekir. */
const RATE_MIN_POINTS = 4;
const RATE_MIN_SPAN_DAYS = 20;
/** Bundan uzağa uzatılan tahmin güvenilmez — verilmez. */
const ESTIMATE_MAX_DAYS = 365;

/** Bir yandaki fişlerin hızıyla (sayaç/gün) `counter`ın gününü tahmin et. */
function extrapolate(counter: number, side: BlockPoint[], anchor: BlockPoint): string | null {
  if (side.length < RATE_MIN_POINTS) return null;
  const first = side[0]!;
  const last = side[side.length - 1]!;
  const span = daysBetween(first.date, last.date);
  const dc = last.counter - first.counter;
  if (span < RATE_MIN_SPAN_DAYS || dc <= 0) return null;
  const days = Math.round((counter - anchor.counter) / (dc / span));
  if (Math.abs(days) > ESTIMATE_MAX_DAYS) return null;
  return addDays(anchor.date, days);
}

/** Sayacın, bloktaki bilinen fişlere göre düştüğü tarih aralığı. */
export function dateWindowFromBlock(counter: number, points: readonly BlockPoint[]): ReceiptDateWindow {
  const sorted = [...points].filter((p) => p.counter !== counter).sort((a, b) => a.counter - b.counter || a.date.localeCompare(b.date));
  const below = sorted.filter((p) => p.counter < counter);
  const above = sorted.filter((p) => p.counter > counter);
  const lo = below[below.length - 1];
  const hi = above[0];
  if (lo && hi) {
    // Nadir ters sıra (%0,07): aralığı geniş tut.
    return lo.date <= hi.date ? { kind: "between", from: lo.date, to: hi.date } : { kind: "between", from: hi.date, to: lo.date };
  }
  if (hi) return { kind: "before", to: hi.date, estimate: extrapolate(counter, above, hi) };
  if (lo) return { kind: "after", from: lo.date, estimate: extrapolate(counter, below, lo) };
  return { kind: "unknown" };
}

export type MissingReceiptVerdict =
  /** Fişin düştüğü dönemde o mağazanın dosyası eksik — doğrulanamaz. */
  | { kind: "no_file"; window: ReceiptDateWindow; missing: Array<[string, string]> }
  /** O günlerin kayıtları tam, fiş içinde yok — numara yanlış. */
  | { kind: "wrong_number"; from: string; to: string }
  /** Numara, çekin kullanıldığı günden sonra kesilmiş görünüyor — numara yanlış. */
  | { kind: "after_use"; from: string; used_date: string }
  /** Karar verilemiyor — genel mesaj kalır. */
  | { kind: "unknown" };

/** Tahminin iki yanına bırakılan pay (gün) — %90 hata 6 gün. */
const ESTIMATE_MARGIN_DAYS = 14;
/** Bundan uzun aralıkta gün gün kapsam aranmaz. */
const WINDOW_MAX_DAYS = 400;

/** [from, to] içinde `covered`da olmayan günler, bitişik aralıklar hâlinde. */
export function missingRanges(from: string, to: string, covered: ReadonlySet<string>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let start: string | null = null;
  let prev = from;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!covered.has(d)) start ??= d;
    else if (start) {
      out.push([start, prev]);
      start = null;
    }
    prev = d;
  }
  if (start) out.push([start, to]);
  return out;
}

/**
 * Bulunamayan fiş için karar.
 * `covered_days`: fişin mağazasının sistemde fişi olan günleri (YYYY-MM-DD).
 * `store_first_day`: o mağazanın sistemdeki en eski fiş günü.
 */
export function judgeMissingReceipt(a: {
  window: ReceiptDateWindow;
  used_date: string | null;
  covered_days: ReadonlySet<string>;
  store_first_day: string | null;
}): MissingReceiptVerdict {
  const w = a.window;
  if (w.kind === "unknown") return { kind: "unknown" };

  if (w.kind === "before") {
    // Alt sınır yok: "numara yanlış" denemez. Dosya eksikse söylenir.
    if (w.estimate) {
      const from = addDays(w.estimate, -ESTIMATE_MARGIN_DAYS);
      const missing = missingRanges(from, w.to, a.covered_days);
      return missing.length > 0 ? { kind: "no_file", window: w, missing } : { kind: "unknown" };
    }
    if (!a.store_first_day || a.store_first_day >= w.to) return { kind: "no_file", window: w, missing: [] };
    return { kind: "unknown" };
  }

  if (a.used_date && w.from > a.used_date) return { kind: "after_use", from: w.from, used_date: a.used_date };

  // Çek, alışverişten önce kullanılamaz: üst sınır en geç kullanım günü.
  let to: string;
  if (w.kind === "between") to = a.used_date && a.used_date < w.to ? a.used_date : w.to;
  else if (a.used_date) to = a.used_date;
  else return { kind: "unknown" };
  if (daysBetween(w.from, to) > WINDOW_MAX_DAYS) return { kind: "unknown" };

  // Tahmin varsa önce onun çevresine bak: eksik gün listesi fişin düştüğü
  // döneme daralsın (aylar sonraki ilgisiz bir boşluk listeye girmesin).
  if (w.kind === "after" && w.estimate) {
    const nearTo = addDays(w.estimate, ESTIMATE_MARGIN_DAYS);
    const near = missingRanges(w.from, nearTo < to ? nearTo : to, a.covered_days);
    if (near.length > 0) return { kind: "no_file", window: w, missing: near };
  }

  const missing = missingRanges(w.from, to, a.covered_days);
  if (missing.length === 0) return { kind: "wrong_number", from: w.from, to };
  return { kind: "no_file", window: w.kind === "between" ? { kind: "between", from: w.from, to } : w, missing };
}

const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const trDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const trMonth = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

function windowText(w: ReceiptDateWindow): string {
  if (w.kind === "between") return w.from === w.to ? `${trDate(w.from)} günü` : `${trDate(w.from)} – ${trDate(w.to)} arasında`;
  if (w.kind === "before") return `${trDate(w.to)} tarihinden önce${w.estimate ? ` (tahminen ${trMonth(w.estimate)})` : ""}`;
  if (w.kind === "after") return `${trDate(w.from)} tarihinden sonra${w.estimate ? ` (tahminen ${trMonth(w.estimate)})` : ""}`;
  return "";
}

function rangesText(ranges: Array<[string, string]>): string {
  const shown = ranges.slice(0, 3).map(([a, b]) => (a === b ? trDate(a) : `${trDate(a)} – ${trDate(b)}`));
  const more = ranges.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` ve ${more} aralık daha` : "");
}

/** Mağazaya / yöneticiye gösterilecek sebep; karar verilemiyorsa null (genel mesaj kalır). */
export function missingReceiptReason(v: MissingReceiptVerdict, storeName: string): string | null {
  if (v.kind === "no_file") {
    const gaps = v.missing.length > 0 ? ` (eksik günler: ${rangesText(v.missing)})` : "";
    return `Bu fiş numarası ${windowText(v.window)} kesilmiş görünüyor; ${storeName} için o döneme ait Mavi dosyası sistemde yok${gaps}. Fiş doğrulanamadı — o dönemin bayi dosyası yüklenince kendiliğinden kontrol edilir, yüklenemiyorsa yönetici karar verir.`;
  }
  if (v.kind === "wrong_number") {
    const days = v.from === v.to ? `${trDate(v.from)} günü` : `${trDate(v.from)} – ${trDate(v.to)} günleri`;
    return `Bu numaranın kesilmiş olması gereken ${days} için ${storeName} kayıtları sistemde tam ve içinde böyle bir fiş yok. Numara yanlış yazılmış olmalı: kutuyu boşaltıp fişin altındaki barkodu yeniden okutun.`;
  }
  if (v.kind === "after_use") {
    return `Bu fiş numarası ${trDate(v.from)} tarihinden sonra kesilmiş görünüyor, çek ise ${trDate(v.used_date)} günü kullanılmış. Numara yanlış yazılmış olmalı: kutuyu boşaltıp fişin altındaki barkodu yeniden okutun.`;
  }
  return null;
}
