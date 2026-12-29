import "server-only";
import sharp from "sharp";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { getAnthropic, OCR_MODEL } from "@/lib/anthropic";
import { preprocessReceipt } from "../preprocess";
import {
  posSlipOcrSchema,
  posSlipOutputSchema,
  type PosSlipOcr,
} from "../schemas/pos-slip";
import {
  POS_SLIP_SYSTEM_PROMPT,
  POS_SLIP_USER_PROMPT,
} from "../prompts/pos-slip";
import { CARDPLUS, IS_BANKASI, canonicalBankName, mentionsCardplus, mentionsMaxipuan } from "@/lib/bank-names";

/**
 * Fills an unread bank with CardPlus when the section's own rows name it. On
 * a single-bank slip the title and the day-end line count too; on a shared
 * strip only the section's own rows do, so one bank's wording never names
 * another's block. A bank that WAS read is never replaced.
 */
export function fillCardplusBank(
  sections: Array<{ bank_name: string; breakdown?: Array<{ label: string }> | null }>,
  slipTexts: Array<string | null | undefined>
): void {
  for (const s of sections) {
    if (s.bank_name.trim() !== "") continue;
    const texts = [...(s.breakdown ?? []).map((b) => b.label), ...(sections.length === 1 ? slipTexts : [])];
    if (mentionsCardplus(texts)) s.bank_name = CARDPLUS;
  }
}

/**
 * A section whose own rows print "MAXİPUAN" is an İş Bankası (Maximum) close,
 * whatever bank the reading put on it. Unlike the terminal-history fill this
 * DOES replace a read name: the rows are printed by the device itself, while
 * the "bank" may come from the pre-printed paper roll (Derimod Girne
 * 17.12.2026: a CardPlus-branded roll in the İş Bankası device → "CardPlus").
 * Only the section's own rows count, so a shared strip keeps its blocks apart.
 */
export function fixIsBankFromRows(sections: Array<{ bank_name: string; breakdown?: Array<{ label: string }> | null }>): void {
  for (const s of sections) {
    if (canonicalBankName(s.bank_name) === canonicalBankName(IS_BANKASI)) continue;
    if (mentionsMaxipuan((s.breakdown ?? []).map((b) => b.label))) s.bank_name = IS_BANKASI;
  }
}

/** Constrained decoders emit "" where the prompt says null; treat as null. */
function blankToNull<T extends Record<string, unknown>>(obj: T, keys: (keyof T)[]): T {
  for (const k of keys) {
    if (typeof obj[k] === "string" && (obj[k] as string).trim() === "") {
      (obj as Record<string, unknown>)[k as string] = null;
    }
  }
  return obj;
}

export async function parsePosSlip(opts: {
  buffer: Buffer;
  mimeType: string;
  /** Aynı dosya daha önce okunduysa (SHA-256) önceki ham çıktı — model ÇAĞRILMAZ (kredi harcanmaz). */
  cachedRaw?: unknown;
}): Promise<{ raw: unknown; parsed: PosSlipOcr; rawText: string; tiles: number }> {
  const isPdf = opts.mimeType === "application/pdf";

  // A long slip arrives as several tiles (top to bottom) in ONE request;
  // the prompt tells the model they are pieces of the same slip.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content: any[] = [];
  let tileCount = 1;
  let tiles: Buffer[] = [];
  if (opts.cachedRaw != null) {
    // önbellek: görsel işlenmez, model çağrılmaz
  } else if (isPdf) {
    content.push({
      type: "document",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: opts.buffer.toString("base64"),
      },
    });
  } else {
    const r = await preprocessReceipt(opts.buffer, opts.mimeType);
    tileCount = r.tiles.length;
    tiles = r.tiles;
    for (const tile of r.tiles) {
      content.push({
        type: "image",
        source: { type: "base64", media_type: r.mediaType, data: tile.toString("base64") },
      });
    }
  }
  content.push({ type: "text", text: POS_SLIP_USER_PROMPT });

  const client = getAnthropic();
  const startedAt = Date.now();
  // Structured output: the decoder cannot narrate ("ADIM 1 …") before the
  // JSON; its only scratchpad is `check_notes`, first in the schema.
  const liveCall = (timeout?: number) =>
    client.messages.parse(
      {
        model: OCR_MODEL,
        max_tokens: 2048,
        system: POS_SLIP_SYSTEM_PROMPT,
        messages: [{ role: "user", content }],
        output_config: { format: zodOutputFormat(posSlipOutputSchema) },
      },
      timeout ? { timeout } : undefined
    );
  type Resp = Awaited<ReturnType<typeof liveCall>>;
  const response: Resp =
    opts.cachedRaw != null ? ({ content: [], parsed_output: structuredClone(opts.cachedRaw) } as unknown as Resp) : await liveCall();

  const rawText = response.content
    .filter((c) => c.type === "text")
    .map((c) => (c as { type: "text"; text: string }).text)
    .join("\n");

  const out = response.parsed_output;
  if (!out) {
    throw new Error(`Claude returned non-JSON output: ${rawText.slice(0, 200)}`);
  }
  blankToNull(out, ["date", "date_raw", "rejection_reason"]);
  for (const s of out.sections) blankToNull(s, ["terminal_no"]);
  // A section with an amount stays even when its bank is unread (the bank is
  // often only a logo; the store's terminal history names it later — see
  // bank-from-terminal.ts). Only a section with neither is noise.
  out.sections = out.sections.filter(
    (s) => s.bank_name.trim() !== "" || s.net_amount != null || (s.total_candidates?.length ?? 0) > 0
  );

  fillCardplusBank(out.sections, [out.title_text, out.day_end_marker]);
  fixIsBankFromRows(out.sections);

  // A torn Optimum + Yapı Kredi strip: the Yapı Kredi piece ends with the
  // "ÖZET RAPORU" that repeats Koopbank's total, and the model — even while
  // writing "Koopbank's own block is not in this image" in check_notes —
  // still emits a Koopbank section from it (measured 2/2 on 07.09.2026).
  // A section whose only evidence is a single printed number, next to a
  // section that has a transaction list, a breakdown or a second printed
  // total, is that summary echo (or a torn tail): drop it — the bank's own
  // piece is uploaded on its own. When NO section has own-block evidence
  // (a summary-only piece, a plain single slip) nothing is dropped.
  const hasOwnBlock = (s: (typeof out.sections)[number]) =>
    (s.transaction_amounts?.length ?? 0) > 0 ||
    (s.breakdown?.length ?? 0) > 0 ||
    (s.total_candidates?.length ?? 0) >= 2;
  const summaryOnly: string[] = [];
  if (out.sections.some(hasOwnBlock)) {
    out.sections = out.sections.filter((s) => {
      if (hasOwnBlock(s)) return true;
      summaryOnly.push(s.bank_name);
      return false;
    });
  }

  // Vote on each bank's total: the printed totals the model saw plus the
  // sum of the card/type breakdown. See reconcileSectionTotal.
  const notes: string[] = [];
  // Banks whose total rests on ONE read that the slip's own lines contradict
  // and a second, enlarged look could not settle — shown to the store.
  const unverified: string[] = [];
  for (const sec of out.sections) {
    let r = reconcileSectionTotal(sec);
    if (r === TIE && tiles.length > 0) {
      r = await settleTieByZoom(client, tiles, sec);
      r = await settleByFreshRead(r, sec, out.sections.indexOf(sec), liveCall, startedAt, unverified);
    } else if (r == null && tiles.length > 0 && totalContradicted(sec)) {
      // Derimod Lefkoşa 27.11.2026: NET SATIŞ 203.900 read as 209.900 while
      // the breakdown rows added up to something else entirely — nothing
      // agreed, and the single read was accepted in silence. A total no
      // second source backs gets the enlarged second look too.
      r = await settleTieByZoom(client, tiles, sec);
      r = await settleByFreshRead(r, sec, out.sections.indexOf(sec), liveCall, startedAt, unverified);
      // Settled = the enlarged look backed a value with two reads; anything
      // else leaves the total on a single read the lines contradict.
      const settled = typeof r === "string" && /aynı|doğruladı|tuttu/.test(r);
      if (!settled && !(typeof r === "string" && r.includes(SELF_CONTRADICTED))) {
        const bd = breakdownSalesSum(sec);
        unverified.push(`${sec.bank_name || "Banka"}: toplam ${sec.net_amount}, döküm satırları ${Math.round(bd * 100) / 100}`);
      }
    }
    if (r && r !== TIE) notes.push(`${sec.bank_name}: ${r}`);
  }

  // A shared terminal (TechPOS: İş Bankası + Yapı Kredi) ends with ONE
  // slip-wide "Genel Toplam" = the sum of all banks. The model reads each
  // bank's block correctly (Yapı Kredi: 0 sales, 0,00) and then still puts
  // the grand total in that bank's net — measured 8/8 runs on the Mavi
  // Lefkoşa 19.09.2026 slip, old prompt and new: 27.768 counted twice. When
  // every bank's own figure is known and a bank's net is not its own figure
  // but the sum of them all, it is that echo: the own figure wins.
  if (out.sections.length >= 2) {
    const own = out.sections.map((sec) => {
      // Total rows ("Toplam", "Genel Toplam", "Net") repeat the lines above
      // them; counting them doubled a bank's figure (857d7c: 17.680 → 35.360).
      const lines = (sec.breakdown ?? []).filter((b) => !/toplam|genel|\bnet\b/i.test(b.label ?? ""));
      if (lines.length > 0) {
        return lines.reduce((a, b) => {
          const amt = b.amount ?? 0;
          return a + (/iade|iptal/i.test(b.label ?? "") ? -Math.abs(amt) : amt);
        }, 0);
      }
      const totalRow = (sec.breakdown ?? []).find((b) => /toplam|\bnet\b/i.test(b.label ?? ""));
      if (totalRow && totalRow.amount != null) return totalRow.amount;
      if (sec.sales_amount != null) return sec.sales_amount - (sec.refund_amount ?? 0);
      return null;
    });
    if (own.every((v): v is number => v !== null)) {
      const grand = own.reduce((a, b) => a + b, 0);
      out.sections.forEach((sec, i) => {
        const mine = own[i]!;
        if (sec.net_amount != null && !near(sec.net_amount, mine) && near(sec.net_amount, grand)) {
          notes.push(`${sec.bank_name}: ${sec.net_amount} slibin GENEL TOPLAMI idi; bankanın kendi tutarı ${mine} alındı`);
          sec.net_amount = mine;
        }
      });
    }
  }

  // Same echo, decided by the count alone: a bank whose own block says
  // 0 transactions cannot carry the other banks' total.
  if (out.sections.length >= 2) {
    out.sections.forEach((sec, i) => {
      const others = out.sections.filter((_, j) => j !== i).reduce((a, o) => a + (o.net_amount ?? 0), 0);
      if (sec.sales_count === 0 && sec.net_amount != null && sec.net_amount > 0 && near(sec.net_amount, others)) {
        notes.push(`${sec.bank_name}: 0 işlemli bölümde ${sec.net_amount} öteki bankaların toplamıydı; 0 alındı`);
        sec.net_amount = 0;
      }
    });
  }

  // Singular fields mirror the first bank (legacy consumers, fingerprints).
  const first = out.sections[0];
  const raw = {
    ...out,
    bank_name: first?.bank_name || null,
    terminal_no: first?.terminal_no ?? null,
    sales_count: first?.sales_count ?? null,
    sales_amount: first?.sales_amount ?? null,
    refund_count: first?.refund_count ?? null,
    refund_amount: first?.refund_amount ?? null,
    net_amount: first?.net_amount ?? null,
    ...(notes.length ? { total_reconciliation: notes } : {}),
    ...(summaryOnly.length ? { summary_only_banks: summaryOnly } : {}),
    ...(unverified.length ? { unverified_totals: unverified } : {}),
  };
  const parsed = posSlipOcrSchema.parse({
    ...raw,
    title_text: typeof raw.title_text === "string" && raw.title_text.trim() ? raw.title_text.slice(0, 200) : null,
    interim_marker:
      typeof raw.interim_marker === "string" && raw.interim_marker.trim() ? raw.interim_marker.slice(0, 200) : null,
    day_end_marker:
      typeof raw.day_end_marker === "string" && raw.day_end_marker.trim() ? raw.day_end_marker.slice(0, 200) : null,
  });
  return { raw, parsed, rawText, tiles: tileCount };
}

const near = (a: number, b: number) => Math.abs(a - b) <= 0.05;

/** reconcileSectionTotal's "cannot decide from the numbers" result. */
const TIE = "__tie__";

const secondLookSchema = z.object({
  printed_totals: z.array(z.number()),
  breakdown_amounts: z.array(z.number()),
});

/**
 * Second look at 2× magnification when a printed total and the breakdown
 * disagree by one digit. Each tile is cut in two and enlarged to Claude's
 * edge cap, so every glyph is drawn about twice as large as in the first
 * pass, and the model is asked to re-read ONLY the disputed lines, digit by
 * digit. Whichever side the fresh reading agrees with wins; if it agrees
 * with neither, the printed total stands (the bank's own line, for a human
 * to check). This is exactly the check a person makes with a magnifier —
 * it was how the true totals of both measured slips were established.
 */
async function settleTieByZoom(
  client: ReturnType<typeof getAnthropic>,
  tiles: Buffer[],
  sec: {
    net_amount: number | null;
    sales_amount: number | null;
    breakdown?: Array<{ label: string; count: number | null; amount: number | null }>;
    total_candidates?: number[];
    evidence_tiles?: number[];
  }
): Promise<string | null> {
  const printed = (sec.total_candidates ?? []).find((c) => c > 0);
  const rows = (sec.breakdown ?? []).filter((r) => r.amount != null && !/iade|iptal/i.test(r.label));
  const bdSum = rows.reduce((a, r) => a + (r.amount ?? 0), 0);
  if (printed == null || rows.length === 0) return null;
  // Only the tiles the model said carry this bank's breakdown and totals —
  // enlarging all of them took 40 s on a five-tile slip and blew the 60 s
  // function budget. Fallback: the last tile (totals sit at the end of a
  // strip). At most two tiles, four images, and a hard 20 s cap on the
  // call: whatever the second look cannot settle in that time is left to
  // the printed total, never to the function being killed.
  const wanted = (sec.evidence_tiles ?? [])
    .map((n) => Math.round(n) - 1)
    .filter((i) => i >= 0 && i < tiles.length);
  const pick = (wanted.length > 0 ? Array.from(new Set(wanted)) : [tiles.length - 1])
    .filter((i) => i >= 0)
    .slice(-2);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const content: any[] = [];
    for (const t of pick.map((i) => tiles[i]!)) {
      const m = await sharp(t).metadata();
      const h = m.height ?? 0;
      const w = m.width ?? 0;
      if (!h || !w) continue;
      const half = Math.ceil(h / 2);
      const ov = Math.round(h * 0.06);
      for (const top of [0, Math.max(0, half - ov)]) {
        const height = Math.min(h - top, half + ov);
        const zoomed = await sharp(t)
          .extract({ left: 0, top, width: w, height })
          .resize({ width: 1568, height: 1568, fit: "inside" })
          .jpeg({ quality: 85 })
          .toBuffer();
        content.push({
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: zoomed.toString("base64") },
        });
      }
    }
    const rowList = rows.map((r) => `${r.label}: ${r.amount}`).join("; ");
    content.push({
      type: "text",
      text:
        `Bu büyütülmüş parçalar aynı POS gün sonu slibine ait. İlk okumada iki değer ` +
        `çelişti: basılı TOPLAM ${printed} ile kart/işlem tipi kırılımının toplamı ${bdSum} ` +
        `(satırlar: ${rowList}). Aralarında tek hane fark var; biri yanlış okunmuş. ` +
        `Yalnız şunları RAKAM RAKAM, büyüteçle bakar gibi tekrar oku: (1) slipte basılı her ` +
        `TOPLAM / GENEL TOPLAM / T.TUTAR satırı → printed_totals; (2) kırılım satırlarının ` +
        `her birinin tutarı, aynı sırayla → breakdown_amounts. 5↔6, 3↔8, 2↔3, 0↔8 ` +
        `karışmalarına özellikle dikkat et. Önceki okumaları KOPYALAMA; gördüğünü yaz.`,
    });
    const t0 = Date.now();
    const response = await client.messages.parse(
      {
        model: OCR_MODEL,
        max_tokens: 512,
        messages: [{ role: "user", content }],
        output_config: { format: zodOutputFormat(secondLookSchema) },
      },
      { timeout: 20_000 }
    );
    console.info(
      `[OCR] POS second look: ${content.length - 1} images from tiles ${pick.map((i) => i + 1).join(",")} in ${Date.now() - t0} ms`
    );
    const look = response.parsed_output;
    if (!look) return null;
    const { winner, why } = decideSecondLook({
      printed,
      bdSum,
      newPrinted: look.printed_totals,
      newBd: look.breakdown_amounts.reduce((a, b) => a + b, 0),
    });
    const before = sec.net_amount;
    if (before != null && near(before, winner)) return `net ${before} korundu — ${why}`;
    sec.net_amount = Math.round(winner * 100) / 100;
    if (sec.sales_amount == null || (before != null && near(sec.sales_amount, before))) {
      sec.sales_amount = sec.net_amount;
    }
    return `net ${before} → ${sec.net_amount} — ${why}`;
  } catch (e) {
    console.warn("[OCR] POS second look failed", e);
    return null;
  }
}

/** Marks a second look whose own total and own rows are one digit apart. */
export const SELF_CONTRADICTED = "kendi içinde çelişti";

/**
 * What the enlarged second look decides. Pure, so the table is testable.
 *
 * Mavi Lefkoşa 21.12.2026 (İş Bankası, NET SATIŞ 69.545,00): the first read
 * gave total 69.645 and rows adding up to 74.545 (SATIŞ 33.455 read as
 * 38.455). The enlarged look read the rows right — 69.545 — and the total
 * as 69.645 AGAIN, and the old rule called that "the printed total
 * confirmed": the same glyph read the same wrong way twice, while the
 * look's own rows said otherwise by exactly one digit. Measured afterwards
 * on that slip: at 2× the total came back 69.645 in 12 of 12 reads (with
 * and without the earlier figures in the question), the rows 69.545 in 12
 * of 12. Re-reading one line is not a second source; the slip's arithmetic
 * is. So when the enlarged look's rows and its total differ by one digit,
 * neither side is declared confirmed — the caller takes a fresh full read
 * and accepts it only if its total equals its own rows (settleByFreshRead).
 */
export function decideSecondLook(i: {
  printed: number;
  bdSum: number;
  newPrinted: number[];
  newBd: number;
}): { winner: number; why: string } {
  const newPrinted = i.newPrinted.filter((c) => c > 0);
  const { printed, bdSum, newBd } = i;
  const supports = (v: number) => (newPrinted.some((c) => near(c, v)) ? 1 : 0) + (near(newBd, v) ? 1 : 0);
  const forPrinted = supports(printed);
  const forBd = supports(bdSum);
  const tail = `(basılı ${newPrinted.join("/")}, kırılım ${newBd})`;
  // The enlarged look agrees WITH ITSELF (its printed total = the sum of
  // its own breakdown rows): two independent reads at 2×, whatever the
  // first pass said.
  const selfConsistent = newBd > 0 ? newPrinted.find((c) => near(c, newBd)) : undefined;
  if (selfConsistent != null) {
    return { winner: selfConsistent, why: `ikinci bakışta basılı toplam ile kırılım toplamı aynı (${selfConsistent})` };
  }
  if (forBd > forPrinted) return { winner: bdSum, why: `ikinci bakış kırılımı doğruladı ${tail}` };
  if (newBd > 0 && newPrinted.some((c) => oneDigitApart(c, newBd))) {
    return { winner: printed, why: `ikinci bakış ${SELF_CONTRADICTED}: toplam ile satırlar tek hane farklı ${tail}` };
  }
  if (forPrinted > forBd) return { winner: printed, why: `ikinci bakış basılı toplamı doğruladı ${tail}` };
  return { winner: printed, why: `ikinci bakış karar veremedi, basılı toplam bırakıldı ${tail}` };
}

/**
 * Third step, only after a second look that contradicted itself: read the
 * whole slip once more and take that read's total IF it equals the sum of
 * its own rows — a read whose arithmetic closes is self-verifying (on the
 * 21.12.2026 slip a fresh read closed at 69.545 in 4 of 4). Anything else
 * leaves the total as it is and names it to the store as unverified.
 *
 * Bounded by the function's 60 s: attempted only while under 28 s, with a
 * 22 s cap on the call; skipped or timed out is "unverified", never a
 * killed function and an upload stuck in "processing".
 */
export async function settleByFreshRead(
  note: string | null,
  sec: SecEvidence & { bank_name?: string; sales_amount: number | null },
  index: number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  liveCall: (timeout?: number) => Promise<any>,
  startedAt: number,
  unverified: string[]
): Promise<string | null> {
  if (typeof note !== "string" || !note.includes(SELF_CONTRADICTED)) return note;
  const flag = () => {
    unverified.push(
      `${sec.bank_name || "Banka"}: toplam ${sec.net_amount}, satırların toplamı ${Math.round(breakdownSalesSum(sec) * 100) / 100} — fişle karşılaştırın`
    );
    return note;
  };
  if (Date.now() - startedAt > 28_000) return flag();
  try {
    const again = (await liveCall(22_000))?.parsed_output;
    const secs: Array<SecEvidence & { bank_name?: string }> = again?.sections ?? [];
    const twin =
      secs.find((x) => sec.bank_name && x.bank_name && x.bank_name.trim() === sec.bank_name.trim()) ?? secs[index];
    if (!twin) return flag();
    const rows = breakdownSalesSum(twin);
    const closed = rows > 0 ? (twin.total_candidates ?? []).find((c) => c > 0 && near(c, rows)) : undefined;
    if (closed == null) return flag();
    const before = sec.net_amount;
    sec.net_amount = Math.round(closed * 100) / 100;
    if (sec.sales_amount == null || (before != null && near(sec.sales_amount, before))) sec.sales_amount = sec.net_amount;
    sec.breakdown = twin.breakdown;
    sec.total_candidates = twin.total_candidates;
    return `net ${before} → ${sec.net_amount} — yeniden okumada basılı toplam ile satırların toplamı tuttu (${closed}); ${note}`;
  } catch (e) {
    console.warn("[OCR] POS fresh read failed", e);
    return flag();
  }
}

type SecEvidence = {
  net_amount: number | null;
  breakdown?: Array<{ label: string; count: number | null; amount: number | null }>;
  total_candidates?: number[];
  transaction_amounts?: number[];
};

/** "İPTAL" / "IPTAL" / "iptal" → "iptal": JS'in /i bayrağı Türkçe İ ve ı'yı eşlemez. */
const foldTr = (l: string | null | undefined) => (l ?? "").replace(/[İIı]/g, "i").toLowerCase();
const isTotalRow = (l: string | null | undefined) => /toplam|genel|\bnet\b/.test(foldTr(l));
const isRefundRow = (l: string | null | undefined) => /iade|iptal|ipt\b|\bip\b/.test(foldTr(l));

/** Sum of the breakdown's sales rows (no refund / cancel rows, no total rows). */
function breakdownSalesSum(sec: SecEvidence): number {
  return (sec.breakdown ?? [])
    .filter((r) => r.amount != null && !isTotalRow(r.label) && !isRefundRow(r.label))
    .reduce((a, r) => a + (r.amount ?? 0), 0);
}

/**
 * The net stands on one kind of evidence and the slip's own lines say
 * otherwise: a breakdown with at least two non-zero sales rows whose sum is
 * not the net (with or without the refund rows), no transaction list that adds
 * up to the net. (A breakdown that is exactly twice the net repeats its own
 * subtotal rows — not a contradiction.)
 */
export function totalContradicted(sec: SecEvidence): boolean {
  if (sec.net_amount == null || sec.net_amount <= 0) return false;
  const rows = (sec.breakdown ?? []).filter((r) => r.amount != null && !isTotalRow(r.label));
  const refunds = rows.filter((r) => isRefundRow(r.label)).reduce((a, r) => a + Math.abs(r.amount ?? 0), 0);
  const sales = rows.filter((r) => !isRefundRow(r.label) && (r.amount ?? 0) > 0);
  if (sales.length < 2) return false;
  const bd = sales.reduce((a, r) => a + (r.amount ?? 0), 0);
  // Net = satışlar, ya da satışlar − iade/iptal.
  if (near(bd, sec.net_amount) || near(bd - refunds, sec.net_amount) || near(bd, sec.net_amount * 2)) return false;
  const tx = (sec.transaction_amounts ?? []).filter((a) => a > 0);
  if (tx.length >= 3 && near(tx.reduce((a, b) => a + b, 0), sec.net_amount)) return false;
  return true;
}

/** Same number of digits (in kuruş) and exactly one position differs. */
function oneDigitApart(a: number, b: number): boolean {
  const sa = String(Math.round(a * 100));
  const sb = String(Math.round(b * 100));
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) diff++;
  return diff === 1;
}

/**
 * Decide a bank's net total from the evidence on the slip rather than from
 * one line. A Yapı Kredi 31.08.2026 slip printed 91.530,00 three ways —
 * PEŞİN TOPLAM, the four-row card breakdown (6.700 + 38.149 + 39.081 +
 * 7.600, counts 1+19+17+1 = 38) and the GRUP KAPAMA line — but the last
 * one sat in a fold and read as 91.610,00; the prompt's "prefer the
 * bottom-most total" picked exactly that.
 *
 * Votes: every printed candidate is one vote for its value; the breakdown
 * sum is one vote; a breakdown whose counts add up to the sales count is a
 * second vote for its sum. The value with the most votes wins when it has
 * at least two; otherwise the model's own net_amount stands. Mutates the
 * section; returns a one-line note for diagnostics, or null if untouched.
 */
export function reconcileSectionTotal(sec: {
  net_amount: number | null;
  sales_amount: number | null;
  sales_count: number | null;
  breakdown?: Array<{ label: string; count: number | null; amount: number | null }>;
  total_candidates?: number[];
  transaction_amounts?: number[];
}): string | null {
  // Evidence KINDS, not raw votes: the same value must be backed by two
  // independent sources. Measured on one slip: in one run the breakdown was
  // misread with the counts still right, in another the printed total was
  // misread (91.530 → 91.630) while breakdown and transaction list both
  // said 91.530. Neither the printed line nor the breakdown alone is
  // trustworthy; agreement between two different kinds is.
  const votes = new Map<number, { kinds: Set<string>; why: string[] }>();
  const vote = (v: number, kind: string, why: string) => {
    const key = Array.from(votes.keys()).find((k) => near(k, v)) ?? v;
    const cur = votes.get(key) ?? { kinds: new Set<string>(), why: [] };
    cur.kinds.add(kind);
    cur.why.push(why);
    votes.set(key, cur);
  };
  for (const c of sec.total_candidates ?? []) if (c > 0) vote(c, "printed", "basılı toplam");

  const rows = (sec.breakdown ?? []).filter((r) => r.amount != null);
  const isRefund = (l: string) => /iade|iptal/i.test(l);
  const tx = (sec.transaction_amounts ?? []).filter((a) => a > 0);
  // Derimod Lefkoşa 03.11.2026 (TechPOS "SLİP BİLGİ"): the slip has no card
  // breakdown, only the transaction list, and the model copied that list
  // into `breakdown` (SATIŞ 1..8, count 1 each) as well. The two "kinds"
  // were the same eight numbers; one of them misread (2.000 → 21.000) and
  // they outvoted the printed Toplam 48.040 together: 67.040 was recorded.
  // A breakdown that is the transaction list is ONE source, not two.
  const bdIsTxList =
    rows.length > 0 &&
    rows.length === tx.length &&
    rows.every((r, i) => near(r.amount ?? 0, tx[i]!)) ;
  if (rows.length > 0 && !bdIsTxList) {
    const sales = rows.filter((r) => !isRefund(r.label));
    const sum = sales.reduce((a, r) => a + (r.amount ?? 0), 0);
    const cnt = sales.reduce((a, r) => a + (r.count ?? 0), 0);
    if (sum > 0) {
      const countOk = sec.sales_count != null && cnt === sec.sales_count;
      vote(sum, "breakdown", `kırılım toplamı (${sales.length} satır${countOk ? `, adet ${cnt} tutuyor` : ""})`);
    }
  }
  if (tx.length >= 3) {
    const sum = tx.reduce((a, b) => a + b, 0);
    vote(sum, "transactions", `işlem listesi toplamı (${tx.length} satır)`);
  }
  if (votes.size === 0) return null;

  let best: { v: number; n: number; why: string[] } | null = null;
  for (const [v, x] of Array.from(votes.entries())) {
    if (!best || x.kinds.size > best.n) best = { v, n: x.kinds.size, why: x.why };
  }
  if (!best) return null;
  if (best.n < 2) {
    // The one pattern seen again and again: a printed total and a complete
    // breakdown (counts add up) that differ in exactly ONE digit. Measured
    // both ways — once the bold total was misread (91.530 → 91.630), once a
    // breakdown row was (33.630 → 23.630) — so neither side can be
    // preferred from the numbers. Signal a tie; the caller takes a second,
    // zoomed look (settleTieByZoom).
    const printed = Array.from(votes.entries()).find(([, x]) => x.kinds.has("printed"));
    const broken = Array.from(votes.entries()).find(
      ([, x]) => x.kinds.has("breakdown") && x.why.some((w) => w.includes("adet"))
    );
    if (printed && broken && oneDigitApart(printed[0], broken[0])) return TIE;
    // No two sources agree. If every printed total says the same number and
    // the model's net is instead the SUM OF LINES (transaction list or
    // breakdown), the net came from adding up many small reads, each with
    // its own misread risk; the device's own printed total is the figure
    // the bank settles. Printed wins; the line that explains the gap by
    // itself is named for the human check.
    const printedVals = (sec.total_candidates ?? []).filter((c) => c > 0);
    const printedAgree = printedVals.length > 0 && printedVals.every((c) => near(c, printedVals[0]!));
    if (printedAgree && sec.net_amount != null && !near(sec.net_amount, printedVals[0]!)) {
      const P = printedVals[0]!;
      const txSum = tx.reduce((a, b) => a + b, 0);
      const bdSum = rows.filter((r) => !isRefund(r.label)).reduce((a, r) => a + (r.amount ?? 0), 0);
      const netIsLineSum = (tx.length >= 3 && near(sec.net_amount, txSum)) || (rows.length > 0 && near(sec.net_amount, bdSum));
      if (netIsLineSum) {
        const lines = tx.length >= 3 && near(sec.net_amount, txSum) ? tx : rows.map((r) => r.amount ?? 0);
        const sum = lines.reduce((a, b) => a + b, 0);
        // Which single line, re-read, would make the list add up to P? Only
        // lines large enough to absorb the gap qualify; among several, the one
        // whose corrected value looks like a misread of it (a dropped digit,
        // 21000 → 2000, or one digit changed) is named; otherwise none is.
        const fixed = (t: number) => Math.round((P - (sum - t)) * 100) / 100;
        const looksMisread = (t: number, f: number) => {
          const a = String(Math.round(t)), b = String(Math.round(f));
          if (oneDigitApart(t, f)) return true;
          if (a.length === b.length + 1) { let j = 0; for (const ch of a) if (ch === b[j]) j++; return j === b.length; }
          return false;
        };
        const cands = lines.map((t, i) => ({ i, t, f: fixed(t) })).filter((c) => c.f > 0 && !near(c.f, c.t));
        const pick = cands.length === 1 ? cands[0] : cands.find((c) => looksMisread(c.t, c.f));
        const culpritIdx = pick ? pick.i : -1;
        const culprit =
          culpritIdx >= 0
            ? `; satır ${culpritIdx + 1} ${lines[culpritIdx]} okundu, basılı toplama göre ${Math.round((P - (sum - lines[culpritIdx]!)) * 100) / 100} olmalı`
            : "";
        const before = sec.net_amount;
        sec.net_amount = Math.round(P * 100) / 100;
        if (sec.sales_amount == null || near(sec.sales_amount, before)) sec.sales_amount = sec.net_amount;
        return `net ${before} → ${sec.net_amount} (basılı toplam esas alındı; satır toplamı ${Math.round(sum * 100) / 100} uyuşmuyor${culprit})`;
      }
    }
    return null;
  }
  if (sec.net_amount != null && near(sec.net_amount, best.v)) return null;

  const before = sec.net_amount;
  sec.net_amount = Math.round(best.v * 100) / 100;
  if (sec.sales_amount == null || (before != null && near(sec.sales_amount, before))) {
    sec.sales_amount = sec.net_amount;
  }
  return `net ${before} → ${sec.net_amount} (${best.n} kanıt: ${best.why.join(", ")})`;
}
