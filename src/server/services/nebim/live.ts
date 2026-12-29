import type { PrismaClient } from "@prisma/client";

/**
 * CANLI SATIŞ EKRANI (sahibi, 26.12.2026): üç Derimod mağazasının bugünkü
 * satışını tek ekranda, köprü dakikada bir gönderdikçe yenilenen hâliyle
 * gösterir. Buradaki her rakam o günün Nebim satırlarından hesaplanır.
 *
 * Tutarlar KDV DAHİL (`net_amount`): ekran kasadan geçen parayı gösterir,
 * mağaza özetindeki "satış" ile aynı rakamdır. Sayfanın öbür sekmeleri KDV
 * hariç çalışır; ekranda bu açıkça yazılır.
 *
 * SAAT: `created_date` kasa saatidir ve UTC'ymiş gibi saklanır — üstüne saat
 * eklenmez, UTC bileşenleri doğrudan okunur. "Şu an" da kasa saatine
 * (Kıbrıs) çevrilip aynı ölçüyle karşılaştırılır.
 *
 * ÖNCEKİ GÜN AÇILAN FİŞ (29.12.2026): kasada bir gün açılıp ertesi gün
 * tamamlanan fişin fatura tarihi tamamlandığı gündür ama `created_date`
 * açıldığı günde kalır (Girne 1-R-7-99607: 28.12 18:03'te açıldı, 29.12'de
 * kesildi; ekran 16:33'te "18:03 · en son satış" gösterdi). Böyle fişin
 * bugünkü saati BİLİNMEZ: toplama girer, saati yazılmaz (`opened_on` dolar),
 * "en son satış" sayılmaz ve grafikte gün başına yazılır.
 */

export const LIVE_STORES = [
  { code: "S01", name: "Lefkoşa" },
  { code: "S03", name: "Girne" },
  { code: "S02", name: "Mağusa" },
] as const;
export type LiveStoreCode = (typeof LIVE_STORES)[number]["code"];

/** Mağazaların bulunduğu saat dilimi (Kuzey Kıbrıs). */
export const LIVE_TIME_ZONE = "Asia/Famagusta";
/** Grafiğin kapsadığı kasa saatleri (dakika): 09:00 – 21:00, yarım saatlik adım. */
export const LIVE_DAY_START = 9 * 60;
export const LIVE_DAY_END = 21 * 60;
const STEP = 30;
const RECENT_LIMIT = 14;

export type LiveLine = {
  invoice_ref: string;
  nebim_store_code: string | null;
  created_date: Date | null;
  is_return: boolean;
  is_completed: boolean;
  item_desc: string | null;
  salesperson_name: string | null;
  payment_type: string | null;
  card_type: string | null;
  net_amount: number;
};

export type LiveReceipt = {
  ref: string;
  store_code: LiveStoreCode | null;
  store_name: string;
  /** Kasa saati, dakika (gün başından); saat bilinmiyorsa null. */
  minutes: number | null;
  /** "17:28" */
  time: string | null;
  /** Fiş önceki bir gün açılıp bu gün tamamlandıysa açıldığı gün (YYYY-AA-GG); saati o yüzden yoktur. */
  opened_on: string | null;
  salesperson: string | null;
  first_item: string | null;
  /** Fişteki ürün adları (en çok 4) — en son satış satırında hepsi yazılır. */
  items: string[];
  item_count: number;
  net: number;
  is_return: boolean;
  payment: string | null;
};

export type LiveStore = {
  code: LiveStoreCode;
  name: string;
  net: number;
  receipts: number;
  last_time: string | null;
  last_amount: number | null;
  /** Kasada açık (askıdaki) fiş sayısı — toplama girmez. */
  open_receipts: number;
};

export type LivePoint = {
  /** Kasa saati, dakika. */
  m: number;
  /** O ana kadarki bugünkü toplam; henüz gelmemiş saat için null. */
  today: number | null;
  /** Geçen hafta aynı gün, o ana kadarki toplam. */
  last_week: number;
};

export type LiveSnapshot = {
  date: string;
  now_minutes: number;
  total_net: number;
  /** Satış fişi sayısı (iadeler hariç). */
  receipt_count: number;
  avg_basket: number;
  return_count: number;
  return_total: number;
  open_count: number;
  open_total: number;
  last_receipt: LiveReceipt | null;
  stores: LiveStore[];
  recent: LiveReceipt[];
  series: LivePoint[];
  compare: {
    date: string;
    /** Geçen hafta aynı gün, şu anki saate kadar. */
    same_time: number;
    full_day: number;
    /** (bugün − geçen hafta bu saat) / geçen hafta bu saat; karşılaştırılacak rakam yoksa null. */
    pct: number | null;
  };
  last_ingest_at: string | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutesOf = (d: Date | null) => (d ? d.getUTCHours() * 60 + d.getUTCMinutes() : null);
const storeName = (code: string | null) => LIVE_STORES.find((s) => s.code === code)?.name ?? code ?? "—";
const storeCode = (code: string | null): LiveStoreCode | null =>
  LIVE_STORES.find((s) => s.code === code)?.code ?? null;

function paymentLabel(type: string | null, card: string | null): string | null {
  if (!type) return null;
  const t = type.trim();
  if (/kredi kart/i.test(t) && card?.trim()) return /nakit/i.test(t) ? `Nakit + ${card.trim()}` : card.trim();
  return t;
}

/**
 * Satırları fişlere toplar. Fişin saati satırların ortak `created_date`'idir;
 * `day` (fatura günü) verilir ve fiş başka bir gün açılmışsa saat yazılmaz.
 */
export function groupReceipts(lines: LiveLine[], day?: string): (LiveReceipt & { is_completed: boolean })[] {
  const map = new Map<string, LiveReceipt & { is_completed: boolean; all_return: boolean }>();
  for (const l of lines) {
    let r = map.get(l.invoice_ref);
    if (!r) {
      const openedDay = l.created_date ? l.created_date.toISOString().slice(0, 10) : null;
      const otherDay = day != null && openedDay != null && openedDay !== day;
      const m = otherDay ? null : minutesOf(l.created_date);
      r = {
        ref: l.invoice_ref,
        store_code: storeCode(l.nebim_store_code),
        store_name: storeName(l.nebim_store_code),
        minutes: m,
        time: m == null ? null : hhmm(m),
        opened_on: otherDay ? openedDay : null,
        salesperson: l.salesperson_name?.trim() || null,
        first_item: l.item_desc?.trim() || null,
        items: [],
        item_count: 0,
        net: 0,
        is_return: false,
        payment: paymentLabel(l.payment_type, l.card_type),
        is_completed: l.is_completed,
        all_return: true,
      };
      map.set(l.invoice_ref, r);
    }
    r.item_count += 1;
    const name = l.item_desc?.trim();
    if (name && r.items.length < 4) r.items.push(name);
    r.net += l.net_amount;
    if (!l.is_return) r.all_return = false;
    if (!l.is_completed) r.is_completed = false;
  }
  return Array.from(map.values()).map(({ all_return, ...r }) => ({
    ...r,
    net: round2(r.net),
    is_return: all_return || r.net < 0,
  }));
}

/** t dakikasına kadar (dahil) kesilmiş fişlerin toplamı. Saati bilinmeyen fiş gün başına yazılır. */
function cumulativeAt(receipts: { minutes: number | null; net: number }[], t: number): number {
  let s = 0;
  for (const r of receipts) if ((r.minutes ?? 0) <= t) s += r.net;
  return round2(s);
}

export function buildLiveSnapshot(input: {
  date: string;
  now_minutes: number;
  today: LiveLine[];
  last_week_date: string;
  last_week: LiveLine[];
  last_ingest_at: Date | null;
}): LiveSnapshot {
  const all = groupReceipts(input.today, input.date);
  const done = all.filter((r) => r.is_completed);
  const open = all.filter((r) => !r.is_completed);
  const sales = done.filter((r) => !r.is_return);
  const returns = done.filter((r) => r.is_return);
  const byTimeDesc = [...done].sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1) || (a.ref < b.ref ? 1 : -1));

  const total = round2(done.reduce((s, r) => s + r.net, 0));
  const salesTotal = sales.reduce((s, r) => s + r.net, 0);

  const stores: LiveStore[] = LIVE_STORES.map((st) => {
    const mine = done.filter((r) => r.store_code === st.code);
    const last = byTimeDesc.find((r) => r.store_code === st.code && !r.is_return) ?? null;
    return {
      code: st.code,
      name: st.name,
      net: round2(mine.reduce((s, r) => s + r.net, 0)),
      receipts: mine.filter((r) => !r.is_return).length,
      last_time: last?.time ?? null,
      last_amount: last?.net ?? null,
      open_receipts: open.filter((r) => r.store_code === st.code).length,
    };
  });

  const lw = groupReceipts(input.last_week, input.last_week_date).filter((r) => r.is_completed);
  const now = input.now_minutes;
  // Grafik noktaları: yarım saatlik adımlar + tam "şu an" (büyük rakamla aynı
  // değeri göstersin diye). Gün bittiyse "şu an" son adıma sabitlenir.
  const marks = new Set<number>();
  for (let m = LIVE_DAY_START; m <= LIVE_DAY_END; m += STEP) marks.add(m);
  const nowMark = Math.min(Math.max(now, LIVE_DAY_START), LIVE_DAY_END);
  marks.add(nowMark);
  const series: LivePoint[] = Array.from(marks)
    .sort((a, b) => a - b)
    .map((m) => ({
      m,
      // Son nokta günün tamamını taşır: 21:00'den sonra kesilen fiş de toplamda.
      today: m > nowMark ? null : m === nowMark ? total : cumulativeAt(done, m),
      last_week: m === LIVE_DAY_END ? round2(lw.reduce((s, r) => s + r.net, 0)) : cumulativeAt(lw, m),
    }));

  const sameTime = cumulativeAt(lw, now);
  const fullDay = round2(lw.reduce((s, r) => s + r.net, 0));

  const strip = (r: LiveReceipt & { is_completed: boolean }): LiveReceipt => {
    const out: LiveReceipt & { is_completed?: boolean } = { ...r };
    delete out.is_completed;
    return out;
  };

  return {
    date: input.date,
    now_minutes: now,
    total_net: total,
    receipt_count: sales.length,
    avg_basket: sales.length ? round2(salesTotal / sales.length) : 0,
    return_count: returns.length,
    return_total: round2(returns.reduce((s, r) => s + r.net, 0)),
    open_count: open.length,
    open_total: round2(open.reduce((s, r) => s + r.net, 0)),
    last_receipt: (() => {
      const r = byTimeDesc.find((x) => !x.is_return);
      return r ? strip(r) : null;
    })(),
    stores,
    recent: byTimeDesc.slice(0, RECENT_LIMIT).map(strip),
    series,
    compare: {
      date: input.last_week_date,
      same_time: sameTime,
      full_day: fullDay,
      pct: sameTime > 0 ? Math.round(((total - sameTime) / sameTime) * 1000) / 10 : null,
    },
    last_ingest_at: input.last_ingest_at?.toISOString() ?? null,
  };
}

/** Kasa saatine göre bugünün tarihi ve gün içi dakikası. */
export function kasaNow(now: Date = new Date()): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: LIVE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

const dayOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const shift = (iso: string, days: number) => {
  const d = dayOf(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const SELECT = {
  invoice_ref: true,
  nebim_store_code: true,
  created_date: true,
  is_return: true,
  is_completed: true,
  item_desc: true,
  salesperson_name: true,
  payment_type: true,
  card_type: true,
  net_amount: true,
} as const;

type DbRow = Omit<LiveLine, "net_amount"> & { net_amount: { toNumber(): number } | null };

export async function loadLiveSnapshot(prisma: PrismaClient, now: Date = new Date()): Promise<LiveSnapshot> {
  const { date, minutes } = kasaNow(now);
  const lastWeek = shift(date, -7);
  // `is_completed` adıyla anılınca istemcinin "yalnız tamamlanmış" süzgeci
  // devreden çıkar (koşulsuz süzgeç = hepsi): açık fişleri de ayrıca sayıyoruz.
  const both = {};
  const [today, prev, fresh] = await Promise.all([
    prisma.nebimSaleLine.findMany({
      where: { company_code: 1, invoice_date: dayOf(date), is_completed: both },
      select: SELECT,
      orderBy: [{ invoice_ref: "asc" }, { sort_order: "asc" }],
    }),
    prisma.nebimSaleLine.findMany({
      where: { company_code: 1, invoice_date: dayOf(lastWeek), is_completed: true },
      select: SELECT,
      orderBy: [{ invoice_ref: "asc" }, { sort_order: "asc" }],
    }),
    // Tüm tabloyu taramamak için son günlerle sınırlı: nabız bugünün satırına,
    // saatlik çalışma son üç güne dokunur.
    prisma.nebimSaleLine.aggregate({
      where: { company_code: 1, invoice_date: { gte: dayOf(shift(date, -4)) }, is_completed: both },
      _max: { updated_at: true },
    }),
  ]);
  const toLine = (l: DbRow): LiveLine => ({ ...l, net_amount: l.net_amount?.toNumber() ?? 0 });
  return buildLiveSnapshot({
    date,
    now_minutes: minutes,
    today: today.map(toLine),
    last_week_date: lastWeek,
    last_week: prev.map(toLine),
    last_ingest_at: fresh._max?.updated_at ?? null,
  });
}
