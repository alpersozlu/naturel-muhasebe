/**
 * Nebim server ↔ Mağaza Özeti: which of the four states is the day in?
 *
 * 17.12.2026 — Derimod Lefkoşa closed at 19:26 and the panel warned "Özet,
 * server'dan FAZLA −11.799,98". Nothing was wrong: the bridge delivers once an
 * hour, its last run was 18:58, and two sales were rung up after it. The next
 * run closed the gap by itself. A summary uploaded AFTER the last delivery
 * cannot be judged against it yet; that is "awaiting_sync", not a warning.
 *
 * The other direction (server above the summary) is never excused: a later
 * delivery can only add sales, so the gap would only grow.
 */
export type NebimCompareState = "match" | "summary_low" | "summary_high" | "awaiting_sync";

export type NebimCompareInput = {
  /** Nebim net − Mağaza Özeti. */
  difference: number;
  /** Last bridge delivery that touched this day's lines (ISO). */
  synced_at?: string | null;
  /** When the Mağaza Özeti was uploaded (ISO). */
  summary_uploaded_at?: string | null;
};

export function nebimCompareState(n: NebimCompareInput): NebimCompareState {
  if (Math.abs(n.difference) <= 1) return "match";
  if (n.difference > 0) return "summary_low";
  if (n.synced_at && n.summary_uploaded_at && Date.parse(n.synced_at) < Date.parse(n.summary_uploaded_at)) {
    return "awaiting_sync";
  }
  return "summary_high";
}

/** "18:58" — the stores' clock (Northern Cyprus), whatever the viewer's device says. */
export function storeClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Nicosia" });
}

function storeDay(iso: string): string {
  // Parts, not the locale's own pattern: without a year "tr-TR" writes "16/12".
  const parts = new Intl.DateTimeFormat("tr-TR", { day: "2-digit", month: "2-digit", timeZone: "Asia/Nicosia" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}.${get("month")}`;
}

/** The sentence under the title while the day waits for the next delivery.
 *  The day is named only when the two moments fall on different days. */
export function awaitingSyncText(n: NebimCompareInput): string {
  if (!n.synced_at || !n.summary_uploaded_at) return "";
  const sameDay = storeDay(n.synced_at) === storeDay(n.summary_uploaded_at);
  const stamp = (iso: string) => (sameDay ? storeClock(iso) : `${storeDay(iso)} ${storeClock(iso)}`);
  return `Nebim'in son aktarımı ${stamp(n.synced_at)}, özetin yüklenmesi ${stamp(n.summary_uploaded_at)}. Aradaki satışlar bir sonraki aktarımda gelir (saat başı); fark o zaman yeniden hesaplanır.`;
}
