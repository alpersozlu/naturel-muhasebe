/**
 * OTEL ANLAŞMALI SATIŞ GELİRİ (sahibi, 18.12.2026: "otel indirimli alışverişlerle
 * yapılan geliri de sistemde görmek istiyorum").
 *
 * Kaynak: Otel %10 kontrolüyle aynı fişler (NebimSaleLine; yönetim notu / fiş notu /
 * iskonto nedeni / kampanyada kurum adı geçen fişin TÜM satış satırları). Tip-İş otel
 * değildir, burada yoktur.
 *
 * GELİR = müşterinin ödediği tutar (`net_amount`, KDV dahil). `amount_vi` etiket
 * tutarıdır (indirim öncesi) — gelir sayılmaz. Ölçüm 18.12.2026: 85 fiş, etiket
 * 1.171.807,06 ↔ ödenen 732.205,53.
 *
 * İADE: fişin kendisinde iade satırı olmaz; iade ayrı bir fiştir. Aynı müşteri aynı
 * ürünü (kod + renk + beden) satıştan SONRA iade ettiyse o satış satırı gelirden
 * düşülür — satışın ayında (o satıştan kalan gelir 0'dır). Ortak "yabancı" müşteri
 * kartları eşleştirilmez (kimin iade ettiği bilinemez).
 */
import type { PrismaClient } from "@prisma/client";
import { MERIT_LINE_WHERE, NO_CARD_PROGRAMS, hotelOf, isMeritCampaign } from "./check";

export type HotelRevenueTotals = {
  /** otel indirimli fiş sayısı */
  invoices: number;
  /** müşterinin ödediği, iade düşülmeden (KDV dahil) */
  paid: number;
  /** sonradan iade edilen satırların ödenen tutarı */
  returned: number;
  /** gelir = paid − returned (KDV dahil) */
  net: number;
  /** gelirin KDV hariç karşılığı */
  ex_vat: number;
  /** verilen otel indirimi (elle dip iskonto + Nebim Merit kampanyasının %10'u) */
  hotel_discount: number;
};

export type HotelRevenue = {
  year: number;
  month: number;
  month_total: HotelRevenueTotals;
  year_total: HotelRevenueTotals;
  /** 12 ay, sırayla */
  by_month: Array<{ month: number } & HotelRevenueTotals>;
  by_hotel: Array<{ hotel: string; month: HotelRevenueTotals; year: HotelRevenueTotals }>;
  by_store: Array<{ store_id: string | null; store_name: string; month: HotelRevenueTotals; year: HotelRevenueTotals }>;
  /** verinin son günü (köprü tazeliği için) */
  last_invoice_date: string | null;
};

export type SoldLine = { date: string; customer: string | null; item: string; qty: number };
export type ReturnLine = { date: string; customer: string | null; item: string; qty: number };

/** Ortak müşteri kartı ("YABANCI GİRNE"…) — kişi değildir, iade eşleştirilmez. */
export function isGenericCustomerName(name: string | null | undefined): boolean {
  if (!name) return true;
  return name.toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/i̇/g, "i").includes("yabanci");
}

/**
 * Hangi satış satırının ne kadarı iade edildi (0…1). Saf; test edilir.
 * İadeler tarih sırasıyla işlenir; her iade, aynı müşterinin aynı üründeki
 * iadeden ÖNCEKİ en son, henüz tükenmemiş satışına yazılır. Önceki gün satış
 * yoksa aynı günkü satışa (aynı gün al–iade). Aynı gün satış varken önceki güne
 * bakılır, çünkü değişimde müşteri eskisini iade edip aynı ürünü o gün yeniden
 * alır: iade eski satışındır, yeni satış gelirde kalır.
 */
export function returnedShares(sold: SoldLine[], returns: ReturnLine[]): number[] {
  const share = sold.map(() => 0);
  const order = [...returns].sort((a, b) => a.date.localeCompare(b.date));
  for (const r of order) {
    if (!r.customer) continue;
    let left = Math.abs(r.qty);
    while (left > 1e-9) {
      let best = -1;
      for (let i = 0; i < sold.length; i++) {
        const s = sold[i]!;
        if (s.customer !== r.customer || s.item !== r.item || s.date > r.date || s.qty <= 0 || share[i]! >= 1 - 1e-9) continue;
        if (best < 0) best = i;
        else {
          const b = sold[best]!;
          const sameDay = s.date === r.date;
          const bestSameDay = b.date === r.date;
          if (bestSameDay !== sameDay ? bestSameDay : s.date > b.date) best = i;
        }
      }
      if (best < 0) break;
      const s = sold[best]!;
      const open = s.qty * (1 - share[best]!);
      const take = Math.min(open, left);
      share[best] = Math.min(1, share[best]! + take / s.qty);
      left -= take;
    }
  }
  return share;
}

const zero = (): HotelRevenueTotals => ({ invoices: 0, paid: 0, returned: 0, net: 0, ex_vat: 0, hotel_discount: 0 });
const r2 = (v: number) => Math.round(v * 100) / 100;
const round = (t: HotelRevenueTotals): HotelRevenueTotals => ({
  invoices: t.invoices,
  paid: r2(t.paid),
  returned: r2(t.returned),
  net: r2(r2(t.paid) - r2(t.returned)),
  ex_vat: r2(t.ex_vat),
  hotel_discount: r2(t.hotel_discount),
});

export function emptyHotelRevenue(year: number, month: number): HotelRevenue {
  return {
    year,
    month,
    month_total: zero(),
    year_total: zero(),
    by_month: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, ...zero() })),
    by_hotel: [],
    by_store: [],
    last_invoice_date: null,
  };
}

export async function buildHotelRevenue(
  prisma: PrismaClient,
  filter: { year: number; month: number; brand_id?: string; store_id?: string }
): Promise<HotelRevenue> {
  const from = new Date(Date.UTC(filter.year, 0, 1));
  const to = new Date(Date.UTC(filter.year, 11, 31));
  const scope = {
    ...(filter.store_id ? { store_id: filter.store_id } : {}),
    ...(filter.brand_id ? { store: { brand_id: filter.brand_id } } : {}),
  };

  const hits = await prisma.nebimSaleLine.findMany({
    where: { ...MERIT_LINE_WHERE, ...scope, invoice_date: { gte: from, lte: to } },
    select: { invoice_ref: true },
    distinct: ["invoice_ref"],
  });
  if (hits.length === 0) return emptyHotelRevenue(filter.year, filter.month);

  const lines = await prisma.nebimSaleLine.findMany({
    where: { invoice_ref: { in: hits.map((h) => h.invoice_ref) }, is_return: false, ...scope },
    select: {
      invoice_ref: true,
      invoice_date: true,
      store_id: true,
      store_name_raw: true,
      customer_code: true,
      customer_name: true,
      item_code: true,
      color_code: true,
      size: true,
      qty: true,
      net_amount: true,
      tax_base: true,
      doc_disc: true,
      mgmt_note: true,
      invoice_note: true,
      discount_reason: true,
      campaign: true,
      store: { select: { name: true } },
    },
    orderBy: [{ invoice_date: "asc" }, { invoice_ref: "asc" }],
  });

  // fişin kurumu: bütün satırlarının notlarından (kontrol ekranıyla aynı kural)
  const notes = new Map<string, string[]>();
  for (const l of lines) {
    const arr = notes.get(l.invoice_ref) ?? [];
    for (const n of [l.mgmt_note, l.invoice_note, l.discount_reason, l.campaign]) if (n) arr.push(n);
    notes.set(l.invoice_ref, arr);
  }
  const hotelByRef = new Map<string, string>();
  for (const [ref, arr] of Array.from(notes.entries())) {
    const h = hotelOf(arr.join(" | "));
    if (h && !NO_CARD_PROGRAMS.has(h)) hotelByRef.set(ref, h);
  }
  const kept = lines.filter((l) => hotelByRef.has(l.invoice_ref));
  if (kept.length === 0) return emptyHotelRevenue(filter.year, filter.month);

  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const itemKey = (l: { item_code: string | null; color_code: string | null; size: string | null }) => `${l.item_code ?? ""}|${l.color_code ?? ""}|${l.size ?? ""}`;
  const customerKey = (l: { customer_code: string | null; customer_name: string | null }) => (isGenericCustomerName(l.customer_name) ? null : l.customer_code ?? l.customer_name);

  const sold: SoldLine[] = kept.map((l) => ({ date: iso(l.invoice_date), customer: customerKey(l), item: itemKey(l), qty: Number(l.qty) }));
  const codes = Array.from(new Set(kept.filter((l) => customerKey(l) && l.customer_code).map((l) => l.customer_code!)));
  const returnsRaw = codes.length
    ? await prisma.nebimSaleLine.findMany({
        where: { is_return: true, customer_code: { in: codes }, invoice_date: { gte: from } },
        select: { invoice_date: true, customer_code: true, customer_name: true, item_code: true, color_code: true, size: true, qty: true },
      })
    : [];
  const shares = returnedShares(
    sold,
    returnsRaw.map((x) => ({ date: iso(x.invoice_date), customer: customerKey(x), item: itemKey(x), qty: Number(x.qty) }))
  );

  const out = emptyHotelRevenue(filter.year, filter.month);
  const yearT = zero();
  const monthT = zero();
  const months = Array.from({ length: 12 }, () => zero());
  const hotels = new Map<string, { month: HotelRevenueTotals; year: HotelRevenueTotals }>();
  const stores = new Map<string, { store_id: string | null; store_name: string; month: HotelRevenueTotals; year: HotelRevenueTotals }>();
  const seen = new Set<string>();
  let last: string | null = null;

  kept.forEach((l, i) => {
    const date = sold[i]!.date;
    const m = Number(date.slice(5, 7));
    const inMonth = m === filter.month;
    const hotel = hotelByRef.get(l.invoice_ref)!;
    const storeKey = l.store_id ?? l.store_name_raw ?? "?";
    if (!hotels.has(hotel)) hotels.set(hotel, { month: zero(), year: zero() });
    if (!stores.has(storeKey)) stores.set(storeKey, { store_id: l.store_id, store_name: l.store?.name ?? l.store_name_raw ?? "?", month: zero(), year: zero() });
    const h = hotels.get(hotel)!;
    const s = stores.get(storeKey)!;
    const targets = [yearT, months[m - 1]!, h.year, s.year, ...(inMonth ? [monthT, h.month, s.month] : [])];

    const paid = Number(l.net_amount ?? 0);
    const share = shares[i] ?? 0;
    const keep = 1 - share;
    // Nebim Merit kampanyasında %10 satır iskontosunun içindedir: ödenen = kampanyalı fiyat × 0,9
    const hotelDisc = Number(l.doc_disc ?? 0) + (isMeritCampaign(l.campaign) ? paid / 9 : 0);
    const firstOfInvoice = !seen.has(l.invoice_ref);
    seen.add(l.invoice_ref);
    for (const t of targets) {
      if (firstOfInvoice) t.invoices += 1;
      t.paid += paid;
      t.returned += paid * share;
      t.ex_vat += Number(l.tax_base ?? 0) * keep;
      t.hotel_discount += hotelDisc * keep;
    }
    if (!last || date > last) last = date;
  });

  out.year_total = round(yearT);
  out.month_total = round(monthT);
  out.by_month = months.map((t, i) => ({ month: i + 1, ...round(t) }));
  out.by_hotel = Array.from(hotels.entries())
    .map(([hotel, v]) => ({ hotel, month: round(v.month), year: round(v.year) }))
    .sort((a, b) => b.year.net - a.year.net);
  out.by_store = Array.from(stores.values())
    .map((v) => ({ ...v, month: round(v.month), year: round(v.year) }))
    .sort((a, b) => b.year.net - a.year.net);
  out.last_invoice_date = last;
  return out;
}
