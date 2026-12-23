import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  dateWindowFromBlock,
  judgeMissingReceipt,
  missingRanges,
  missingReceiptReason,
  splitFaturaNo,
  addDays,
  type BlockPoint,
} from "@/lib/mavi-receipt-dating";
import { explainMissingReceipt, findMaviReceipt, previewClaim, recheckPending } from "@/server/services/gift-voucher/check";

/**
 * 23.12.2026 — üç çek "Bu numara Mavi kayıtlarında yok" diye kırmızıdaydı;
 * fişleri Mayıs–Temmuz 2026'dandı ve o dönemin dosyası sistemde yoktu.
 * Aşağıdaki blok verileri gerçek fişlerden (sayaç, gün).
 */
const dayList = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const days = (from: string, to: string) => new Set(dayList(from, to));

describe("Fatura No parçaları", () => {
  it("mağaza kodu + 0000 + blok (5) + sayaç (3)", () => {
    expect(splitFaturaNo("9400000010934634")).toEqual({ store_code: "9400", block: "10934", counter: 634 });
    expect(splitFaturaNo("9402000012210086")).toEqual({ store_code: "9402", block: "12210", counter: 86 });
  });
  it("iade numarası ve bozuk girdi Fatura No değildir", () => {
    expect(splitFaturaNo("99921831")).toBeNull();
    expect(splitFaturaNo("KAYIP-25112026")).toBeNull();
    expect(splitFaturaNo("940000001093463")).toBeNull();
  });
});

describe("bloktan tarih aralığı", () => {
  // Blok 10934 — Lefkoşa 21.12 çekinin fişi (sayaç 634).
  const b10934: BlockPoint[] = [
    { counter: 151, date: "2025-12-18" },
    { counter: 424, date: "2026-03-29" },
    { counter: 453, date: "2026-04-14" },
    { counter: 491, date: "2026-05-05" },
    { counter: 673, date: "2026-07-01" },
    { counter: 695, date: "2026-07-09" },
    { counter: 835, date: "2026-10-16" },
  ];
  // Blok 12210 — Mağusa 18.12 çekinin fişi (sayaç 086).
  const b12210: BlockPoint[] = [
    { counter: 138, date: "2026-08-05" },
    { counter: 187, date: "2026-08-17" },
    { counter: 233, date: "2026-08-30" },
    { counter: 274, date: "2026-09-05" },
    { counter: 340, date: "2026-09-18" },
    { counter: 370, date: "2026-09-23" },
  ];
  // Blok 11227 — Lefkoşa 15.12 çekinin fişi (sayaç 852).
  const b11227: BlockPoint[] = [
    { counter: 216, date: "2026-02-08" },
    { counter: 413, date: "2026-03-20" },
    { counter: 536, date: "2026-04-11" },
    { counter: 660, date: "2026-05-05" },
    { counter: 796, date: "2026-05-20" },
  ];

  it("iki bilinen fişin arasındaki numara o iki günün arasındadır", () => {
    expect(dateWindowFromBlock(634, b10934)).toEqual({ kind: "between", from: "2026-05-05", to: "2026-07-01" });
  });

  it("bloğun en eski fişinden küçük sayaç: önce + hızla tahmin", () => {
    const w = dateWindowFromBlock(86, b12210);
    expect(w.kind).toBe("before");
    if (w.kind !== "before") return;
    expect(w.to).toBe("2026-08-05");
    // 232 sayaç / 49 gün → 52 sayaç ≈ 11 gün geri: Temmuz 2026 sonu.
    expect(w.estimate).toBe("2026-07-25");
  });

  it("bloğun en yeni fişinden büyük sayaç: sonra + hızla tahmin", () => {
    const w = dateWindowFromBlock(852, b11227);
    expect(w.kind).toBe("after");
    if (w.kind !== "after") return;
    expect(w.from).toBe("2026-05-20");
    expect(w.estimate).toBe("2026-05-30");
  });

  it("az fişli blokta tahmin verilmez, yalnız sınır", () => {
    expect(dateWindowFromBlock(100, [{ counter: 488, date: "2026-10-04" }, { counter: 506, date: "2026-11-01" }])).toEqual({
      kind: "before",
      to: "2026-10-04",
      estimate: null,
    });
  });

  it("hiç görülmemiş blok: bilinmiyor", () => {
    expect(dateWindowFromBlock(5, [])).toEqual({ kind: "unknown" });
  });

  it("nadir ters sırada aralık geniş tutulur", () => {
    expect(dateWindowFromBlock(50, [{ counter: 40, date: "2026-11-10" }, { counter: 60, date: "2026-11-08" }])).toEqual({
      kind: "between",
      from: "2026-11-08",
      to: "2026-11-10",
    });
  });
});

describe("bulunamayan fiş: dosyası mı yok, numara mı yanlış", () => {
  it("eksik günler bitişik aralıklara toplanır", () => {
    const covered = new Set([...dayList("2026-05-05", "2026-05-20"), "2026-07-01"]);
    expect(missingRanges("2026-05-05", "2026-07-01", covered)).toEqual([["2026-05-21", "2026-06-30"]]);
  });

  it("fişin düştüğü dönemin dosyası yoksa: doğrulanamaz, eksik günler söylenir (Lefkoşa 21.12)", () => {
    const v = judgeMissingReceipt({
      window: { kind: "between", from: "2026-05-05", to: "2026-07-01" },
      used_date: "2026-12-21",
      covered_days: new Set([...dayList("2026-05-05", "2026-05-20"), "2026-07-01"]),
      store_first_day: "2025-11-15",
    });
    expect(v.kind).toBe("no_file");
    const text = missingReceiptReason(v, "Mavi Lefkosa")!;
    expect(text).toContain("05.05.2026 – 01.07.2026 arasında");
    expect(text).toContain("21.05.2026 – 30.06.2026");
    expect(text).toContain("Mavi Lefkosa");
    expect(text).not.toContain("yeniden okutun");
  });

  it("o günlerin kayıtları tamsa: numara yanlış, yeniden okutulsun", () => {
    const v = judgeMissingReceipt({
      window: { kind: "between", from: "2026-10-29", to: "2026-11-08" },
      used_date: "2026-12-15",
      covered_days: days("2026-10-29", "2026-11-08"),
      store_first_day: "2025-11-15",
    });
    expect(v).toEqual({ kind: "wrong_number", from: "2026-10-29", to: "2026-11-08" });
    expect(missingReceiptReason(v, "Mavi Lefkosa")).toContain("yeniden okutun");
  });

  it("tahminî dönemde dosya eksikse: doğrulanamaz (Mağusa 18.12)", () => {
    const v = judgeMissingReceipt({
      window: { kind: "before", to: "2026-08-05", estimate: "2026-07-25" },
      used_date: "2026-12-18",
      covered_days: days("2026-07-18", "2026-07-22"),
      store_first_day: "2025-01-02",
    });
    expect(v.kind).toBe("no_file");
    const text = missingReceiptReason(v, "Mavi Magusa")!;
    expect(text).toContain("05.08.2026 tarihinden önce (tahminen Temmuz 2026)");
    expect(text).toContain("23.07.2026 – 05.08.2026");
  });

  it("alt sınırı bilinmeyen numaraya 'yanlış' denmez", () => {
    const v = judgeMissingReceipt({
      window: { kind: "before", to: "2026-08-05", estimate: "2026-07-25" },
      used_date: "2026-12-18",
      covered_days: days("2026-07-01", "2026-08-05"),
      store_first_day: "2025-01-02",
    });
    expect(v).toEqual({ kind: "unknown" });
    expect(missingReceiptReason(v, "Mavi Magusa")).toBeNull();
  });

  it("mağazanın verisi o tarihten sonra başlıyorsa: dosyası yok", () => {
    const v = judgeMissingReceipt({
      window: { kind: "before", to: "2026-10-04", estimate: null },
      used_date: "2026-12-15",
      covered_days: new Set(),
      store_first_day: "2026-10-14",
    });
    expect(v.kind).toBe("no_file");
  });

  it("numara çekin kullanıldığı günden sonra kesilmişse: numara yanlış", () => {
    const v = judgeMissingReceipt({
      window: { kind: "after", from: "2026-12-19", estimate: null },
      used_date: "2026-12-15",
      covered_days: new Set(),
      store_first_day: "2025-11-15",
    });
    expect(v).toEqual({ kind: "after_use", from: "2026-12-19", used_date: "2026-12-15" });
    expect(missingReceiptReason(v, "Mavi Lefkosa")).toContain("15.12.2026 günü kullanılmış");
  });

  it("tahmin varsa eksik gün listesi o döneme daralır (Lefkoşa 15.12)", () => {
    // Lefkoşa: 21.05–30.06 ve 14–17.09 eksik; fiş Mayıs sonu → yalnız ilki söylenir.
    const covered = new Set([...dayList("2026-05-01", "2026-05-20"), ...dayList("2026-07-01", "2026-09-13"), ...dayList("2026-09-18", "2026-12-22")]);
    const v = judgeMissingReceipt({
      window: { kind: "after", from: "2026-05-20", estimate: "2026-05-30" },
      used_date: "2026-12-15",
      covered_days: covered,
      store_first_day: "2025-11-15",
    });
    expect(v.kind).toBe("no_file");
    if (v.kind !== "no_file") return;
    expect(v.missing).toEqual([["2026-05-21", "2026-06-13"]]);
    expect(missingReceiptReason(v, "Mavi Lefkosa")).toContain("20.05.2026 tarihinden sonra (tahminen Mayıs 2026)");
  });

  it("son fişten sonra, kullanım gününe kadar kayıt tamsa: numara yanlış", () => {
    const v = judgeMissingReceipt({
      window: { kind: "after", from: "2026-12-10", estimate: null },
      used_date: "2026-12-15",
      covered_days: days("2026-12-10", "2026-12-15"),
      store_first_day: "2025-11-15",
    });
    expect(v).toEqual({ kind: "wrong_number", from: "2026-12-10", to: "2026-12-15" });
  });
});

// ───────────── Veritabanıyla: previewClaim / findMaviReceipt ─────────────
const dec = (n: number) => ({ toNumber: () => n });
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
type R = { id: string; store_id: string; ref: string; date: Date; net_amount: { toNumber(): number }; is_refund: boolean; store: { name: string } };
type C = {
  id: string; barcode: string | null; amount: { toNumber(): number }; receipt_ref: string; used_date: Date | null;
  is_manual: boolean; status: string; reasons: string[]; mavi_receipt_id: string | null; overridden_at: Date | null; created_at: Date;
};
type RefW = string | { in?: string[]; startsWith?: string };
type RW = { ref?: RefW; OR?: Array<{ ref: RefW }>; store_id?: string; date?: { gte: Date; lte: Date } };

function fakeDb(receipts: R[], claims: C[] = []): PrismaClient {
  const refOk = (r: R, w: RefW | undefined) =>
    w === undefined ? true : typeof w === "string" ? r.ref === w : w.in ? w.in.includes(r.ref) : w.startsWith ? r.ref.startsWith(w.startsWith) : true;
  const match = (r: R, w: RW) =>
    refOk(r, w.ref) &&
    (!w.OR || w.OR.some((o) => refOk(r, o.ref))) &&
    (w.store_id === undefined || r.store_id === w.store_id) &&
    (!w.date || (r.date >= w.date.gte && r.date <= w.date.lte));
  return {
    maviReceipt: {
      findFirst: async ({ where, orderBy }: { where: RW; orderBy?: { date?: string } }) => {
        const hit = receipts.filter((r) => match(r, where));
        if (orderBy?.date) hit.sort((a, b) => (orderBy.date === "desc" ? b.date.getTime() - a.date.getTime() : a.date.getTime() - b.date.getTime()));
        return hit[0] ?? null;
      },
      findMany: async ({ where }: { where: RW }) => receipts.filter((r) => match(r, where)),
    },
    giftVoucherClaim: {
      findMany: async ({ where }: { where: { OR?: unknown[]; mavi_receipt_id?: unknown } }) => {
        if (where.OR) return claims.filter((c) => c.status === "pending" || (c.status === "fail" && !c.mavi_receipt_id));
        return [];
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<C> }) => Object.assign(claims.find((c) => c.id === where.id)!, data),
    },
  } as unknown as PrismaClient;
}

let seq = 0;
const rc = (ref: string, date: string, net = 1500): R => ({
  id: `r${++seq}`,
  store_id: `s${ref.slice(0, 4)}`,
  ref,
  date: day(date),
  net_amount: dec(net),
  is_refund: false,
  store: { name: { "9400": "Mavi Lefkosa", "9402": "Mavi Magusa", "9403": "Mavi Guzelyurt" }[ref.slice(0, 4)] ?? "Mavi" },
});
/** Mağazanın [from, to] aralığındaki her günü için bir fiş (blok 13000'den, sayaç çakışmasın). */
const daily = (code: string, from: string, to: string): R[] => {
  const out: R[] = [];
  let i = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(rc(`${code}0000${String(13000 + Math.floor(i / 900)).padStart(5, "0")}${String(i++ % 900).padStart(3, "0")}`, d));
  return out;
};

describe("fiş bulunamayınca verilen sebep (veritabanıyla)", () => {
  // Blok 10934: komşular başka mağazalardan; Lefkoşa'nın 21.05–30.06 dosyası yok.
  const blok = [rc("9403000010934491", "2026-05-05"), rc("9403000010934673", "2026-07-01"), rc("9402000010934835", "2026-10-16")];
  const lefkosa = [...daily("9400", "2026-05-01", "2026-05-20"), ...daily("9400", "2026-07-01", "2026-12-22")];

  it("dosyası olmayan döneme düşen fiş: 'yeniden okutun' denmez, dönem ve eksik günler yazılır", async () => {
    const p = await previewClaim(fakeDb([...blok, ...lefkosa]), { voucher_barcode: "2900595561406", receipt_ref: "9400000010934634", used_date: "2026-12-21" });
    expect(p.receipt).toBeNull();
    expect(p.check.status).toBe("fail");
    expect(p.check.reasons).toHaveLength(1);
    expect(p.check.reasons[0]).toContain("05.05.2026 – 01.07.2026 arasında");
    expect(p.check.reasons[0]).toContain("eksik günler: 21.05.2026 – 30.06.2026");
    expect(p.check.reasons[0]).not.toContain("Mavi kayıtlarında yok");
  });

  it("kayıtları tam günlere düşen numara: yanlış yazılmış denir", async () => {
    const tam = [...daily("9400", "2026-05-01", "2026-12-22")];
    const r = await explainMissingReceipt(fakeDb([...blok, ...tam]), "9400000010934634", "2026-12-21");
    expect(r.verdict.kind).toBe("wrong_number");
    expect(r.reason).toContain("yeniden okutun");
  });

  it("blok hiç görülmemişse genel mesaj kalır", async () => {
    const p = await previewClaim(fakeDb(lefkosa), { voucher_barcode: "2900595561406", receipt_ref: "9400000011227852", used_date: "2026-12-15" });
    expect(p.check.status).toBe("fail");
    expect(p.check.reasons[0]).toContain("Mavi kayıtlarında yok");
  });

  it("eski fişin tek hane farklı komşusuna BAĞLANMAZ (o başka müşterinin fişi)", async () => {
    // …10934634 okutuldu; kayıtlarda tek hane farklı …10934834 var (Lefkoşa, Ekim).
    const komsu = rc("9400000010934834", "2026-10-15", 9999);
    const p = await previewClaim(fakeDb([...blok, ...lefkosa, komsu]), { voucher_barcode: "2901080321703", receipt_ref: "9400000010934634", used_date: "2026-12-21" });
    expect(p.receipt).toBeNull();
    expect(p.near_match).toBeNull();
    expect(p.check.reasons[0]).toContain("o döneme ait Mavi dosyası sistemde yok");
  });

  it("dosya bekleniyorsa tarihleme yapılmaz, çek bekler", async () => {
    const p = await previewClaim(fakeDb([...blok, ...daily("9400", "2026-05-01", "2026-12-20")]), { voucher_barcode: "2900595561406", receipt_ref: "9400000010934634", used_date: "2026-12-21" });
    expect(p.check.status).toBe("pending");
  });

  it("yeniden değerlendirme eskimiş sebep metnini tazeler, durumu değiştirmez", async () => {
    const claim: C = {
      id: "c1", barcode: "2901080321703", amount: dec(1000), receipt_ref: "9400000010934634", used_date: day("2026-12-21"), is_manual: false,
      status: "fail", reasons: ["Bu numara Mavi kayıtlarında yok. …"], mavi_receipt_id: null, overridden_at: null, created_at: day("2026-12-21"),
    };
    const res = await recheckPending(fakeDb([...blok, ...lefkosa], [claim]));
    expect(res.resolved).toBe(0);
    expect(claim.status).toBe("fail");
    expect(claim.reasons[0]).toContain("05.05.2026 – 01.07.2026 arasında");
  });
});

describe("tek hane farklı fiş araması", () => {
  it("mağazanın fişi çok olsa da komşuyu bulur (eskiden ilk 5.000 fişe bakılıyordu)", async () => {
    const many = daily("9400", "2025-01-01", "2026-12-22"); // ~720 fiş
    const hedef = rc("9400000013440109", "2026-12-16", 3199.98);
    const f = await findMaviReceipt(fakeDb([...many, hedef]), "9400000013440119");
    expect(f.near).toBe(true);
    expect(f.receipt?.ref).toBe("9400000013440109");
  });

  it("başka mağazanın aynı sıra numaralı fişi komşu sayılmaz", async () => {
    const f = await findMaviReceipt(fakeDb([rc("9403000013440119", "2026-12-16")]), "9400000013440119");
    expect(f.receipt).toBeNull();
  });

  it("iki komşu varsa karar kullanıcıya kalır", async () => {
    const f = await findMaviReceipt(fakeDb([rc("9400000013440109", "2026-12-16"), rc("9400000013440118", "2026-12-16")]), "9400000013440119");
    expect(f.receipt).toBeNull();
    expect(f.ambiguous).toBe(true);
  });
});
