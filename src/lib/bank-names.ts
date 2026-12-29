/**
 * One display name per bank for the analytics tables. Slips print the same
 * bank many ways and the reading keeps them as printed: "Türkiye İş
 * Bankası", "T. İş Bankası A.Ş.", "İş Bankası" and "T. İş Bankası" were four
 * rows in the commission table (owner, 28.09.2026 — they are one bank).
 *
 * CardPlus is a card network shared by several banks, not a bank: slips read
 * as "CardPlus", "Cardplus", "CardPlus / Nova Bank", "Cardplus Nova Bank" are
 * one row (owner, 30.10.2026 — Gelir Analizi showed three). The bank it
 * settled through, when printed, is kept by `cardplusVia` for the detail line.
 */
export const CARDPLUS = "CardPlus";

const isCardplus = (s: string) => /card\s*plus/.test(s);

export function canonicalBankName(raw: string | null | undefined): string {
  const name = (raw ?? "").trim();
  if (!name) return "Bilinmeyen";
  // Büyük harfle basılan fiş: "ZIRAAT" Türkçe küçültmede "zıraat" olur — ı'yı i'ye katla.
  const s = name.toLocaleLowerCase("tr").replace(/ı/g, "i");
  if (isCardplus(s)) return CARDPLUS;
  if (/i[sş]\s*bank/.test(s)) return "İş Bankası";
  if (/yap[ıi]/.test(s)) return "Yapı Kredi";
  if (/koop/.test(s)) return "Koopbank";
  if (/garanti/.test(s)) return "Garanti BBVA";
  if (/ziraat/.test(s)) return "Ziraat Bankası";
  if (/albank/.test(s)) return "Albank";
  if (/nova/.test(s)) return "Nova Bank";
  return name;
}

/**
 * A slip whose bank was left unread but whose own lines say CardPlus
 * ("CardPlus SATIŞ (C)", "KREDİ KARTI SATIŞ (C) (CardPlus)"): the name is
 * printed as the footer logo and inside the row labels, and the reading kept
 * the rows while leaving the bank empty (Mavi Güzelyurt 13.12.2026; Mavi
 * Lefkoşa 16.11, 11.12 and 12.12.2026).
 */
export function mentionsCardplus(texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && isCardplus(t.toLocaleLowerCase("tr")));
}

/** İş Bankası fişlerinin kayıtlardaki yazılışı. */
export const IS_BANKASI = "Türkiye İş Bankası";

/**
 * "MAXİPUAN KUL." / "MAXİPUAN KUL.İPT" satırları yalnız İş Bankası (Maximum)
 * cihazının gün sonu dökümünde basılır. Ölçüldü 29.12.2026: bu satırı taşıyan
 * 536 fişin 534'ü İş Bankası okunmuş; kalan ikisi yanlış bankaya yazılmıştı —
 * Derimod Girne 17.12.2026 "CardPlus" (cihaza CardPlus baskılı kâğıt rulosu
 * takılmış, arkadaki logo okunmuş) ve Mavi Girne 10.10.2026 "Nova Bank".
 */
export function mentionsMaxipuan(texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && /max[iı]\s*puan/.test(t.toLocaleLowerCase("tr")));
}

/** "CardPlus / Nova Bank" → "Nova Bank"; plain "CardPlus" or another bank → null. */
export function cardplusVia(raw: string | null | undefined): string | null {
  const name = (raw ?? "").trim();
  if (!isCardplus(name.toLocaleLowerCase("tr"))) return null;
  const rest = name.replace(/card\s*plus/i, "").replace(/^[\s/\-–·,]+/, "").trim();
  return rest ? canonicalBankName(rest) : null;
}
