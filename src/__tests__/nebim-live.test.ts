import { describe, expect, it } from "vitest";
import { buildLiveSnapshot, groupReceipts, kasaNow, type LiveLine } from "@/server/services/nebim/live";

/** Kasa saati UTC'ymiş gibi saklanır: 14:05 → T14:05Z. */
const at = (hm: string) => new Date(`2026-12-24T${hm}:00.000Z`);
const line = (p: Partial<LiveLine> & { invoice_ref: string; net_amount: number }): LiveLine => ({
  nebim_store_code: "S01",
  created_date: at("10:00"),
  is_return: false,
  is_completed: true,
  item_desc: "KADIN BOT",
  salesperson_name: "Kaan Kılıç",
  payment_type: "Kredi Kartı",
  card_type: "Optimum Card",
  ...p,
});

const TODAY: LiveLine[] = [
  line({ invoice_ref: "A", net_amount: 6000, created_date: at("10:15") }),
  line({ invoice_ref: "A", net_amount: 4000, created_date: at("10:15"), item_desc: "KADIN ÇANTA" }),
  line({ invoice_ref: "B", net_amount: 5000, created_date: at("12:40"), nebim_store_code: "S03", payment_type: "Nakit", card_type: null }),
  line({ invoice_ref: "C", net_amount: -2500, created_date: at("13:05"), is_return: true, payment_type: null, card_type: null }),
  line({ invoice_ref: "D", net_amount: 9000, created_date: at("13:30"), is_completed: false }),
  line({ invoice_ref: "E", net_amount: 3000, created_date: at("14:00"), nebim_store_code: "S02" }),
];
/** Geçen haftanın fişleri kendi gününde (17.12) kesilmiştir. */
const lw = (hm: string) => new Date(`2026-12-17T${hm}:00.000Z`);
const LAST_WEEK: LiveLine[] = [
  line({ invoice_ref: "X", net_amount: 8000, created_date: lw("11:00") }),
  line({ invoice_ref: "Y", net_amount: 2000, created_date: lw("15:30") }),
  line({ invoice_ref: "Z", net_amount: 5000, created_date: lw("21:20") }),
];
const snap = (now_minutes: number, today = TODAY) =>
  buildLiveSnapshot({ date: "2026-12-24", now_minutes, today, last_week_date: "2026-12-17", last_week: LAST_WEEK, last_ingest_at: null });

describe("canlı satış ekranı (sahibi, 26.12.2026)", () => {
  it("satırlar fişe toplanır; saat kasa saati olarak okunur, üstüne saat eklenmez", () => {
    const a = groupReceipts(TODAY).find((r) => r.ref === "A")!;
    expect(a.net).toBe(10000);
    expect(a.item_count).toBe(2);
    expect(a.time).toBe("10:15");
    expect(a.first_item).toBe("KADIN BOT");
    expect(a.items).toEqual(["KADIN BOT", "KADIN ÇANTA"]);
    expect(a.payment).toBe("Optimum Card");
  });

  it("toplam: iade düşer, kasada açık fiş girmez", () => {
    const s = snap(14 * 60 + 10);
    expect(s.total_net).toBe(15500); // 10.000 + 5.000 − 2.500 + 3.000
    expect(s.receipt_count).toBe(3);
    expect(s.avg_basket).toBe(6000); // 18.000 / 3 — iade ortalamaya girmez
    expect(s.return_count).toBe(1);
    expect(s.return_total).toBe(-2500);
    expect(s.open_count).toBe(1);
    expect(s.open_total).toBe(9000);
  });

  it("mağazalar hep aynı sırada; son satış ve açık fiş mağaza başına", () => {
    const s = snap(14 * 60 + 10);
    expect(s.stores.map((x) => x.name)).toEqual(["Lefkoşa", "Girne", "Mağusa"]);
    expect(s.stores[0]).toMatchObject({ net: 7500, receipts: 1, last_time: "10:15", last_amount: 10000, open_receipts: 1 });
    expect(s.stores[1]).toMatchObject({ net: 5000, receipts: 1, last_time: "12:40" });
    expect(s.stores[2]).toMatchObject({ net: 3000, receipts: 1, last_time: "14:00" });
  });

  it("son satışlar yeniden eskiye; son satış iade değildir", () => {
    const s = snap(14 * 60 + 10);
    expect(s.recent.map((r) => r.ref)).toEqual(["E", "C", "B", "A"]);
    expect(s.recent[1]).toMatchObject({ is_return: true, net: -2500 });
    expect(s.last_receipt?.ref).toBe("E");
    expect(s.recent[0]).not.toHaveProperty("is_completed");
  });

  it("gün içi çizgi: bugün şu ana kadar, sonrası boş; son nokta büyük rakamla aynı", () => {
    const s = snap(14 * 60 + 10);
    const p = (m: number) => s.series.find((x) => x.m === m)!;
    expect(p(9 * 60).today).toBe(0);
    expect(p(10 * 60 + 30).today).toBe(10000);
    expect(p(13 * 60 + 30).today).toBe(12500);
    expect(p(14 * 60 + 10).today).toBe(s.total_net);
    expect(p(14 * 60 + 30).today).toBeNull();
    expect(p(12 * 60).last_week).toBe(8000);
    expect(p(16 * 60).last_week).toBe(10000);
    expect(p(21 * 60).last_week).toBe(15000); // 21:00'den sonra kesilen fiş de gün toplamında
  });

  it("geçen haftanın aynı saatiyle kıyas", () => {
    const s = snap(14 * 60 + 10);
    expect(s.compare).toMatchObject({ date: "2026-12-17", same_time: 8000, full_day: 15000, pct: 93.8 });
    expect(snap(10 * 60 + 20).compare.pct).toBeNull(); // geçen hafta o saatte satış yoktu
  });

  it("satış olmayan gün: sıfırlar, mağazalar yine listede", () => {
    const s = snap(9 * 60 + 20, []);
    expect(s.total_net).toBe(0);
    expect(s.receipt_count).toBe(0);
    expect(s.avg_basket).toBe(0);
    expect(s.last_receipt).toBeNull();
    expect(s.stores).toHaveLength(3);
    expect(s.recent).toEqual([]);
  });

  it("şu an kasa saatine çevrilir: kışın UTC+2, yazın UTC+3", () => {
    expect(kasaNow(new Date("2026-12-26T10:34:00.000Z"))).toEqual({ date: "2026-12-26", minutes: 12 * 60 + 34 });
    expect(kasaNow(new Date("2026-07-01T10:00:00.000Z"))).toEqual({ date: "2026-07-01", minutes: 13 * 60 });
    expect(kasaNow(new Date("2026-12-26T22:30:00.000Z")).date).toBe("2026-12-27");
  });
});

/**
 * 29.12.2026 — Girne'de 28.12 18:03'te açılıp 29.12'de tamamlanan fiş, saat
 * 16:33 iken ekranda "18:03 · en son satış" diye en üstte duruyordu.
 */
describe("önceki gün açılıp bugün tamamlanan fiş", () => {
  const carried = line({ invoice_ref: "ESKI", net_amount: 14939.97, created_date: new Date("2026-12-23T18:03:19.000Z"), nebim_store_code: "S03" });
  const today = [...TODAY, carried];

  it("saati yazılmaz, açıldığı gün işaretlenir", () => {
    const r = groupReceipts(today, "2026-12-24").find((x) => x.ref === "ESKI")!;
    expect(r.time).toBeNull();
    expect(r.minutes).toBeNull();
    expect(r.opened_on).toBe("2026-12-23");
    const a = groupReceipts(today, "2026-12-24").find((x) => x.ref === "A")!;
    expect(a.time).toBe("10:15");
    expect(a.opened_on).toBeNull();
  });

  it("toplama girer ama en son satış sayılmaz, listenin başına geçmez", () => {
    const base = snap(14 * 60 + 30);
    const s = snap(14 * 60 + 30, today);
    expect(s.total_net).toBe(Math.round((base.total_net + 14939.97) * 100) / 100);
    expect(s.receipt_count).toBe(base.receipt_count + 1);
    expect(s.last_receipt?.ref).toBe("E");
    expect(s.recent[0]!.ref).toBe("E");
    expect(s.recent[s.recent.length - 1]!.ref).toBe("ESKI");
    // Girne'nin "son satış" saati bugünkü fişinden gelir
    expect(s.stores.find((x) => x.code === "S03")!.last_time).toBe("12:40");
  });

  it("grafikte gelecek saate değil gün başına yazılır", () => {
    const s = snap(14 * 60 + 30, today);
    const first = s.series.find((p) => p.m === 9 * 60)!;
    expect(first.today).toBe(14939.97);
  });
});
