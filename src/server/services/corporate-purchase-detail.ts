import "server-only";
import type { PrismaClient } from "@prisma/client";
import { pickReceipt, type ReceiptCandidate } from "@/lib/corporate/receipt-match";
import { extractSapReceiptDetail } from "@/server/services/dealer-report/mavi-sap-parser";
import { loadInvoiceNets, matchCorporateToInvoices } from "@/server/services/nebim/corporate-check";
import { createSignedReadUrl, downloadFromStorage } from "@/server/services/storage";

/**
 * KURUMSAL ALIŞVERİŞİN ÜRÜN DÖKÜMÜ (sahibi, 29.12.2026: "detaylı istediğimde
 * tek tek alışverişlerini de görebileyim, ne aldılar ne zaman aldılar").
 *
 * - Mavi: alışverişin fişi mağazanın SAP satış dosyasında bulunur
 *   (`MaviReceipt`, bkz. receipt-match.ts) ve ürün satırları o dosyadan okunur.
 * - Derimod: satış zaten Nebim'den gelir; kişi / hediye edilen adıyla eşleşen
 *   fişlerin satırları `NebimSaleLine`'dan okunur (corporate-check.ts).
 * Salt okunur; hiçbir kaydı değiştirmez.
 */
export type PurchaseItem = {
  name: string;
  code: string | null;
  /** beden; Derimod'da "renk · beden" */
  variant: string | null;
  qty: number;
  unit_price: number | null;
  discount: number | null;
  net: number;
};

export type PurchaseDetail = {
  source: "mavi" | "nebim";
  receipt_refs: string[];
  customer_name: string | null;
  salesperson: string | null;
  items: PurchaseItem[];
  items_qty: number;
  items_total: number;
  /** Bilgi fişinin fotoğrafı (Mavi) — 1 saat geçerli bağlantı */
  photo_url: string | null;
  /** Ürünler gösterilemiyorsa nedeni, düz Türkçe */
  missing: string | null;
  /** Ürünler gösteriliyor ama dikkat edilecek bir şey varsa */
  warning: string | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);

type MaviLookup = { id: string; store_id: string; date: Date; amount: number; ocr_no: string | null };

/** Birçok alışverişin Mavi fişini tek sorguyla bulur (özet ekranı için). */
export async function findMaviReceipts(
  prisma: PrismaClient,
  purchases: MaviLookup[]
): Promise<Map<string, ReceiptCandidate & { upload_id: string | null }>> {
  const out = new Map<string, ReceiptCandidate & { upload_id: string | null }>();
  if (purchases.length === 0) return out;
  const rows = await prisma.maviReceipt.findMany({
    where: {
      is_refund: false,
      OR: purchases.flatMap((p) => [
        { store_id: p.store_id, date: { gte: shift(p.date, -2), lte: shift(p.date, 2) }, net_amount: { gte: p.amount - 1, lte: p.amount + 1 } },
        ...(p.ocr_no ? [{ store_id: p.store_id, ref: p.ocr_no.replace(/\D/g, "") }] : []),
      ]),
    },
    select: { store_id: true, ref: true, date: true, net_amount: true, line_count: true, upload_id: true },
  });
  for (const p of purchases) {
    const mine = rows
      .filter((r) => r.store_id === p.store_id)
      .map((r) => ({ ref: r.ref, date: iso(r.date), net: r.net_amount.toNumber(), line_count: r.line_count, upload_id: r.upload_id }));
    const hit = pickReceipt(mine, { ocr_no: p.ocr_no, date: iso(p.date), amount: p.amount });
    if (hit) out.set(p.id, mine.find((m) => m.ref === hit.ref)!);
  }
  return out;
}

const ocrNoOf = (json: unknown): string | null => {
  const v = (json as { invoice_no?: unknown } | null)?.invoice_no;
  return typeof v === "string" || typeof v === "number" ? String(v) : null;
};

export async function loadPurchaseDetail(prisma: PrismaClient, purchaseId: string): Promise<PurchaseDetail | null> {
  const p = await prisma.corporatePurchase.findUnique({
    where: { id: purchaseId },
    select: {
      id: true,
      person_name: true,
      company_name: true,
      gift_recipient_name: true,
      amount_try: true,
      upload: { select: { file_url: true, parsed_data_json: true } },
      daily_record: { select: { date: true, store_id: true, store: { select: { brand: { select: { name: true } } } } } },
    },
  });
  if (!p) return null;
  const amount = p.amount_try.toNumber();
  const day = p.daily_record.date;
  const isMavi = !!p.upload || /mavi/i.test(p.daily_record.store.brand?.name ?? "");

  if (isMavi) {
    const photo_url = p.upload ? await createSignedReadUrl(p.upload.file_url, 3600).catch(() => null) : null;
    const base: PurchaseDetail = { source: "mavi", receipt_refs: [], customer_name: null, salesperson: null, items: [], items_qty: 0, items_total: 0, photo_url, missing: null, warning: null };
    const found = await findMaviReceipts(prisma, [{ id: p.id, store_id: p.daily_record.store_id, date: day, amount, ocr_no: ocrNoOf(p.upload?.parsed_data_json) }]);
    const rec = found.get(p.id);
    if (!rec) return { ...base, missing: "Bu tutarda bir fiş mağazanın satış dosyasında bulunamadı (o günlerin dosyası yüklenmemiş olabilir)." };
    base.receipt_refs = [rec.ref];
    if (!rec.upload_id) return { ...base, missing: "Fiş bulundu ama satış dosyası saklanmamış; ürünler okunamıyor." };
    const file = await prisma.upload.findUnique({ where: { id: rec.upload_id }, select: { file_url: true } });
    if (!file) return { ...base, missing: "Fişin geldiği satış dosyası artık sistemde yok." };
    const detail = extractSapReceiptDetail(await downloadFromStorage(file.file_url), rec.ref);
    if (!detail) return { ...base, missing: "Satış dosyasında bu fişin ürün satırları yok." };
    const items: PurchaseItem[] = detail.lines.map((l) => ({ name: l.name, code: l.code || null, variant: l.size, qty: l.qty, unit_price: l.unit_price, discount: l.discount, net: r2(l.net) }));
    const total = r2(items.reduce((s, i) => s + i.net, 0));
    return {
      ...base,
      customer_name: detail.customer_name,
      salesperson: detail.salesperson,
      items,
      items_qty: items.reduce((s, i) => s + i.qty, 0),
      items_total: total,
      warning: Math.abs(total - amount) > 1 ? `Fişin toplamı ${total.toLocaleString("tr-TR", { minimumFractionDigits: 2 })}; kayıttaki tutardan farklı.` : null,
    };
  }

  // Derimod — Nebim
  const base: PurchaseDetail = { source: "nebim", receipt_refs: [], customer_name: null, salesperson: null, items: [], items_qty: 0, items_total: 0, photo_url: null, missing: null, warning: null };
  const invoices = await loadInvoiceNets(prisma, p.daily_record.store_id, day);
  const chk = matchCorporateToInvoices({ person_name: p.person_name, company_name: p.company_name, amount_try: amount, gift_recipient_name: p.gift_recipient_name }, invoices);
  const refs = chk.invoice_refs.length > 0 ? chk.invoice_refs : chk.amount_only_ref ? [chk.amount_only_ref] : [];
  if (refs.length === 0) return { ...base, missing: "Nebim'de bu kişinin adına o gün kesilmiş bir fiş bulunamadı." };
  const lines = await prisma.nebimSaleLine.findMany({
    where: { invoice_ref: { in: refs }, is_return: false },
    select: { invoice_ref: true, sort_order: true, item_code: true, item_desc: true, color_desc: true, size: true, qty: true, price: true, amount_vi: true, net_amount: true, salesperson_name: true, customer_name: true },
    orderBy: [{ invoice_ref: "asc" }, { sort_order: "asc" }],
  });
  const items: PurchaseItem[] = lines.map((l) => {
    const gross = l.amount_vi?.toNumber() ?? null;
    const net = l.net_amount?.toNumber() ?? 0;
    return {
      name: l.item_desc?.trim() || "—",
      code: l.item_code,
      variant: [l.color_desc?.trim(), l.size?.trim()].filter(Boolean).join(" · ") || null,
      qty: l.qty.toNumber(),
      unit_price: l.price?.toNumber() ?? null,
      discount: gross != null ? r2(gross - net) : null,
      net: r2(net),
    };
  });
  return {
    ...base,
    receipt_refs: refs,
    customer_name: chk.customer_name ?? lines[0]?.customer_name ?? null,
    salesperson: lines[0]?.salesperson_name?.trim() || null,
    items,
    items_qty: items.reduce((s, i) => s + i.qty, 0),
    items_total: r2(items.reduce((s, i) => s + i.net, 0)),
    warning:
      chk.status === "amount_mismatch"
        ? "Nebim'de bu kişinin fişleri kayıttaki tutarı tutmuyor; o günkü bütün fişleri gösteriliyor."
        : chk.status === "not_found"
          ? "Fiş ad ile değil, tutarı birebir tuttuğu için eşleşti."
          : null,
  };
}
