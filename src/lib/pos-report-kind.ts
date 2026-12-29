/**
 * POS SLİBİ GÜNÜ KAPATIYOR MU? (saf karar — sunucu yükleme sırasında kullanır)
 *
 * Cihaz birbirine çok benzeyen raporlar basar; güne yalnız KAPANIŞ yazılır:
 *  - "ARA RAPOR" / "X RAPORU": o ana kadarki birikmiş tutar (Mavi Lefkoşa
 *    20.09.2026: 19:30'da alınmış 30.790,00 ₺ gün sonu diye sayılmıştı).
 *  - "GRUP RAPORU" (İş Bankası): grubu KAPATMAYAN döküm. Sahibi, 29.12.2026:
 *    Derimod Girne 17.12.2026 fişinde "grup raporu yazıyor, gün sonu
 *    mutabakatı yazması gerek". Aynı cihazın gerçek kapanışında başlık
 *    "GRUP RAPORU (AYRINTILI)" olsa bile ayrıca "GÜNSONU MUTABAKATI" basılır
 *    (ölçüldü: "GRUP RAPORU" başlıklı 98 fişin 94'ünde var) — o yüzden grup
 *    raporu yalnız KAPANIŞ SATIRI YOKSA reddedilir.
 *
 * Modelin kendi sınıflaması (report_kind) tek başına reddetmez: iki gerçek
 * gün sonunu ara rapor saymıştı (22–23.09.2026). Basılı ifadeler karar verir.
 */
export type PosReportVerdict = "day_end" | "interim" | "group_report";

const DAY_END = /GRUP\s*BA[ŞS]ARILI|GRUP\s*KAPAMA|G[ÜU]N\s*SONU|MUTABAKAT|ALACAK\s*KAYDED|TAMAMLANMI|BATCH\s*KAPAT/i;

export function classifyPosReport(p: {
  title_text?: string | null;
  interim_marker?: string | null;
  day_end_marker?: string | null;
  report_kind?: string | null;
}): PosReportVerdict {
  const printed = `${p.interim_marker ?? ""} ${p.title_text ?? ""}`;
  if (/\bARA\s*RAPOR|\bX\s*RAPOR/i.test(printed)) return "interim";
  const closing = `${p.day_end_marker ?? ""} ${p.title_text ?? ""}`;
  const printedDayEnd = !/ARA\s*RAPOR/i.test(p.day_end_marker ?? "") && DAY_END.test(closing);
  if (printedDayEnd) return "day_end";
  if (/GRUP\s*RAPORU/i.test(printed)) return "group_report";
  return p.report_kind === "ara_rapor" ? "interim" : "day_end";
}

export const POS_INTERIM_MESSAGE =
  "Bu bir ARA RAPOR — gün sonu raporu değil. Ara rapor günü kapatmaz, yalnızca o saate kadarki tutarı gösterir. POS cihazından GÜN SONU alın ve o slibi yükleyin.";
export const POS_GROUP_REPORT_MESSAGE =
  "Bu bir GRUP RAPORU — gün sonu değil. Grup raporu günü kapatmaz. POS cihazından GÜN SONU alın ve o slibi yükleyin; slipte “GÜNSONU MUTABAKATI” yazmalı.";

/** Yöneticinin "gün sonu olarak kabul et" düğmesi bu iki retten sonra görünür. */
export const isPosReportKindRefusal = (message: string | null | undefined): boolean =>
  !!message && (message.includes("ARA RAPOR") || message.includes("GRUP RAPORU"));
