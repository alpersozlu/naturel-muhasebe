/**
 * Mağaza tarafı doğrulama (Yükle ve Analiz Et › Otel Anlaşması): mağaza bir
 * personel kartı yükledikten sonra, NEBİM'de o adla kesilmiş fiş var mı; sahibi
 * yönetim notuna otel adını ("merit") yazmış mı; fişte gerçekten EK %10 (dip iskonto)
 * uygulanmış mı? Köprü saatlik çalışır; satıştan hemen sonra "henüz fiş yok"
 * normaldir. Yönetim notunu sahibi sonradan işler — "onay bekliyor" da normaldir.
 * Nebim "MERİT KAMPANYASI" ile kesilen fiş (20.11.2026) not beklemez: kampanya onaydır,
 * ek %10'u Nebim hesaplar → kart yüklenince doğrudan "Doğrulandı".
 */
import type { PrismaClient } from "@prisma/client";
import { nameSimilarity } from "./cards";
import { AUTO_MATCH_MIN, extraCheck, hotelOf, isMeritCampaign, meritOutletReason, noteApproves } from "./check";

export type StoreMatchStatus = "approved" | "confirmed" | "extra_mismatch" | "note_pending" | "not_found" | "unreadable";

export type StoreMatchInvoice = {
  invoice_ref: string;
  invoice_date: string;
  /** müşterinin ödediği (Σ net tutar, KDV dahil) */
  total: number;
  /** yönetim notu (sahibi yazar) */
  mgmt_note: string | null;
  hotel: string | null;
  /** yönetim notunda otel adı var ('merit' yeter) */
  note_ok: boolean;
  /** ek indirim oranı (dip iskonto ÷ kampanya sonrası tutar), null = hesaplanamadı */
  extra_rate: number | null;
  extra_ok: boolean;
  /** Merit Nebim kampanyasıyla (kasada MERİT %10 çeki + sicil) uygulandı */
  via_campaign: boolean;
  /** kampanya + elle dip iskonto birlikte → çift indirim */
  double_discount: boolean;
  /** ek %10 outlet satırları hariç tutularak hesaplandı */
  outlet_excluded: boolean;
  /** yönetici Analiz'de bu kartı bu fişe elle bağladı */
  manual: boolean;
};

export type StoreMatch = {
  status: StoreMatchStatus;
  /** bu adla bulunan fişler (en yeni önce) */
  invoices: StoreMatchInvoice[];
  from: string;
  to: string;
};

/** Saf karar — test edilir. Yönetici elle bağladıysa 'approved'; sonra notu olan ve ek %10 tutan; notu olan; ilk. */
export function storeMatchStatus(invoices: StoreMatchInvoice[], readable: boolean): StoreMatchStatus {
  if (invoices.some((i) => i.manual)) return "approved";
  if (!readable) return "unreadable";
  if (invoices.length === 0) return "not_found";
  if (invoices.some((i) => i.note_ok && i.extra_ok)) return "confirmed";
  if (invoices.some((i) => i.note_ok || i.hotel)) return "extra_mismatch";
  return "note_pending";
}

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function matchCardToSales(
  prisma: PrismaClient,
  card: { id?: string; full_name: string | null; is_card: boolean; ocr_status: string; store_id: string | null; photo_date: Date | null; uploaded_at: Date }
): Promise<StoreMatch> {
  // pencere: çekim gününden 3 gün önce → bugün (çekim günü yoksa yükleme gününden 14 gün geri)
  const anchor = card.photo_date ?? new Date(card.uploaded_at.getTime() - 14 * DAY);
  const from = new Date(anchor.getTime() - 3 * DAY);
  const to = new Date();
  const readable = card.is_card && card.ocr_status === "done" && !!card.full_name;
  // Yönetici Analiz'de bu kartı bir fişe elle bağladıysa (eşi almış vb.) o fiş esas.
  const manualRefs = card.id
    ? (await prisma.meritInvoiceReview.findMany({ where: { card_id: card.id, decision: "card" }, select: { invoice_ref: true } })).map((r) => r.invoice_ref)
    : [];
  if ((!readable && manualRefs.length === 0) || !card.store_id) return { status: readable ? "not_found" : "unreadable", invoices: [], from: iso(from), to: iso(to) };

  const select = { invoice_ref: true, item_code: true, invoice_date: true, customer_name: true, qty: true, price: true, amount_vi: true, net_amount: true, line_disc: true, doc_disc: true, mgmt_note: true, invoice_note: true, discount_reason: true, campaign: true } as const;
  const [windowLines, manualLines] = await Promise.all([
    readable
      ? prisma.nebimSaleLine.findMany({
          where: { store_id: card.store_id, is_return: false, invoice_date: { gte: new Date(`${iso(from)}T00:00:00.000Z`), lte: new Date(`${iso(to)}T00:00:00.000Z`) }, customer_name: { not: null } },
          select,
        })
      : Promise.resolve([]),
    manualRefs.length ? prisma.nebimSaleLine.findMany({ where: { invoice_ref: { in: manualRefs }, is_return: false }, select }) : Promise.resolve([]),
  ]);
  const manualSet = new Set(manualRefs);
  const lines = [...manualLines, ...windowLines.filter((l) => !manualSet.has(l.invoice_ref))];
  const byRef = new Map<string, StoreMatchInvoice & { _base: number; _doc: number; _elig: number }>();
  for (const l of lines) {
    const manual = manualSet.has(l.invoice_ref);
    if (!manual && nameSimilarity(card.full_name, l.customer_name) < AUTO_MATCH_MIN) continue;
    let inv = byRef.get(l.invoice_ref);
    if (!inv) {
      inv = {
        invoice_ref: l.invoice_ref,
        invoice_date: iso(l.invoice_date),
        total: 0,
        mgmt_note: null,
        hotel: null,
        note_ok: false,
        extra_rate: null,
        extra_ok: false,
        via_campaign: false,
        double_discount: false,
        outlet_excluded: false,
        manual,
        _base: 0,
        _doc: 0,
        _elig: 0,
      };
      byRef.set(l.invoice_ref, inv);
    }
    // kurum / not / kampanya fişin herhangi bir satırından (kampanyalı Merit'te outlet satırında Merit yazmaz)
    const noteText = [l.mgmt_note, l.invoice_note, l.discount_reason, l.campaign].filter(Boolean).join(" | ");
    if (!inv.hotel) inv.hotel = hotelOf(noteText);
    if (!inv.mgmt_note && l.mgmt_note) inv.mgmt_note = l.mgmt_note.replace(/\s+/g, " ").trim().slice(0, 120);
    if (isMeritCampaign(l.campaign)) inv.via_campaign = true;
    if (noteApproves(l.mgmt_note)) inv.note_ok = true;
    // fiş tutarı = müşterinin ödediği (net); amount_vi etiket tutarıdır
    inv.total = Math.round((inv.total + Number(l.net_amount ?? 0)) * 100) / 100;
    const lineBase = Number(l.price ?? 0) * Number(l.qty ?? 0) - Number(l.line_disc ?? 0);
    inv._base += lineBase;
    inv._doc += Number(l.doc_disc ?? 0);
    if (!meritOutletReason({ item_code: l.item_code, price: Number(l.price ?? 0), qty: Number(l.qty ?? 0), line_disc: Number(l.line_disc ?? 0), campaign: l.campaign })) inv._elig += lineBase;
  }
  const invoices: StoreMatchInvoice[] = Array.from(byRef.values())
    .map(({ _base, _doc, _elig, ...rest }) => ({
      ...rest,
      note_ok: rest.note_ok || rest.via_campaign,
      ...extraCheck(rest.via_campaign, _base, _doc, _elig),
    }))
    .sort((a, b) => Number(b.manual) - Number(a.manual) || b.invoice_date.localeCompare(a.invoice_date));
  return { status: storeMatchStatus(invoices, readable), invoices, from: iso(from), to: iso(to) };
}
