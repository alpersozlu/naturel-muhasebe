/**
 * BANKA ÇEKİ sağlaması — saf fonksiyonlar (test edilebilir).
 *
 * Sahibi, 22.12.2026: "sistem hem tarihleri hem de miktarları yanlış okudu,
 * ciddi hata". Mavi Mağusa'nın üç çeki (her biri 18.140,00) 18.467,00 /
 * 18.140,00 / 18.402,00 okundu, tarihler 2032 / 2025 / 2023 çıktı. Eski kural
 * tek okumaya güveniyordu: yazıyla tutar okunamayınca kutudaki rakam sorgusuz
 * kaydediliyordu.
 *
 * Yeni kural: çek İKİ KEZ okunur (bütün hali + büyütülmüş iki parça). Bir
 * alan ancak okumalar birbirini tutuyorsa kesinleşir:
 *  - TUTAR: iki okumanın kutu rakamları ve yazıyla tutarları — okunabilen
 *    hepsi — aynı olmalı, en az bir kutu ve bir yazı bulunmalı. Değilse
 *    sistem seçmez; adayları YÖNETİCİ onaylar. Mağazaya sorulmaz (sahibi,
 *    22.12.2026): kasada nakit sayılan rakamı kasanın sorumlusu seçmez.
 *  - TARİH: çekin alındığı güne göre akla yatkın olmalı (bkz.
 *    plausibleChequeDate) ve iki okuma çelişmemeli; değilse boş bırakılır.
 *  - ÇEK NO: basılı numara ile MICR şeridinin ilk grubu.
 */
import { normalizeTr, parsePrintedAmount, parseTurkishAmountWords } from "./amount-words";

export type ChequeRead = {
  amount: number | null;
  amount_raw?: string | null;
  amount_in_words?: string | null;
  cheque_date?: string | null;
  cheque_no?: string | null;
  micr_line?: string | null;
  currency?: string | null;
};

const r2 = (v: number) => Math.round(v * 100) / 100;
const same = (a: number, b: number) => Math.abs(a - b) <= 0.5;

/**
 * Yazıyla tutar, sondaki artık harflere dayanıklı: el yazısı "TL" / "₺"
 * işareti "R", "IL", "T" diye okunabiliyor ("on sekiz Bin Yüz Kırk R") ve
 * tek artık harf bütün yazıyı çözülmez kılıyordu.
 */
export function parseChequeWords(text: string | null | undefined): number | null {
  if (!text) return null;
  const direct = parseTurkishAmountWords(text);
  if (direct != null) return direct;
  const tokens = text.trim().split(/\s+/);
  for (let drop = 1; drop <= 2 && tokens.length - drop >= 1; drop++) {
    const tail = tokens.slice(tokens.length - drop);
    if (!tail.every((t) => t.replace(/[^a-zA-ZçğıöşüÇĞİÖŞÜ]/g, "").length <= 2)) break;
    const v = parseTurkishAmountWords(tokens.slice(0, tokens.length - drop).join(" "));
    if (v != null) return v;
  }
  return null;
}

/** Kutudaki rakam: modelin sayısı; basılı metin çözülüyor ve farklıysa ikisi de aday. */
function boxValues(r: ChequeRead): number[] {
  const out: number[] = [];
  if (r.amount != null && r.amount > 0) out.push(r2(r.amount));
  // Basılı metin yalnız rakamın biçim hatasını yakalamak içindir ("2.000,00"
  // → 2). Koruma çizgisi rakam sanılıp küsurat üreten metin ("18.140 2" →
  // 18.140,20) tam sayılı rakamın yanında aday olmaz.
  const raw = parsePrintedAmount(r.amount_raw);
  const strayKurus = raw != null && !Number.isInteger(raw) && out.length > 0 && Number.isInteger(out[0]);
  if (raw != null && raw > 0 && !strayKurus && !out.some((v) => same(v, raw))) out.push(raw);
  return out;
}

export type ChequeAmountVerdict = {
  /** Kesinleşen tutar; kesinleşmediyse en olası aday (kayıt geçicidir). */
  amount: number | null;
  confirmed: boolean;
  /** Okumalarda geçen farklı tutarlar, küçükten büyüğe. */
  candidates: number[];
  note: string | null;
};

const fmt = (v: number) =>
  v.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function assessChequeAmount(reads: ChequeRead[]): ChequeAmountVerdict {
  const boxes: number[] = [];
  const words: number[] = [];
  for (const r of reads) {
    boxes.push(...boxValues(r));
    const w = parseChequeWords(r.amount_in_words);
    if (w != null && w > 0) words.push(r2(w));
  }
  const all = [...boxes, ...words];
  const distinct: number[] = [];
  for (const v of all) if (!distinct.some((d) => same(d, v))) distinct.push(v);
  distinct.sort((a, b) => a - b);

  if (distinct.length === 1 && boxes.length > 0 && words.length > 0 && reads.length >= 2) {
    return { amount: distinct[0]!, confirmed: true, candidates: distinct, note: null };
  }
  if (distinct.length === 0) {
    return { amount: null, confirmed: false, candidates: [], note: "Çekin tutarı okunamadı." };
  }
  // En olası aday: en çok okumada geçen; eşitlikte yazıyla tutar.
  const count = (v: number) => all.filter((x) => same(x, v)).length;
  const best = [...distinct].sort(
    (a, b) => count(b) - count(a) || Number(words.some((w) => same(w, b))) - Number(words.some((w) => same(w, a)))
  )[0]!;
  const why =
    distinct.length > 1
      ? `Çekin tutarı farklı okundu: ${distinct.map(fmt).join(" / ")}.`
      : words.length === 0
        ? `Çekin tutarı yalnız kutudan okundu (${fmt(best)}); yazıyla tutar okunamadığı için sağlaması yapılamadı.`
        : boxes.length === 0
          ? `Çekin tutarı yalnız yazıdan okundu (${fmt(best)}); kutudaki rakam okunamadı.`
          : `Çekin tutarı tek okumaya dayanıyor (${fmt(best)}).`;
  return { amount: best, confirmed: false, candidates: distinct, note: why };
}

/**
 * Çek tarihi, alındığı güne göre akla yatkın mı? Çek ileri tarihli olabilir
 * (taksit çekleri: 21.12 / 21.01 / 21.02), geriye dönük de birkaç ay eski
 * olabilir; ama 2032 ya da 2023 yanlış okumadır. Pencere: 200 gün geri,
 * 550 gün ileri.
 */
export function plausibleChequeDate(iso: string | null | undefined, receivedIso: string): boolean {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = Date.parse(`${iso}T00:00:00Z`);
  const r = Date.parse(`${receivedIso}T00:00:00Z`);
  if (!Number.isFinite(d) || !Number.isFinite(r)) return false;
  // 31.02 gibi takvimde olmayan gün
  if (new Date(d).toISOString().slice(0, 10) !== iso) return false;
  const days = (d - r) / 86_400_000;
  return days >= -200 && days <= 550;
}

export type ChequeDateVerdict = { date: string | null; note: string | null };

export function assessChequeDate(reads: ChequeRead[], receivedIso: string): ChequeDateVerdict {
  const seen = reads.map((r) => r.cheque_date ?? null).filter((d): d is string => !!d);
  const ok = Array.from(new Set(seen.filter((d) => plausibleChequeDate(d, receivedIso))));
  if (ok.length === 1) return { date: ok[0]!, note: null };
  if (ok.length > 1) {
    return { date: null, note: `Çek tarihi farklı okundu (${ok.map(trDate).join(" / ")}); boş bırakıldı.` };
  }
  if (seen.length > 0) {
    return {
      date: null,
      note: `Çek tarihi akla yatkın okunamadı (${Array.from(new Set(seen)).map(trDate).join(" / ")}); boş bırakıldı.`,
    };
  }
  return { date: null, note: "Çek tarihi okunamadı." };
}

const trDate = (iso: string) => iso.split("-").reverse().join(".");

/** MICR şeridinin ilk rakam grubu (çek numarası). */
export function chequeNoFromMicr(micr: string | null | undefined): string | null {
  if (!micr) return null;
  const first = micr.trim().split(/[^\d]+/).find((g) => g.length >= 5);
  return first ?? null;
}

export type ChequeNoVerdict = { cheque_no: string | null; note: string | null };

/**
 * Çek numarası: basılı numara ve MICR'ın ilk grubu, iki okumada. En çok
 * geçen değer en az iki kez geçiyorsa odur; yoksa ilk okumanın basılı
 * numarası kalır ve not düşülür (aynı çek iki kez yüklenmesin denetimi bu
 * numaraya bakar — 148376 ↔ 1483576 gibi bir eksik hane onu kör eder).
 */
export function assessChequeNo(reads: ChequeRead[]): ChequeNoVerdict {
  const votes = new Map<string, number>();
  for (const r of reads) {
    const printed = (r.cheque_no ?? "").replace(/\D/g, "");
    const micr = chequeNoFromMicr(r.micr_line);
    for (const v of [printed, micr]) if (v) votes.set(v, (votes.get(v) ?? 0) + 1);
  }
  if (votes.size === 0) return { cheque_no: null, note: null };
  const ranked = Array.from(votes.entries()).sort((a, b) => b[1] - a[1]);
  const [top, n] = ranked[0]!;
  if (n >= 2 && (ranked.length === 1 || ranked[1]![1] < n)) return { cheque_no: top, note: null };
  const first = (reads[0]?.cheque_no ?? "").replace(/\D/g, "") || top;
  return { cheque_no: first, note: `Çek numarası farklı okundu (${ranked.map((x) => x[0]).join(" / ")}).` };
}

/**
 * Para birimi: kutuda TL basılıdır. El yazısı ₺ / koruma çizgisi "£" sanılıp
 * GBP dönmüştü (Mavi Mağusa 19.12.2026, 12.500 TL çek). Yazıyla tutarda
 * "TL / Türk Lirası" geçiyorsa ya da okumalar çelişiyorsa TRY.
 */
export function assessChequeCurrency(
  reads: Array<ChequeRead & { amount_in_words?: string | null }>
): "TRY" | "USD" | "EUR" | "GBP" {
  const cur = Array.from(new Set(reads.map((r) => r.currency ?? "TRY")));
  // normalizeTr: JS'in \b sınırı ı / ü harflerini kelime saymaz.
  const wordsSayTl = reads.some((r) => /\b(tl|lirasi|lira)\b/.test(normalizeTr(r.amount_in_words ?? "")));
  if (cur.length !== 1 || wordsSayTl) return "TRY";
  const c = cur[0]!;
  return c === "USD" || c === "EUR" || c === "GBP" ? c : "TRY";
}
