import "server-only";
import type { PrismaClient } from "@prisma/client";
import type { AnalyticsFilter } from "@/lib/zod-schemas/analytics";
import { buildLedger, normalizeName, type LedgerRow } from "@/lib/corporate/accounts";
import { findMaviReceipts } from "@/server/services/corporate-purchase-detail";

/**
 * KURUMSAL & YÖNETİM ALIŞVERİŞİ analizi.
 *
 * NASIL İŞLER (sahibi, 29.12.2026): kurumsal müşteri alışveriş yapar ve ÖDEMEZ.
 * Mağaza satışı kasaya nakit / kart diye işler, muhasebeye "kurumsal alışveriş"
 * girer. Borç FİRMA HESABINDA birikir; yönetici ödeme kaydedince düşer.
 *
 * - Firma hesapları: alışverişler − ödemeler = kalan borç. TÜM ZAMAN ve TÜM
 *   MAĞAZALAR (borç ay / mağaza filtresiyle bölünmez); her hesabın dökümü
 *   (alışveriş + ödeme, yürüyen bakiye) birlikte gelir.
 * - Hesaba bağlanmamış kurumsal alışveriş: firma hesabı henüz açılmamış —
 *   borca sayılır, yönetici bir hesaba bağlar.
 * - Yönetim (aile) alışverişi BORÇ DEĞİLDİR: kişi bazında toplam gösterilir.
 * - Personel primi (sahibi, 23.12.2026): ilk ayında çalışana prim kıyafet
 *   olarak verilir; ayrı listelenir, hiçbir toplama girmez.
 */
export type CorporateEntry = {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  store_name: string;
  person_name: string;
  /** hediye edilen kişi (Nebim'de satış onun adına) — yoksa null */
  gift_recipient_name: string | null;
  note: string | null;
};

/** Kişi bazlı grup (yönetim / personel primi). */
export type CorporateParty = {
  name: string;
  month_total: number;
  year_total: number;
  entries: CorporateEntry[]; // sadece seçili ay
};

/** Firma hesabı açılmamış kurumsal alışverişler — ada göre gruplu, tüm zaman. */
export type CorporateUnassigned = {
  name: string;
  total: number;
  entries: CorporateEntry[];
};

export type CorporateAccountSummary = {
  id: string;
  name: string;
  aliases: string[];
  note: string | null;
  /** tüm zaman, tüm mağazalar */
  purchased: number;
  paid: number;
  /** > 0 borç · 0 kapalı · < 0 fazla ödeme */
  balance: number;
  /** seçili ay (mağaza / marka filtresine uyar) */
  month_purchased: number;
  last_purchase_date: string | null;
  ledger: LedgerRow[];
};

export type CorporateSummary = {
  period_label: string;
  year: number;
  month: number;
  /** mağaza / marka filtresi açık mı (hesaplar yine tüm mağazaları kapsar) */
  filtered: boolean;
  accounts: CorporateAccountSummary[];
  unassigned: CorporateUnassigned[];
  management: CorporateParty[];
  management_month_total: number;
  management_year_total: number;
  /** Personel primi — kıyafetle ödenen prim (kişi bazlı); toplamlara girmez. */
  staff_premium: CorporateParty[];
  staff_premium_month_total: number;
  staff_premium_year_total: number;
  /** Firmaların kalan borcu (tüm zaman): hesap bakiyeleri + hesaba bağlanmamışlar */
  debt_total: number;
  /** Seçili ayda firmaların alışverişi */
  month_total: number;
  /** Seçili ayda kaydedilen ödemeler */
  month_collected: number;
};

const num = (v: { toNumber: () => number } | null | undefined): number => (v ? v.toNumber() : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);

const MONTH_LABELS = [
  "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
  "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık",
];

/** "MERT ERSÖZLÜ" / "mert ersözlü" → "Mert Ersözlü" */
function titleTr(s: string): string {
  return s
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toLocaleUpperCase("tr") + w.slice(1).toLocaleLowerCase("tr"))
    .join(" ");
}

/** Aynı kişinin farklı yazımlarından Türkçe harfi en çok olanı gösterilir ("Mert ersozlu" yerine "Mert Ersözlü"). */
function displayName(variants: string[]): string {
  const score = (s: string) => (s.match(/[ıİşŞğĞüÜöÖçÇ]/g) ?? []).length;
  return titleTr([...variants].sort((a, b) => score(b) - score(a))[0] ?? "");
}

type PersonRow = { id: string; person_name: string; gift_recipient_name: string | null; note: string | null; amount: number; date: Date; store_name: string; inMonth: boolean };

function buildPeople(rows: PersonRow[]): CorporateParty[] {
  const groups = new Map<string, PersonRow[]>();
  for (const r of rows) {
    const key = normalizeName(r.person_name);
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }
  return Array.from(groups.values())
    .map((grp) => {
      let month_total = 0, year_total = 0;
      const entries: CorporateEntry[] = [];
      for (const r of grp) {
        year_total += r.amount;
        if (!r.inMonth) continue;
        month_total += r.amount;
        entries.push({ id: r.id, date: iso(r.date), amount: r.amount, store_name: r.store_name, person_name: r.person_name, gift_recipient_name: r.gift_recipient_name, note: r.note });
      }
      entries.sort((a, b) => a.date.localeCompare(b.date));
      return { name: displayName(grp.map((g) => g.person_name)), month_total: round2(month_total), year_total: round2(year_total), entries };
    })
    .sort((a, b) => b.year_total - a.year_total);
}

export async function corporateSummary(prisma: PrismaClient, filter: AnalyticsFilter): Promise<CorporateSummary> {
  const yearStart = new Date(Date.UTC(filter.year, 0, 1));
  const yearEnd = new Date(Date.UTC(filter.year + 1, 0, 1));
  const monthStart = new Date(Date.UTC(filter.year, filter.month - 1, 1));
  const monthEnd = new Date(Date.UTC(filter.year, filter.month, 1));
  const inMonth = (d: Date) => d >= monthStart && d < monthEnd;

  // Mağaza scope
  let storeIds: string[] | undefined = filter.store_id ? [filter.store_id] : undefined;
  if (!storeIds && filter.brand_id) {
    const stores = await prisma.store.findMany({ where: { brand_id: filter.brand_id, deleted_at: null }, select: { id: true } });
    storeIds = stores.map((s) => s.id);
  }
  const inScope = (store_id: string) => !storeIds || storeIds.includes(store_id);

  const purchaseSelect = {
    id: true,
    type: true,
    company_name: true,
    person_name: true,
    gift_recipient_name: true,
    amount_try: true,
    is_paid: true,
    note: true,
    upload_id: true,
    upload: { select: { parsed_data_json: true } },
    created_at: true,
    daily_record: { select: { date: true, store_id: true, store: { select: { name: true } } } },
  } as const;

  const [accountsRaw, unassignedRaw, yearRaw] = await Promise.all([
    // Firma hesapları — tüm zaman, tüm mağazalar
    prisma.corporateAccount.findMany({
      include: { purchases: { select: purchaseSelect }, payments: true },
      orderBy: { name: "asc" },
    }),
    // Hesaba bağlanmamış kurumsal — tüm zaman (borç birikir)
    prisma.corporatePurchase.findMany({ where: { account_id: null, type: "corporate" }, select: purchaseSelect }),
    // Yönetim + personel primi — seçili yıl, mağaza filtresiyle
    prisma.corporatePurchase.findMany({
      where: {
        account_id: null,
        type: { in: ["management", "staff_premium"] },
        daily_record: { date: { gte: yearStart, lt: yearEnd }, ...(storeIds ? { store_id: { in: storeIds } } : {}) },
      },
      select: purchaseSelect,
    }),
  ]);

  let debt_total = 0, month_total = 0, month_collected = 0;

  // Firma alışverişlerinin satış dosyasındaki fişi (fiş no + kalem sayısı) — tek sorgu.
  // Fiş bulunamazsa satır yine görünür; yalnız fiş no boş kalır.
  const receipts = await findMaviReceipts(
    prisma,
    accountsRaw.flatMap((a) =>
      a.purchases
        .filter((p) => p.upload_id)
        .map((p) => {
          const no = (p.upload?.parsed_data_json as { invoice_no?: unknown } | null)?.invoice_no;
          return { id: p.id, store_id: p.daily_record.store_id, date: p.daily_record.date, amount: num(p.amount_try), ocr_no: typeof no === "string" || typeof no === "number" ? String(no) : null };
        })
    )
  ).catch(() => new Map<string, { ref: string; line_count: number }>());

  const accounts: CorporateAccountSummary[] = accountsRaw.map((a) => {
    const ledger = buildLedger(
      a.purchases.map((p) => ({
        id: p.id,
        date: iso(p.daily_record.date),
        amount: num(p.amount_try),
        store_name: p.daily_record.store.name,
        person_name: p.person_name,
        company_name: p.company_name,
        gift_recipient_name: p.gift_recipient_name,
        note: p.note,
        has_receipt: !!p.upload_id,
        receipt_ref: receipts.get(p.id)?.ref ?? null,
        line_count: receipts.get(p.id)?.line_count ?? null,
        created_at: p.created_at.toISOString(),
      })),
      a.payments.map((p) => ({
        id: p.id,
        date: iso(p.date),
        amount: num(p.amount),
        method: p.method,
        note: p.voided_at && p.void_note ? `${p.note ? `${p.note} · ` : ""}iptal: ${p.void_note}` : p.note,
        created_by_name: p.created_by_name,
        voided: !!p.voided_at,
        created_at: p.created_at.toISOString(),
      }))
    );
    let month_purchased = 0;
    let last: Date | null = null;
    for (const p of a.purchases) {
      if (!last || p.daily_record.date > last) last = p.daily_record.date;
      if (inMonth(p.daily_record.date) && inScope(p.daily_record.store_id)) month_purchased += num(p.amount_try);
    }
    for (const p of a.payments) if (!p.voided_at && inMonth(p.date)) month_collected += num(p.amount);
    if (ledger.balance > 0) debt_total += ledger.balance;
    month_total += month_purchased;
    return {
      id: a.id,
      name: a.name,
      aliases: a.aliases,
      note: a.note,
      purchased: ledger.purchased,
      paid: ledger.paid,
      balance: ledger.balance,
      month_purchased: round2(month_purchased),
      last_purchase_date: last ? iso(last) : null,
      ledger: ledger.rows,
    };
  });
  // Borcu olan üstte (büyükten küçüğe), kapalı hesaplar ada göre altta
  accounts.sort((x, y) => (y.balance > 0.005 ? y.balance : 0) - (x.balance > 0.005 ? x.balance : 0) || x.name.localeCompare(y.name, "tr"));

  // Hesaba bağlanmamış kurumsal: şirket adı (yoksa kişi adı) ile grupla
  const unGroups = new Map<string, typeof unassignedRaw>();
  for (const p of unassignedRaw) {
    if (p.is_paid) continue; // eski "ödendi" işareti: borç değil
    const key = normalizeName(p.company_name?.trim() || p.person_name);
    (unGroups.get(key) ?? unGroups.set(key, []).get(key)!).push(p);
  }
  const unassigned: CorporateUnassigned[] = Array.from(unGroups.values())
    .map((grp) => {
      let total = 0;
      const entries: CorporateEntry[] = grp
        .map((p) => {
          const amount = num(p.amount_try);
          total += amount;
          if (inMonth(p.daily_record.date) && inScope(p.daily_record.store_id)) month_total += amount;
          return { id: p.id, date: iso(p.daily_record.date), amount, store_name: p.daily_record.store.name, person_name: p.person_name, gift_recipient_name: p.gift_recipient_name, note: p.note };
        })
        .sort((x, y) => x.date.localeCompare(y.date));
      debt_total += total;
      return { name: displayName(grp.map((g) => g.company_name?.trim() || g.person_name)), total: round2(total), entries };
    })
    .sort((x, y) => y.total - x.total);

  const toPerson = (p: (typeof yearRaw)[number]): PersonRow => ({
    id: p.id,
    person_name: p.person_name,
    gift_recipient_name: p.gift_recipient_name,
    note: p.note,
    amount: num(p.amount_try),
    date: p.daily_record.date,
    store_name: p.daily_record.store.name,
    inMonth: inMonth(p.daily_record.date),
  });
  const management = buildPeople(yearRaw.filter((p) => p.type === "management").map(toPerson));
  const staff_premium = buildPeople(yearRaw.filter((p) => p.type === "staff_premium").map(toPerson));
  const sum = (ps: CorporateParty[], k: "month_total" | "year_total") => round2(ps.reduce((s, p) => s + p[k], 0));

  return {
    period_label: `${MONTH_LABELS[filter.month - 1]} ${filter.year}`,
    year: filter.year,
    month: filter.month,
    filtered: !!storeIds,
    accounts,
    unassigned,
    management,
    management_month_total: sum(management, "month_total"),
    management_year_total: sum(management, "year_total"),
    staff_premium,
    staff_premium_month_total: sum(staff_premium, "month_total"),
    staff_premium_year_total: sum(staff_premium, "year_total"),
    debt_total: round2(debt_total),
    month_total: round2(month_total),
    month_collected: round2(month_collected),
  };
}
