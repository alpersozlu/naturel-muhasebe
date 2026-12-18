import "server-only";
import type { PrismaClient } from "@prisma/client";
import {
  checkVoucher,
  missingReceiptJudgeable,
  parseVoucherBarcode,
  type VoucherCheckResult,
} from "@/lib/gift-voucher-rules";

const num = (d: { toNumber(): number } | null | undefined) => d?.toNumber() ?? 0;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Mavi Fatura No: mağaza kodu (94xx) + 0000 + 8 hane = 16 hane. */
const FATURA_NO = /^94\d{2}0000\d{8}$/;

/**
 * Okutulan fiş numarasını temizle: boşluk, görünmez karakter.
 *
 * Kutuda eski yazı kalmışken okutulan numara ARKAYA eklenir — 18.11.2026 Mavi
 * Mağusa: kutuda "940200001" duruyordu, barkod okutulunca
 * "9402000019402000011781980" oldu, gerçek fiş "bulunamadı" ve "sahte" denildi.
 * Barkod okuyucu numarayı her zaman sona yazdığı için 16 haneden uzun bir
 * girdinin SON 16 hanesi geçerli bir Fatura No ise o alınır.
 */
export function cleanReceiptRef(raw: string): string {
  const s = (raw ?? "").replace(/\s+/g, "").replace(/[^0-9A-Za-z-]/g, "");
  if (/^\d{17,}$/.test(s)) {
    const tail = s.slice(-16);
    if (FATURA_NO.test(tail)) return tail;
  }
  return s;
}

/**
 * Mavi fişini bul. Barkod okutulduğunda numara birebir gelir; elle yazıldıysa
 * ya da fotoğraftan okunduysa bir hane kayabilir — tam eşleşme yoksa TEK hane
 * farkı olan adaya bakılır (iki aday varsa karar kullanıcıya kalır).
 */
/**
 * Uzun bir barkodun İÇİNDEKİ Fatura No adayları (16 hane, 94xx0000 + 8 hane),
 * soldan sağa, tekrarsız.
 *
 * Mavi fişinin barkodu YALNIZ Fatura No'dur (18.11.2026, boş bir metin
 * kutusuna okutularak doğrulandı: 9402000011781980). Ama okutma kutusuna
 * fazladan rakamlar karışabiliyor — Derimod Mağusa'da kutuda
 *   "940200001" + "9402000011781980" + "2663645"
 * birikti ve gerçek fiş "bulunamadı" diye "sahte" denildi. Fazlalığın nereden
 * geldiğinden bağımsız olarak girdinin içindeki Fatura No pencereleri aranır;
 * hangisinin gerçek numara olduğuna veritabanı karar verir (yalnız biri kayıtlı).
 */
export function faturaNoCandidates(raw: string): string[] {
  const s = (raw ?? "").replace(/\D/g, "");
  if (s.length <= 16) return [];
  const out: string[] = [];
  for (let i = 0; i + 16 <= s.length; i++) {
    const w = s.slice(i, i + 16);
    if (FATURA_NO.test(w) && !out.includes(w)) out.push(w);
  }
  return out;
}

/**
 * `near: true` — fiş, okutulan numarayla birebir DEĞİL, tek hane farkla bulundu.
 * Bu bir tahmindir: Mavi fiş numaraları birbirine çok yakın (aynı kasadan art
 * arda çıkan fişler tek hane ayrışır), yani "bir hane farklı fiş" çoğu zaman
 * başka bir müşterinin fişidir. Çağıran taraf bunu kesin eşleşme saymamalı;
 * bkz. previewClaim.
 */
export async function findMaviReceipt(prisma: PrismaClient, ref: string) {
  const clean = cleanReceiptRef(ref);
  if (!clean) return { receipt: null, ambiguous: false, near: false };
  const exact = await prisma.maviReceipt.findFirst({
    where: { ref: clean },
    include: { store: { select: { name: true } } },
  });
  if (exact) return { receipt: exact, ambiguous: false, near: false };
  // Girdi Fatura No'dan uzunsa (kutuya fazladan rakam karışmış): içindeki
  // Fatura No adaylarından KAYITLI olanı al.
  const candidates = faturaNoCandidates(ref);
  if (candidates.length > 0) {
    const found = await prisma.maviReceipt.findMany({
      where: { ref: { in: candidates } },
      include: { store: { select: { name: true } } },
    });
    const refs = Array.from(new Set(found.map((f) => f.ref)));
    if (refs.length === 1) return { receipt: found.find((f) => f.ref === refs[0])!, ambiguous: false, near: false };
    if (refs.length > 1) return { receipt: null, ambiguous: true, near: false };
  }
  if (!/^\d{10,}$/.test(clean)) return { receipt: null, ambiguous: false, near: false };
  const near = await prisma.maviReceipt.findMany({
    where: { ref: { startsWith: clean.slice(0, 6) } },
    include: { store: { select: { name: true } } },
    take: 5000,
  });
  const hits = near.filter((r) => {
    if (r.ref.length !== clean.length) return false;
    let diff = 0;
    for (let i = 0; i < clean.length; i++) if (r.ref[i] !== clean[i] && ++diff > 1) return false;
    return diff === 1;
  });
  if (hits.length === 1) return { receipt: hits[0]!, ambiguous: false, near: true };
  return { receipt: null, ambiguous: hits.length > 1, near: false };
}

/** Fatura No'nun başındaki Mavi mağaza kodu (9400…9403); biçim uymuyorsa null. */
export function storeCodeOfRef(ref: string): string | null {
  const clean = cleanReceiptRef(ref);
  return FATURA_NO.test(clean) ? clean.slice(0, 4) : null;
}

/**
 * Fiş BULUNAMADIĞINDA: "kayıtlarda yok" denebilir mi, yoksa o mağazanın
 * dosyası mı bekleniyor? Ölçü için bkz. missingReceiptJudgeable.
 */
export async function missingReceiptSourceLoaded(
  prisma: PrismaClient,
  ref: string,
  usedDate: string | null
): Promise<boolean> {
  const code = storeCodeOfRef(ref);
  if (!code) return true;
  // Mağaza kodu numaranın kendisinden okunur (store_code eski kayıtlarda boş olabilir).
  const latest = await prisma.maviReceipt.findFirst({
    where: { ref: { startsWith: `${code}0000` } },
    orderBy: { date: "desc" },
    select: { date: true },
  });
  return missingReceiptJudgeable({
    store_code: code,
    used_date: usedDate,
    store_latest_receipt_date: latest ? iso(latest.date) : null,
  });
}

export type ClaimInput = {
  /** Okutulan barkod; barkodsuz eski çekte boş. */
  voucher_barcode?: string | null;
  /** Barkodsuz eski çekte elle girilen küpür. */
  manual_amount?: number | null;
  receipt_ref: string;
  used_date?: string | null;
  used_store_id?: string | null;
  customer_name?: string | null;
};

export type ClaimPreview = {
  voucher: { barcode: string | null; amount: number; manual: boolean } | null;
  barcode_error: string | null;
  receipt:
    | { id: string; ref: string; store_name: string; date: string; net_amount: number; is_refund: boolean }
    | null;
  ambiguous: boolean;
  /**
   * Fiş birebir bulunamadı, tek hane farklı bir fişe bağlandı: okutulan numara.
   * Kayıtta bu numara saklanır; asıl fiş sonradan gelirse çek ona taşınır.
   */
  near_match: { scanned_ref: string } | null;
  other_vouchers_total: number;
  check: VoucherCheckResult;
};

/** Kaydetmeden önce kararı hesapla (ekranda anında göstermek için). */
export async function previewClaim(prisma: PrismaClient, input: ClaimInput): Promise<ClaimPreview> {
  // Barkodsuz ESKİ çek: tutar elle girilir, barkod kontrolü yapılmaz.
  const raw = (input.voucher_barcode ?? "").trim();
  const manualAmount = input.manual_amount ?? null;
  const useManual = !raw && !!manualAmount;
  const parsed = useManual
    ? ({ ok: true as const, barcode: "", amount: manualAmount!, sequence: "" })
    : parseVoucherBarcode(raw);

  const found = await findMaviReceipt(prisma, input.receipt_ref);
  // Tek hane farkla bulunan fiş, okutulan numaranın KENDİSİ henüz gelmemiş
  // olabilecekken kabul edilmez (18.12.2026 — altı çek başka müşterinin fişine
  // bağlanmıştı: Lefkoşa'da …440119 okutuldu, dosyası ertesi sabah geldi, çek
  // o an kayıtlı olan …440109'a bağlanıp "5.000 altı" dendi). O mağazanın
  // dosyası çekin kullanıldığı güne ulaşmadıysa beklenir.
  const sourceLoaded = found.receipt && !found.near
    ? true
    : await missingReceiptSourceLoaded(prisma, input.receipt_ref, input.used_date ?? null);
  const nearAccepted = found.near && sourceLoaded;
  const receipt = found.near && !nearAccepted ? null : found.receipt;
  const ambiguous = found.ambiguous;

  const others = receipt
    ? await prisma.giftVoucherClaim.findMany({
        where: {
          mavi_receipt_id: receipt.id,
          ...(parsed.ok && parsed.barcode ? { NOT: { barcode: parsed.barcode } } : {}),
        },
        select: { amount: true },
      })
    : [];
  const otherTotal = others.reduce((s, o) => s + num(o.amount), 0);

  const check = checkVoucher({
    receipt_amount: receipt ? num(receipt.net_amount) : null,
    receipt_date: receipt ? iso(receipt.date) : null,
    receipt_refund: receipt?.is_refund ?? false,
    other_vouchers_total: otherTotal,
    voucher_amount: parsed.ok ? parsed.amount : 0,
    used_date: input.used_date ?? null,
    source_loaded: receipt ? true : sourceLoaded,
  });

  // "Verimizden eski" tahmini KALDIRILDI (18.11.2026): fiş numaraları tarih
  // sırasıyla artmıyor — Mağusa'nın yalnız 24.10'daki 92 fişi 8,7 milyondan
  // 13,2 milyona dağılıyor — yani numaraya bakıp fişin eski olduğu söylenemez.
  const reasons = [...check.reasons];
  if (!parsed.ok) reasons.unshift(parsed.reason);
  if (ambiguous) reasons.unshift("Fiş numarası birden çok kayda yakın — numarayı yeniden okutun.");
  const status: VoucherCheckResult["status"] = !parsed.ok || ambiguous ? "fail" : check.status;

  return {
    voucher: parsed.ok ? { barcode: useManual ? null : parsed.barcode, amount: parsed.amount, manual: useManual } : null,
    barcode_error: parsed.ok ? null : parsed.reason,
    receipt: receipt
      ? {
          id: receipt.id,
          ref: receipt.ref,
          store_name: receipt.store.name,
          date: iso(receipt.date),
          net_amount: num(receipt.net_amount),
          is_refund: receipt.is_refund,
        }
      : null,
    ambiguous,
    near_match: receipt && nearAccepted ? { scanned_ref: cleanReceiptRef(input.receipt_ref) } : null,
    other_vouchers_total: otherTotal,
    check: { ...check, status, reasons },
  };
}

/** Fişi bulunamadığı için kırmızıda kalan kayıtlar kaç gün geriye dek yeniden denenir. */
const UNLINKED_RECHECK_DAYS = 45;

export type RecheckChange = { id: string; barcode: string | null; from: string; to: string; receipt_ref: string };

/**
 * Açık kayıtları yeniden değerlendir. Mavi bayi dosyası her yazıldığında
 * kendiliğinden çalışır (process-upload); sayfadaki düğme de bunu çağırır.
 *
 * Kapsam: "bekliyor" olanlar + fişi BULUNAMADIĞI için kırmızıda kalanlar (son
 * 45 gün, yönetici onayı olmayanlar). İkinci küme şart: bir fiş kendi gününden
 * sonraki bir dosyada da çıkabiliyor, o zaman "kayıtlarda yok" kararı eskir.
 * Fişi bulunmuş kırmızılar (tutar yetmiyor, süre geçmiş) buraya girmez.
 *
 * Üçüncü küme: tek hane farkla (tahminen) bağlanmış kayıtlar — kayıttaki
 * numara bağlı fişin numarasından farklıdır. Okutulan numaranın KENDİSİ
 * sonradan gelirse çek o fişe taşınır; gelmediyse dokunulmaz.
 */
export async function recheckPending(
  prisma: PrismaClient,
  opts: { dryRun?: boolean } = {}
): Promise<{ checked: number; resolved: number; changes: RecheckChange[] }> {
  const since = new Date(Date.now() - UNLINKED_RECHECK_DAYS * 86400000);
  const open = await prisma.giftVoucherClaim.findMany({
    where: {
      OR: [
        { status: "pending" },
        { status: "fail", mavi_receipt_id: null, overridden_at: null, created_at: { gte: since } },
      ],
    },
    select: { id: true, barcode: true, amount: true, receipt_ref: true, used_date: true, is_manual: true, status: true, mavi_receipt_id: true },
  });
  const linked = await prisma.giftVoucherClaim.findMany({
    where: { mavi_receipt_id: { not: null }, overridden_at: null, created_at: { gte: since } },
    select: {
      id: true, barcode: true, amount: true, receipt_ref: true, used_date: true, is_manual: true, status: true,
      mavi_receipt_id: true, mavi_receipt: { select: { ref: true } },
    },
  });
  const guessed = linked.filter((c) => c.mavi_receipt && c.mavi_receipt.ref !== c.receipt_ref);
  const changes: RecheckChange[] = [];
  for (const c of guessed) {
    const p = await previewClaim(prisma, {
      voucher_barcode: c.is_manual ? null : c.barcode,
      manual_amount: c.is_manual ? num(c.amount) : null,
      receipt_ref: c.receipt_ref,
      used_date: c.used_date ? iso(c.used_date) : null,
    });
    // Yalnız okutulan numaranın kendisi bulunduysa taşı.
    if (!p.receipt || p.near_match || p.receipt.id === c.mavi_receipt_id) continue;
    changes.push({ id: c.id, barcode: c.barcode, from: c.status, to: p.check.status, receipt_ref: c.receipt_ref });
    if (opts.dryRun) continue;
    await prisma.giftVoucherClaim.update({
      where: { id: c.id },
      data: { status: p.check.status, reasons: p.check.reasons, mavi_receipt_id: p.receipt.id },
    });
  }
  for (const c of open) {
    const p = await previewClaim(prisma, {
      voucher_barcode: c.is_manual ? null : c.barcode,
      manual_amount: c.is_manual ? num(c.amount) : null,
      receipt_ref: c.receipt_ref,
      used_date: c.used_date ? iso(c.used_date) : null,
    });
    // Fiş hâlâ yoksa ve karar da aynıysa dokunma.
    if (p.check.status === c.status && !p.receipt) continue;
    changes.push({ id: c.id, barcode: c.barcode, from: c.status, to: p.check.status, receipt_ref: c.receipt_ref });
    if (opts.dryRun) continue;
    await prisma.giftVoucherClaim.update({
      where: { id: c.id },
      data: { status: p.check.status, reasons: p.check.reasons, mavi_receipt_id: p.receipt?.id ?? null },
    });
  }
  return { checked: open.length + guessed.length, resolved: changes.filter((x) => x.from !== x.to).length, changes };
}
