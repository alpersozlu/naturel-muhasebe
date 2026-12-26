import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { router, adminProcedure } from "../trpc";
import { openDaysInMonth, storeCodeFromName } from "@/server/services/nebim/calendar";
import { missingVoucherSerials } from "@/server/services/nebim/voucher-snapshot";
import {
  nebimSalesFilterSchema,
  nebimAnalizSchema,
  nebimCustomerProductsSchema,
  nebimCustomerDetailSchema,
  nebimCustomersSchema,
  nebimStoreTargetSchema,
} from "@/lib/zod-schemas/nebim-sales";
import { getAccessibleStoreIds, isAdmin } from "@/lib/auth/permissions";
import {
  buildNebimSalesExcel,
  type NebimSalesExcelRow,
} from "@/server/services/exports/excel/nebim-sales";
import { buildNebimCustomersExcel } from "@/server/services/exports/excel/nebim-customers";
import {
  buildStoreMovement,
  type StoreMovementSonuc,
} from "@/server/services/nebim/store-movement";
import { loadLiveSnapshot } from "@/server/services/nebim/live";

/** Outlet ürün birim fiyatları — bu fiyatlarda indirim yapılmaması normaldir. */
const OUTLET_PRICES = [1499.99, 1999.99, 2499.99, 2999.99];

/**
 * Sadakat bantları — dönem net harcamasına göre. İlk kalibrasyon; ileride
 * kredi-puanı sistemine evrilebilir (eşikleri buradan ayarla).
 */
export const LOYALTY_TIERS = [
  { key: "vip", label: "VIP", min: 100_000 },
  { key: "gold", label: "Altın", min: 50_000 },
  { key: "silver", label: "Gümüş", min: 25_000 },
  { key: "bronze", label: "Bronz", min: 10_000 },
] as const;
export type LoyaltyTierKey = (typeof LOYALTY_TIERS)[number]["key"];

function tierFor(net: number): LoyaltyTierKey | null {
  for (const t of LOYALTY_TIERS) if (net >= t.min) return t.key;
  return null;
}

/**
 * Jenerik/ortak müşteri kartları — gerçek kişi değil (mağazaların turist
 * kartları: "YABANCI GİRNE", "MAĞUSA YABANCI 2025", "YABANCİ"...). Müşteri
 * analizinden hariç tutulur; net'leri KPI'da ayrı gösterilir.
 * DİKKAT: "KART"/"GENEL" gibi kalıplar EKLENMEZ — gerçek soyadlarla
 * (Kartal, Kartopu, Kart) ve kurumlarla (Polis Genel Müdürlüğü) çakışır.
 */
const GENERIC_CUSTOMER_TERMS = ["yabanci"];

function isGenericCustomer(name: string | null): boolean {
  if (!name) return false;
  const n = name.toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/i̇/g, "i");
  return GENERIC_CUSTOMER_TERMS.some((t) => n.includes(t));
}

export type NebimCustomerRow = {
  code: string | null;
  name: string;
  net: number;
  invoices: number;
  units: number;
  lines: number;
  avg_basket: number;
  first_date: string; // dönem içi ilk alışveriş
  last_date: string;
  first_ever: string; // tüm zaman ilk (yeni-müşteri tespiti)
  is_new: boolean;
  tier: LoyaltyTierKey | null;
};

export type NebimCustomersResult = {
  kpi: {
    customers: number;
    net_total: number;
    new_customers: number;
    repeat_pct: number;
    avg_spend: number;
    anonymous_net: number;
    /** Jenerik/turist kartlarının (hariç tutulan) dönem net'i + kart sayısı. */
    generic_net: number;
    generic_count: number;
    /** "Yeni müşteri" ölçülebilir mi (dönem başlangıcı var mı)? */
    new_applicable: boolean;
  };
  rows: NebimCustomerRow[];
  total_customers: number;
  /** Bir önceki eşit uzunluktaki dönem (trend okları). Tüm-zamanda null. */
  prev: { customers: number; net_total: number; avg_spend: number } | null;
  /** Sadakat piramidi — bant bazında müşteri sayısı, ciro ve ciro payı. */
  tiers: Array<{
    key: string; label: string; count: number; net: number;
    share_pct: number; avg: number;
  }>;
  /** Ciro konsantrasyonu (Pareto): en çok harcayan N müşterinin ciro payı. */
  concentration: { top10: number; top50: number; top100: number };
  /** Aylık yeni müşteri trendi (son 12 ay, dönem filtresinden BAĞIMSIZ). */
  monthly: Array<{
    month: string; active: number; new_customers: number; new_pct: number;
  }>;
  /** Geri kazanılacaklar: yüksek yaşam-boyu harcaması olan ama uzun süredir
   *  gelmeyen müşteriler (dönem filtresinden BAĞIMSIZ, tüm geçmiş). */
  dormant: Array<{
    code: string | null; name: string; lifetime_net: number;
    invoices: number; last_date: string; days_since: number;
  }>;
};

/**
 * MÜŞTERİ ANALİZİ hesabı — sadık / yüksek harcamalı müşteri takibi.
 * Dönem içi net harcamaya göre sıralı müşteri listesi (iadeler net'e dahil,
 * yani iade eden müşterinin katkısı şişmez) + KPI'lar + sadakat bandı.
 * "Yeni müşteri" = ilk alışverişi bu dönemde olan (tüm-zaman min tarihe göre).
 * Hem customers query hem exportCustomers mutation buradan beslenir.
 */
async function computeCustomers(
  ctx: { user: unknown; prisma: PrismaClient },
  input: {
    store_id?: string;
    date_from?: string;
    date_to?: string;
    search?: string;
  }
): Promise<NebimCustomersResult> {
  const empty: NebimCustomersResult = {
    kpi: {
      customers: 0, net_total: 0, new_customers: 0,
      repeat_pct: 0, avg_spend: 0, anonymous_net: 0,
      generic_net: 0, generic_count: 0, new_applicable: false,
    },
    rows: [],
    total_customers: 0,
    prev: null,
    tiers: [],
    monthly: [],
    concentration: { top10: 0, top50: 0, top100: 0 },
    dormant: [],
  };
  const base = await buildWhere(ctx, {
    store_id: input.store_id,
    date_from: input.date_from,
    date_to: input.date_to,
  });
  if (!base) return empty;
  // Arama: ada (Türkçe büyük-harf katlamalı — isimler DB'de BÜYÜK) veya
  // müşteri koduna. Postgres ILIKE 'İ'yi katlayamadığından TR-upper varyantı
  // da denenir ("fatih" → "FATİH" eşleşir).
  const q = input.search?.trim();
  const searchOr: Prisma.NebimSaleLineWhereInput[] | null = q
    ? [
        { customer_name: { contains: q, mode: "insensitive" } },
        { customer_name: { contains: q.toLocaleUpperCase("tr-TR") } },
        { customer_code: { contains: q } },
      ]
    : null;
  const named: Prisma.NebimSaleLineWhereInput = {
    ...base,
    customer_name: { not: null },
    ...(searchOr ? { OR: searchOr } : {}),
  };

  const [groups, invGroups, firstEverGroups, anonAgg] = await Promise.all([
    ctx.prisma.nebimSaleLine.groupBy({
      by: ["customer_code", "customer_name"],
      where: named,
      _sum: { net_amount: true, qty: true },
      _count: { _all: true },
      _min: { invoice_date: true },
      _max: { invoice_date: true },
    }),
    ctx.prisma.nebimSaleLine.groupBy({
      by: ["customer_code", "customer_name", "invoice_ref"],
      where: named,
    }),
    // Tüm-zaman ilk alışveriş (dönem filtresi YOK; mağaza kapsamı korunur)
    ctx.prisma.nebimSaleLine.groupBy({
      by: ["customer_code", "customer_name"],
      where: {
        ...(base.store_id ? { store_id: base.store_id } : {}),
        customer_name: { not: null },
      },
      _min: { invoice_date: true },
    }),
    ctx.prisma.nebimSaleLine.aggregate({
      where: { ...base, customer_name: null },
      _sum: { net_amount: true },
    }),
  ]);

  const key = (c: string | null, n: string | null) => `${c ?? ""}|${n ?? ""}`;
  const invCount = new Map<string, number>();
  for (const g of invGroups) {
    const k = key(g.customer_code, g.customer_name);
    invCount.set(k, (invCount.get(k) ?? 0) + 1);
  }
  const firstEver = new Map<string, Date>();
  for (const g of firstEverGroups) {
    const d = g._min.invoice_date;
    if (d) firstEver.set(key(g.customer_code, g.customer_name), d);
  }

  const periodStart = input.date_from
    ? new Date(`${input.date_from}T00:00:00.000Z`)
    : null;
  const iso = (d: Date | null | undefined) =>
    d ? d.toISOString().slice(0, 10) : "";

  let netTotal = 0, newCustomers = 0, repeat = 0;
  let genericNet = 0, genericCount = 0;
  const rows: NebimCustomerRow[] = [];
  for (const g of groups) {
    const net = Number(g._sum.net_amount ?? 0); // KDV DAHİL — müşterinin ödediği
    // Jenerik/turist kartları gerçek kişi değil — listeden ve KPI'lardan hariç.
    if (isGenericCustomer(g.customer_name)) {
      genericNet += net;
      genericCount += 1;
      continue;
    }
    const k = key(g.customer_code, g.customer_name);
    const invoices = invCount.get(k) ?? 0;
    const ever = firstEver.get(k) ?? null;
    // Dönem başlangıcı yoksa (tüm zaman) "yeni" ayrımı anlamsız — false.
    const isNew = periodStart ? (ever ? ever >= periodStart : true) : false;
    netTotal += net;
    if (isNew) newCustomers += 1;
    if (invoices >= 2) repeat += 1;
    rows.push({
      code: g.customer_code,
      name: g.customer_name ?? "—",
      net,
      invoices,
      units: Number(g._sum.qty ?? 0),
      lines: g._count._all,
      avg_basket: invoices ? net / invoices : 0,
      first_date: iso(g._min.invoice_date),
      last_date: iso(g._max.invoice_date),
      first_ever: iso(ever),
      is_new: isNew,
      tier: tierFor(net),
    });
  }
  rows.sort((a, b) => b.net - a.net);

  const count = rows.length;

  // ── Sadakat piramidi (bant bazında müşteri/ciro payı) ───────────────
  const tierAgg = new Map<string, { count: number; net: number }>();
  for (const r of rows) {
    const k = r.tier ?? "none";
    const t = tierAgg.get(k) ?? { count: 0, net: 0 };
    t.count += 1; t.net += r.net;
    tierAgg.set(k, t);
  }
  const TIER_LABELS: Array<{ key: string; label: string }> = [
    ...LOYALTY_TIERS.map((t) => ({ key: t.key as string, label: t.label })),
    { key: "none", label: "Standart" },
  ];
  const tiers = TIER_LABELS.map(({ key: k, label }) => {
    const t = tierAgg.get(k) ?? { count: 0, net: 0 };
    return {
      key: k, label, count: t.count, net: t.net,
      share_pct: netTotal > 0 ? (t.net / netTotal) * 100 : 0,
      avg: t.count ? t.net / t.count : 0,
    };
  }).filter((t) => t.count > 0);

  // ── Konsantrasyon (Pareto): ilk N müşterinin ciro payı ──────────────
  const topSum = (n: number) =>
    rows.slice(0, n).reduce((acc, r) => acc + r.net, 0);
  const concentration = {
    top10: netTotal > 0 ? (topSum(10) / netTotal) * 100 : 0,
    top50: netTotal > 0 ? (topSum(50) / netTotal) * 100 : 0,
    top100: netTotal > 0 ? (topSum(100) / netTotal) * 100 : 0,
  };

  // ── Önceki eşit dönem (trend okları) ────────────────────────────────
  let prev: NebimCustomersResult["prev"] = null;
  if (input.date_from && input.date_to) {
    const dFrom = new Date(`${input.date_from}T00:00:00.000Z`);
    const dTo = new Date(`${input.date_to}T00:00:00.000Z`);
    const days = Math.round((dTo.getTime() - dFrom.getTime()) / 86400000) + 1;
    // Dönem sürüyorsa (ör. ayın 19'undayız) kıyas ADİL olmalı: önceki dönemin
    // de yalnız aynı gün sayısı alınır — yoksa tam ay ↔ yarım ay kıyaslanır
    // ve sahte bir düşüş görünür.
    const nowUtc = new Date();
    nowUtc.setUTCHours(0, 0, 0, 0);
    const effTo = dTo.getTime() > nowUtc.getTime() ? nowUtc : dTo;
    const shiftMs = days * 86400000;
    const prevFrom = new Date(dFrom.getTime() - shiftMs);
    const prevTo = new Date(effTo.getTime() - shiftMs);
    const pg = await ctx.prisma.nebimSaleLine.groupBy({
      by: ["customer_code", "customer_name"],
      where: {
        ...(base.store_id ? { store_id: base.store_id } : {}),
        customer_name: { not: null },
        invoice_date: { gte: prevFrom, lte: prevTo },
      },
      _sum: { net_amount: true },
    });
    let pNet = 0, pCount = 0;
    for (const g of pg) {
      if (isGenericCustomer(g.customer_name)) continue;
      pNet += Number(g._sum.net_amount ?? 0);
      pCount += 1;
    }
    prev = {
      customers: pCount,
      net_total: pNet,
      avg_spend: pCount ? pNet / pCount : 0,
    };
  }

  // ── Aylık yeni müşteri trendi (son 12 ay, dönem filtresinden bağımsız) ──
  // Yeni = o ay İLK kez alışveriş yapan müşteri (firstEver'dan); aktif = o ay
  // alışveriş yapan tekil müşteri (raw SQL, mağaza kapsamı korunur).
  const newByMonth = new Map<string, number>();
  for (const g of firstEverGroups) {
    if (isGenericCustomer(g.customer_name)) continue;
    const d = g._min.invoice_date;
    if (!d) continue;
    const ym = d.toISOString().slice(0, 7);
    newByMonth.set(ym, (newByMonth.get(ym) ?? 0) + 1);
  }
  const activeRaw = await ctx.prisma.$queryRaw<
    Array<{ ym: string; active: bigint }>
  >(Prisma.sql`
    SELECT to_char(invoice_date, 'YYYY-MM') AS ym,
           COUNT(DISTINCT COALESCE(customer_code, '') || '|' || customer_name) AS active
    FROM "NebimSaleLine"
    WHERE customer_name IS NOT NULL
      AND lower(replace(customer_name, 'ı', 'i')) NOT LIKE '%yabanci%'
      ${base.store_id ? Prisma.sql`AND store_id = ${base.store_id as string}` : Prisma.empty}
    GROUP BY 1
    ORDER BY 1
  `);
  const monthly = activeRaw
    .map((r) => {
      const active = Number(r.active);
      const nc = newByMonth.get(r.ym) ?? 0;
      return {
        month: r.ym,
        active,
        new_customers: nc,
        new_pct: active > 0 ? (nc / active) * 100 : 0,
      };
    })
    .slice(-12);

  // ── Geri kazanılacaklar: yaşam-boyu değerli ama uykuda müşteriler ───
  // Dönem filtresinden bağımsız (tüm geçmiş), mağaza kapsamı korunur.
  const DORMANT_DAYS = 90;
  // Gümüş bandı ve üzeri. LOYALTY_TIERS ile aynı bazda (KDV DAHİL) okunur.
  const DORMANT_MIN_NET = 25_000;
  const lifetime = await ctx.prisma.nebimSaleLine.groupBy({
    by: ["customer_code", "customer_name"],
    where: {
      ...(base.store_id ? { store_id: base.store_id } : {}),
      customer_name: { not: null },
    },
    _sum: { net_amount: true },
    _max: { invoice_date: true },
  });
  const lifeInv = await ctx.prisma.nebimSaleLine.groupBy({
    by: ["customer_code", "customer_name", "invoice_ref"],
    where: {
      ...(base.store_id ? { store_id: base.store_id } : {}),
      customer_name: { not: null },
    },
  });
  const lifeInvCount = new Map<string, number>();
  for (const g of lifeInv) {
    const k = key(g.customer_code, g.customer_name);
    lifeInvCount.set(k, (lifeInvCount.get(k) ?? 0) + 1);
  }
  const todayUtc = new Date();
  todayUtc.setUTCHours(0, 0, 0, 0);
  const dormant = lifetime
    .filter((g) => !isGenericCustomer(g.customer_name))
    .map((g) => {
      const last = g._max.invoice_date;
      const daysSince = last
        ? Math.round((todayUtc.getTime() - last.getTime()) / 86400000)
        : 0;
      return {
        code: g.customer_code,
        name: g.customer_name ?? "—",
        lifetime_net: Number(g._sum.net_amount ?? 0),
        invoices: lifeInvCount.get(key(g.customer_code, g.customer_name)) ?? 0,
        last_date: iso(last),
        days_since: daysSince,
      };
    })
    .filter((d) => d.lifetime_net >= DORMANT_MIN_NET && d.days_since >= DORMANT_DAYS)
    .sort((a, b) => b.lifetime_net - a.lifetime_net)
    .slice(0, 12);

  return {
    kpi: {
      customers: count,
      net_total: netTotal,
      new_customers: newCustomers,
      repeat_pct: count ? (repeat / count) * 100 : 0,
      avg_spend: count ? netTotal / count : 0,
      anonymous_net: Number(anonAgg._sum.net_amount ?? 0),
      generic_net: genericNet,
      generic_count: genericCount,
      new_applicable: periodStart != null,
    },
    rows: rows.slice(0, 100),
    total_customers: count,
    prev,
    tiers,
    monthly,
    concentration,
    dormant,
  };
}

/** ~%40 bandı (±1.5). Genelde kabul edilir AMA aşağıdaki dönemlerde şüpheli. */
const FORTY_BAND = { gte: 38.5, lte: 41.5 } as const;

/** Ceket için kabul edilen indirim aralığı: ~%40 (1. ceket) – ~%50 (2. ceket), dip iskonto payı dahil. */
const JACKET_OK_RANGE = { gte: 38.5, lte: 51.5 } as const;
/** Ceket alt fiyat eşiği — ucuz isim-only bakım ürünü/çorap ceket sayılmasın. */
const JACKET_MIN_PRICE = 1000;

/**
 * Bakım/aksesuar ürünleri — tam fiyat satılması NORMALDİR (indirim beklenmez),
 * "tam fiyat şüphelisi"nden hariç. BLİNK (temizlik/bakım), KOKU TOPU (koku) vb.
 */
const CARE_TERMS = ["BLİNK", "BLINK", "KOKU"];

/**
 * Kategori kelimeleri — bunlardan birini içeren açıklama "kategori ürünü"dür.
 * HİÇBİRİNİ içermeyen (sadece model adı: NITA/KYLIE/LYDIA…) = CEKET.
 */
const CATEGORY_WORDS = [
  "KADIN", "ERKEK", "ÇOCUK", "UNISEX", "BLİNK", "BLINK", "AYAKKABI",
  "SANDALET", "ÇANTA", "TERLİK", "CÜZDAN", "KEMER", "KARTLIK", "ÇİZME",
  "LOAFER", "BABET", "MOKASEN", "SNEAKER", "ANAHTAR", "ŞAL", "ATKI",
  "ELDİVEN", "SÜNGER", "SPREY", "BOT",
];

/**
 * Deri giysi (ceket) ürün-kodu deseni: sezon harfi (W/S) + giysi tipi (GD/GE).
 * Örn. 20WGE5886NC, 22SGD5986U4. (FD/FT = ayakkabı.)
 */
const GARMENT_CODE_PREFIXES = ["WGD", "SGD", "WGE", "SGE"];

/** item_code deri-giysi (ceket) kodu mu? */
function isGarmentCode(code: string | null | undefined): boolean {
  if (!code) return false;
  const u = code.toLocaleUpperCase("tr");
  return GARMENT_CODE_PREFIXES.some((p) => u.includes(p));
}

/** item_desc kategori kelimesi içermiyor mu? (içermiyorsa isim-only = ceket adayı) */
function isNameOnly(desc: string | null | undefined): boolean {
  if (!desc || !desc.trim()) return false;
  const u = desc.toLocaleUpperCase("tr");
  return !CATEGORY_WORDS.some((w) => u.includes(w));
}

/** Satır ceket (deri giysi) mi? isim-only VEYA GD/GE kodu. */
function isJacketRow(desc: string | null | undefined, code: string | null | undefined): boolean {
  return isNameOnly(desc) || isGarmentCode(code);
}
/**
 * %40 kampanyasının OLMADIĞI dönemler → bu dönemlerdeki ~%40 indirim şüpheli.
 * Haziran 2026: kampanya 20/50, %40 yok. Yeni dönem gerekirse buraya ekle.
 */
const NO_40_PERIODS: Array<{ gte: Date; lt: Date }> = [
  { gte: new Date("2026-06-01T00:00:00.000Z"), lt: new Date("2026-07-01T00:00:00.000Z") },
];

/**
 * "BÜYÜK YAZ İNDİRİMİ" — kademeli ÇİFT kampanyası (Nebim'de bu kampanya adıyla
 * işaretlenir). Fiyat SATIR bazında değil FİŞ bazında oluşur: fişteki kampanyalı
 * çift sayısı ne ise toplam o merdivene oturur. Bu yüzden satır bazlı birim
 * fiyat ₺1.499,99'un altına/üstüne düşebilir — kural ihlali DEĞİLDİR.
 *   1 çift 1.499,99 · 2 çift 2.799,99 · 3 çift 3.899,99 · 4 çift 4.799,99
 *   5+ çift: 4.799,99 + (N−4) × 1.099,99
 * Tutarlar KDV DAHİL (fiş toplamı `net_amount` ile karşılaştırılır).
 */
const SUMMER_CAMPAIGN = "TASFIYE 1499 SABIT FIYAT KAMPANYASI";
const SUMMER_LADDER_BASE = [0, 1499.99, 2799.99, 3899.99, 4799.99] as const;
const SUMMER_EXTRA_PAIR = 1099.99;

/** N çift için beklenen KDV DAHİL fiş toplamı. */
function summerLadderTotal(pairs: number): number {
  const n = Math.max(0, Math.round(pairs));
  if (n === 0) return 0;
  if (n <= 4) return SUMMER_LADDER_BASE[n]!;
  return SUMMER_LADDER_BASE[4]! + (n - 4) * SUMMER_EXTRA_PAIR;
}

/**
 * Aksiyon/kampanya fiyatı tutturma toleransı (₺, KDV dahil). Kuruş dağıtımı ve
 * yuvarlamayı yutar; gerçek fiyat sapmasını yakalar.
 */
const ACTION_PRICE_TOLERANCE = 25;
/** Fiş bazlı merdiven daha kesin oturur — orada dar tolerans yeter. */
const LADDER_TOLERANCE = 1;

type ActionAudit = {
  /** Aksiyon/kampanya kuralına UYAN satırlar — şüpheliden düşer. */
  exemptIds: string[];
  /** Kurala UYMAYAN satırlar — şüpheliye açıklamayla eklenir. */
  violations: Map<string, { reason: "action_price" | "campaign_total"; note: string }>;
};

const TRY_FMT = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const money = (v: number) => `₺${TRY_FMT.format(v)}`;

type SummerReceipt = {
  ids: string[];
  pairs: number;
  net: number;
  expected: number;
  /** Fiş toplamı merdivene oturuyor mu? */
  ok: boolean;
};

/**
 * Yaz kampanyası fişlerini merdivene karşı denetler. Kampanya fiyatı FİŞ
 * düzeyinde oluştuğu için satır bazlı bakmak yanıltıcıdır — hem şüpheli
 * motoru hem outlet sızma raporu bu tek tanımı kullanır.
 */
async function auditSummerReceipts(
  ctx: { prisma: PrismaClient },
  where: Prisma.NebimSaleLineWhereInput
): Promise<Map<string, SummerReceipt>> {
  const lines = await ctx.prisma.nebimSaleLine.findMany({
    where: { ...where, campaign: SUMMER_CAMPAIGN },
    select: { id: true, invoice_ref: true, qty: true, net_amount: true },
  });
  const byRef = new Map<string, SummerReceipt>();
  for (const l of lines) {
    let o = byRef.get(l.invoice_ref);
    if (!o) {
      o = { ids: [], pairs: 0, net: 0, expected: 0, ok: false };
      byRef.set(l.invoice_ref, o);
    }
    o.ids.push(l.id);
    o.pairs += Math.abs(Number(l.qty ?? 0));
    o.net += Number(l.net_amount ?? 0);
  }
  for (const o of Array.from(byRef.values())) {
    o.pairs = Math.round(o.pairs);
    o.expected = summerLadderTotal(o.pairs);
    o.ok = Math.abs(o.net - o.expected) <= LADDER_TOLERANCE;
  }
  return byRef;
}

/**
 * Dalga aksiyonu + yaz kampanyası denetimi.
 *
 * İki ayrı kural tipi vardır ve KARŞILAŞTIRMA DÜZLEMİ farklıdır:
 *  A) "BÜYÜK YAZ İNDİRİMİ" — FİŞ bazında kademeli çift merdiveni. Satır birim
 *     fiyatı ₺1.499,99'dan sapabilir; bakılacak olan fişin toplamıdır.
 *  B) "Kırmızı etiket" (NebimActionPrice) — SATIR bazında sabit birim fiyat.
 *
 * Her iki tarafta da tutan satırlar şüpheliden muaf tutulur, tutmayanlar
 * açıklamalı olarak şüpheliye eklenir. Aksiyon öncesi dönem etkilenmez.
 */
async function computeActionAudit(
  ctx: { prisma: PrismaClient },
  base: Prisma.NebimSaleLineWhereInput
): Promise<ActionAudit> {
  const exemptIds: string[] = [];
  const violations: ActionAudit["violations"] = new Map();

  const firstAction = await ctx.prisma.nebimActionPrice.aggregate({
    _min: { effective_from: true },
  });
  const since = firstAction._min.effective_from;
  if (!since) return { exemptIds, violations };

  // ── A) Yaz kampanyası: fiş toplamı merdivene oturuyor mu? ──────────
  const receipts = await auditSummerReceipts(ctx, {
    ...base,
    invoice_date: { gte: since },
  });
  for (const r of Array.from(receipts.values())) {
    if (r.ok) {
      exemptIds.push(...r.ids);
    } else {
      const note =
        `Yaz kampanyası fişi ${r.pairs} çift → beklenen ${money(r.expected)}, ` +
        `fiş toplamı ${money(r.net)} (fark ${money(r.net - r.expected)})`;
      for (const id of r.ids) violations.set(id, { reason: "campaign_total", note });
    }
  }

  // ── B) Kırmızı etiket: satır birim fiyatı aksiyon fiyatı mı? ───────
  const actions = await ctx.prisma.nebimActionPrice.findMany({
    select: {
      store_id: true, item_code: true, color_code: true,
      expected_price: true, effective_from: true, group_label: true,
    },
  });
  if (actions.length === 0) return { exemptIds, violations };

  const byKey = new Map<string, typeof actions>();
  for (const a of actions) {
    const k = `${a.store_id}|${a.item_code}|${a.color_code}`;
    const list = byKey.get(k);
    if (list) list.push(a);
    else byKey.set(k, [a]);
  }

  const lines = await ctx.prisma.nebimSaleLine.findMany({
    where: {
      ...base,
      invoice_date: { gte: since },
      item_code: { in: Array.from(new Set(actions.map((a) => a.item_code))) },
    },
    select: {
      id: true, store_id: true, item_code: true, color_code: true,
      qty: true, net_amount: true, invoice_date: true, campaign: true,
    },
  });

  for (const l of lines) {
    // Yaz kampanyasına girmiş satır A'da karara bağlandı — burada tekrar bakma.
    if (l.campaign === SUMMER_CAMPAIGN) continue;
    const list = byKey.get(`${l.store_id}|${l.item_code}|${l.color_code}`);
    if (!list) continue;
    // Satış gününde yürürlükte olan EN GÜNCEL aksiyon geçerlidir.
    let rule: (typeof actions)[number] | null = null;
    for (const a of list) {
      if (a.effective_from.getTime() > l.invoice_date.getTime()) continue;
      if (!rule || a.effective_from.getTime() > rule.effective_from.getTime()) rule = a;
    }
    if (!rule) continue;

    const qty = Math.abs(Number(l.qty ?? 0)) || 1;
    const unit = Number(l.net_amount ?? 0) / qty;
    const expected = Number(rule.expected_price);
    const diff = unit - expected;
    if (Math.abs(diff) <= ACTION_PRICE_TOLERANCE) {
      exemptIds.push(l.id);
    } else {
      violations.set(l.id, {
        reason: "action_price",
        note:
          `${rule.group_label} aksiyonu → beklenen ${money(expected)}, ` +
          `satılan ${money(unit)} (fark ${money(diff)})`,
      });
    }
  }

  return { exemptIds, violations };
}

const DISCOUNT_BAND_LABEL: Record<string, string> = {
  discounted: "İndirimli (hepsi)",
  none: "İndirimsiz",
  b1: "%0–10",
  b2: "%10–25",
  b3: "%25–40",
  b4: "%40–60",
  b5: "%60+",
};

/** Filtre (mağaza kapsamı + tarih + iade) → Prisma where. Erişim yoksa null. */
async function buildWhere(
  ctx: { user: unknown; prisma: unknown },
  input: { store_id?: string; date_from?: string; date_to?: string; dates?: string[]; only_returns?: boolean }
): Promise<Prisma.NebimSaleLineWhereInput | null> {
  // ctx tiplerini gevşek aldık; gerçek erişim kontrolü aşağıda.
  const c = ctx as { user: Parameters<typeof isAdmin>[0] };
  let allowed: string[] | null = null;
  if (!isAdmin(c.user)) {
    allowed = await getAccessibleStoreIds(c.user);
    if (allowed.length === 0) return null;
  }
  let storeFilter: string[] | undefined;
  if (input.store_id) storeFilter = [input.store_id];
  else if (allowed) storeFilter = allowed;

  // Seçili günler verildiyse aralık değil, yalnız o günler (1-3-5 gibi).
  const dateFilter: { gte?: Date; lte?: Date; in?: Date[] } = {};
  if (input.dates?.length) dateFilter.in = input.dates.map((d) => new Date(`${d}T00:00:00.000Z`));
  else {
    if (input.date_from) dateFilter.gte = new Date(`${input.date_from}T00:00:00.000Z`);
    if (input.date_to) dateFilter.lte = new Date(`${input.date_to}T00:00:00.000Z`);
  }

  return {
    ...(storeFilter ? { store_id: { in: storeFilter } } : {}),
    ...(Object.keys(dateFilter).length > 0 ? { invoice_date: dateFilter } : {}),
    ...(input.only_returns ? { is_return: true } : {}),
  };
}

/** İndirim bandı filtresi → discount_pct where parçası. */
function discountBandWhere(
  band: string | undefined
): Prisma.NebimSaleLineWhereInput {
  switch (band) {
    case "discounted":
      return { discount_pct: { gte: 0.5 } };
    case "none":
      return { discount_pct: { lt: 0.5 } };
    case "b1":
      return { discount_pct: { gte: 0.5, lt: 10 } };
    case "b2":
      return { discount_pct: { gte: 10, lt: 25 } };
    case "b3":
      return { discount_pct: { gte: 25, lt: 40 } };
    case "b4":
      return { discount_pct: { gte: 40, lt: 60 } };
    case "b5":
      return { discount_pct: { gte: 60 } };
    default:
      return {};
  }
}

/** Liste sıralaması → Prisma orderBy. Cursor için her zaman tekil bir bağ-bozucu içerir. */
function buildOrderBy(
  sortBy: string | undefined,
  sortDir: string | undefined
): Prisma.NebimSaleLineOrderByWithRelationInput[] {
  const dir: Prisma.SortOrder = sortDir === "asc" ? "asc" : "desc";
  switch (sortBy) {
    case "amount":
      return [{ amount_vi: { sort: dir, nulls: "last" } }, { id: "desc" }];
    case "discount":
      return [{ discount_pct: { sort: dir, nulls: "last" } }, { id: "desc" }];
    case "net":
      return [{ tax_base: { sort: dir, nulls: "last" } }, { id: "desc" }];
    case "date":
      // Tarih sıralarken fişi/satırı bir arada tut (tekil sıra).
      return dir === "asc"
        ? [{ invoice_date: "asc" }, { invoice_ref: "asc" }, { sort_order: "asc" }]
        : [{ invoice_date: "desc" }, { invoice_ref: "desc" }, { sort_order: "asc" }];
    default:
      return [{ invoice_date: "desc" }, { invoice_ref: "desc" }, { sort_order: "asc" }];
  }
}

/**
 * KDV-hariç orijinal tutar. Net tarafın aksine hazır bir sütun yok (`amount_vi`
 * = Vergi İçeren), bu yüzden satır bazlı `vat_rate` ile türetilir. Oran SABİT
 * DEĞİL: veride %10 ve %16 birlikte görülüyor — tek bir bölene indirgeme.
 */
function exVatAmount(amount: unknown, vatRate: unknown): number | null {
  if (amount == null) return null;
  const a = Number(amount);
  if (vatRate == null) return a;
  const r = Number(vatRate);
  return r > 0 ? a / (1 + r / 100) : a;
}

/** İndirim yüzdesi bantları — orijinal (amount_vi) → net (net_amount) farkına göre. */
const DISCOUNT_BUCKETS: Array<{ key: string; label: string; min: number; max: number }> = [
  { key: "b0", label: "İndirimsiz", min: -Infinity, max: 0.5 },
  { key: "b1", label: "%0–10", min: 0.5, max: 10 },
  { key: "b2", label: "%10–25", min: 10, max: 25 },
  { key: "b3", label: "%25–40", min: 25, max: 40 },
  { key: "b4", label: "%40–60", min: 40, max: 60 },
  { key: "b5", label: "%60+", min: 60, max: Infinity },
];

type IndirimOzet = {
  orijinal_total: number;
  net_total: number;
  indirim_total: number;
  avg_pct: number;
  lines: number;
  discounted_lines: number;
  buckets: Array<{ key: string; label: string; lines: number; orijinal: number }>;
};

const EMPTY_INDIRIM: IndirimOzet = {
  orijinal_total: 0,
  net_total: 0,
  indirim_total: 0,
  avg_pct: 0,
  lines: 0,
  discounted_lines: 0,
  buckets: DISCOUNT_BUCKETS.map((b) => ({ key: b.key, label: b.label, lines: 0, orijinal: 0 })),
};

/** Satış (iade-olmayan, orijinal>0) satırlarından indirim özeti çıkarır. */
function computeIndirim(rows: Array<{ amount_vi: unknown; net_amount: unknown }>): IndirimOzet {
  const buckets = DISCOUNT_BUCKETS.map((b) => ({ key: b.key, label: b.label, lines: 0, orijinal: 0 }));
  let orijinal_total = 0;
  let net_total = 0;
  let discounted_lines = 0;
  for (const r of rows) {
    const a = Number(r.amount_vi ?? 0);
    if (!(a > 0)) continue;
    const n = Number(r.net_amount ?? 0);
    orijinal_total += a;
    net_total += n;
    const pct = ((a - n) / a) * 100;
    if (pct >= 0.5) discounted_lines += 1;
    const bi = DISCOUNT_BUCKETS.findIndex((b) => pct >= b.min && pct < b.max);
    const slot = buckets[bi >= 0 ? bi : 0]!;
    slot.lines += 1;
    slot.orijinal += a;
  }
  const indirim_total = orijinal_total - net_total;
  return {
    orijinal_total,
    net_total,
    indirim_total,
    avg_pct: orijinal_total > 0 ? (indirim_total / orijinal_total) * 100 : 0,
    lines: rows.length,
    discounted_lines,
    buckets,
  };
}

const EMPTY_SUMMARY = {
  lines: 0,
  invoices: 0,
  net_total: 0,
  date_min: null as Date | null,
  date_max: null as Date | null,
  by_store: [] as Array<{
    store_id: string | null;
    store_name: string | null;
    lines: number;
    net: number;
  }>,
};

export const nebimSalesRouter = router({
  /**
   * When the bridge last delivered anything. The store PC's scheduled run
   * stopped for 8 days in September 2026 and nothing on screen said so; the
   * page now shows the age of the data and warns when it goes stale.
   */
  freshness: adminProcedure.query(async ({ ctx }) => {
    const agg = await ctx.prisma.nebimSaleLine.aggregate({
      _max: { updated_at: true, invoice_date: true },
    });
    return {
      last_ingest_at: agg._max.updated_at ?? null,
      last_invoice_date: agg._max.invoice_date?.toISOString().slice(0, 10) ?? null,
    };
  }),

  /**
   * Canlı satış ekranı: üç mağazanın bugünkü satışı, son fişler ve geçen
   * haftanın aynı günüyle kıyas. Ekran bunu 20 saniyede bir yeniler.
   */
  live: adminProcedure.query(({ ctx }) => loadLiveSnapshot(ctx.prisma)),

  /**
   * Filtreli, sayfalı (cursor) NEBIM perakende satış listesi + filtre-geneli özet.
   * Admin tüm mağazaları görür; diğer kullanıcılar yalnız erişimli mağazaları.
   */
  list: adminProcedure
    .input(nebimSalesFilterSchema)
    .query(async ({ ctx, input }) => {
      // Mağaza kapsamı
      let allowedStoreIds: string[] | null = null;
      if (!isAdmin(ctx.user)) {
        allowedStoreIds = await getAccessibleStoreIds(ctx.user);
        if (allowedStoreIds.length === 0) {
          return { items: [], nextCursor: null, summary: EMPTY_SUMMARY };
        }
      }

      let storeFilter: string[] | undefined;
      if (input.store_id) storeFilter = [input.store_id];
      else if (allowedStoreIds) storeFilter = allowedStoreIds;

      const dateFilter: { gte?: Date; lte?: Date } = {};
      if (input.date_from) dateFilter.gte = new Date(`${input.date_from}T00:00:00.000Z`);
      if (input.date_to) dateFilter.lte = new Date(`${input.date_to}T00:00:00.000Z`);

      const where: Prisma.NebimSaleLineWhereInput = {
        ...(storeFilter ? { store_id: { in: storeFilter } } : {}),
        ...(Object.keys(dateFilter).length > 0 ? { invoice_date: dateFilter } : {}),
        ...(input.only_returns ? { is_return: true } : {}),
        ...(input.only_pending ? { is_completed: false } : {}),
        ...discountBandWhere(input.discount_band),
      };
      // Mağaza kartları için: seçili mağazadan BAĞIMSIZ (erişim kapsamı korunur)
      // — kartlar filtre görevi görür, seçim yapılınca diğerleri kaybolmasın.
      const whereAllStores: Prisma.NebimSaleLineWhereInput = {
        ...(allowedStoreIds ? { store_id: { in: allowedStoreIds } } : {}),
        ...(Object.keys(dateFilter).length > 0 ? { invoice_date: dateFilter } : {}),
        ...(input.only_returns ? { is_return: true } : {}),
        ...(input.only_pending ? { is_completed: false } : {}),
        ...discountBandWhere(input.discount_band),
      };

      const rows = await ctx.prisma.nebimSaleLine.findMany({
        where,
        orderBy: buildOrderBy(input.sort_by, input.sort_dir),
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        include: { store: { select: { name: true } } },
      });

      const hasMore = rows.length > input.limit;
      const trimmed = hasMore ? rows.slice(0, input.limit) : rows;
      const nextCursor = hasMore ? trimmed[trimmed.length - 1]!.id : null;

      const items = trimmed.map((r) => ({
        id: r.id,
        invoice_ref: r.invoice_ref,
        sort_order: r.sort_order,
        invoice_date: r.invoice_date,
        store_name: r.store?.name ?? r.store_name_raw,
        is_return: r.is_return,
        is_completed: r.is_completed,
        item_code: r.item_code,
        item_desc: r.item_desc,
        color_desc: r.color_desc,
        size: r.size,
        salesperson_name: r.salesperson_name,
        customer_name: r.customer_name,
        payment_type: r.payment_type,
        card_type: r.card_type,
        qty: Number(r.qty),
        // KDV DAHİL ham tutarlar — Nebim fişiyle birebir karşılaştırma için durur.
        amount_vi: r.amount_vi == null ? null : Number(r.amount_vi),
        net_amount: r.net_amount == null ? null : Number(r.net_amount),
        // KDV HARİÇ — tablo bunları gösterir (özet kartlarıyla aynı baz).
        amount_ex: exVatAmount(r.amount_vi, r.vat_rate),
        net_ex: r.tax_base == null ? null : Number(r.tax_base),
        invoice_note: r.invoice_note,
        mgmt_note: r.mgmt_note,
        discount_reason: r.discount_reason,
        campaign: r.campaign,
      }));

      // Özet — sayfa değil, TÜM filtre için. Tutarlar KDV HARİÇ (tax_base).
      const [agg, byStoreRaw, invoiceGroups, stores] = await Promise.all([
        ctx.prisma.nebimSaleLine.aggregate({
          where,
          _count: { _all: true },
          _sum: { tax_base: true },
          _min: { invoice_date: true },
          _max: { invoice_date: true },
        }),
        ctx.prisma.nebimSaleLine.groupBy({
          by: ["store_id"],
          where: whereAllStores,
          _count: { _all: true },
          _sum: { tax_base: true },
        }),
        ctx.prisma.nebimSaleLine.groupBy({
          by: ["company_code", "invoice_ref"],
          where,
        }),
        ctx.prisma.store.findMany({ select: { id: true, name: true } }),
      ]);

      const nameOf = new Map(stores.map((s) => [s.id, s.name]));
      const by_store = byStoreRaw
        .map((g) => ({
          store_id: g.store_id,
          store_name: g.store_id ? nameOf.get(g.store_id) ?? null : null,
          lines: g._count._all,
          net: Number(g._sum.tax_base ?? 0),
        }))
        .sort((a, b) => b.net - a.net);

      return {
        items,
        nextCursor,
        summary: {
          lines: agg._count._all,
          invoices: invoiceGroups.length,
          net_total: Number(agg._sum.tax_base ?? 0),
          date_min: agg._min.invoice_date,
          date_max: agg._max.invoice_date,
          by_store,
        },
      };
    }),

  /**
   * Şüpheli satışlar — yönetim onayı OLMAYAN (mgmt_note + discount_reason yok),
   * iade-olmayan satışlardan kampanya kuralına uymayanlar:
   *   A) indirim var ama ~%20 ve ~%50 değil (20/50 dışı), veya
   *   B) hiç indirim yok ve birim fiyat outlet fiyatı değil.
   * Manuel kontrol/sorgulama içindir (yanlış fiyat, fazla para, yetkisiz indirim).
   */
  suspicious: adminProcedure
    .input(nebimSalesFilterSchema)
    .query(async ({ ctx, input }) => {
      const empty = {
        items: [] as unknown[],
        nextCursor: null as string | null,
        summary: {
          total: 0, weird: 0, fullprice: 0, june40: 0, jacket: 0,
          action_price: 0, campaign_total: 0, exempted: 0,
        },
        by_salesperson: [] as Array<{ name: string; count: number }>,
      };
      let allowedStoreIds: string[] | null = null;
      if (!isAdmin(ctx.user)) {
        allowedStoreIds = await getAccessibleStoreIds(ctx.user);
        if (allowedStoreIds.length === 0) return empty;
      }
      let storeFilter: string[] | undefined;
      if (input.store_id) storeFilter = [input.store_id];
      else if (allowedStoreIds) storeFilter = allowedStoreIds;

      const dateFilter: { gte?: Date; lte?: Date } = {};
      if (input.date_from) dateFilter.gte = new Date(`${input.date_from}T00:00:00.000Z`);
      if (input.date_to) dateFilter.lte = new Date(`${input.date_to}T00:00:00.000Z`);

      // Yönetim onayı olmayan, iade-olmayan satış tabanı
      const base: Prisma.NebimSaleLineWhereInput = {
        ...(storeFilter ? { store_id: { in: storeFilter } } : {}),
        ...(Object.keys(dateFilter).length > 0 ? { invoice_date: dateFilter } : {}),
        is_return: false,
        mgmt_note: null,
        discount_reason: null,
      };

      // Kategori ürünü mü? (kategori kelimesi içerir). İçermeyen = ceket (isim-only).
      const categoryWhere: Prisma.NebimSaleLineWhereInput = {
        OR: CATEGORY_WORDS.map((w) => ({
          item_desc: { contains: w, mode: "insensitive" },
        })),
      };
      const careWhere: Prisma.NebimSaleLineWhereInput = {
        OR: CARE_TERMS.map((t) => ({ item_desc: { contains: t, mode: "insensitive" } })),
      };

      // İndirim ~%20/%40/%50 bandı dışı aralıklar (boşluklar)
      const weirdOr: Prisma.NebimSaleLineWhereInput[] = [
        { discount_pct: { gte: 0.5, lt: 18.5 } }, // %20 altı
        { discount_pct: { gt: 21.5, lt: 38.5 } }, // %20–%40 arası
        { discount_pct: { gt: 41.5, lt: 48.5 } }, // %40–%50 arası
        { discount_pct: { gt: 51.5 } }, // %50 üstü
      ];

      // CEKET (deri giysi) kimliği: isim-only (≥1000₺, ucuz bakım/aksesuar değil)
      // VEYA GD/GE ürün kodu.
      const garmentCodeWhere: Prisma.NebimSaleLineWhereInput = {
        OR: GARMENT_CODE_PREFIXES.map((p) => ({
          item_code: { contains: p, mode: "insensitive" },
        })),
      };
      const jacketIdentity: Prisma.NebimSaleLineWhereInput = {
        OR: [
          {
            AND: [
              { item_desc: { not: null } },
              { NOT: categoryWhere },
              { price: { gte: JACKET_MIN_PRICE } },
            ],
          },
          garmentCodeWhere,
        ],
      };
      // A) CEKET ama indirim %40–%50 aralığı dışı (1.ceket %40, 2.ceket %50)
      const jacketCond: Prisma.NebimSaleLineWhereInput = {
        AND: [jacketIdentity, { NOT: { discount_pct: JACKET_OK_RANGE } }],
      };
      // B) Kategori ürün, indirimli ama 20/40/50 dışı
      const weirdCond: Prisma.NebimSaleLineWhereInput = {
        AND: [categoryWhere, { OR: weirdOr }],
      };
      // C) Kategori ürün, tam fiyat ama outlet değil, bakım/aksesuar (BLİNK/KOKU) değil
      const fullpriceCond: Prisma.NebimSaleLineWhereInput = {
        AND: [
          categoryWhere,
          { NOT: careWhere },
          { discount_pct: { lt: 0.5 } },
          { price: { notIn: OUTLET_PRICES } },
        ],
      };
      // D) Kategori ürün, %40 kampanyasının olmadığı dönemde (Haziran) ~%40 indirim
      const june40Conds: Prisma.NebimSaleLineWhereInput[] = NO_40_PERIODS.map((p) => ({
        AND: [categoryWhere, { discount_pct: FORTY_BAND }, { invoice_date: p }],
      }));

      // Dalga aksiyonu / yaz kampanyası: kurala uyanlar şüpheliden düşer,
      // uymayanlar ayrı sebep koduyla şüpheliye girer.
      const audit = await computeActionAudit(ctx, base);
      const violationIds = Array.from(audit.violations.keys());
      const notExempt: Prisma.NebimSaleLineWhereInput =
        audit.exemptIds.length > 0 ? { id: { notIn: audit.exemptIds } } : {};

      // İndirim BANDI kuralları yalnız kampanya etiketi OLMAYAN satırlarda
      // anlamlı: Nebim'de kampanya seçiliyse fiyatı sistem belirler, personel
      // eli değmez. Veri bunu doğruluyor — 12.076 indirimli satırın yalnız 14'ü
      // kampanyasız. Kampanyalı satırları banda göre yargılamak, kampanya her
      // çeşitlendiğinde (bu sezon %60/%70) listeyi yanlış alarma boğuyordu.
      // Kampanya seçimi yanlışsa onu bant değil, aksiyon fiyatı denetimi yakalar.
      const uncampaigned: Prisma.NebimSaleLineWhereInput = { campaign: null };

      const where: Prisma.NebimSaleLineWhereInput = {
        ...base,
        OR: [
          { AND: [uncampaigned, { OR: [jacketCond, weirdCond, ...june40Conds] }] },
          // Tam fiyat kampanyadan bağımsızdır: indirim hiç uygulanmamış demektir.
          fullpriceCond,
          ...(violationIds.length > 0 ? [{ id: { in: violationIds } }] : []),
        ],
        ...notExempt,
      };

      const [rows, weird, fullprice, june40, jacket, bySalesRaw] = await Promise.all([
        ctx.prisma.nebimSaleLine.findMany({
          where,
          orderBy: [
            { invoice_date: "desc" },
            { invoice_ref: "desc" },
            { sort_order: "asc" },
          ],
          take: input.limit + 1,
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          include: { store: { select: { name: true } } },
        }),
        ctx.prisma.nebimSaleLine.count({
          where: { ...base, ...uncampaigned, ...weirdCond, ...notExempt },
        }),
        ctx.prisma.nebimSaleLine.count({ where: { ...base, ...fullpriceCond, ...notExempt } }),
        ctx.prisma.nebimSaleLine.count({
          where: { ...base, ...uncampaigned, OR: june40Conds, ...notExempt },
        }),
        ctx.prisma.nebimSaleLine.count({
          where: { ...base, ...uncampaigned, ...jacketCond, ...notExempt },
        }),
        ctx.prisma.nebimSaleLine.groupBy({
          by: ["salesperson_name"],
          where,
          _count: { _all: true },
        }),
      ]);

      const hasMore = rows.length > input.limit;
      const trimmed = hasMore ? rows.slice(0, input.limit) : rows;
      const nextCursor = hasMore ? trimmed[trimmed.length - 1]!.id : null;

      const items = trimmed.map((r) => {
        const pct = r.discount_pct == null ? null : Number(r.discount_pct);
        return {
          id: r.id,
          invoice_ref: r.invoice_ref,
          invoice_date: r.invoice_date,
          store_name: r.store?.name ?? r.store_name_raw,
          item_code: r.item_code,
          item_desc: r.item_desc,
          color_desc: r.color_desc,
          size: r.size,
          salesperson_name: r.salesperson_name,
          customer_name: r.customer_name,
          campaign: r.campaign,
          price: r.price == null ? null : Number(r.price),
          amount_vi: r.amount_vi == null ? null : Number(r.amount_vi),
          net_amount: r.net_amount == null ? null : Number(r.net_amount),
          discount_pct: pct,
          // Aksiyon/kampanya ihlali diğer kuralları EZER: sebebi kesin bilinen
          // tek durum budur (beklenen fiyat listeden gelir, tahmin değil).
          reason:
            audit.violations.get(r.id)?.reason ??
            (isJacketRow(r.item_desc, r.item_code)
              ? "jacket"
              : pct != null && pct >= 38.5 && pct <= 41.5
                ? "june40"
                : pct == null || pct < 0.5
                  ? "fullprice"
                  : "weird"),
          /** Yalnız aksiyon/kampanya ihlallerinde dolu — beklenen vs satılan. */
          note: audit.violations.get(r.id)?.note ?? null,
        };
      });

      const by_salesperson = bySalesRaw
        .map((g) => ({ name: g.salesperson_name ?? "—", count: g._count._all }))
        .sort((a, b) => b.count - a.count);

      let actionPriceCount = 0;
      let campaignTotalCount = 0;
      for (const v of Array.from(audit.violations.values())) {
        if (v.reason === "action_price") actionPriceCount += 1;
        else campaignTotalCount += 1;
      }

      return {
        items,
        nextCursor,
        summary: {
          total: weird + fullprice + june40 + jacket + violationIds.length,
          weird,
          fullprice,
          june40,
          jacket,
          action_price: actionPriceCount,
          campaign_total: campaignTotalCount,
          /** Aksiyon/kampanya kuralına uyduğu için şüpheliden düşen satır. */
          exempted: audit.exemptIds.length,
        },
        by_salesperson,
      };
    }),

  /** Filtreli satış listesinin Excel (.xlsx) export'u — tüm sütunlar. */
  exportExcel: adminProcedure
    .input(nebimSalesFilterSchema)
    .mutation(async ({ ctx, input }) => {
      let allowedStoreIds: string[] | null = null;
      if (!isAdmin(ctx.user)) {
        allowedStoreIds = await getAccessibleStoreIds(ctx.user);
        if (allowedStoreIds.length === 0) throw new Error("Erişebileceğin mağaza yok");
      }
      let storeFilter: string[] | undefined;
      if (input.store_id) storeFilter = [input.store_id];
      else if (allowedStoreIds) storeFilter = allowedStoreIds;

      const dateFilter: { gte?: Date; lte?: Date } = {};
      if (input.date_from) dateFilter.gte = new Date(`${input.date_from}T00:00:00.000Z`);
      if (input.date_to) dateFilter.lte = new Date(`${input.date_to}T00:00:00.000Z`);

      const where: Prisma.NebimSaleLineWhereInput = {
        ...(storeFilter ? { store_id: { in: storeFilter } } : {}),
        ...(Object.keys(dateFilter).length > 0 ? { invoice_date: dateFilter } : {}),
        ...(input.only_returns ? { is_return: true } : {}),
        ...(input.only_pending ? { is_completed: false } : {}),
        ...discountBandWhere(input.discount_band),
      };

      const rows = await ctx.prisma.nebimSaleLine.findMany({
        where,
        orderBy: [
          { invoice_date: "desc" },
          { invoice_ref: "desc" },
          { sort_order: "asc" },
        ],
        take: 20000,
        include: { store: { select: { name: true } } },
      });

      const data: NebimSalesExcelRow[] = rows.map((r) => ({
        tarih: r.invoice_date,
        fis: r.invoice_ref,
        magaza: r.store?.name ?? r.store_name_raw ?? "",
        urun: r.item_desc ?? r.item_code ?? "",
        kod: r.item_code ?? "",
        renk_beden: [r.color_desc, r.size].filter(Boolean).join(" / "),
        satici: r.salesperson_name ?? "",
        musteri: r.customer_name ?? "",
        odeme: r.payment_type ?? "",
        kart: r.card_type ?? "",
        adet: Number(r.qty),
        // Tutarlar KDV HARİÇ — ekrandaki Liste ile aynı baz.
        orijinal: exVatAmount(r.amount_vi, r.vat_rate),
        indirim_pct: r.discount_pct == null ? null : Number(r.discount_pct),
        net: r.tax_base == null ? null : Number(r.tax_base),
        kampanya: r.campaign ?? "",
        iskonto_nedeni: r.discount_reason ?? "",
        yonetim_aciklamasi: r.mgmt_note ?? "",
        fis_notu: r.invoice_note ?? "",
        iade: r.is_return ? "İade" : "",
      }));

      const range =
        input.date_from && input.date_to
          ? input.date_from === input.date_to
            ? input.date_from
            : `${input.date_from} – ${input.date_to}`
          : "tüm tarihler";
      const parts = [`${data.length} satır`];
      if (input.only_returns) parts.push("sadece iadeler");
      if (input.discount_band && DISCOUNT_BAND_LABEL[input.discount_band]) {
        parts.push(`indirim: ${DISCOUNT_BAND_LABEL[input.discount_band]}`);
      }

      return buildNebimSalesExcel({
        rows: data,
        subtitle: range,
        filterSummary: parts.join(" · "),
        fileTag: (input.date_from ?? "tum").replace(/-/g, ""),
      });
    }),

  /**
   * Satış analizi — dönem KPI'ları + indirim kırılımı.
   * Net = sum(tax_base), yani KDV HARİÇ (iadeler negatif → kendiliğinden düşer).
   * İndirim analizi tek istisna: KDV DAHİL kalır, çünkü orijinal fiyatın
   * (amount_vi) vergisiz karşılığı DB'de yok. UI bunu açıkça etiketler.
   */
  analiz: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }) => {
      const where = await buildWhere(ctx, input);
      const empty = {
        kpi: { net_total: 0, invoices: 0, lines: 0, returns_total: 0, returns_count: 0 },
        indirim: EMPTY_INDIRIM,
      };
      if (!where) return empty;

      // İndirim = sadece satış satırları (iade hariç, orijinal tutar > 0)
      const discWhere: Prisma.NebimSaleLineWhereInput = {
        ...where,
        is_return: false,
        amount_vi: { gt: 0 },
      };

      const [agg, invoiceGroups, discRows, retAgg] = await Promise.all([
        ctx.prisma.nebimSaleLine.aggregate({ where, _count: { _all: true }, _sum: { tax_base: true } }),
        ctx.prisma.nebimSaleLine.groupBy({ by: ["company_code", "invoice_ref"], where }),
        ctx.prisma.nebimSaleLine.findMany({ where: discWhere, select: { amount_vi: true, net_amount: true } }),
        // İadeler — tax_base negatif; net toplamdan düşülür. Ayrı gösterilir.
        ctx.prisma.nebimSaleLine.aggregate({ where: { ...where, is_return: true }, _count: { _all: true }, _sum: { tax_base: true } }),
      ]);

      return {
        kpi: {
          net_total: Number(agg._sum.tax_base ?? 0),
          invoices: invoiceGroups.length,
          lines: agg._count._all,
          returns_total: Number(retAgg._sum.tax_base ?? 0),
          returns_count: retAgg._count._all,
        },
        indirim: computeIndirim(discRows),
      };
    }),

  /**
   * Çalışan Satış KPI — satıcı bazında performans (iade hariç / brüt).
   * UPT = adet/işlem, SEPET = net/işlem, TEKİL = tek-ürünlü (qty=1) işlem %.
   * (REEL UPT hesaplanmaz — dış sistemde.)
   */
  staffKpi: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }) => {
      const empty = {
        total: { net: 0, invoices: 0, units: 0, upt: 0, sepet: 0, tekil_pct: 0 },
        rows: [] as Array<{
          name: string;
          net: number;
          net_pct: number;
          invoices: number;
          units: number;
          upt: number;
          sepet: number;
          tekil_pct: number;
        }>,
      };
      const base = await buildWhere(ctx, input);
      if (!base) return empty;

      const rows = await ctx.prisma.nebimSaleLine.findMany({
        where: { ...base, is_return: false },
        select: { salesperson_name: true, invoice_ref: true, qty: true, tax_base: true },
      });

      // Satıcı → { net, units, fiş başına qty toplamı }
      const m = new Map<string, { net: number; units: number; inv: Map<string, number> }>();
      for (const r of rows) {
        const s = r.salesperson_name ?? "—";
        let o = m.get(s);
        if (!o) {
          o = { net: 0, units: 0, inv: new Map() };
          m.set(s, o);
        }
        const q = Number(r.qty);
        o.net += Number(r.tax_base ?? 0); // KDV hariç — SEPET de vergisiz olur
        o.units += q;
        o.inv.set(r.invoice_ref, (o.inv.get(r.invoice_ref) ?? 0) + q);
      }

      let tNet = 0;
      let tUnits = 0;
      let tInv = 0;
      let tTekil = 0;
      const out = Array.from(m.entries()).map(([name, o]) => {
        const invoices = o.inv.size;
        let tekil = 0;
        for (const q of Array.from(o.inv.values())) if (Math.round(q) === 1) tekil += 1;
        tNet += o.net;
        tUnits += o.units;
        tInv += invoices;
        tTekil += tekil;
        return {
          name,
          net: o.net,
          invoices,
          units: o.units,
          upt: invoices ? o.units / invoices : 0,
          sepet: invoices ? o.net / invoices : 0,
          tekil_pct: invoices ? (tekil / invoices) * 100 : 0,
        };
      });

      const totalNet = tNet || 1;
      const rowsOut = out
        .map((r) => ({ ...r, net_pct: (r.net / totalNet) * 100 }))
        .sort((a, b) => b.net - a.net);

      return {
        total: {
          net: tNet,
          invoices: tInv,
          units: tUnits,
          upt: tInv ? tUnits / tInv : 0,
          sepet: tInv ? tNet / tInv : 0,
          tekil_pct: tInv ? (tTekil / tInv) * 100 : 0,
        },
        rows: rowsOut,
      };
    }),

  /**
   * OUTLET analizi — HİBRİT tespit (barkod backfill'i sonrası):
   * - KESİN: satırın barkodu OutletStockItem sayımında ∧ outlet fiyatında
   *   satılmış (kategori şartı yok — sayım LOAFER/BABET gibi tanım-dışıları
   *   da kanıtlar). Sayım "rafta kalanlar"ı gösterir; outlet fiyat şartı,
   *   ürünün outlet'e alınmadan ÖNCEKİ normal/kampanyalı satışlarını eler.
   * - MUHTEMEL: eski fiyat+kategori kuralı (ayakkabı/terlik/sandalet, sabit
   *   fiyat) ∧ sayımda yok — satılıp tükenen model olabilir.
   * Kural-dışı satışlar aynen: (a) kampanya sızması (indirimli + yönetim izi
   * yok), (b) Girne satışı (reyon yok; sayım eşleşmesi = kesin kanıt).
   * Yönetim dokunuşlu indirimler NORMALDİR — ihlal sayılmaz.
   */
  outlet: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }) => {
      type Cell = { net: number; count: number };
      type LeakRow = {
        date: string; store: string; ref: string; code: string | null;
        desc: string | null; price: number; sold: number; disc_pct: number;
        campaign: string | null; salesperson: string | null; stock_match: boolean;
        payment_type: string | null; card_type: string | null;
      };
      type GirneRow = {
        date: string; ref: string; code: string | null; desc: string | null;
        price: number; sold: number; disc_pct: number; overlap: boolean;
        stock_match: boolean;
      };
      const empty = {
        summary: {
          net_total: 0, tx_count: 0, discount_total: 0,
          returns_total: 0, returns_count: 0, leak_loss: 0,
          certain_tx: 0, certain_net: 0, probable_tx: 0, probable_net: 0,
        },
        stores: [] as string[],
        months: [] as Array<{
          month: string; label: string;
          cells: Record<string, Cell>; total: Cell;
        }>,
        store_totals: {} as Record<string, Cell>,
        leaks: [] as LeakRow[],
        girne: [] as GirneRow[],
      };
      const base = await buildWhere(ctx, {
        store_id: input.store_id,
        date_from: input.date_from,
        date_to: input.date_to,
      });
      if (!base) return empty;

      // Outlet ürün tanımı: ayakkabı/terlik/sandalet (kategori kuralı) VEYA
      // barkodu fiziksel sayımda olan ürün (kesin kimlik — loafer/babet dahil).
      const FOOT_OR: Prisma.NebimSaleLineWhereInput[] = [
        { item_desc: { contains: "AYAKKABI", mode: "insensitive" } },
        { item_desc: { contains: "TERLİK", mode: "insensitive" } },
        { item_desc: { contains: "TERLIK", mode: "insensitive" } },
        { item_desc: { contains: "SANDALET", mode: "insensitive" } },
      ];

      const stockItems = await ctx.prisma.outletStockItem.findMany({
        select: { barcode: true },
      });
      const stockBarcodes = Array.from(new Set(stockItems.map((s) => s.barcode)));
      const stockSet = new Set(stockBarcodes);

      // Merdivene oturan yaz kampanyası fişleri — sızma sayımından düşer.
      const summerReceipts = await auditSummerReceipts(ctx, base);
      const summerOkRefs = new Set(
        Array.from(summerReceipts.entries())
          .filter(([, r]) => r.ok)
          .map(([ref]) => ref)
      );

      const [rows, storeRows] = await Promise.all([
        ctx.prisma.nebimSaleLine.findMany({
          where: {
            AND: [
              base,
              { price: { in: OUTLET_PRICES } },
              {
                OR: [
                  ...FOOT_OR,
                  ...(stockBarcodes.length > 0
                    ? [{ barcode: { in: stockBarcodes } }]
                    : []),
                ],
              },
            ],
          },
          select: {
            store_id: true, invoice_date: true, invoice_ref: true, item_code: true,
            item_desc: true, qty: true, price: true, amount_vi: true, net_amount: true,
            is_return: true, mgmt_note: true, discount_reason: true, campaign: true,
            salesperson_name: true, barcode: true, payment_type: true, card_type: true,
          },
          orderBy: [{ invoice_date: "asc" }, { invoice_ref: "asc" }],
        }),
        ctx.prisma.store.findMany({ select: { id: true, name: true } }),
      ]);

      const storeName = new Map(storeRows.map((s) => [s.id, s.name.replace(/^DERIMOD\s*/i, "")]));
      const norm = (s: string) => s.toLocaleLowerCase("tr").replace(/ı/g, "i");
      const isGirneStore = (id: string | null) => norm(storeName.get(id ?? "") ?? "").includes("girne");

      // Girne çapraz kontrolü: L/M outlet reyonunda görülen ürün kodları
      const lmCodes = new Set<string>();
      for (const r of rows) {
        if (!r.is_return && !isGirneStore(r.store_id) && r.item_code) lmCodes.add(r.item_code);
      }

      const MONTH_TR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
        "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
      const matrix = new Map<string, Map<string, Cell>>();
      const storeTotals = new Map<string, Cell>();
      const seenStores = new Set<string>();
      let netTotal = 0, txCount = 0, discountTotal = 0;
      let returnsTotal = 0, returnsCount = 0, leakLoss = 0;
      let certainTx = 0, certainNet = 0, probableTx = 0, probableNet = 0;
      const leaks: LeakRow[] = [];
      const girne: GirneRow[] = [];

      for (const r of rows) {
        const sName = storeName.get(r.store_id ?? "") ?? "?";
        const net = Number(r.net_amount ?? 0);
        const avi = Number(r.amount_vi ?? 0);
        const qty = Math.abs(Number(r.qty ?? 1)) || 1;
        const price = Number(r.price ?? 0);
        const stockMatch = r.barcode != null && stockSet.has(r.barcode);
        if (r.is_return) {
          returnsTotal += net; // iade net'i zaten negatif
          returnsCount += 1;
          continue;
        }
        if (stockMatch) { certainTx += 1; certainNet += net; }
        else { probableTx += 1; probableNet += net; }
        const month = r.invoice_date.toISOString().slice(0, 7);
        let mRow = matrix.get(month);
        if (!mRow) { mRow = new Map(); matrix.set(month, mRow); }
        const cell = mRow.get(sName) ?? { net: 0, count: 0 };
        cell.net += net; cell.count += 1;
        mRow.set(sName, cell);
        const st = storeTotals.get(sName) ?? { net: 0, count: 0 };
        st.net += net; st.count += 1;
        storeTotals.set(sName, st);
        seenStores.add(sName);
        netTotal += net; txCount += 1;
        const disc = avi - net;
        if (disc > 0.01) discountTotal += disc;

        const mgmt = r.mgmt_note != null || r.discount_reason != null;
        const common = {
          date: r.invoice_date.toISOString().slice(0, 10),
          ref: r.invoice_ref,
          code: r.item_code,
          desc: r.item_desc,
          price,
          sold: Math.abs(net) / qty,
          disc_pct: avi > 0 ? (disc / avi) * 100 : 0,
          stock_match: stockMatch,
        };
        // Yaz kampanyası outlet ürünlerini de kapsar: fiş merdivene oturuyorsa
        // buradaki "indirim" kampanyanın kendisidir, sızma DEĞİLDİR.
        const summerOk =
          r.campaign === SUMMER_CAMPAIGN && summerOkRefs.has(r.invoice_ref);
        if (isGirneStore(r.store_id)) {
          girne.push({ ...common, overlap: r.item_code != null && lmCodes.has(r.item_code) });
        } else if (disc > 0.01 && !mgmt && !summerOk) {
          leaks.push({
            ...common,
            store: sName,
            campaign: r.campaign,
            salesperson: r.salesperson_name,
            payment_type: r.payment_type,
            card_type: r.card_type,
          });
          leakLoss += disc;
        }
      }

      // Sütun sırası: Lefkoşa, Girne, Mağusa, diğerleri
      const orderKey = (s: string) => {
        const n = norm(s);
        if (n.includes("lefkosa")) return 0;
        if (n.includes("girne")) return 1;
        if (n.includes("magusa")) return 2;
        return 3;
      };
      const stores = Array.from(seenStores).sort((a, b) => orderKey(a) - orderKey(b));

      const months = Array.from(matrix.keys())
        .sort()
        .reverse() // yeni ay üstte
        .map((month) => {
          const mRow = matrix.get(month)!;
          const cells: Record<string, Cell> = {};
          let tNet = 0, tCount = 0;
          for (const s of stores) {
            const c = mRow.get(s);
            if (c) { cells[s] = c; tNet += c.net; tCount += c.count; }
          }
          const [y, m] = month.split("-");
          return {
            month,
            label: `${MONTH_TR[Number(m) - 1]} ${y}`,
            cells,
            total: { net: tNet, count: tCount },
          };
        });

      return {
        summary: {
          net_total: netTotal, tx_count: txCount, discount_total: discountTotal,
          returns_total: returnsTotal, returns_count: returnsCount, leak_loss: leakLoss,
          certain_tx: certainTx, certain_net: certainNet,
          probable_tx: probableTx, probable_net: probableNet,
        },
        stores,
        months,
        store_totals: Object.fromEntries(storeTotals),
        leaks: leaks.reverse().slice(0, 200), // yeni → eski
        girne: girne.reverse().slice(0, 200),
      };
    }),

  /**
   * MÜŞTERİ ANALİZİ — sadık / yüksek harcamalı müşteri takibi.
   * Dönem içi net harcamaya göre sıralı müşteri listesi (iadeler net'e dahil,
   * yani iade eden müşterinin katkısı şişmez) + KPI'lar + sadakat bandı.
   * "Yeni müşteri" = ilk alışverişi bu dönemde olan (tüm-zaman min tarihe göre).
   */
  customers: adminProcedure
    .input(nebimCustomersSchema)
    .query(async ({ ctx, input }) => computeCustomers(ctx, input)),

  /**
   * Müşteri detay kartı — TÜM ZAMAN: aylık harcama serisi, en çok alınan
   * ürünler, mağaza/ödeme dağılımı, son alışverişler. Kod varsa kodla eşleşir.
   */
  customerDetail: adminProcedure
    .input(nebimCustomerDetailSchema)
    .query(async ({ ctx, input }) => {
      const where: Prisma.NebimSaleLineWhereInput = input.customer_code
        ? { customer_code: input.customer_code }
        : { customer_name: input.customer_name };
      const lines = await ctx.prisma.nebimSaleLine.findMany({
        where,
        select: {
          invoice_date: true, invoice_ref: true, item_desc: true, qty: true,
          net_amount: true, is_return: true, payment_type: true,
          store: { select: { name: true } },
        },
        orderBy: [{ invoice_date: "asc" }],
        take: 2000,
      });

      const monthly = new Map<string, { net: number; refs: Set<string> }>();
      const products = new Map<string, { units: number; net: number }>();
      const stores = new Map<string, number>();
      const payments = new Map<string, number>();
      const allRefs = new Set<string>();
      let net = 0, units = 0;
      for (const l of lines) {
        const n = Number(l.net_amount ?? 0); // KDV DAHİL
        const q = Number(l.qty ?? 0);
        net += n;
        allRefs.add(l.invoice_ref);
        const mk = l.invoice_date.toISOString().slice(0, 7);
        let m = monthly.get(mk);
        if (!m) { m = { net: 0, refs: new Set() }; monthly.set(mk, m); }
        m.net += n; m.refs.add(l.invoice_ref);
        if (!l.is_return) {
          units += q;
          const pd = l.item_desc ?? "—";
          const p = products.get(pd) ?? { units: 0, net: 0 };
          p.units += q; p.net += n;
          products.set(pd, p);
        }
        const sn = (l.store?.name ?? "?").replace(/^DERIMOD\s*/i, "");
        stores.set(sn, (stores.get(sn) ?? 0) + n);
        if (l.payment_type) {
          payments.set(l.payment_type, (payments.get(l.payment_type) ?? 0) + n);
        }
      }

      return {
        totals: {
          net, units, invoices: allRefs.size,
          first_date: lines[0]?.invoice_date.toISOString().slice(0, 10) ?? "",
          last_date: lines[lines.length - 1]?.invoice_date.toISOString().slice(0, 10) ?? "",
        },
        monthly: Array.from(monthly.entries())
          .sort()
          .map(([month, m]) => ({ month, net: m.net, invoices: m.refs.size })),
        top_products: Array.from(products.entries())
          .map(([desc, p]) => ({ desc, ...p }))
          .sort((a, b) => b.net - a.net)
          .slice(0, 10),
        by_store: Array.from(stores.entries())
          .map(([name, n]) => ({ name, net: n }))
          .sort((a, b) => b.net - a.net),
        by_payment: Array.from(payments.entries())
          .map(([label, n]) => ({ label, net: n }))
          .sort((a, b) => b.net - a.net),
        recent: lines
          .slice(-10)
          .reverse()
          .map((l) => ({
            date: l.invoice_date.toISOString().slice(0, 10),
            ref: l.invoice_ref,
            desc: l.item_desc,
            net: Number(l.net_amount ?? 0),
            is_return: l.is_return,
            store: (l.store?.name ?? "?").replace(/^DERIMOD\s*/i, ""),
          })),
      };
    }),

  /** Müşteri listesi Excel — dönem + filtre + arama ile, sadakat rozetli. */
  exportCustomers: adminProcedure
    .input(nebimCustomersSchema)
    .mutation(async ({ ctx, input }) => {
      const data = await computeCustomers(ctx, input);
      return buildNebimCustomersExcel({
        rows: data.rows,
        kpi: data.kpi,
        date_from: input.date_from,
        date_to: input.date_to,
      });
    }),

  /**
   * MAĞAZA KARNESİ — sunum kalitesinde mağaza başına dönem özeti.
   * Mağaza filtresinden BAĞIMSIZ (karnede her zaman tüm Derimod mağazaları
   * yan yana), tarih filtresine uyar. Dönem TAM AY ise aylık hedef +
   * gerçekleşme % + ay-sonu tahmini (lineer projeksiyon) + tahmini HGO döner.
   */
  /**
   * MAĞAZA HAREKET ÖZETİ — Nebim'in basılı raporunun ekran karşılığı.
   * Seçili tarih/aralık ve mağaza için satış (normal/iade/toplam) + ödeme
   * (nakit / kart tipi bazında / kredi çeki) kırılımı döner.
   */
  storeMovement: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }): Promise<StoreMovementSonuc> => {
      const dates = input.dates?.length ? [...input.dates].sort() : undefined;
      const where = await buildWhere(ctx, {
        store_id: input.store_id,
        date_from: input.date_from,
        date_to: input.date_to,
        dates,
      });
      if (!where) {
        return {
          date_from: input.date_from ?? null,
          date_to: input.date_to ?? null,
          dates: dates ?? null,
          stores: [],
          grand: {
            total: { qty: 0, amount_vi: 0, discount: 0, tax_base: 0, vat: 0, net: 0 },
            cash: 0,
            card: 0,
          },
        };
      }
      return buildStoreMovement(ctx.prisma, where, {
        date_from: dates ? dates[0] : input.date_from,
        date_to: dates ? dates[dates.length - 1] : input.date_to,
        dates,
      });
    }),

  storeScorecard: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }) => {
      const base = await buildWhere(ctx, {
        date_from: input.date_from,
        date_to: input.date_to,
      });
      const empty = {
        period: {
          is_full_month: false, year: 0, month: 0, label: "",
          days_in_month: 0, elapsed_days: 0, month_done: false,
        },
        cards: [] as Array<{
          store_id: string; store: string; code: string | null;
          net: number; net_ex_vat: number; gross_units: number;
          return_units: number; net_units: number; invoices: number;
          upt: number; avg_basket: number; avg_basket_ex_vat: number;
          target: number | null; realized_pct: number | null;
          forecast: number | null; forecast_pct: number | null;
          open_days_in_month: number; open_days_elapsed: number;
        }>,
      };
      if (!base) return empty;

      // Tam ay mı? (Ay modunda hedef takibi açılır.)
      const from = input.date_from ?? "";
      const to = input.date_to ?? "";
      let isFullMonth = false, year = 0, month = 0, daysInMonth = 0;
      if (from.endsWith("-01") && to.startsWith(from.slice(0, 8))) {
        const [y, m] = from.split("-").map(Number);
        const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
        if (to === `${from.slice(0, 7)}-${String(last).padStart(2, "0")}`) {
          isFullMonth = true; year = y; month = m; daysInMonth = last;
        }
      }
      const now = new Date();
      const nowY = now.getUTCFullYear();
      const nowM = now.getUTCMonth() + 1;
      const monthDone =
        isFullMonth && (year < nowY || (year === nowY && month < nowM));
      const isCurrentMonth = isFullMonth && year === nowY && month === nowM;
      const elapsedDays = monthDone
        ? daysInMonth
        : isCurrentMonth
          ? Math.min(now.getUTCDate(), daysInMonth)
          : 0;

      const MONTH_TR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
        "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

      const [lines, stores, targets] = await Promise.all([
        ctx.prisma.nebimSaleLine.findMany({
          where: base,
          select: {
            store_id: true, invoice_ref: true, qty: true, net_amount: true,
            tax_base: true, is_return: true, nebim_store_code: true,
          },
        }),
        ctx.prisma.store.findMany({
          where: {
            deleted_at: null,
            brand: { name: { contains: "derimod", mode: "insensitive" } },
          },
          select: { id: true, name: true },
        }),
        isFullMonth
          ? ctx.prisma.nebimStoreTarget.findMany({ where: { year, month } })
          : Promise.resolve([]),
      ]);

      type Agg = {
        net: number; exVat: number; gross: number; ret: number;
        refs: Set<string>; code: string | null;
      };
      const byStore = new Map<string, Agg>();
      for (const l of lines) {
        if (!l.store_id) continue;
        let a = byStore.get(l.store_id);
        if (!a) {
          a = { net: 0, exVat: 0, gross: 0, ret: 0, refs: new Set(), code: null };
          byStore.set(l.store_id, a);
        }
        a.net += Number(l.net_amount ?? 0);
        // Vergisiz ciro (Nebim TaxBase = KDV matrahı) — HEDEFLER VERGİSİZ
        // verildiğinden hedef/HGO/tahmin bu tutarla kıyaslanır.
        // Kimlik doğrulandı: tax_base + vat = net_amount (17.267/17.267, sapma 0).
        a.exVat += Number(l.tax_base ?? 0);
        const q = Math.abs(Number(l.qty ?? 0));
        if (l.is_return) a.ret += q;
        else { a.gross += q; a.refs.add(l.invoice_ref); }
        if (!a.code && l.nebim_store_code) a.code = l.nebim_store_code;
      }
      const targetOf = new Map(
        targets.map((t) => [t.store_id, Number(t.target_try)])
      );

      const norm = (s: string) => s.toLocaleLowerCase("tr").replace(/ı/g, "i");
      const orderKey = (s: string) => {
        const n = norm(s);
        if (n.includes("lefkosa")) return 0;
        if (n.includes("girne")) return 1;
        if (n.includes("magusa")) return 2;
        return 3;
      };

      const cards = stores
        .sort((a, b) => orderKey(a.name) - orderKey(b.name))
        .map((s) => {
          const a = byStore.get(s.id);
          const net = a?.net ?? 0;
          const netExVat = a?.exVat ?? 0;
          const invoices = a?.refs.size ?? 0;
          const gross = a?.gross ?? 0;
          const ret = a?.ret ?? 0;
          const target = targetOf.get(s.id) ?? null;
          // Ay-sonu tahmini — VERGİSİZ (hedefler KDV hariç verilir):
          // biten ayda gerçekleşen; süren ayda lineer projeksiyon.
          // Projeksiyon ÇALIŞMA gününe göre: Mağusa pazarları kapalı (bkz.
          // services/nebim/calendar.ts), takvim günüyle çarpmak ay başında
          // %10'a kadar şişiriyordu. Lefkoşa/Girne'de çalışma günü = takvim günü.
          const code = a?.code ?? storeCodeFromName(s.name);
          const openDaysInMonthN = isFullMonth
            ? openDaysInMonth(code, year, month, daysInMonth)
            : 0;
          const openDaysElapsed = isFullMonth
            ? openDaysInMonth(code, year, month, elapsedDays)
            : 0;
          const forecast = monthDone
            ? netExVat
            : isCurrentMonth && openDaysElapsed > 0
              ? (netExVat / openDaysElapsed) * openDaysInMonthN
              : null;
          return {
            store_id: s.id,
            store: s.name.replace(/^DERIMOD\s*/i, ""),
            code: a?.code ?? null,
            net,
            net_ex_vat: netExVat,
            gross_units: gross,
            return_units: ret,
            net_units: gross - ret,
            invoices,
            upt: invoices ? gross / invoices : 0,
            avg_basket: invoices ? net / invoices : 0,
            // Ort. sepet vergisiz de verilir — kartta KDV hariç gösterilir.
            avg_basket_ex_vat: invoices ? netExVat / invoices : 0,
            target,
            realized_pct:
              target && target > 0 ? (netExVat / target) * 100 : null,
            forecast,
            forecast_pct:
              target && target > 0 && forecast != null
                ? (forecast / target) * 100
                : null,
            open_days_in_month: openDaysInMonthN,
            open_days_elapsed: openDaysElapsed,
          };
        });

      return {
        period: {
          is_full_month: isFullMonth,
          year, month,
          label: isFullMonth ? `${MONTH_TR[month - 1]} ${year}` : "",
          days_in_month: daysInMonth,
          elapsed_days: elapsedDays,
          month_done: monthDone,
        },
        cards,
      };
    }),

  /** Mağaza Karnesi aylık hedefi kaydet (0 = hedefi kaldır). */
  setStoreTarget: adminProcedure
    .input(nebimStoreTargetSchema)
    .mutation(async ({ ctx, input }) => {
      if (input.target_try <= 0) {
        await ctx.prisma.nebimStoreTarget.deleteMany({
          where: { store_id: input.store_id, year: input.year, month: input.month },
        });
        return { ok: true };
      }
      await ctx.prisma.nebimStoreTarget.upsert({
        where: {
          store_id_year_month: {
            store_id: input.store_id, year: input.year, month: input.month,
          },
        },
        update: { target_try: input.target_try },
        create: {
          store_id: input.store_id, year: input.year, month: input.month,
          target_try: input.target_try,
        },
      });
      return { ok: true };
    }),

  /** Bir müşterinin aldığı ürünler (drill-down) — filtre + customer_name. */
  customerProducts: adminProcedure
    .input(nebimCustomerProductsSchema)
    .query(async ({ ctx, input }) => {
      const base = await buildWhere(ctx, input);
      if (!base) return { items: [], net_total: 0 };
      const where: Prisma.NebimSaleLineWhereInput = {
        ...base,
        customer_name: input.customer_name,
      };
      const rows = await ctx.prisma.nebimSaleLine.findMany({
        where,
        orderBy: [{ invoice_date: "desc" }, { invoice_ref: "desc" }, { sort_order: "asc" }],
        take: 500,
        include: { store: { select: { name: true } } },
      });
      const items = rows.map((r) => ({
        id: r.id,
        invoice_ref: r.invoice_ref,
        invoice_date: r.invoice_date,
        store_name: r.store?.name ?? r.store_name_raw,
        is_return: r.is_return,
        item_desc: r.item_desc,
        item_code: r.item_code,
        color_desc: r.color_desc,
        size: r.size,
        salesperson_name: r.salesperson_name,
        qty: Number(r.qty),
        net_amount: r.net_amount == null ? null : Number(r.net_amount), // KDV dahil
      }));
      const net_total = items.reduce((s, i) => s + (i.net_amount ?? 0), 0);
      return { items, net_total };
    }),

  /**
   * Kredi Çeki analizi (Nebim kod 7 — CV çekleri, GiftCard mekanizması).
   * Hareketler dönem filtresine uyar (eksi = çek düzenlendi, artı = kullanıldı);
   * "kalanlar" (açık çek bakiyeleri) cdGiftCard anlık görüntüsünden gelir ve
   * dönemden BAĞIMSIZ güncel durumdur. Ürün eşleşmesi: hareketin invoice_ref'i
   * doluysa doğrudan, boşsa aynı müşteri + aynı gün faturaları (tahmini).
   */
  krediCeki: adminProcedure
    .input(nebimAnalizSchema)
    .query(async ({ ctx, input }) => {
      const dateFilter: { gte?: Date; lte?: Date } = {};
      if (input.date_from) dateFilter.gte = new Date(`${input.date_from}T00:00:00.000Z`);
      if (input.date_to) dateFilter.lte = new Date(`${input.date_to}T00:00:00.000Z`);

      // Cards Nebim has deleted (cancelled returns) and their issuing
      // transactions are left out everywhere below — see voucher-snapshot.ts.
      const missing = await missingVoucherSerials(ctx.prisma);
      const notMissing =
        missing.serials.length > 0 ? { serial: { notIn: missing.serials } } : {};

      const txns = await ctx.prisma.nebimVoucherTxn.findMany({
        where: {
          ...notMissing,
          ...(input.store_id ? { store_id: input.store_id } : {}),
          ...(Object.keys(dateFilter).length > 0 ? { txn_date: dateFilter } : {}),
        },
        orderBy: [{ txn_date: "desc" }, { txn_time: "desc" }],
        take: 1500,
        include: { store: { select: { name: true } } },
      });

      // ── Fatura/ürün eşleşmesi ─────────────────────────────────────────
      const refs = Array.from(
        new Set(txns.map((t) => t.invoice_ref).filter((r): r is string => !!r))
      );
      const noRef = txns.filter((t) => !t.invoice_ref && t.customer_code);
      const custCodes = Array.from(new Set(noRef.map((t) => t.customer_code as string)));
      const custDates = Array.from(
        new Set(noRef.map((t) => t.txn_date.toISOString().slice(0, 10)))
      );

      const saleLines =
        refs.length > 0 || custCodes.length > 0
          ? await ctx.prisma.nebimSaleLine.findMany({
              where: {
                OR: [
                  ...(refs.length > 0 ? [{ invoice_ref: { in: refs } }] : []),
                  ...(custCodes.length > 0
                    ? [
                        {
                          customer_code: { in: custCodes },
                          invoice_date: {
                            in: custDates.map((d) => new Date(`${d}T00:00:00.000Z`)),
                          },
                        },
                      ]
                    : []),
                ],
              },
              select: {
                invoice_ref: true,
                invoice_date: true,
                customer_code: true,
                is_return: true,
                item_desc: true,
                color_desc: true,
                size: true,
                qty: true,
                net_amount: true,
                salesperson_name: true,
              },
            })
          : [];

      type MatchedInvoice = {
        ref: string;
        is_return: boolean;
        salesperson: string | null;
        net: number;
        approx: boolean; // müşteri+gün üzerinden tahmini eşleşme
        items: Array<{ desc: string; qty: number; net: number }>;
      };
      const byRef = new Map<string, MatchedInvoice>();
      const byCustDate = new Map<string, Set<string>>(); // "code|date" -> refs
      for (const l of saleLines) {
        let inv = byRef.get(l.invoice_ref);
        if (!inv) {
          inv = {
            ref: l.invoice_ref,
            is_return: l.is_return,
            salesperson: l.salesperson_name,
            net: 0,
            approx: false,
            items: [],
          };
          byRef.set(l.invoice_ref, inv);
        }
        inv.is_return = inv.is_return || l.is_return;
        const desc = [l.item_desc, l.color_desc, l.size ? `(${l.size})` : null]
          .filter(Boolean)
          .join(" ");
        inv.items.push({
          desc: desc || "—",
          qty: Number(l.qty),
          net: l.net_amount == null ? 0 : Number(l.net_amount),
        });
        inv.net += l.net_amount == null ? 0 : Number(l.net_amount);
        if (l.customer_code) {
          const k = `${l.customer_code}|${l.invoice_date.toISOString().slice(0, 10)}`;
          let set = byCustDate.get(k);
          if (!set) {
            set = new Set();
            byCustDate.set(k, set);
          }
          set.add(l.invoice_ref);
        }
      }

      const outTxns = txns.map((t) => {
        let matches: MatchedInvoice[] = [];
        if (t.invoice_ref && byRef.has(t.invoice_ref)) {
          matches = [byRef.get(t.invoice_ref)!];
        } else if (t.customer_code) {
          const k = `${t.customer_code}|${t.txn_date.toISOString().slice(0, 10)}`;
          matches = Array.from(byCustDate.get(k) ?? [])
            .map((r) => ({ ...byRef.get(r)!, approx: true }))
            .slice(0, 4);
        }
        return {
          id: t.id,
          date: t.txn_date.toISOString().slice(0, 10),
          time: t.txn_time ? t.txn_time.slice(0, 5) : null,
          store_name: t.store?.name ?? t.nebim_store_code,
          store_code: t.nebim_store_code,
          amount: Number(t.amount),
          customer_code: t.customer_code,
          customer_name: t.customer_name,
          serial: t.serial,
          invoice_ref: t.invoice_ref,
          matches,
        };
      });

      // ── KPI (dönem) ───────────────────────────────────────────────────
      let used_total = 0;
      let used_count = 0;
      let issued_total = 0;
      let issued_count = 0;
      for (const t of outTxns) {
        if (t.amount > 0) {
          used_total += t.amount;
          used_count += 1;
        } else if (t.amount < 0) {
          issued_total += Math.abs(t.amount);
          issued_count += 1;
        }
      }

      // ── Kalanlar (açık çekler — güncel anlık görüntü) ─────────────────
      const cards = await ctx.prisma.nebimVoucher.findMany({
        where: {
          is_blocked: false,
          ...(missing.cutoff ? { updated_at: { gte: missing.cutoff } } : {}),
        },
      });
      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      const open = cards
        .map((c) => ({
          serial: c.serial,
          amount: Number(c.amount),
          used: Number(c.used_amount),
          remaining: Number(c.amount) - Number(c.used_amount),
          first_valid: c.first_valid ? c.first_valid.toISOString().slice(0, 10) : null,
          last_valid: c.last_valid ? c.last_valid.toISOString().slice(0, 10) : null,
          expired: c.last_valid != null && c.last_valid < today,
        }))
        .filter((c) => c.remaining > 0.005);

      // Açık çeklerin sahibi — düzenleme (eksi) hareketinden (senkron aralığında varsa).
      const openSerials = open.map((o) => o.serial);
      const issuers =
        openSerials.length > 0
          ? await ctx.prisma.nebimVoucherTxn.findMany({
              where: { serial: { in: openSerials }, amount: { lt: 0 } },
              orderBy: { txn_date: "desc" },
              select: {
                serial: true,
                customer_name: true,
                customer_code: true,
                txn_date: true,
                store: { select: { name: true } },
                nebim_store_code: true,
              },
            })
          : [];
      const issuerBySerial = new Map<
        string,
        { customer: string | null; date: string; store: string | null }
      >();
      for (const i of issuers) {
        if (!i.serial || issuerBySerial.has(i.serial)) continue; // en yenisi kalsın
        issuerBySerial.set(i.serial, {
          customer: i.customer_name,
          date: i.txn_date.toISOString().slice(0, 10),
          store: i.store?.name ?? i.nebim_store_code,
        });
      }
      const withIssuer = open.map((o) => ({
        ...o,
        issuer: issuerBySerial.get(o.serial) ?? null,
      }));
      // Düzenlenme tarihine göre YENİDEN ESKİYE (en son kesilen çek en üstte).
      const activeAll = withIssuer
        .filter((o) => !o.expired)
        .sort((a, b) => (b.first_valid ?? "").localeCompare(a.first_valid ?? ""));
      // Kuruşluk artık bakiyeler ana listeyi şişirmesin — ayrı toplanır.
      // Eşik 50 ₺ idi; sahibi 14.09.2026'da verilen çekin 30,00 ₺ kalanını
      // listede göremedi (06.10.2026: "−30 kredi çeki var ama sistemde
      // gözükmüyor"). 1 ₺ ve üstü artık ana listede; yalnız kuruş artıkları ayrı.
      const MINOR_BALANCE = 1;
      const active = activeAll.filter((o) => o.remaining >= MINOR_BALANCE);
      const minor = activeAll.filter((o) => o.remaining < MINOR_BALANCE);
      const expiredAll = withIssuer
        .filter((o) => o.expired)
        .sort((a, b) => (b.last_valid ?? "").localeCompare(a.last_valid ?? ""));
      const expired = expiredAll.slice(0, 100);

      // ── CİRO PAYI — mağaza mağaza (dönem) ────────────────────────────
      // Çekle tahsilat (artı hareket) ve düzenlenen çek (eksi) mağaza
      // bazında, dönem cirosuyla (NebimSaleLine net) oranlanır. txns'in
      // take:1500 sınırından etkilenmesin diye ayrı groupBy ile (kesin).
      const [usedGroups, issuedGroups, ciroGroups, allStores] =
        await Promise.all([
          ctx.prisma.nebimVoucherTxn.groupBy({
            by: ["store_id"],
            where: {
              ...notMissing,
              amount: { gt: 0 },
              ...(input.store_id ? { store_id: input.store_id } : {}),
              ...(Object.keys(dateFilter).length > 0
                ? { txn_date: dateFilter }
                : {}),
            },
            _sum: { amount: true },
            _count: { _all: true },
          }),
          ctx.prisma.nebimVoucherTxn.groupBy({
            by: ["store_id"],
            where: {
              ...notMissing,
              amount: { lt: 0 },
              ...(input.store_id ? { store_id: input.store_id } : {}),
              ...(Object.keys(dateFilter).length > 0
                ? { txn_date: dateFilter }
                : {}),
            },
            _sum: { amount: true },
          }),
          ctx.prisma.nebimSaleLine.groupBy({
            by: ["store_id"],
            where: {
              ...(input.store_id ? { store_id: input.store_id } : {}),
              ...(Object.keys(dateFilter).length > 0
                ? { invoice_date: dateFilter }
                : {}),
            },
            _sum: { net_amount: true },
          }),
          ctx.prisma.store.findMany({
            where: {
              deleted_at: null,
              brand: { name: { contains: "derimod", mode: "insensitive" } },
            },
            select: { id: true, name: true },
          }),
        ]);
      const usedOf = new Map(
        usedGroups.map((g) => [
          g.store_id,
          { sum: Number(g._sum.amount ?? 0), count: g._count._all },
        ])
      );
      const issuedOf = new Map(
        issuedGroups.map((g) => [g.store_id, Math.abs(Number(g._sum.amount ?? 0))])
      );
      const ciroOf = new Map(
        ciroGroups.map((g) => [g.store_id, Number(g._sum.net_amount ?? 0)])
      );
      const storeOrderKey = (s: string) => {
        const n = s.toLocaleLowerCase("tr").replace(/ı/g, "i");
        if (n.includes("lefkosa")) return 0;
        if (n.includes("girne")) return 1;
        if (n.includes("magusa")) return 2;
        return 3;
      };
      const byStore = allStores
        .sort((a, b) => storeOrderKey(a.name) - storeOrderKey(b.name))
        .map((s) => {
          const u = usedOf.get(s.id) ?? { sum: 0, count: 0 };
          const ciro = ciroOf.get(s.id) ?? 0;
          return {
            store: s.name.replace(/^DERIMOD\s*/i, ""),
            used: u.sum,
            used_count: u.count,
            issued: issuedOf.get(s.id) ?? 0,
            ciro,
            pay_pct: ciro > 0 ? (u.sum / ciro) * 100 : 0,
          };
        });

      return {
        has_data: txns.length > 0 || cards.length > 0,
        kpi: {
          used_total,
          used_count,
          issued_total,
          issued_count,
          active_total: active.reduce((s, o) => s + o.remaining, 0),
          active_count: active.length,
          expired_total: expiredAll.reduce((s, o) => s + o.remaining, 0),
          expired_count: expiredAll.length,
        },
        txns: outTxns,
        active,
        minor,
        minor_total: minor.reduce((t, o) => t + o.remaining, 0),
        expired,
        expired_more: Math.max(0, expiredAll.length - expired.length),
        by_store: byStore,
      };
    }),
});
