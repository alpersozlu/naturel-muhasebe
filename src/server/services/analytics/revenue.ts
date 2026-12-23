import "server-only";
import { effectiveSummary, cumulativePrevSummarySelect } from "@/server/services/verification/effective-summary";
import type { PrismaClient } from "@prisma/client";
import type { AnalyticsFilter } from "@/lib/zod-schemas/analytics";
import { canonicalBankName, cardplusVia, CARDPLUS } from "@/lib/bank-names";

export type RevenueSummary = {
  // ---- Core (current month) ----
  total: number;
  cash: number;
  pos: number;
  loyalty: number;
  daily_avg: number;
  active_days: number;
  daily_series: Array<{ day: number; cash: number; pos: number; total: number }>;
  by_store: Array<{
    store_id: string;
    store_name: string;
    total: number;
    cash: number;
    pos: number;
    loyalty: number;
  }>;
  /** POS fişlerinden (özetten değil). `parts`: CardPlus satırının hangi banka üzerinden geçtiği. */
  by_bank: Array<{ bank_name: string; total: number; count: number; parts?: Array<{ label: string; total: number }> }>;
  /** Cari ay POS fişleri toplamı — özetlerdeki kart toplamıyla (pos) mutabakat için. */
  bank_slips_total: number;
  /** Nakit ve kart dışı ödemeler: Kartuş, çek, havale… (total − cash − pos). */
  other: number;

  // ---- Veri kapsamı ----
  coverage: {
    /** Ay sürüyorsa düne kadar geçen gün (bugünün verisi varsa bugün dahil), bittiyse ayın gün sayısı. */
    elapsed_days: number;
    ongoing: boolean;
    stores: Array<{ store_id: string; store_name: string; days: number; first_day: number; last_day: number }>;
  };
  /**
   * Karşılaştırmalar AYNI GÜN ARALIĞINDA yapılır (ay sürüyorsa 1..son veri
   * günü) ve iki tarafta da yüklenmiş mağaza-günü yeterliyse "comparable".
   * Eylül 2026 gibi sisteme kısmen girilmiş bir ay +%362 gibi anlamsız bir
   * artış gösteriyordu (30.10.2026 denetimi).
   */
  compare: {
    window_end_day: number;
    current_total: number;
    current_store_days: number;
    mom: CompareSide;
    yoy: CompareSide;
  };

  // ---- Trends ----
  /** Aynı filtre kapsamı, geçen ayın toplam cirosu */
  prev_month_total: number;
  /** Aynı filtre kapsamı, geçen yıl aynı ay toplam cirosu */
  prev_year_total: number;
  /** Son 12 ay (kronolojik, en eski → en yeni). Eksik aylar 0 ile doldurulur. */
  sparkline: Array<{ month_key: string; label: string; total: number }>;
  /** Son 3 ay (kronolojik). Nakit oranı sağlık göstergesi için. */
  cash_ratio_trend: Array<{ month_key: string; label: string; cash: number; total: number; ratio: number }>;

  // ---- Splits ----
  by_brand: Array<{
    brand_id: string;
    brand_name: string;
    total: number;
    cash: number;
    pos: number;
    prev_month_total: number;
    /** Aynı gün aralığında geçen ay + karşılaştırılabilir mi */
    mom: CompareSide;
    sparkline: Array<{ month_key: string; total: number }>;
    stores: Array<{ store_id: string; store_name: string; total: number; cash: number; pos: number }>;
  }>;
  /** Pzt (0) → Pzr (6) sıralı, sadece cari ay */
  weekday_pattern: Array<{ dow: number; label: string; total: number; days: number; avg: number }>;

  /**
   * Mağazalar aylara göre (sahibi, 23.12.2026: "eski aylara göre kıyaslama
   * yapmam lazım"). Seçili ayla biten, verisi olan en çok 6 ay; her mağaza
   * için ayın cirosu, nakdi ve özeti yüklenmiş gün sayısı. `mom` seçili ayı
   * geçen ayın AYNI GÜN ARALIĞIYLA karşılaştırır (ay sürerken 1..son veri
   * günü) — süren ayı bitmiş ayın tamamıyla kıyaslamak hep "düşüş" gösterirdi.
   */
  store_months: {
    months: Array<{ month_key: string; label: string; year: number; days_in_month: number; current: boolean }>;
    /** Baştan atılan ay sayısı: sisteme yarıdan azı girilmiş eski aylar sütun olmaz. */
    skipped_partial: number;
    rows: StoreMonthsRow[];
    /** Bütün mağazalar — aynı sütunlar. */
    total: StoreMonthsRow;
  };
};

export type StoreMonthCell = {
  total: number;
  cash: number;
  /** Özeti yüklenmiş gün sayısı (Toplam satırında mağaza-günü). */
  days: number;
  /** O ay için beklenen günün %80'inden azı yüklü — rakam ayın tamamı değil. */
  partial: boolean;
};

export type StoreMonthsRow = {
  store_id: string;
  store_name: string;
  brand_name: string;
  /** `months` ile aynı sırada. */
  cells: StoreMonthCell[];
  mom: CompareSide & {
    /** Nakit payındaki değişim, puan (0,023 = +2,3 puan) — yalnız comparable ise. */
    cash_share_change: number | null;
    /** Seçili ayın kendisi eksik yüklü (geçen ayın aynı günlerinin %80'inden az) — karşılaştırılmaz. */
    cur_short: boolean;
  };
};

export type CompareSide = {
  /** Aynı gün aralığında karşılaştırılan dönemin cirosu */
  prev_total: number;
  prev_store_days: number;
  /** Değişim oranı (0,12 = %12) — yalnız comparable ise */
  change: number | null;
  comparable: boolean;
};

/** Karşılaştırılan dönemin mağaza-günü bu dönemin en az bu kadarı olmalı. */
const COMPARABLE_COVERAGE = 0.8;

function compareSide(curTotal: number, curStoreDays: number, prevTotal: number, prevStoreDays: number): CompareSide {
  const comparable = prevStoreDays > 0 && prevTotal > 0 && prevStoreDays >= curStoreDays * COMPARABLE_COVERAGE;
  return {
    prev_total: prevTotal,
    prev_store_days: prevStoreDays,
    change: comparable ? (curTotal - prevTotal) / prevTotal : null,
    comparable,
  };
}

/** Europe/Istanbul takvim günü (KKTC = TR saati). */
function todayParts(): { y: number; m: number; d: number } {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date())
    .split("-")
    .map(Number) as [number, number, number];
  return { y, m, d };
}

function num(v: { toNumber: () => number } | null | undefined): number {
  return v ? v.toNumber() : 0;
}

const MONTH_LABELS_SHORT = [
  "Oca", "Şub", "Mar", "Nis", "May", "Haz",
  "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara",
];

const WEEKDAY_LABELS = ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"];

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function ymKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

const noCompare: CompareSide = { prev_total: 0, prev_store_days: 0, change: null, comparable: false };

/** Erişebildiği mağaza olmayan kullanıcı için boş özet. */
export function emptyRevenueSummary(): RevenueSummary {
  return {
    total: 0,
    cash: 0,
    pos: 0,
    loyalty: 0,
    daily_avg: 0,
    active_days: 0,
    daily_series: [],
    by_store: [],
    by_bank: [],
    bank_slips_total: 0,
    other: 0,
    coverage: { elapsed_days: 0, ongoing: false, stores: [] },
    compare: { window_end_day: 0, current_total: 0, current_store_days: 0, mom: noCompare, yoy: noCompare },
    prev_month_total: 0,
    prev_year_total: 0,
    sparkline: [],
    cash_ratio_trend: [],
    by_brand: [],
    weekday_pattern: [],
    store_months: {
      months: [],
      skipped_partial: 0,
      rows: [],
      total: { store_id: "", store_name: "", brand_name: "", cells: [], mom: { ...noCompare, cash_share_change: null, cur_short: false } },
    },
  };
}

export async function revenueSummary(
  prisma: PrismaClient,
  filter: AnalyticsFilter
): Promise<RevenueSummary> {
  const currentStart = new Date(Date.UTC(filter.year, filter.month - 1, 1));
  const currentEnd = new Date(Date.UTC(filter.year, filter.month, 1));
  // 13-month rolling window: prev-year same-month → current end (exclusive)
  const extStart = new Date(Date.UTC(filter.year - 1, filter.month - 1, 1));

  // Resolve store scope (brand → all stores under brand)
  let storeIds: string[] | undefined = filter.store_id ? [filter.store_id] : undefined;
  if (!storeIds && filter.brand_id) {
    const stores = await prisma.store.findMany({
      where: { brand_id: filter.brand_id, deleted_at: null },
      select: { id: true },
    });
    storeIds = stores.map((s) => s.id);
  }

  const storeScope = storeIds ? { store_id: { in: storeIds } } : {};

  // 13-month summary fetch — single query covers current + trends + brand split
  const extSummaries = await prisma.storeSummary.findMany({
    where: {
      daily_record: { date: { gte: extStart, lt: currentEnd }, ...storeScope },
    },
    include: {
      daily_record: {
        include: {
          store: { include: { brand: true } },
          cumulative_prev: { select: cumulativePrevSummarySelect },
        },
      },
    },
  });

  // Current-month POS slips for bank breakdown (only current month needed)
  const posSlips = await prisma.posSlip.findMany({
    where: {
      daily_record: { date: { gte: currentStart, lt: currentEnd }, ...storeScope },
      upload: { status: { in: ["parsed", "confirmed"] } },
    },
  });

  // ---- Aggregate buckets ----
  type MonthBucket = { total: number; cash: number; pos: number };
  const monthlyAll: Record<string, MonthBucket> = {};
  const monthlyByBrand: Record<string, Record<string, MonthBucket>> = {};
  const brandNames: Record<string, string> = {};
  // Cari ay: marka → mağaza → toplam
  const currentStoresByBrand: Record<
    string,
    Record<string, { store_name: string; total: number; cash: number; pos: number }>
  > = {};

  let total = 0;
  let cash = 0;
  let pos = 0;
  let loyalty = 0;
  const activeDays = new Set<string>();
  const daily: Record<number, { cash: number; pos: number; total: number }> = {};
  const byStoreMap: Record<string, { name: string; total: number; cash: number; pos: number; loyalty: number }> = {};
  const weekdayTotals: Array<{ total: number; daySet: Set<string> }> = Array.from(
    { length: 7 },
    () => ({ total: 0, daySet: new Set<string>() })
  );

  // Gün düzeyinde: ay → gün → { ciro, mağaza-günü } (genel ve marka başına) —
  // aynı gün aralığında karşılaştırma için.
  type DayCell = { total: number; cash: number; stores: Set<string> };
  const dayAll: Record<string, Record<number, DayCell>> = {};
  const dayByBrand: Record<string, Record<string, Record<number, DayCell>>> = {};
  const dayByStore: Record<string, Record<string, Record<number, DayCell>>> = {};
  const storeMeta: Record<string, { name: string; brand: string }> = {};
  const addDay = (bag: Record<string, Record<number, DayCell>>, mk: string, d: number, store: string, amount: number, cashAmount: number) => {
    const cell = ((bag[mk] ??= {})[d] ??= { total: 0, cash: 0, stores: new Set() });
    cell.total += amount;
    cell.cash += cashAmount;
    cell.stores.add(store);
  };
  const coverageMap: Record<string, { name: string; days: Set<number> }> = {};

  for (const s of extSummaries) {
    const date = s.daily_record.date;
    const mk = monthKey(date);
    // Cumulative (Mavi) days: subtract the previous day's summary.
    const eff = effectiveSummary(s, s.daily_record.cumulative_prev?.store_summary);
    const sTotal = eff.sales;
    const sCash = eff.cash;
    const sCC = eff.cc;
    const sLoyalty = eff.loyalty;
    const brandId = s.daily_record.store.brand_id;
    const brandName = s.daily_record.store.brand.name;
    brandNames[brandId] = brandName;

    addDay(dayAll, mk, date.getUTCDate(), s.daily_record.store_id, sTotal, sCash);
    addDay((dayByBrand[brandId] ??= {}), mk, date.getUTCDate(), s.daily_record.store_id, sTotal, sCash);
    addDay((dayByStore[s.daily_record.store_id] ??= {}), mk, date.getUTCDate(), s.daily_record.store_id, sTotal, sCash);
    storeMeta[s.daily_record.store_id] ??= { name: s.daily_record.store.name, brand: brandName };

    // All-stores monthly bucket
    monthlyAll[mk] ??= { total: 0, cash: 0, pos: 0 };
    monthlyAll[mk].total += sTotal;
    monthlyAll[mk].cash += sCash;
    monthlyAll[mk].pos += sCC;

    // Per-brand monthly bucket
    monthlyByBrand[brandId] ??= {};
    monthlyByBrand[brandId]![mk] ??= { total: 0, cash: 0, pos: 0 };
    monthlyByBrand[brandId]![mk]!.total += sTotal;
    monthlyByBrand[brandId]![mk]!.cash += sCash;
    monthlyByBrand[brandId]![mk]!.pos += sCC;

    // Current-month-only aggregations
    if (date >= currentStart && date < currentEnd) {
      const dayN = date.getUTCDate();
      total += sTotal;
      cash += sCash;
      pos += sCC;
      loyalty += sLoyalty;
      activeDays.add(date.toISOString());
      (coverageMap[s.daily_record.store_id] ??= { name: s.daily_record.store.name, days: new Set() }).days.add(dayN);

      daily[dayN] ??= { cash: 0, pos: 0, total: 0 };
      daily[dayN].cash += sCash;
      daily[dayN].pos += sCC;
      daily[dayN].total += sTotal;

      const sid = s.daily_record.store_id;
      byStoreMap[sid] ??= { name: s.daily_record.store.name, total: 0, cash: 0, pos: 0, loyalty: 0 };
      byStoreMap[sid].total += sTotal;
      byStoreMap[sid].cash += sCash;
      byStoreMap[sid].pos += sCC;
      byStoreMap[sid].loyalty += sLoyalty;

      // Per-brand store map (current month only)
      currentStoresByBrand[brandId] ??= {};
      currentStoresByBrand[brandId]![sid] ??= {
        store_name: s.daily_record.store.name,
        total: 0,
        cash: 0,
        pos: 0,
      };
      currentStoresByBrand[brandId]![sid]!.total += sTotal;
      currentStoresByBrand[brandId]![sid]!.cash += sCash;
      currentStoresByBrand[brandId]![sid]!.pos += sCC;

      const dow = (date.getUTCDay() + 6) % 7; // 0=Mon
      weekdayTotals[dow]!.total += sTotal;
      weekdayTotals[dow]!.daySet.add(date.toISOString());
    }
  }

  // Özeti olmayan ama "yüklü" sayılan günler: "satış olmadı" diye 0,00 ile
  // kapatılan gün ve gün birleşmesinin özetsiz günleri (özet grubun son
  // günündedir, bütün grubu kapsar). Ciroya 0 eklerler; yalnız kapsam ve
  // "karşılaştırılabilir mi" sayımına girerler. Sayılmadıklarında birleşmesi
  // çok olan mağaza (Derimod Lefkoşa, Kasım 2026: 30 günün 24'ü özetli) eksik
  // yüklenmiş görünüp karşılaştırma dışı kalıyordu.
  const groupsWithSummary = new Set(extSummaries.map((s) => s.daily_record.merge_group_id).filter((g): g is string => !!g));
  const quietDays = await prisma.dailyRecord.findMany({
    where: {
      date: { gte: extStart, lt: currentEnd },
      ...storeScope,
      store_summary: null,
      OR: [{ no_sales: true }, { merge_group_id: { not: null } }],
    },
    select: { store_id: true, date: true, no_sales: true, merge_group_id: true, store: { select: { name: true, brand_id: true, brand: { select: { name: true } } } } },
  });
  for (const r of quietDays) {
    if (!r.no_sales && !(r.merge_group_id && groupsWithSummary.has(r.merge_group_id))) continue;
    const mk = monthKey(r.date);
    const dayN = r.date.getUTCDate();
    addDay(dayAll, mk, dayN, r.store_id, 0, 0);
    addDay((dayByBrand[r.store.brand_id] ??= {}), mk, dayN, r.store_id, 0, 0);
    addDay((dayByStore[r.store_id] ??= {}), mk, dayN, r.store_id, 0, 0);
    storeMeta[r.store_id] ??= { name: r.store.name, brand: r.store.brand.name };
    brandNames[r.store.brand_id] ??= r.store.brand.name;
    if (r.date >= currentStart && r.date < currentEnd) {
      (coverageMap[r.store_id] ??= { name: r.store.name, days: new Set() }).days.add(dayN);
    }
  }

  // ---- Bank breakdown (current month) ----
  const byBankMap: Record<string, { total: number; count: number; parts: Record<string, number> }> = {};
  let bank_slips_total = 0;
  for (const p of posSlips) {
    const bank = canonicalBankName(p.bank_name);
    const amount = num(p.net_amount_try);
    const b = (byBankMap[bank] ??= { total: 0, count: 0, parts: {} });
    b.total += amount;
    b.count += 1;
    if (bank === CARDPLUS) {
      const via = cardplusVia(p.bank_name) ?? "banka yazmıyor";
      b.parts[via] = (b.parts[via] ?? 0) + amount;
    }
    bank_slips_total += amount;
  }

  // ---- Daily series (current month, zero-filled) ----
  const daysInMonth = new Date(Date.UTC(filter.year, filter.month, 0)).getUTCDate();
  const daily_series = Array.from({ length: daysInMonth }, (_, i) => {
    const d = i + 1;
    const v = daily[d] ?? { cash: 0, pos: 0, total: 0 };
    return { day: d, ...v };
  });

  // ---- By store / By bank (sorted) ----
  const by_store = Object.entries(byStoreMap)
    .map(([id, v]) => ({
      store_id: id,
      store_name: v.name,
      total: v.total,
      cash: v.cash,
      pos: v.pos,
      loyalty: v.loyalty,
    }))
    .sort((a, b) => b.total - a.total);

  const by_bank = Object.entries(byBankMap)
    .map(([bank_name, v]) => {
      const parts = Object.entries(v.parts)
        .map(([label, total]) => ({ label, total }))
        .sort((a, b) => b.total - a.total);
      return { bank_name, total: v.total, count: v.count, ...(parts.length ? { parts } : {}) };
    })
    .sort((a, b) => b.total - a.total);

  // ---- Sparkline: last 12 months, oldest → newest ----
  const sparkline: Array<{ month_key: string; label: string; total: number }> = [];
  for (let offset = 11; offset >= 0; offset--) {
    const d = new Date(Date.UTC(filter.year, filter.month - 1 - offset, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const key = ymKey(y, m);
    sparkline.push({
      month_key: key,
      label: MONTH_LABELS_SHORT[m - 1]!,
      total: monthlyAll[key]?.total ?? 0,
    });
  }

  // ---- Cash ratio trend: last 3 months ----
  const cash_ratio_trend: RevenueSummary["cash_ratio_trend"] = [];
  for (let offset = 2; offset >= 0; offset--) {
    const d = new Date(Date.UTC(filter.year, filter.month - 1 - offset, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const key = ymKey(y, m);
    const bucket = monthlyAll[key] ?? { total: 0, cash: 0, pos: 0 };
    cash_ratio_trend.push({
      month_key: key,
      label: MONTH_LABELS_SHORT[m - 1]!,
      cash: bucket.cash,
      total: bucket.total,
      ratio: bucket.total > 0 ? bucket.cash / bucket.total : 0,
    });
  }

  // ---- Prev month / prev year (same filter scope) ----
  const prevMonthDate = new Date(Date.UTC(filter.year, filter.month - 2, 1));
  const prevMonthKey = ymKey(prevMonthDate.getUTCFullYear(), prevMonthDate.getUTCMonth() + 1);
  const prev_month_total = monthlyAll[prevMonthKey]?.total ?? 0;
  const prevYearKey = ymKey(filter.year - 1, filter.month);
  const prev_year_total = monthlyAll[prevYearKey]?.total ?? 0;

  // ---- Aynı gün aralığında karşılaştırma + kapsam ----
  const currentKey = ymKey(filter.year, filter.month);
  const today = todayParts();
  const ongoing = today.y === filter.year && today.m === filter.month;
  const future = today.y < filter.year || (today.y === filter.year && today.m < filter.month);
  const dataDays = Object.keys(dayAll[currentKey] ?? {}).map(Number);
  const window_end_day = ongoing ? Math.max(0, ...dataDays) || today.d : daysInMonth;
  // Gün sonu ertesi gün yüklenir: süren ayda bugün henüz eksik sayılmaz.
  const elapsed_days = future ? 0 : ongoing ? Math.max(window_end_day, today.d - 1, 1) : daysInMonth;
  /** Ayın 1..cutoff günleri: ciro + mağaza-günü. cutoff ≥ ayın uzunluğu ise tüm ay. */
  const windowOf = (bag: Record<string, Record<number, DayCell>>, mk: string, cutoff: number) => {
    let total = 0;
    let cash = 0;
    let storeDays = 0;
    for (const [d, cell] of Object.entries(bag[mk] ?? {})) {
      if (Number(d) > cutoff) continue;
      total += cell.total;
      cash += cell.cash;
      storeDays += cell.stores.size;
    }
    return { total, cash, storeDays };
  };
  const cutoff = ongoing ? window_end_day : 31;
  const curWin = windowOf(dayAll, currentKey, cutoff);
  const momWin = windowOf(dayAll, prevMonthKey, cutoff);
  const yoyWin = windowOf(dayAll, prevYearKey, cutoff);
  const compare: RevenueSummary["compare"] = {
    window_end_day,
    current_total: curWin.total,
    current_store_days: curWin.storeDays,
    mom: compareSide(curWin.total, curWin.storeDays, momWin.total, momWin.storeDays),
    yoy: compareSide(curWin.total, curWin.storeDays, yoyWin.total, yoyWin.storeDays),
  };
  // ("Satış olmadı" günleri ve birleşmenin özetsiz günleri yukarıda kapsama eklendi.)
  const coverage: RevenueSummary["coverage"] = {
    elapsed_days,
    ongoing,
    stores: Object.entries(coverageMap)
      .map(([store_id, v]) => {
        const days = Array.from(v.days).sort((a, b) => a - b);
        return { store_id, store_name: v.name, days: days.length, first_day: days[0] ?? 0, last_day: days[days.length - 1] ?? 0 };
      })
      .sort((a, b) => a.store_name.localeCompare(b.store_name, "tr")),
  };

  // ---- By brand (current month + prev + 12-month spark) ----
  const by_brand = Object.entries(monthlyByBrand)
    .map(([brandId, months]) => {
      const cur = months[currentKey] ?? { total: 0, cash: 0, pos: 0 };
      const prev = months[prevMonthKey]?.total ?? 0;
      const brandSpark: Array<{ month_key: string; total: number }> = [];
      for (let offset = 11; offset >= 0; offset--) {
        const d = new Date(Date.UTC(filter.year, filter.month - 1 - offset, 1));
        const key = ymKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
        brandSpark.push({ month_key: key, total: months[key]?.total ?? 0 });
      }
      const storesMap = currentStoresByBrand[brandId] ?? {};
      const stores = Object.entries(storesMap)
        .map(([store_id, v]) => ({
          store_id,
          store_name: v.store_name,
          total: v.total,
          cash: v.cash,
          pos: v.pos,
        }))
        .sort((a, b) => b.total - a.total);
      const bCur = windowOf(dayByBrand[brandId] ?? {}, currentKey, cutoff);
      const bPrev = windowOf(dayByBrand[brandId] ?? {}, prevMonthKey, cutoff);
      return {
        brand_id: brandId,
        brand_name: brandNames[brandId] ?? "—",
        total: cur.total,
        cash: cur.cash,
        pos: cur.pos,
        prev_month_total: prev,
        mom: compareSide(bCur.total, bCur.storeDays, bPrev.total, bPrev.storeDays),
        sparkline: brandSpark,
        stores,
      };
    })
    .sort((a, b) => b.total - a.total);

  // ---- Mağazalar aylara göre: seçili ayla biten, verisi olan en çok 6 ay ----
  const STORE_MONTHS = 6;
  /** Baştaki ay, bütün mağazaların beklenen gününün bu kadarından azı yüklüyse sütun olmaz. */
  const MIN_MONTH_COVERAGE = 0.5;
  let monthCols: RevenueSummary["store_months"]["months"] = [];
  for (let offset = STORE_MONTHS - 1; offset >= 0; offset--) {
    const d = new Date(Date.UTC(filter.year, filter.month - 1 - offset, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    monthCols.push({ month_key: ymKey(y, m), label: MONTH_LABELS_SHORT[m - 1]!, year: y, days_in_month: new Date(Date.UTC(y, m, 0)).getUTCDate(), current: offset === 0 });
  }
  // Sıra, mağaza sıralamasıyla aynı (seçili ayın cirosu); o ay verisi olmayan
  // ama önceki aylarda görünen mağaza sona eklenir.
  const rankedIds = by_store.map((s) => s.store_id);
  const windowKeys = new Set(monthCols.map((c) => c.month_key));
  const laterIds = Object.keys(dayByStore)
    .filter((id) => !rankedIds.includes(id) && Object.keys(dayByStore[id]!).some((mk) => windowKeys.has(mk)))
    .sort((a, b) => (storeMeta[a]?.name ?? "").localeCompare(storeMeta[b]?.name ?? "", "tr"));
  const storeMonthIds = [...rankedIds, ...laterIds];
  const storeCount = Math.max(1, storeMonthIds.length);
  const expectedDays = (c: (typeof monthCols)[number]) => (c.current ? elapsed_days : c.days_in_month);
  // Baştaki verisiz ya da sisteme çok az girilmiş ayları at (Ağustos–Eylül
  // 2026: mağaza başına birkaç gün — yan yana konunca "ciro 30 kat arttı"
  // gibi okunur). İlk yeterli aydan sonrası, boş olsa da sütun kalır.
  let skipped_partial = 0;
  while (monthCols.length > 1) {
    const c = monthCols[0]!;
    const w = windowOf(dayAll, c.month_key, 31);
    if (w.storeDays >= expectedDays(c) * storeCount * MIN_MONTH_COVERAGE) break;
    if (w.storeDays > 0) skipped_partial += 1;
    monthCols = monthCols.slice(1);
  }
  /** Bir satırın (mağaza ya da bütün mağazalar) ay hücreleri. `n`: beklenen gün çarpanı. */
  const monthCells = (bag: Record<string, Record<number, DayCell>>, n: number): StoreMonthCell[] =>
    monthCols.map((c) => {
      const w = windowOf(bag, c.month_key, 31);
      return { total: w.total, cash: w.cash, days: w.storeDays, partial: w.storeDays > 0 && w.storeDays < expectedDays(c) * n * COMPARABLE_COVERAGE };
    });
  const momOf = (bag: Record<string, Record<number, DayCell>>): StoreMonthsRow["mom"] => {
    const cur = windowOf(bag, currentKey, cutoff);
    const prev = windowOf(bag, prevMonthKey, cutoff);
    const side = compareSide(cur.total, cur.storeDays, prev.total, prev.storeDays);
    // Tek mağazada ters yön de önemli: seçili ayın günleri eksikse "düşüş"
    // gerçek değil (Mavi Girne, Aralık 2026: 22 günün 17'si yüklü → −%25).
    const cur_short = side.comparable && cur.storeDays < prev.storeDays * COMPARABLE_COVERAGE;
    const comparable = side.comparable && !cur_short;
    return {
      ...side,
      comparable,
      change: comparable ? side.change : null,
      cash_share_change: comparable && cur.total > 0 && prev.total > 0 ? cur.cash / cur.total - prev.cash / prev.total : null,
      cur_short,
    };
  };
  const store_months: RevenueSummary["store_months"] = {
    months: monthCols,
    skipped_partial,
    rows: storeMonthIds.map((id) => ({
      store_id: id,
      store_name: storeMeta[id]?.name ?? "—",
      brand_name: storeMeta[id]?.brand ?? "",
      cells: monthCells(dayByStore[id] ?? {}, 1),
      mom: momOf(dayByStore[id] ?? {}),
    })),
    total: {
      store_id: "",
      store_name: "Bütün mağazalar",
      brand_name: "",
      cells: monthCells(dayAll, storeCount),
      mom: momOf(dayAll),
    },
  };

  // ---- Weekday pattern ----
  const weekday_pattern = weekdayTotals.map((w, i) => ({
    dow: i,
    label: WEEKDAY_LABELS[i]!,
    total: w.total,
    days: w.daySet.size,
    avg: w.daySet.size > 0 ? w.total / w.daySet.size : 0,
  }));

  return {
    total,
    cash,
    pos,
    loyalty,
    daily_avg: activeDays.size > 0 ? total / activeDays.size : 0,
    active_days: activeDays.size,
    daily_series,
    by_store,
    by_bank,
    bank_slips_total,
    other: total - cash - pos,
    coverage,
    compare,
    prev_month_total,
    prev_year_total,
    sparkline,
    cash_ratio_trend,
    by_brand,
    weekday_pattern,
    store_months,
  };
}
