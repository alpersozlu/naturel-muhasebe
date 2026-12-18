import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { previewClaim, recheckPending } from "@/server/services/gift-voucher/check";

/**
 * 18.12.2026 — altı çek başka müşterinin fişine bağlanmıştı. Örnek (Derimod
 * Lefkoşa 17.12): müşterinin fişi …13440119 (6.299,97, 17.12). Çek okutulduğunda
 * Mavi Lefkoşa'nın 17.12 dosyası gelmemişti; "tek hane farklı fiş" araması o an
 * kayıtlı olan …13440109'u (16.12, 3.199,98, başka müşteri) buldu ve çek
 * "5.000 altı" diye kırmızıya düştü.
 */
const dec = (n: number) => ({ toNumber: () => n });
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

type R = { id: string; ref: string; date: Date; net_amount: { toNumber(): number }; is_refund: boolean; store: { name: string } };
type C = {
  id: string; barcode: string | null; amount: { toNumber(): number }; receipt_ref: string; used_date: Date | null;
  is_manual: boolean; status: string; reasons: string[]; mavi_receipt_id: string | null; overridden_at: Date | null; created_at: Date;
};

type RefWhere = string | { in?: string[]; startsWith?: string };
type ClaimWhere = { OR?: unknown[]; mavi_receipt_id?: string | { not: null }; NOT?: { barcode?: string } };

function fakeDb(receipts: R[], claims: C[] = []): PrismaClient {
  const refOk = (r: R, w: RefWhere | undefined) =>
    w === undefined ? true : typeof w === "string" ? r.ref === w : w.in ? w.in.includes(r.ref) : w.startsWith ? r.ref.startsWith(w.startsWith) : true;
  const db = {
    maviReceipt: {
      findFirst: async ({ where, orderBy }: { where: { ref?: RefWhere }; orderBy?: { date?: string } }) => {
        const hit = receipts.filter((r) => refOk(r, where.ref));
        if (orderBy?.date === "desc") hit.sort((a, b) => b.date.getTime() - a.date.getTime());
        return hit[0] ?? null;
      },
      findMany: async ({ where }: { where: { ref?: RefWhere } }) => receipts.filter((r) => refOk(r, where.ref)),
    },
    giftVoucherClaim: {
      findMany: async ({ where }: { where: ClaimWhere }) => {
        if (where.OR) return claims.filter((c) => c.status === "pending" || (c.status === "fail" && !c.mavi_receipt_id));
        if (typeof where.mavi_receipt_id === "object")
          return claims
            .filter((c) => c.mavi_receipt_id)
            .map((c) => ({ ...c, mavi_receipt: { ref: receipts.find((r) => r.id === c.mavi_receipt_id)!.ref } }));
        return claims.filter((c) => c.mavi_receipt_id === where.mavi_receipt_id && c.barcode !== where.NOT?.barcode);
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<C> }) =>
        Object.assign(claims.find((c) => c.id === where.id)!, data),
    },
  };
  return db as unknown as PrismaClient;
}

const eski: R = { id: "r109", ref: "9400000013440109", date: day("2026-12-16"), net_amount: dec(3199.98), is_refund: false, store: { name: "Mavi Lefkosa" } };
const asil: R = { id: "r119", ref: "9400000013440119", date: day("2026-12-17"), net_amount: dec(6299.97), is_refund: false, store: { name: "Mavi Lefkosa" } };
const baskaFis1712: R = { id: "r500", ref: "9400000013404939", date: day("2026-12-17"), net_amount: dec(6199.97), is_refund: false, store: { name: "Mavi Lefkosa" } };
const okutma = { voucher_barcode: "2900595561406", receipt_ref: "9400000013440119", used_date: "2026-12-17" };

describe("tek hane farklı fiş: tahmin, kesin eşleşme değil", () => {
  it("mağazanın o günkü dosyası gelmediyse komşu fişe BAĞLANMAZ, bekler", async () => {
    const p = await previewClaim(fakeDb([eski]), okutma);
    expect(p.receipt).toBeNull();
    expect(p.check.status).toBe("pending");
    expect(p.near_match).toBeNull();
  });

  it("dosya geldiyse ve numara yine yoksa komşu fiş önerilir, okutulan numara saklanır", async () => {
    const p = await previewClaim(fakeDb([eski, baskaFis1712]), okutma);
    expect(p.receipt?.ref).toBe("9400000013440109");
    expect(p.near_match).toEqual({ scanned_ref: "9400000013440119" });
    expect(p.check.status).toBe("fail"); // 3.199,98 — 5.000 altı
  });

  it("okutulan numaranın kendisi kayıtlıysa o alınır", async () => {
    const p = await previewClaim(fakeDb([eski, asil]), okutma);
    expect(p.receipt?.ref).toBe("9400000013440119");
    expect(p.near_match).toBeNull();
    expect(p.check.status).toBe("ok");
  });
});

describe("yeniden değerlendirme: tahminle bağlanan çek asıl fişine taşınır", () => {
  const claim = (over: Partial<C> = {}): C => ({
    id: "c1", barcode: "2900595561406", amount: dec(500), receipt_ref: "9400000013440119", used_date: day("2026-12-17"),
    is_manual: false, status: "fail", reasons: ["Fiş 3.199,98 ₺ — 5.000 ₺ altı, çek hak edilmiyor."],
    mavi_receipt_id: "r109", overridden_at: null, created_at: new Date(), ...over,
  });

  it("asıl fiş geldiyse taşır ve kararı yeniler", async () => {
    const claims = [claim()];
    const r = await recheckPending(fakeDb([eski, baskaFis1712, asil], claims));
    expect(r.changes.map((c) => `${c.from}→${c.to}`)).toEqual(["fail→ok"]);
    expect(claims[0]!.mavi_receipt_id).toBe("r119");
    expect(claims[0]!.status).toBe("ok");
    expect(claims[0]!.receipt_ref).toBe("9400000013440119");
  });

  it("asıl fiş gelmediyse dokunmaz", async () => {
    const claims = [claim()];
    const r = await recheckPending(fakeDb([eski, baskaFis1712], claims));
    expect(r.changes).toEqual([]);
    expect(claims[0]!.mavi_receipt_id).toBe("r109");
  });

  it("numarası bağlı fişle aynı olan (kesin eşleşmiş) kayıtlara bakmaz", async () => {
    const claims = [claim({ receipt_ref: "9400000013440109" })];
    const r = await recheckPending(fakeDb([eski, baskaFis1712, asil], claims));
    expect(r.checked).toBe(0);
  });
});
