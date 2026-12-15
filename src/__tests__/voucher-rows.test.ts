import { describe, it, expect } from "vitest";
import { voucherRows, voucherDays, type VoucherTxnLike } from "@/lib/nebim/voucher-rows";

let n = 0;
const t = (o: Partial<VoucherTxnLike>): VoucherTxnLike => ({
  id: `t${++n}`, date: "2026-12-14", time: "10:00", store_name: "DERIMOD LEFKOSA", store_code: "S01", amount: 0, serial: "CV1", ...o,
});

describe("kredi çeki hareketleri — satır daraltma", () => {
  it("aynı gün düzenlenip aynı tutarla kullanılan çek tek satır olur", () => {
    const use = t({ time: "18:27", amount: 4999.99, serial: "CV6540" });
    const issue = t({ time: "18:26", amount: -4999.99, serial: "CV6540" });
    const rows = voucherRows([use, issue]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "pair", issue: { id: issue.id }, use: { id: use.id } });
  });

  it("kısmi kullanım, başka mağaza ve tek hareket ayrı satır kalır", () => {
    const rows = voucherRows([
      t({ amount: 3000, serial: "CVA" }), t({ amount: -5000, serial: "CVA" }), // kısmi kullanım: bakiye kalır
      t({ amount: 2000, serial: "CVB", store_code: "S03", store_name: "DERIMOD GIRNE" }), t({ amount: -2000, serial: "CVB" }), // başka mağazada kullanıldı
      t({ amount: -1500, serial: "CVC" }), // yalnız düzenlendi
      t({ amount: 900, serial: "CVD" }), // eski çek kullanıldı
    ]);
    expect(rows.map((r) => r.kind)).toEqual(["single", "single", "single", "single", "single", "single"]);
  });

  it("aynı çek gün içinde iki kez kullanılırsa yalnız tutarı tutan eşleşir; sıra korunur", () => {
    const a = t({ time: "15:00", amount: 1000, serial: "CVE" });
    const b = t({ time: "14:00", amount: 4000, serial: "CVE" });
    const c = t({ time: "13:00", amount: -4000, serial: "CVE" });
    const d = t({ time: "12:00", amount: 700, serial: "CVF" });
    const rows = voucherRows([a, b, c, d]);
    expect(rows.map((r) => (r.kind === "pair" ? `pair:${r.use.id}` : `single:${r.txn.id}`))).toEqual([`single:${a.id}`, `pair:${b.id}`, `single:${d.id}`]);
  });

  it("gün toplamları çiftleri de sayar; günler gelen sırada", () => {
    const days = voucherDays([
      t({ date: "2026-12-14", amount: 5000, serial: "CV1" }), t({ date: "2026-12-14", amount: -5000, serial: "CV1" }),
      t({ date: "2026-12-14", amount: -1200, serial: "CV2" }),
      t({ date: "2026-12-13", amount: 800, serial: "CV3" }),
    ]);
    expect(days.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-13"]);
    expect(days[0]).toMatchObject({ used: 5000, issued: 6200, pairs: 1 });
    expect(days[0].rows).toHaveLength(2);
    expect(days[1]).toMatchObject({ used: 800, issued: 0, pairs: 0 });
  });

  it("çek ertesi gün kullanılırsa birleşmez", () => {
    const days = voucherDays([t({ date: "2026-12-15", amount: 5000, serial: "CV9" }), t({ date: "2026-12-14", amount: -5000, serial: "CV9" })]);
    expect(days.flatMap((d) => d.rows.map((r) => r.kind))).toEqual(["single", "single"]);
  });
});
