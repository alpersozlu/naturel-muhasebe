import type { PrismaClient } from "@prisma/client";

/**
 * HEDİYE ÇEKİ ↔ MAĞAZA ÖZETİ MUTABAKATI (sahibi, 17.11.2026).
 *
 * "Derimodların mağaza özetinde Derimod Hediye Çeki diye ne kadar kullandıysa
 * belirtiyor ama o BARKODLU olanları söyleyebiliyor; en azından barkodlu gelen
 * hediye çeklerinin sisteme işlendiğinin kontrolü yapılması gerek — özetteki
 * hediye çeki ile birebir örtüşürse tamamdır."
 *
 * Nebim özeti kasadan geçen çeki yazar; biz de okutulan çekleri toplarız. İki
 * rakam birebir tutuyorsa o günün barkodlu çeklerinin hepsi sisteme girilmiş
 * demektir. Tutmuyorsa eksik (ya da fazladan) okutma vardır.
 *
 * BARKODSUZ ESKİ ÇEKLER KARŞILAŞTIRMAYA GİRMEZ (sahibi, 02.12.2026): "Mağaza
 * özetindeki miktar ile okutulanları kıyaslayabilir; eski gelen hediye çeki
 * mağaza özetine yansıyamayacağı için onun sadece Mavi alışverişi doğru mu,
 * doğru çek verildi mi ve 1 ay kontrolü yapılır." Yani özet YALNIZ barkodlu
 * çeki bilir; barkodsuz (is_manual) çek toplamı ayrı gösterilir, farka katılmaz.
 * Önceden hepsi birlikte toplanıyordu ve her eski çek "fazla okutulmuş" alarmı
 * veriyordu (Mağusa 17.11 ve 27.11, Girne 24.11, Lefkoşa 16–19.11).
 *
 * KİLİT ENGELİ (sahibi, 02.12.2026 — "Evet, engelle"): özette görünen barkodlu
 * çek okutulmadan MAĞAZA günü kilitleyemez (`giftVoucherLockBlocker`). Yönetici
 * kilitleyebilir. Yalnız "okutulmamış" (missing) engeldir; fazla okutma, eski
 * özet ve istisna günleri engel değildir.
 */

/**
 * KONTROLÜN KALDIRILDIĞI GÜNLER (sahibi, 02.12.2026): "Derimod Lefkoşa'da
 * sadece 27-28-29'una hediye çeklerini giremeyecekler, ona kontrol yok."
 * Bu günlerde karşılaştırma yapılmaz: kartta uyarı çıkmaz, denetim listesine
 * girmez. Tek seferlik istisnadır; yeni istisna ancak sahibi söylerse eklenir.
 */
const WAIVED: { store_id: string; from: string; to: string }[] = [
  { store_id: "58d1f3b2-e057-4b3e-9a06-0de8474b20b0", from: "2026-11-27", to: "2026-11-29" }, // DERIMOD LEFKOSA
  // Çekler ve fiş kayboldu, okutulamadı; 2.250,00 ₺ elle kaydedildi (sahibi, 03.12.2026).
  { store_id: "7ea8fe28-7cf6-4ae1-be0c-615ccea07ceb", from: "2026-11-25", to: "2026-11-25" }, // DERIMOD MAGUSA
  // Özette 1.000,00 ₺ çek var, okutulamadı; bir defalık, çek okutulmadan kilitlenir (sahibi, 07.12.2026).
  { store_id: "84d78d60-1bfe-4317-bf02-66171030fa6a", from: "2026-12-01", to: "2026-12-01" }, // DERIMOD GIRNE
];

/** Aralığın herhangi bir günü istisnadaysa karşılaştırma yapılmaz. */
export function giftVoucherCheckWaived(storeId: string, from: string, to: string): boolean {
  return WAIVED.some((w) => w.store_id === storeId && w.from <= to && w.to >= from);
}

/**
 * ÖZETE YANSIMAYAN BARKODLU ÇEKLER (sahibi, 24.12.2026): "Nebim'de hata oldu
 * diye bunu manuel girdim, bizim sistemde problem yaratmasın."
 *
 * Çek gerçek ve Mavi fişi doğru, ama Nebim kasada çek olarak kabul etmedi
 * (Çifte Ek düşen fişte çek tipi fişin tamamında çıkmıyor). Sahibi tutarı fişe
 * "Yönetim Özel talebi" indirimiyle elle işledi. Böyle bir çek Nebim özetindeki
 * "Hediye Çeki" satırında YOKTUR; karşılaştırmaya girerse o gün "fazla
 * okutulmuş" uyarısı verir ve denetim listesine düşer. Bu yüzden okutulan
 * toplamdan düşülür, ayrı söylenir. Çekin Mavi fişi, kademe ve süre kontrolü
 * aynen yapılır; günün öbür çekleri özetle karşılaştırılmaya devam eder.
 *
 * Yeni kayıt ancak sahibi söylerse eklenir; önce Nebim fişinde tutarın elle
 * indirim olarak işlendiği doğrulanır (kampanyada "HEDIYE CEKI KULLANIMI" yok).
 */
const OFF_SUMMARY: { barcode: string; nebim_invoice: string }[] = [
  // DERIMOD LEFKOSA 24.12.2026 — 500,00 ₺; yönetim notu "500tl hediye ceki".
  { barcode: "2900528157058", nebim_invoice: "1-R-7-99121" },
];
const OFF_SUMMARY_BARCODES = OFF_SUMMARY.map((o) => o.barcode);

/** Çek Nebim'e elle indirim olarak işlendi mi (özette görünmez). */
export function giftVoucherOffSummary(barcode: string | null | undefined): boolean {
  return !!barcode && OFF_SUMMARY_BARCODES.includes(barcode);
}

/**
 * KASADA KAYITLI ÇEKTEN YÜKSEK KÜPÜR OKUTULAN GÜNLER (sahibi, 28.12.2026):
 * "750 değil 500 hediye çeki olması lazım; müşteriden 750'yi okutarak para
 * aldılar, ondan dolayı farkı Mavi Lefkoşa'ya kasiyerden keseceğim."
 *
 * Mavi mağazası hak edilenden büyük küpür verdi, Derimod kasası onu okuttu;
 * sonradan kâğıt doğru küpürle değiştirildi ve sisteme doğru küpür okutuldu.
 * Nebim özeti kasadan geçen büyük küpürü gösterir, aradaki fark "okutulmamış
 * çek" gibi görünür ve mağaza günü kilitleyemez. Fark burada yazılır:
 * karşılaştırmada özetten düşülür, kartta ayrı söylenir. Günün öbür çekleri
 * denetlenmeye devam eder.
 *
 * Yeni kayıt ancak sahibi söylerse eklenir.
 */
const OVER_REDEEMED: { store_id: string; date: string; amount: number }[] = [
  // DERIMOD LEFKOSA 26.12.2026 — Mavi fişi 9400000012450820 (14.799,93 → hak ediş
  // 1.500,00). Mavi Lefkoşa'da 500'lük kalmadığı için 1.000 + 750 verildi, kasada
  // 750 okutuldu; kayıtlı çekler 1.000 + 500 (2900589191343). Fark 250,00.
  { store_id: "58d1f3b2-e057-4b3e-9a06-0de8474b20b0", date: "2026-12-26", amount: 250 },
];

/** Aralıkta, kasada kayıtlı çekten fazla okutulan tutar (yoksa 0). */
export function giftVoucherOverRedeemed(storeId: string, from: string, to: string): number {
  const sum = OVER_REDEEMED.filter((o) => o.store_id === storeId && o.date >= from && o.date <= to).reduce(
    (a, o) => a + o.amount,
    0
  );
  return Math.round(sum * 100) / 100;
}

export type GiftVoucherMatchState =
  /** Özetteki tutar okutulan çeklerle birebir aynı. */
  | "match"
  /** Özet daha fazla gösteriyor: okutulmamış çek var. */
  | "missing"
  /** Okutulan çekler özetten fazla: fazladan ya da yanlış güne okutulmuş. */
  | "extra"
  /** Özette Hediye Çeki satırı yok (o gün çek kullanılmamış). */
  | "no_row"
  /** Gün için mağaza özeti henüz yüklenmemiş. */
  | "no_summary"
  /** Özet, bu alan okunmaya başlamadan önce analiz edilmiş. */
  | "unread"
  /** Yönetici kararıyla bu gün karşılaştırılmıyor. */
  | "waived";

export type GiftVoucherMatch = {
  /** Sisteme okutulan BARKODLU çeklerin toplamı (aralık birleşikse tüm günler) — özetle karşılaştırılan rakam. */
  scanned_total: number;
  scanned_count: number;
  /** Barkodsuz eski çekler: özete yansımaz, karşılaştırmaya girmez; yalnız bilgi. */
  manual_total: number;
  manual_count: number;
  /** Nebim'e elle indirim olarak işlenen barkodlu çekler: özette yoktur, karşılaştırmaya girmez; yalnız bilgi. */
  off_summary_total: number;
  off_summary_count: number;
  /** Kasada kayıtlı çekten yüksek küpür okutulduğu için özette fazladan görünen tutar; özetten düşülür. */
  over_redeemed_total: number;
  /** Mağaza özetindeki "Hediye Çeki" tutarı; okunamadıysa null. */
  summary_total: number | null;
  /** summary_total − over_redeemed_total − scanned_total */
  diff: number;
  state: GiftVoucherMatchState;
  /** Özetin kapsadığı aralık (birleşik günlerde birden çok gün). */
  from: string;
  to: string;
  merged: boolean;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const num = (d: { toNumber(): number } | null | undefined) => d?.toNumber() ?? 0;
/** Kuruş kuruşuna karşılaştırma; kayan nokta gürültüsü dışarıda. */
const EPS = 0.005;

type SummaryHit = {
  parsed: Record<string, unknown> | null;
  period_start: Date | null;
  period_end: Date | null;
};

/**
 * Günü kapsayan mağaza özeti. Birleşik günlerde özet grubun tek bir gününe
 * bağlıdır ama period_start–period_end tüm grubu kapsar, bu yüzden önce günün
 * kendi özetine, sonra aralığı bu günü içeren özete bakılır.
 */
async function findSummary(prisma: PrismaClient, storeId: string, dateIso: string): Promise<SummaryHit | null> {
  const d = day(dateIso);
  const include = { upload: { select: { parsed_data_json: true } } } as const;
  const own = await prisma.storeSummary.findFirst({
    where: { daily_record: { store_id: storeId, date: d } },
    include,
  });
  const hit =
    own ??
    (await prisma.storeSummary.findFirst({
      where: { daily_record: { store_id: storeId }, period_start: { lte: d }, period_end: { gte: d } },
      include,
    }));
  if (!hit) return null;
  const parsed = hit.upload?.parsed_data_json;
  return {
    parsed: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null,
    period_start: hit.period_start,
    period_end: hit.period_end,
  };
}

/** Özetin parsed_data_json'undan "Hediye Çeki" tutarı. */
function readUsed(parsed: Record<string, unknown> | null): { present: boolean; value: number | null } {
  // Alan hiç yoksa özet bu denetimden ÖNCE analiz edilmiştir — "satır yok" ile
  // karıştırılmaz, yoksa eski günlerin hepsi yanlış alarm verir.
  if (!parsed || !("gift_voucher_used" in parsed)) return { present: false, value: null };
  const raw = parsed.gift_voucher_used;
  return { present: true, value: typeof raw === "number" ? Math.round(Math.abs(raw) * 100) / 100 : null };
}

/** Okutulan toplam ile özetteki tutarın kararı — tek gün de, denetim listesi de buradan geçer. */
function decide(
  used: { present: boolean; value: number | null },
  scanned: number,
  overRedeemed = 0
): { summary_total: number | null; diff: number; state: GiftVoucherMatchState } {
  if (!used.present) return { summary_total: null, diff: 0, state: "unread" };
  // Satır yok + okutulmuş çek de yok → o gün çek kullanılmamış, denetlenecek
  // bir şey yok. Satır yok ama çek okutulmuşsa bu da bir uyuşmazlıktır
  // (yanlış güne / yanlış mağazaya okutulmuş olabilir) — 0 ile karşılaştırılır.
  // "Satır yok" 0 ile gelir (16 birleşik alan sınırı — şemadaki nota bak); eski
  // kayıtlarda null olabilir. İkisi de aynı anlama gelir.
  if (used.value == null || used.value <= EPS) {
    if (scanned <= EPS) return { summary_total: null, diff: 0, state: "no_row" };
    return { summary_total: 0, diff: -scanned, state: "extra" };
  }
  const diff = Math.round((used.value - overRedeemed - scanned) * 100) / 100;
  return { summary_total: used.value, diff, state: Math.abs(diff) <= EPS ? "match" : diff > 0 ? "missing" : "extra" };
}

export async function giftVoucherSummaryMatch(
  prisma: PrismaClient,
  storeId: string,
  dateIso: string
): Promise<GiftVoucherMatch> {
  const summary = await findSummary(prisma, storeId, dateIso);
  const from = summary?.period_start ? iso(summary.period_start) : dateIso;
  const to = summary?.period_end ? iso(summary.period_end) : dateIso;

  const groups = await prisma.giftVoucherClaim.groupBy({
    by: ["is_manual"],
    where: { used_store_id: storeId, used_date: { gte: day(from), lte: day(to) } },
    _sum: { amount: true },
    _count: true,
  });
  const part = (manual: boolean) => {
    const g = groups.find((x) => x.is_manual === manual);
    return { total: Math.round(num(g?._sum.amount) * 100) / 100, count: g?._count ?? 0 };
  };
  // Nebim'e elle işlenen çekler özette yoktur — okutulan toplamdan düşülür.
  const off = await prisma.giftVoucherClaim.findMany({
    where: {
      used_store_id: storeId,
      used_date: { gte: day(from), lte: day(to) },
      is_manual: false,
      barcode: { in: OFF_SUMMARY_BARCODES },
    },
    select: { amount: true },
  });
  const off_summary_total = Math.round(off.reduce((s, c) => s + num(c.amount), 0) * 100) / 100;
  const scanned_total = Math.round((part(false).total - off_summary_total) * 100) / 100;
  const base = {
    scanned_total,
    scanned_count: part(false).count - off.length,
    manual_total: part(true).total,
    manual_count: part(true).count,
    off_summary_total,
    off_summary_count: off.length,
    over_redeemed_total: giftVoucherOverRedeemed(storeId, from, to),
    from,
    to,
    merged: from !== to,
  };

  if (giftVoucherCheckWaived(storeId, from, to)) return { ...base, summary_total: null, diff: 0, state: "waived" };
  if (!summary) return { ...base, summary_total: null, diff: 0, state: "no_summary" };
  return { ...base, ...decide(readUsed(summary.parsed), scanned_total, base.over_redeemed_total) };
}

const tl = (n: number) => n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (isoDate: string) => isoDate.split("-").reverse().join(".");

/**
 * Mağazanın günü kilitlemesine engel olan durum: özetteki barkodlu çekin bir
 * kısmı okutulmamış. Engel yoksa null. Mesaj mağazaya ne yapacağını söyler.
 */
export function giftVoucherLockBlocker(m: GiftVoucherMatch): string | null {
  if (m.state !== "missing") return null;
  const range = m.merged ? ` (${dmy(m.from)} – ${dmy(m.to)})` : "";
  return (
    `Mağaza özetinde ${tl(m.summary_total ?? 0)} ₺ hediye çeki var${range}, okutulan barkodlu çek ${tl(m.scanned_total)} ₺ — ` +
    `${tl(m.diff)} ₺ okutulmamış. Çekleri Mavi Hediye Çeki kartından okutun, sonra günü kilitleyin.`
  );
}

// ── Günler arası denetim listesi ────────────────────────────────────────────

export type GiftVoucherAuditRow = GiftVoucherMatch & { store_id: string; store_name: string };

export type GiftVoucherAudit = {
  /** Yalnız sorunlu satırlar: eksik / fazla okutma, özeti olmayan çek günü. */
  rows: GiftVoucherAuditRow[];
  /** Karşılaştırılabilen özet sayısı (match + missing + extra + no_row). */
  checked: number;
  matched: number;
  /** Alanı taşımayan eski özetler — yeniden analiz edilmedikçe karşılaştırılamaz. */
  unread: number;
  from: string;
  to: string;
};

/**
 * Bir tarih aralığındaki bütün Derimod günlerini tarar ve özetle okutulan
 * çeklerin tutmadığı günleri döner (sahibi, 17.11.2026). Gün gün karta bakmak
 * yerine "hangi günlerde tutmuyor" tek listede görünsün diye.
 */
export async function giftVoucherAudit(
  prisma: PrismaClient,
  range: { from: string; to: string }
): Promise<GiftVoucherAudit> {
  const stores = await prisma.store.findMany({
    where: { deleted_at: null, brand: { name: { contains: "derimod", mode: "insensitive" } } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(stores.map((s) => [s.id, s.name]));
  const ids = stores.map((s) => s.id);
  const empty = { rows: [], checked: 0, matched: 0, unread: 0, ...range };
  if (ids.length === 0) return empty;

  const summaries = await prisma.storeSummary.findMany({
    where: { daily_record: { store_id: { in: ids }, date: { gte: day(range.from), lte: day(range.to) } } },
    include: {
      upload: { select: { parsed_data_json: true } },
      daily_record: { select: { date: true, store_id: true } },
    },
  });

  // Birleşik özet aralığı taradığımız pencerenin dışına taşabilir — çekleri
  // kapsayan en geniş aralıkla çekip bellekte eşleştiririz.
  let lo = range.from;
  let hi = range.to;
  for (const s of summaries) {
    if (s.period_start && iso(s.period_start) < lo) lo = iso(s.period_start);
    if (s.period_end && iso(s.period_end) > hi) hi = iso(s.period_end);
  }
  const claims = await prisma.giftVoucherClaim.findMany({
    where: { used_store_id: { in: ids }, used_date: { gte: day(lo), lte: day(hi) } },
    select: { used_store_id: true, used_date: true, amount: true, is_manual: true, barcode: true },
  });
  // Yalnız BARKODLU çekler özetle karşılaştırılır; barkodsuzlar ayrı sayılır.
  const byDay = new Map<string, { total: number; count: number }>();
  const manualByDay = new Map<string, { total: number; count: number }>();
  const offByDay = new Map<string, { total: number; count: number }>();
  for (const c of claims) {
    if (!c.used_store_id || !c.used_date) continue;
    const k = `${c.used_store_id}|${iso(c.used_date)}`;
    const map = c.is_manual ? manualByDay : giftVoucherOffSummary(c.barcode) ? offByDay : byDay;
    const cur = map.get(k) ?? { total: 0, count: 0 };
    map.set(k, { total: cur.total + num(c.amount), count: cur.count + 1 });
  }

  const days = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = day(from); iso(d) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(iso(d));
    return out;
  };

  const covered = new Set<string>();
  const rows: GiftVoucherAuditRow[] = [];
  let checked = 0;
  let matched = 0;
  let unread = 0;

  for (const s of summaries) {
    const storeId = s.daily_record.store_id;
    const from = iso(s.period_start ?? s.daily_record.date);
    const to = iso(s.period_end ?? s.daily_record.date);
    let total = 0;
    let count = 0;
    let manualTotal = 0;
    let manualCount = 0;
    let offTotal = 0;
    let offCount = 0;
    for (const d of days(from, to)) {
      covered.add(`${storeId}|${d}`);
      const hit = byDay.get(`${storeId}|${d}`);
      if (hit) {
        total += hit.total;
        count += hit.count;
      }
      const man = manualByDay.get(`${storeId}|${d}`);
      if (man) {
        manualTotal += man.total;
        manualCount += man.count;
      }
      const offHit = offByDay.get(`${storeId}|${d}`);
      if (offHit) {
        offTotal += offHit.total;
        offCount += offHit.count;
      }
    }
    if (giftVoucherCheckWaived(storeId, from, to)) continue;
    const scanned_total = Math.round(total * 100) / 100;
    const parsed = s.upload?.parsed_data_json;
    const used = readUsed(
      parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    );
    const over_redeemed_total = giftVoucherOverRedeemed(storeId, from, to);
    const d = decide(used, scanned_total, over_redeemed_total);
    if (d.state === "unread") unread++;
    else {
      checked++;
      if (d.state === "match" || d.state === "no_row") matched++;
    }
    if (d.state === "missing" || d.state === "extra")
      rows.push({
        store_id: storeId,
        store_name: nameOf.get(storeId) ?? "—",
        scanned_total,
        scanned_count: count,
        manual_total: Math.round(manualTotal * 100) / 100,
        manual_count: manualCount,
        off_summary_total: Math.round(offTotal * 100) / 100,
        off_summary_count: offCount,
        over_redeemed_total,
        from,
        to,
        merged: from !== to,
        ...d,
      });
  }

  // Çek okutulmuş ama o gün için hiç özet yok → denetlenemiyor, ayrıca uyarılır.
  for (const [k, v] of Array.from(byDay.entries())) {
    if (covered.has(k)) continue;
    const [storeId, date] = k.split("|") as [string, string];
    if (date < range.from || date > range.to) continue;
    if (v.total <= EPS) continue;
    if (giftVoucherCheckWaived(storeId, date, date)) continue;
    rows.push({
      store_id: storeId,
      store_name: nameOf.get(storeId) ?? "—",
      scanned_total: Math.round(v.total * 100) / 100,
      scanned_count: v.count,
      manual_total: Math.round((manualByDay.get(k)?.total ?? 0) * 100) / 100,
      manual_count: manualByDay.get(k)?.count ?? 0,
      off_summary_total: Math.round((offByDay.get(k)?.total ?? 0) * 100) / 100,
      off_summary_count: offByDay.get(k)?.count ?? 0,
      over_redeemed_total: giftVoucherOverRedeemed(storeId, date, date),
      summary_total: null,
      diff: 0,
      state: "no_summary",
      from: date,
      to: date,
      merged: false,
    });
  }

  rows.sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : a.store_name.localeCompare(b.store_name, "tr")));
  return { rows, checked, matched, unread, ...range };
}
