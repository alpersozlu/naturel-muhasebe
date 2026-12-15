/**
 * Kredi çeki hareket listesi — satırları daraltma.
 *
 * Değişimde kasa çeki düzenler (eksi) ve bir iki dakika sonra aynı çeki yeni
 * fişte kullanır (artı). Listede bu tek olay iki satır tutuyordu; aynı gün,
 * aynı mağaza, aynı seri ve aynı tutarla düzenlenip kullanılan çek TEK satır
 * olur ("pair"). Kısmi kullanım, başka gün ya da başka mağazada kullanım
 * olduğu gibi ayrı satır kalır — orada takip edilecek bir bakiye vardır.
 */

export type VoucherTxnLike = {
  id: string;
  date: string;
  time: string | null;
  store_name: string | null;
  store_code: string | null;
  amount: number;
  serial: string | null;
};

export type VoucherRow<T extends VoucherTxnLike> =
  | { kind: "single"; key: string; txn: T }
  | { kind: "pair"; key: string; issue: T; use: T };

export type VoucherDay<T extends VoucherTxnLike> = {
  date: string;
  rows: VoucherRow<T>[];
  /** Gün içinde kullanılan / düzenlenen toplam (çiftler dahil). */
  used: number;
  issued: number;
  /** Aynı gün düzenlenip kullanılan çek sayısı. */
  pairs: number;
};

const CENT = 0.005;

/** Bir günün hareketlerini (gelen sırayı koruyarak) satırlara çevirir. */
export function voucherRows<T extends VoucherTxnLike>(txns: T[]): VoucherRow<T>[] {
  const partner = new Map<string, T>(); // txn id → eşi
  const free = new Map<string, T[]>(); // seri|mağaza|tutar → eşi bekleyen hareketler
  for (const t of txns) {
    if (!t.serial || t.amount === 0) continue;
    const key = `${t.serial}|${t.store_code ?? t.store_name ?? ""}|${Math.round(Math.abs(t.amount) * 100)}`;
    const waiting = free.get(key) ?? [];
    const i = waiting.findIndex((w) => Math.abs(w.amount + t.amount) < CENT);
    if (i >= 0) {
      const w = waiting.splice(i, 1)[0];
      partner.set(t.id, w);
      partner.set(w.id, t);
    } else {
      waiting.push(t);
    }
    free.set(key, waiting);
  }

  const rows: VoucherRow<T>[] = [];
  const done = new Set<string>();
  for (const t of txns) {
    if (done.has(t.id)) continue;
    const p = partner.get(t.id);
    if (p) {
      done.add(t.id);
      done.add(p.id);
      const issue = t.amount < 0 ? t : p;
      const use = t.amount < 0 ? p : t;
      rows.push({ kind: "pair", key: `${issue.id}+${use.id}`, issue, use });
    } else {
      done.add(t.id);
      rows.push({ kind: "single", key: t.id, txn: t });
    }
  }
  return rows;
}

/** Hareketleri gün gün gruplar (gelen sıra korunur — sorgu yeniden eskiye sıralı). */
export function voucherDays<T extends VoucherTxnLike>(txns: T[]): VoucherDay<T>[] {
  const byDay = new Map<string, T[]>();
  for (const t of txns) {
    const list = byDay.get(t.date) ?? [];
    list.push(t);
    byDay.set(t.date, list);
  }
  return Array.from(byDay.entries()).map(([date, list]) => {
    const rows = voucherRows(list);
    return {
      date,
      rows,
      used: list.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0),
      issued: list.filter((t) => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0),
      pairs: rows.filter((r) => r.kind === "pair").length,
    };
  });
}
