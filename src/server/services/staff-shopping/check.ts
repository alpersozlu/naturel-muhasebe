/**
 * "Personel Alışveriş" — Derimod'da şirket personelinin kendi alışverişleri ve
 * %44 personel indiriminin doğru uygulanıp uygulanmadığı (kişi kişi).
 *
 * KURAL (sahibi, 08–09.12.2026): personel indirimi ANA FİYATTAN (etiket) %44;
 * outlet ve Blink dışındaki her üründe; karışık sepette yalnız uygun üründen;
 * yalnız kayıtlı personele. "%44 direkt indirimsiz ana fiyattan, kampanyadaki
 * %20'nin üstüne DEĞİL" → personel fiyatı = etiket × 0,56. Müşteri kampanyası
 * daha ucuzsa o fiyat kalır (Nebim PERSONEL kampanyası satır satır en
 * avantajlıyı bırakır).
 *
 * Fişte iki biçimde görünür:
 *  - ELLE (09.12.2026'ya kadar tek yol): yönetim şifresiyle DİP İSKONTO; yönetim
 *    notu / fiş notu "personel indirimi", "%44 …". Kampanya indirimi satırda kalır,
 *    dip iskonto fişi etiketin %56'sına tamamlar ve satırlara ORANTILI dağılır →
 *    denetim satır satır değil FİŞ TOPLAMINDA yapılır.
 *  - KAMPANYA (YUKLE31, 09.12.2026): satırın kampanya alanında "PERSONEL İNDİRİMİ %44"
 *    (müdürlerde "… - MÜDÜR <MAĞAZA>"); indirim satır iskontosundadır.
 *
 * Personel = Maaşlar kartları (PayrollEmployee, Mavi + Derimod — Mavi personeli de
 * Derimod'dan %44 ile alır). Kişi fişe kendi perakende müşteri kartıyla geçer;
 * eşleşme müşteri adı ↔ kart adı / Nebim adı / takma adlar (kelime kelime, tam).
 *
 * YÖNETİM (sahibi, 10.12.2026): yönetim indirimi de %44'tür. Yönetim Maaşlar'da kart
 * taşımaz; `STAFF_MANAGEMENT` listesindekiler kadroda sayılır (mağazası "Yönetim")
 * ve fişleri personelle aynı kuralla denetlenir.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { normalizeName } from "@/server/services/merit/cards";
import { hotelOf } from "@/server/services/merit/check";
import { isOutletJacket } from "@/server/services/payroll/rules";

/** Etiketten personel indirimi oranı. */
export const STAFF_RATE = 0.44;
const STAFF_FACTOR = 1 - STAFF_RATE;
/** Sayımla kanıtlı outlet ürününün sabit etiket fiyatları (nebimSales.outlet ile aynı). */
const OUTLET_PRICES = new Set([1499.99, 1999.99, 2499.99, 2999.99]);
/**
 * "Eski sezon kampanyasız" (etiketi outlet fiyatına çekilmiş ürün) en çok bu etikette olur —
 * YUKLE31 önizlemesi 09.12.2026: 270 ürünün hepsi 3.999,99 ve altı.
 */
const OLD_SEASON_MAX_LABEL = 3999.99;
/**
 * Bakım ürünleri personel indirimi ALMAZ (Alp, 15.12.2026). Nebim'de PERSONEL ürün listesinden
 * YUKLE33 ile 15.12.2026 12:28'de çıkarıldı (22 ürün); o günden önceki fişlerde kapsamdaydı.
 */
const CARE_EXCLUDED_FROM = "2026-12-15";
/**
 * Bakım ürünü mü — YUKLE33 ile aynı tanım: Flexicare (F-…), 000A2BM… (sprey, sünger, fırça,
 * deodorant, Easy Clean) ve ayakkabı / çanta koku topu. Blink (B-…) ayrıca zaten hariç.
 * Aksesuar (çorap, cüzdan, kemer, kartlık) bakım ürünü DEĞİLDİR, indirim alır.
 */
export function isCareProduct(itemCode: string | null | undefined): boolean {
  const c = (itemCode ?? "").toUpperCase();
  return c.startsWith("F-") || c.startsWith("000A2BM") || c === "8681558498482";
}
/**
 * Kodu standart dışı (sezonu koddan okunamayan) eski montlar — Nebim listesinden YUKLE33 33.2 ile
 * çıkarıldı (Alp, 15.12.2026: "FELIX ve SUE çıkar"; etiket 1.799,00 / 1.099,00).
 */
const LEGACY_OLD_JACKETS: ReadonlySet<string> = new Set(["7223 S700", "5467 1M00"]);
/** Eski sezon ürün başka fişlerde kampanyalı satılmış mı — bakılan pencere (gün, iki yöne). */
const CAMPAIGN_WINDOW_DAYS = 60;

export const STAFF_STORES: Record<string, string> = { S01: "Lefkoşa", S02: "Mağusa", S03: "Girne" };

/** Yönetim: Maaşlar kartı yoktur, indirim hakkı personelle aynıdır (%44) — sahibi, 10.12.2026. */
export const STAFF_MANAGEMENT: readonly string[] = ["Alp Ersözlü", "Mine Ersözlü", "Sait Ersözlü", "Mert Ersözlü"];
export const STAFF_MANAGEMENT_LABEL = "Yönetim";

/**
 * Yönetimin kendi yaptığı, personel indirimi OLMAYAN elle işlemler: notunda "%44" geçtiği için
 * aday görünür ama personel alışverişi değildir, bölüme hiç girmez.
 *  - 1-R-7-97983 (Girne 09.12.2026, Fatma Gürbüz): tutar 8.000,00'e yuvarlandı — yönetim (Alp, 10.12.2026).
 */
export const STAFF_NOT_STAFF_INVOICES: ReadonlySet<string> = new Set(["1-R-7-97983"]);

export type StaffStatus =
  /** %44 doğru uygulanmış */
  | "ok"
  /** beklenenden fazla indirim */
  | "over"
  /** fazla indirim outlet / Blink ürününe de %44 verilmesinden */
  | "outlet"
  /** indirim var ama %44'ün altında (personel fazla ödemiş) */
  | "under"
  /** personel kartına indirimsiz satış — %44 uygulansaydı daha az ödenirdi */
  | "none"
  /** personel kartına indirimsiz satış ama %44 bir şey kazandırmazdı (outlet, Blink, kampanya daha ucuz) */
  | "na"
  /** kadroda olmayan (ya da ayrılmış) kişiye personel indirimi */
  | "unregistered"
  /** Nebim kampanyası + elle dip iskonto birlikte */
  | "double"
  | "return";

export const STAFF_ISSUE: ReadonlySet<StaffStatus> = new Set<StaffStatus>(["over", "outlet", "unregistered", "double"]);

const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: Prisma.Decimal | number | null | undefined) => (v == null ? 0 : Number(v));
const fold = (s: string | null | undefined) => (s ?? "").toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/i̇/g, "i");

/** Ad kelimeleri: aksansız, büyük harf, çift harf tek ("RIZZA" = "RIZA"), tek harfliler atılır. */
export function nameTokens(s: string | null | undefined): string[] {
  return normalizeName(s)
    .replace(/\(.*?\)/g, " ")
    .split(" ")
    .map((w) => w.replace(/(.)\1+/g, "$1"))
    .filter((w) => w.length > 1);
}

/**
 * Müşteri kartı bu personelin mi: kısa adın BÜTÜN kelimeleri uzun adda birebir geçmeli,
 * iki tarafta da en az iki kelime. Benzer yazım (Hakan ↔ Hasan, Rahmanova ↔ Amanova)
 * eşleşmez — müşteri tabanında ad benzerliği çok; yanlış kişiye fiş yazmaktansa
 * eşleşmemesi yeğdir (kart adı farklıysa Maaşlar kartına takma ad eklenir).
 */
export function staffNameMatches(staffNames: Array<string | null | undefined>, customerName: string | null | undefined): boolean {
  return tokensMatch(staffNames.map(nameTokens), nameTokens(customerName));
}
function tokensMatch(staff: string[][], c: string[]): boolean {
  if (c.length < 2) return false;
  for (const s of staff) {
    if (s.length < 2) continue;
    const [short, long] = s.length <= c.length ? [s, c] : [c, s];
    const pool = [...long];
    let all = true;
    for (const w of short) {
      const i = pool.indexOf(w);
      if (i < 0) {
        all = false;
        break;
      }
      pool.splice(i, 1);
    }
    if (all) return true;
  }
  return false;
}

/**
 * Not personel indirimini mi anlatıyor ("personel indirimi", "%44 Kaan bey", "pers. ind.").
 * Anlaşmalı kurum notları ("merit personel %10", "cratos personel") personel indirimi DEĞİLDİR.
 */
export function isStaffNote(mgmtNote: string | null | undefined, invoiceNote: string | null | undefined): boolean {
  const t = `${fold(mgmtNote)} ${fold(invoiceNote)}`.trim();
  if (!t) return false;
  if (hotelOf(t)) return false;
  return /personel|pers\.?\s*ind|%\s*44|44\s*(ind|disc)/.test(t);
}

/** Satırın kampanya alanında Nebim PERSONEL kampanyası (müdür kopyaları dahil) var mı. */
export function isStaffCampaign(campaign: string | null | undefined): boolean {
  return /personel/.test(fold(campaign));
}

/** Kampanya adları: hediye çeki / Merit / personel adları "müşteri kampanyası" sayılmaz. */
function customerCampaigns(campaign: string | null | undefined): string[] {
  return fold(campaign)
    .split("|")
    .map((x) => x.trim())
    .filter((x) => x && !/hediye\s*[cç]eki/.test(x) && !/m\s*e\s*r\s*i\s*t/.test(x) && !/personel/.test(x));
}
const isOutletCampaign = (parts: string[]) => parts.some((x) => /outlet|tasf[iı]ye|%\s*60\s*ind/.test(x));

export function seasonOf(itemCode: string | null | undefined): number | null {
  const c = itemCode ?? "";
  return /^\d\d/.test(c) ? Number(c.slice(0, 2)) : null;
}

export type ScopeInput = { item_code: string | null; price: number; campaign: string | null; barcode?: string | null };
export type ScopeContext = {
  /** sayımdaki outlet barkodları */
  outletBarcodes: ReadonlySet<string>;
  /** eski sezon ürün bu tarih civarında başka fişte (outlet olmayan) kampanyayla satılmış mı */
  soldWithCampaign: (itemCode: string, dateIso: string) => boolean;
};

/**
 * Personel indirimi ALMAYAN satır mı — neden; null = %44 kapsamında. Nebim PERSONEL
 * kampanyasının ürün listesiyle (YUKLE31 + YUKLE33) aynı tanım: outlet kampanyaları (bot outlet,
 * tasfiye, %60), sayımla kanıtlı outlet, eski sezon ceket, eski sezon kampanyasız,
 * Blink (B-), alışveriş borç senedi (DV) ve 15.12.2026'dan itibaren bakım ürünleri hariç.
 * Aksesuar dahil.
 */
export function staffExcludedReason(l: ScopeInput, dateIso: string, ctx: ScopeContext): string | null {
  const code = (l.item_code ?? "").toUpperCase();
  if (code.startsWith("B-")) return "Blink";
  if (code === "DV") return "Borç senedi";
  if (dateIso >= CARE_EXCLUDED_FROM && isCareProduct(code)) return "Bakım ürünü";
  const parts = customerCampaigns(l.campaign);
  if (isOutletCampaign(parts)) return "Outlet kampanyası";
  if (l.barcode && ctx.outletBarcodes.has(l.barcode) && OUTLET_PRICES.has(Math.abs(l.price))) return "Outlet (sayım)";
  if (isOutletJacket(l.item_code, l.price) || LEGACY_OLD_JACKETS.has(code)) return "Eski sezon ceket";
  const season = seasonOf(code);
  if (
    season != null &&
    season >= 10 &&
    season <= 24 &&
    Math.abs(l.price) <= OLD_SEASON_MAX_LABEL &&
    parts.length === 0 &&
    !isStaffCampaign(l.campaign) &&
    !ctx.soldWithCampaign(code, dateIso)
  ) {
    return "Eski sezon kampanyasız";
  }
  return null;
}

export type AuditLine = {
  /** etiket × adet */
  label: number;
  /** satır (kampanya) iskontosu */
  line_disc: number;
  net: number;
  excluded: boolean;
};

export type AuditResult = {
  /** personelin en çok alabileceği indirimle fiş toplamı: uygun satırda min(etiket × 0,56 ; müşteri fiyatı) */
  expected_low: number;
  /** yalnız etiketten %44 ile fiş toplamı (müşteri kampanyası daha ucuz olsa da) */
  expected_high: number;
  /** outlet / Blink satırlarına da %44 verilseydi fiş toplamı */
  expected_if_all: number;
  net: number;
  /** ödenen − beklenen: eksi = fazla indirim, artı = eksik indirim; aralıktaysa 0 */
  diff: number;
  tolerance: number;
  verdict: "ok" | "over" | "outlet" | "under";
};

/**
 * Fiş toplamında %44 denetimi — saf; test edilir. Elle indirimde mağaza iki türlü hesaplıyor:
 * (a) uygun satırda etiket × 0,56 ile müşteri fiyatından ucuz olanı, (b) uygun her satıra düz
 * etiket × 0,56. İkisi arası (ve küsurat payı) "doğru" sayılır. Pay: beklenenin %1'i, en az 5 ₺
 * (mağaza tutarı yuvarlıyor: 3.499,99 → 3.500).
 */
export function auditStaffInvoice(lines: AuditLine[]): AuditResult {
  let low = 0;
  let high = 0;
  let all = 0;
  let net = 0;
  for (const l of lines) {
    const customer = l.label - l.line_disc;
    const staff = l.label * STAFF_FACTOR;
    net += l.net;
    all += Math.min(staff, customer);
    if (l.excluded) {
      low += customer;
      high += customer;
    } else {
      low += Math.min(staff, customer);
      high += staff;
    }
  }
  low = r2(low);
  high = r2(Math.max(high, low));
  all = r2(all);
  net = r2(net);
  const tolerance = r2(Math.max(5, low * 0.01));
  let verdict: AuditResult["verdict"] = "ok";
  let diff = 0;
  if (net < low - tolerance) {
    diff = r2(net - low);
    verdict = all < low - 0.005 && net >= all - tolerance ? "outlet" : "over";
  } else if (net > high + tolerance) {
    diff = r2(net - high);
    verdict = "under";
  }
  return { expected_low: low, expected_high: high, expected_if_all: all, net, diff, tolerance, verdict };
}

export type StaffLineView = {
  item_code: string | null;
  item_desc: string | null;
  color: string | null;
  size: string | null;
  qty: number;
  label: number;
  discount: number;
  net: number;
  campaign: string | null;
  /** personel indirimi almayan satır: neden (Blink, Outlet kampanyası …); null = kapsamda */
  excluded: string | null;
};

export type StaffInvoiceView = {
  invoice_ref: string;
  date: string;
  time: string | null;
  store_code: string | null;
  store_name: string;
  customer_code: string | null;
  customer_name: string | null;
  salesperson_name: string | null;
  /** indirim nasıl verilmiş */
  kind: "campaign" | "manual" | "none";
  is_return: boolean;
  note: string | null;
  payment: string | null;
  units: number;
  label: number;
  discount: number;
  net: number;
  /** Σ dip iskonto (elle) */
  manual_disc: number;
  /** etiketten gerçekleşen indirim oranı (0–1); etiket 0 ise null */
  rate: number | null;
  /** denetim (indirimli fişte); indirimsizde "kaçan" tutar için de dolu */
  expected: number | null;
  diff: number;
  status: StaffStatus;
  /** tek cümle açıklama */
  reason: string | null;
  lines: StaffLineView[];
};

export type StaffPersonView = {
  key: string;
  name: string;
  /** Maaşlar kadrosunda */
  registered: boolean;
  /** kadrodaki mağaza ("Mavi Girne", "DERIMOD LEFKOSA") */
  home_store: string | null;
  position: string | null;
  /** ayrıldıysa çıkış günü */
  left_on: string | null;
  cards: Array<{ code: string; name: string | null }>;
  invoices: StaffInvoiceView[];
};

export type StaffShoppingCheck = {
  rate: number;
  people: StaffPersonView[];
  stores: Array<{ code: string; name: string }>;
  /** kadroda olup müşteri kartı bulunamayan (hiç fişi olmayan) aktif personel sayısı */
  roster: { active: number; with_card: number };
  /** mağazada Nebim PERSONEL kampanyasının ilk göründüğü gün (yoksa boş) */
  campaign_first: Record<string, string>;
  date_min: string | null;
  date_max: string | null;
};

type Emp = {
  id: string;
  full_name: string;
  nebim_name: string | null;
  aliases: string[];
  position: string;
  status: string;
  end_date: Date | null;
  store: { name: string };
};

const cleanName = (s: string) =>
  s
    .replace(/\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Yönetim notu + fiş notu tek satır; biri ötekini içeriyorsa (kasiyer aynı metni iki yere yazıyor) yalnız uzunu. */
export function joinNotes(a: string | null | undefined, b: string | null | undefined): string | null {
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return x || y || null;
  const fx = fold(x);
  const fy = fold(y);
  if (fx.includes(fy)) return x;
  if (fy.includes(fx)) return y;
  return `${x} · ${y}`;
}
const money = (v: number) => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);

export async function buildStaffShopping(prisma: PrismaClient, filter: { store_ids?: string[] | null } = {}): Promise<StaffShoppingCheck> {
  const storeWhere: Prisma.NebimSaleLineWhereInput = filter.store_ids ? { store_id: { in: filter.store_ids } } : {};

  const [emps, customers, stock] = await Promise.all([
    prisma.payrollEmployee.findMany({
      where: { deleted_at: null },
      select: { id: true, full_name: true, nebim_name: true, aliases: true, position: true, status: true, end_date: true, store: { select: { name: true } } },
    }) as Promise<Emp[]>,
    prisma.nebimSaleLine.groupBy({ by: ["customer_code", "customer_name"], where: { customer_code: { not: null }, ...storeWhere } }),
    prisma.outletStockItem.findMany({ select: { barcode: true } }),
  ]);
  const outletBarcodes = new Set(stock.map((s) => s.barcode));

  // yönetim: Maaşlar kartı yok, kadroda sayılır (gerçek kartlardan SONRA denenir)
  const management: Emp[] = STAFF_MANAGEMENT.map((name) => ({
    id: `yonetim:${normalizeName(name)}`,
    full_name: name,
    nebim_name: null,
    aliases: [],
    position: "",
    status: "active",
    end_date: null,
    store: { name: STAFF_MANAGEMENT_LABEL },
  }));

  // müşteri kartı → personel (aktif kart, ayrılmış karta tercih edilir)
  const order = [...emps]
    .sort((a, b) => Number(a.status !== "active") - Number(b.status !== "active"))
    .concat(management)
    .map((e) => ({ e, tokens: [e.full_name, e.nebim_name, ...(e.aliases ?? [])].map(nameTokens) }));
  const firstWords = new Set(order.flatMap((o) => o.tokens.flat()));
  const cardOwner = new Map<string, Emp>();
  for (const c of customers) {
    if (!c.customer_code || !c.customer_name) continue;
    const t = nameTokens(c.customer_name);
    if (!t.some((w) => firstWords.has(w))) continue;
    const owner = order.find((o) => tokensMatch(o.tokens, t));
    if (owner) cardOwner.set(c.customer_code, owner.e);
  }
  const staffCodes = Array.from(cardOwner.keys());

  // 1) aday fişler: personel kartına kesilenler + notunda / kampanyasında personel indirimi geçenler
  const noteOr: Prisma.NebimSaleLineWhereInput[] = (["mgmt_note", "invoice_note"] as const).flatMap((f) =>
    ["pers", "44"].map((n) => ({ [f]: { contains: n, mode: "insensitive" as const } }))
  );
  const hits = await prisma.nebimSaleLine.findMany({
    where: {
      ...storeWhere,
      OR: [...(staffCodes.length ? [{ customer_code: { in: staffCodes } }] : []), ...noteOr, { campaign: { contains: "personel", mode: "insensitive" } }],
    },
    select: { invoice_ref: true },
    distinct: ["invoice_ref"],
  });
  const refs = hits.map((h) => h.invoice_ref).filter((r) => !STAFF_NOT_STAFF_INVOICES.has(r));

  const select = {
    invoice_ref: true,
    sort_order: true,
    invoice_date: true,
    created_date: true,
    is_return: true,
    nebim_store_code: true,
    store_name_raw: true,
    customer_code: true,
    customer_name: true,
    salesperson_name: true,
    payment_type: true,
    card_type: true,
    item_code: true,
    item_desc: true,
    color_desc: true,
    size: true,
    barcode: true,
    qty: true,
    price: true,
    line_disc: true,
    doc_disc: true,
    net_amount: true,
    mgmt_note: true,
    invoice_note: true,
    campaign: true,
  } as const;
  type Row = Prisma.NebimSaleLineGetPayload<{ select: typeof select }>;
  const rows: Row[] = [];
  for (let i = 0; i < refs.length; i += 500) {
    rows.push(
      ...(await prisma.nebimSaleLine.findMany({
        where: { invoice_ref: { in: refs.slice(i, i + 500) } },
        select,
        orderBy: [{ invoice_ref: "asc" }, { sort_order: "asc" }],
      }))
    );
  }
  const byRef = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byRef.get(r.invoice_ref);
    if (list) list.push(r);
    else byRef.set(r.invoice_ref, [r]);
  }

  // 2) eski sezon + kampanyasız satırlar: aynı ürün o sıralarda başka fişte kampanyalı satılmış mı
  const oldCodes = new Set<string>();
  for (const r of rows) {
    const s = seasonOf(r.item_code);
    if (s != null && s >= 10 && s <= 24 && customerCampaigns(r.campaign).length === 0) oldCodes.add((r.item_code ?? "").toUpperCase());
  }
  const campaignDays = new Map<string, number[]>();
  if (oldCodes.size) {
    const sold = await prisma.nebimSaleLine.findMany({
      where: { item_code: { in: Array.from(oldCodes) }, is_return: false, campaign: { not: null }, line_disc: { gt: 0 } },
      select: { item_code: true, invoice_date: true, campaign: true },
    });
    for (const s of sold) {
      const parts = customerCampaigns(s.campaign);
      if (parts.length === 0 || isOutletCampaign(parts)) continue;
      const k = (s.item_code ?? "").toUpperCase();
      const list = campaignDays.get(k);
      const t = s.invoice_date.getTime();
      if (list) list.push(t);
      else campaignDays.set(k, [t]);
    }
  }
  const ctx: ScopeContext = {
    outletBarcodes,
    soldWithCampaign: (code, dateIso) => {
      const t = new Date(`${dateIso}T00:00:00.000Z`).getTime();
      return (campaignDays.get(code) ?? []).some((d) => Math.abs(d - t) <= CAMPAIGN_WINDOW_DAYS * 86400000);
    },
  };

  // 3) fiş fiş
  const people = new Map<string, StaffPersonView>();
  const campaignFirst: Record<string, string> = {};
  let dateMin: string | null = null;
  let dateMax: string | null = null;

  for (const [ref, ls] of Array.from(byRef.entries())) {
    const h = ls[0]!;
    const date = iso(h.invoice_date);
    const isReturn = ls.every((l) => l.is_return);
    const manualDisc = r2(ls.reduce((a, l) => a + num(l.doc_disc), 0));
    const viaCampaign = ls.some((l) => isStaffCampaign(l.campaign));
    const mgmt = ls.find((l) => l.mgmt_note)?.mgmt_note ?? null;
    const invNote = ls.find((l) => l.invoice_note)?.invoice_note ?? null;
    const noted = isStaffNote(mgmt, invNote);
    const owner = h.customer_code ? cardOwner.get(h.customer_code) ?? null : null;
    // elle indirim: personel notu + dip iskonto; personel kartında notsuz dip iskonto da (anlaşmalı kurum notu değilse)
    const hotelNote = !!hotelOf(`${fold(mgmt)} ${fold(invNote)}`);
    const manual = !viaCampaign && Math.abs(manualDisc) > 0.005 && (noted || (!!owner && !hotelNote));
    const kind: StaffInvoiceView["kind"] = viaCampaign ? "campaign" : manual ? "manual" : "none";
    if (!owner && kind === "none") continue; // personel kartı değil, personel indirimi de yok
    if (!owner && hotelNote) continue;

    const lineViews: StaffLineView[] = [];
    const audit: AuditLine[] = [];
    let label = 0;
    let net = 0;
    let units = 0;
    for (const l of ls) {
      const sign = l.is_return ? -1 : 1;
      const qty = Math.abs(num(l.qty));
      const lab = r2(sign * Math.abs(num(l.price)) * qty);
      const lineNet = r2(num(l.net_amount));
      const excluded = staffExcludedReason({ item_code: l.item_code, price: num(l.price), campaign: l.campaign, barcode: l.barcode }, date, ctx);
      label += lab;
      net += lineNet;
      units += sign * qty;
      lineViews.push({
        item_code: l.item_code,
        item_desc: l.item_desc,
        color: l.color_desc,
        size: l.size,
        qty: sign * qty,
        label: lab,
        discount: r2(lab - lineNet),
        net: lineNet,
        campaign: l.campaign,
        excluded,
      });
      if (!l.is_return) audit.push({ label: lab, line_disc: Math.abs(num(l.line_disc)), net: lineNet, excluded: !!excluded });
    }
    label = r2(label);
    net = r2(net);

    const left = owner?.end_date ? iso(owner.end_date) : null;
    const registered = !!owner && !(left && date > left);
    const a = audit.length ? auditStaffInvoice(audit) : null;

    let status: StaffStatus;
    let reason: string | null = null;
    let expected: number | null = null;
    let diff = 0;
    if (isReturn) {
      status = "return";
    } else if (kind === "none") {
      const missed = a ? r2(a.net - a.expected_low) : 0;
      if (a && missed > a.tolerance) {
        status = "none";
        expected = a.expected_low;
        diff = missed;
        reason = `%44 uygulansaydı ${money(a.expected_low)} ödenirdi; ${money(missed)} fazla ödenmiş.`;
      } else {
        status = "na";
        reason = "Personel indirimi bu ürünlerde bir şey kazandırmıyor (outlet, Blink ya da kampanya daha ucuz).";
      }
    } else {
      const v = a!;
      expected = v.verdict === "under" ? v.expected_high : v.expected_low;
      diff = v.diff;
      const arith =
        v.verdict === "over"
          ? `Beklenen ${money(v.expected_low)}, ödenen ${money(v.net)}: ${money(Math.abs(v.diff))} fazla indirim.`
          : v.verdict === "outlet"
            ? `Outlet / Blink ürüne de indirim verilmiş: beklenen ${money(v.expected_low)}, ödenen ${money(v.net)} (${money(Math.abs(v.diff))} fazla).`
            : v.verdict === "under"
              ? `Beklenen ${money(v.expected_high)}, ödenen ${money(v.net)}: ${money(v.diff)} eksik indirim.`
              : null;
      if (!registered) {
        status = "unregistered";
        reason = (owner ? `${left ? left.split("-").reverse().join(".") : ""} tarihinde ayrılmış personel.` : "Kart Maaşlar kadrosunda değil.") + (arith ? ` ${arith}` : "");
      } else if (viaCampaign && Math.abs(manualDisc) > 0.005) {
        status = "double";
        reason = `Nebim kampanyası + elle ${money(manualDisc)} dip iskonto.` + (arith ? ` ${arith}` : "");
      } else {
        status = v.verdict;
        reason = arith;
      }
    }

    const key = owner ? owner.id : `card:${h.customer_code || normalizeName(h.customer_name) || ref}`;
    let p = people.get(key);
    if (!p) {
      p = {
        key,
        name: owner ? cleanName(owner.full_name) : (h.customer_name ?? "Adsız müşteri"),
        registered: !!owner,
        home_store: owner?.store.name ?? null,
        position: owner?.position ?? null,
        left_on: owner && owner.status !== "active" ? left : null,
        cards: [],
        invoices: [],
      };
      people.set(key, p);
    }
    if (h.customer_code && !p.cards.some((c) => c.code === h.customer_code)) p.cards.push({ code: h.customer_code, name: h.customer_name });

    const code = h.nebim_store_code;
    if (viaCampaign && code && (!campaignFirst[code] || date < campaignFirst[code]!)) campaignFirst[code] = date;
    if (!dateMin || date < dateMin) dateMin = date;
    if (!dateMax || date > dateMax) dateMax = date;

    p.invoices.push({
      invoice_ref: ref,
      date,
      time: h.created_date ? h.created_date.toISOString().slice(11, 16) : null,
      store_code: code,
      store_name: (code && STAFF_STORES[code]) || h.store_name_raw || "—",
      customer_code: h.customer_code,
      customer_name: h.customer_name,
      salesperson_name: h.salesperson_name,
      kind,
      is_return: isReturn,
      note: joinNotes(mgmt, invNote),
      payment: [h.payment_type, h.card_type].filter(Boolean).join(" · ") || null,
      units,
      label,
      discount: r2(label - net),
      net,
      manual_disc: manualDisc,
      rate: Math.abs(label) > 0.005 && !isReturn ? Math.round((1 - net / label) * 10000) / 10000 : null,
      expected,
      diff,
      status,
      reason,
      lines: lineViews,
    });
  }

  const list = Array.from(people.values());
  for (const p of list) p.invoices.sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? "").localeCompare(a.time ?? "") || b.invoice_ref.localeCompare(a.invoice_ref));
  list.sort((a, b) => a.name.localeCompare(b.name, "tr"));

  const active = emps.filter((e) => e.status === "active");
  const withCard = new Set(Array.from(cardOwner.values()).map((e) => e.id));
  return {
    rate: STAFF_RATE,
    people: list,
    stores: Object.entries(STAFF_STORES).map(([code, name]) => ({ code, name })),
    roster: { active: active.length, with_card: active.filter((e) => withCard.has(e.id)).length },
    campaign_first: campaignFirst,
    date_min: dateMin,
    date_max: dateMax,
  };
}
