import "server-only";
import { cashBreakdownText, parseFxLines } from "@/lib/fx-cash";
import type { PrismaClient } from "@prisma/client";
import { MAVI_WIRE_IN_KASA_FROM, TOLERANCE_TL } from "@/lib/constants";

/** Özet kart − yüklenen POS fişleri bu tutarı aşarsa Z satırı "POS eksik" uyarısı verir. */
export const POS_SHORT_WARN_TL = 1000;

export type ComparisonRow = {
  label: string;
  document_total: number; // Yüklenmiş belgelerden toplam (TRY)
  summary_total: number; // Mağaza Özeti'nden ilgili kalem (TRY)
  difference: number;
  matches: boolean;
  /** Z compliance satırı için ek meta — UI farklı badge gösterir */
  z_compliance?: {
    status: "passed" | "below_visa" | "above_sales" | "no_z";
    z_report_total: number;
    manual_invoice_total: number;
    visa_total: number;
    visa_floor: number;
    sales_ceiling: number;
    cash_present: boolean;
    /** Store summary's credit-card total (cumulative-adjusted). */
    summary_card?: number;
    /** Hard floor: Z may never be below this = max(POS slips, summary card). */
    hard_floor?: number;
    /**
     * Özetin kart satışı yüklenen POS fişlerinden bu kadar fazla (> 1.000 TL):
     * fiş eksik olabilir — Z eksik fişe göre ölçüldüğü için "Uygun" yanıltır.
     * Yalnız uyarı, kilidi engellemez (sahibi, 30.11.2026 — Mavi Girne 23.11:
     * İş Bankası fişi yüklenmemiş, 77.399,41 eksik, Z yine "Uygun" görünüyordu).
     */
    pos_short?: number;
  };
  /** Nakit satırı için bileşim — UI alt satırda detay gösterir */
  cash_breakdown?: {
    gift_voucher: number;
    expenses: number;
    reported_cash: number;
    /** Sayım dövizliyse dökümü ("TL … · 100,00 € × 55,00 = 5.500,00 ₺"); yalnız TL ise null. */
    reported_cash_detail?: string | null;
    bank_receipts: number;
    has_reported_cash: boolean;
    has_bank_receipt: boolean;
    has_gift_voucher: boolean;
    has_expenses: boolean;
    /** Mavi: corporate & management purchases, rung up as cash in the kasa. */
    corporate?: number;
    has_corporate?: boolean;
    /** Müşteri çekleri — kasada nakit sayılır (sahibi, 14.11.2026). */
    cheques?: number;
    has_cheques?: boolean;
  };
};

export type DayComputeResult = {
  /** Eşleşmeli/karşılaştırmalı satırlar */
  rows: ComparisonRow[];
  /** Belge toplamı (Σ POS NET + Nakit + Kartuş) — TRY */
  expected_total: number;
  /** Mağaza Özeti sales_total — TRY */
  actual_total: number;
  /** actual − expected (≈0 ise eşleşme) */
  difference: number;
  /** Genel durum: hepsi tutuyorsa match, en az biri tutmuyorsa mismatch, mağaza özeti yoksa no_data */
  status: "match" | "mismatch" | "no_data" | "no_summary";
  /** Tolerans uygulanmadan önce ham fark detayı */
  notes: string | null;
  /**
   * The store summary's own composition, for the reader: its payment lines
   * must add up to its sales total. `other` is what they leave unexplained
   * (Derimod "Kredi Çeki" net, or a misread line — 18.09.2026 Lefkoşa showed
   * card 56.091,59 + cash 25.325,94 against sales 128.312,67).
   */
  summary_parts?: {
    sales: number;
    cash: number;
    card: number;
    loyalty: number;
    shopping_voucher: number;
    wire: number;
    other: number;
  };
};

function num(v: { toNumber: () => number } | null | undefined): number {
  return v ? v.toNumber() : 0;
}

/**
 * Compute verification for one day.
 *
 * Algorithm:
 *   expected = Σ(PosSlip.net_amount_try) + StoreSummary.cash_sales_try + StoreSummary.loyalty_points_total_try
 *   actual   = StoreSummary.sales_total_try
 *   match iff |actual − expected| ≤ TOLERANCE_TL
 *
 * Only POS slips whose parent Upload status is 'parsed' or 'confirmed' count
 * (failed uploads are skipped, draft excluded).
 */
export async function computeDay(
  prisma: PrismaClient,
  dailyRecordId: string
): Promise<DayComputeResult> {
  const drInclude = {
    pos_slips: { include: { upload: { select: { status: true } } } },
    store_summary: true,
    z_reports: { select: { net_sales_try: true } },
    manual_invoices: { select: { amount_try: true } },
    dealer_daily_report: true,
    bank_receipts: { select: { amount_try: true } },
    cheques: { select: { amount_try: true } },
    expenses: { select: { amount_try: true } },
    cash_advances: { select: { amount_try: true } },
    corporate_purchases: { select: { amount_try: true } },
  } as const;

  const base = await prisma.dailyRecord.findUnique({
    where: { id: dailyRecordId },
    select: {
      id: true,
      merge_group_id: true,
      cumulative_prev_id: true,
      date: true,
      store: { select: { brand: { select: { name: true } } } },
    },
  });
  if (!base) {
    return {
      rows: [],
      expected_total: 0,
      actual_total: 0,
      difference: 0,
      status: "no_data",
      notes: "Gün kaydı bulunamadı",
    };
  }

  // Gün birleşmesi: grup varsa TÜM günlerin belgelerini topla, tek özetle kıyasla.
  const isMerge = base.merge_group_id !== null;
  const records = isMerge
    ? await prisma.dailyRecord.findMany({
        where: { merge_group_id: base.merge_group_id },
        orderBy: { date: "asc" },
        include: drInclude,
      })
    : await prisma.dailyRecord.findMany({
        where: { id: dailyRecordId },
        include: drInclude,
      });

  // ── Belge toplamları (tüm günler boyunca) ──
  const includedPos = records
    .flatMap((r) => r.pos_slips)
    .filter((p) => p.upload.status === "parsed" || p.upload.status === "confirmed");
  const posSumTRY = includedPos.reduce((s, p) => s + num(p.net_amount_try), 0);

  // Özet: merge'de son günde, tek günde kendi gününde
  const summary =
    records.find((r) => r.store_summary !== null)?.store_summary ?? null;

  if (!summary) {
    return {
      rows: [
        {
          label: "POS Toplamı (TRY)",
          document_total: posSumTRY,
          summary_total: 0,
          difference: -posSumTRY,
          matches: false,
        },
      ],
      expected_total: posSumTRY,
      actual_total: 0,
      difference: -posSumTRY,
      status: "no_summary",
      notes: isMerge
        ? "Birleşmenin son gününe Mağaza Özeti henüz yüklenmedi"
        : "Mağaza Özeti henüz yüklenmedi",
    };
  }

  // ── Kümülatif kasa birleşmesi (Mavi) ──
  // Bu günün özeti önceki günün satışlarını da içeriyorsa (kasa kapatılmadı),
  // gerçek bugün = bu özet − önceki gün özeti. Derimod merge'den ayrı; sadece
  // tek-gün akışında geçerli (merge grubu yoksa).
  let prevSummary: {
    sales_total_try: { toNumber: () => number } | null;
    cash_sales_try: { toNumber: () => number } | null;
    credit_card_total_try: { toNumber: () => number } | null;
    loyalty_points_total_try: { toNumber: () => number } | null;
    wire_transfer_total_try: { toNumber: () => number } | null;
    shopping_voucher_total_try: { toNumber: () => number } | null;
  } | null = null;
  if (!isMerge && base.cumulative_prev_id) {
    const prev = await prisma.dailyRecord.findUnique({
      where: { id: base.cumulative_prev_id },
      select: {
        store_summary: {
          select: {
            sales_total_try: true,
            cash_sales_try: true,
            credit_card_total_try: true,
            loyalty_points_total_try: true,
            wire_transfer_total_try: true,
            shopping_voucher_total_try: true,
          },
        },
      },
    });
    prevSummary = prev?.store_summary ?? null;
  }
  const sub = (
    a: { toNumber: () => number } | null | undefined,
    b: { toNumber: () => number } | null | undefined
  ) => num(a) - num(b);

  const summaryCash = prevSummary
    ? sub(summary.cash_sales_try, prevSummary.cash_sales_try)
    : num(summary.cash_sales_try);
  const loyalty = prevSummary
    ? sub(summary.loyalty_points_total_try, prevSummary.loyalty_points_total_try)
    : num(summary.loyalty_points_total_try);
  const ccTotal = prevSummary
    ? sub(summary.credit_card_total_try, prevSummary.credit_card_total_try)
    : num(summary.credit_card_total_try);
  const summaryWire = prevSummary
    ? sub(summary.wire_transfer_total_try, prevSummary.wire_transfer_total_try)
    : num(summary.wire_transfer_total_try);
  const summarySales = prevSummary
    ? sub(summary.sales_total_try, prevSummary.sales_total_try)
    : num(summary.sales_total_try);
  const summaryShoppingVoucher = prevSummary
    ? sub(summary.shopping_voucher_total_try, prevSummary.shopping_voucher_total_try)
    : num(summary.shopping_voucher_total_try);

  // Müdürün elden saydığı nakit — tüm günlerin toplamı (en az biri girdiyse).
  const reportedCashRaw = records.reduce(
    (s, r) => s + (r.reported_cash_try ? num(r.reported_cash_try) : 0),
    0
  );
  const anyReportedCash = records.some((r) => r.reported_cash_try !== null);
  const reportedCash = anyReportedCash ? reportedCashRaw : null;
  // Dövizli sayımın dökümü (yalnız gösterim; hesap toplam TL karşılığıyla yapılır).
  const reportedCashDetail =
    records
      .map((r) =>
        cashBreakdownText(r.reported_cash_tl != null ? num(r.reported_cash_tl) : null, parseFxLines(r.reported_cash_fx))
      )
      .filter(Boolean)
      .join(" + ") || null;

  // ── Nakit kaynak bileşenleri ──
  // İki senaryo:
  //   A) Özette Havale AYRI kalem (summaryWire > tol) → dekontlar havaleyi
  //      karşılar, nakit denkleminden HARİÇ.
  //   B) Özette Havale yok (0) → dekontlar cash_sales içine işlenmiş demek,
  //      nakit kaynaklarına EKLE.
  const bankReceiptTotal = records
    .flatMap((r) => r.bank_receipts)
    .reduce((s, b) => s + num(b.amount_try), 0);
  const expenseTotal = records
    .flatMap((r) => r.expenses)
    .reduce((s, e) => s + num(e.amount_try), 0);
  const cashAdvanceTotal = records
    .flatMap((r) => r.cash_advances)
    .reduce(
    (s, c) => s + num(c.amount_try),
    0
  );
  const masrafToplam = expenseTotal + cashAdvanceTotal;
  // BANKA ÇEKİ (sahibi, 14.11.2026): satış kasada nakit işlenir, para kasada
  // yoktur → çek de bir nakit kaynağıdır (hediye çeki gibi).
  const chequeTotal = records
    .flatMap((r) => r.cheques)
    .reduce((s, c) => s + num(c.amount_try), 0);
  const giftVoucherTotal = records.reduce(
    (s, r) => s + (r.gift_voucher_try ? num(r.gift_voucher_try) : 0),
    0
  );

  // ── Kurumsal & Yönetim Alışverişi ──
  // Fiziksel ödeme yok ama satış StoreSummary.sales_total'a işlenmiş.
  // Borç durumundan (is_paid) bağımsız: o gün kasaya fiziksel para girmediği
  // için hepsi eklenir. Kasada bu satışlar NAKİT olarak girilir: özetin
  // nakdi kurumsal tutar kadar yüksektir → nakit kaynağıdır. Mavi için
  // 28.09.2026'da, Derimod için 01.12.2026'da ("kurumsal alışverişler nakit
  // olarak işlenir" — sahibi; Derimod'un kurumsal alışverişli 8 gününün
  // hepsinde nakit farkı tam kurumsal tutar kadardı, örn. Lefkoşa 15.10:
  // −36.490,45 ↔ kurumsal 36.500,00).
  const corporatePurchaseTotal = records
    .flatMap((r) => r.corporate_purchases)
    .reduce((s, c) => s + num(c.amount_try), 0);
  const isMavi = base.store.brand.name.toLowerCase().includes("mavi");
  const corporateInCash = corporatePurchaseTotal;

  // Mavi from MAVI_WIRE_IN_KASA_FROM: IBAN payments are entered as Havale in
  // the kasa, so receipts always go against the Havale line (a receipt with
  // no Havale in the kasa is a mismatch, not cash). Before that, and for
  // Derimod, a receipt counts as cash unless the summary has a Havale line.
  const lastDate = records[records.length - 1]?.date ?? base.date;
  const maviWireRule =
    isMavi &&
    lastDate.toISOString().slice(0, 10) >= MAVI_WIRE_IN_KASA_FROM;
  const wireIsSeparate = maviWireRule || summaryWire > TOLERANCE_TL;
  const showWireRow =
    summaryWire > TOLERANCE_TL || (maviWireRule && Math.abs(bankReceiptTotal) > TOLERANCE_TL);
  const cashSourcesTotal =
    (reportedCash ?? 0) +
    (wireIsSeparate ? 0 : bankReceiptTotal) +
    masrafToplam +
    giftVoucherTotal +
    chequeTotal +
    corporateInCash;

  // GENEL TOPLAM denklemi: elime geçen belge toplamı ↔ özetin sales_total'i
  //   docs = POS + nakit kaynakları + loyalty + (havale ayrıysa dekont)
  //   summary = özet.sales_total
  // Sign konvansiyonu: docs − summary
  //   negatif = belge az = eksik (kayıp/hırsızlık sinyali)
  //   pozitif = belge fazla
  const expected_total =
    posSumTRY +
    cashSourcesTotal +
    loyalty +
    (corporatePurchaseTotal - corporateInCash) +
    (wireIsSeparate ? bankReceiptTotal : 0);
  const actual_total = summarySales;
  const difference = expected_total - actual_total;

  // Z compliance — Toplam Z (Z Raporu + El Faturası), tüm günler boyunca
  const zReportTotal = records
    .flatMap((r) => r.z_reports)
    .reduce((s, z) => s + num(z.net_sales_try), 0);
  const manualInvoiceTotal = records
    .flatMap((r) => r.manual_invoices)
    .reduce((s, m) => s + num(m.amount_try), 0);
  const combinedZ = zReportTotal + manualInvoiceTotal;
  // Visa floor için "nakit dönüyor mu" sorusu: özet nakit > tolerans → evet
  const cashPresent = summaryCash > TOLERANCE_TL;
  const visaFloor =
    posSumTRY > 0 ? (cashPresent ? posSumTRY * 1.05 : posSumTRY) : 0;
  const salesCeiling = summarySales;

  // The hard floor is the card total on the POS slips the store UPLOADED
  // (owner, 01.10.2026: the SAP/summary card line is not the bar — Mavi
  // Lefkoşa 01.10 had SAP card 305.393,80 vs slips 292.094,00 and Z 305.095
  // must pass). The summary's card line is the bar only when no slip was
  // uploaded at all. Same bar as the lock gate. ×1.05 is only the target.
  const zHardFloor = posSumTRY > 0 ? posSumTRY : ccTotal;
  let zStatus: "passed" | "below_visa" | "above_sales" | "no_z";
  if (combinedZ <= TOLERANCE_TL) {
    zStatus = "no_z";
  } else if (zHardFloor > 0 && combinedZ < zHardFloor - TOLERANCE_TL) {
    zStatus = "below_visa";
  } else if (salesCeiling > 0 && combinedZ > salesCeiling + TOLERANCE_TL) {
    zStatus = "above_sales";
  } else {
    zStatus = "passed";
  }

  // Satır satır karşılaştırma (UI için) — aynı konvansiyon: doc − summary
  const rows: ComparisonRow[] = [
    {
      label: "POS Fişleri Toplamı",
      document_total: posSumTRY,
      summary_total: ccTotal,
      difference: posSumTRY - ccTotal,
      matches: Math.abs(posSumTRY - ccTotal) <= TOLERANCE_TL,
    },
    // Nakit denklemi:
    //   Hediye Çeki + Masraf + Sayım [+ Dekont (havale ayrı değilse)] = Özet Nakit
    // Kaynak yoksa ve özet nakit > 0 ise eksik (kayıp sinyali).
    {
      label: `Nakit Kaynakları (Hediye + Masraf + Sayım${wireIsSeparate ? "" : " + Dekont"}${
        chequeTotal > TOLERANCE_TL ? " + Çek" : ""
      }${corporateInCash > TOLERANCE_TL ? " + Kurumsal" : ""})`,
      document_total: cashSourcesTotal,
      summary_total: summaryCash,
      difference: cashSourcesTotal - summaryCash,
      matches: Math.abs(cashSourcesTotal - summaryCash) <= TOLERANCE_TL,
      cash_breakdown: {
        gift_voucher: giftVoucherTotal,
        expenses: masrafToplam,
        reported_cash: reportedCash ?? 0,
        reported_cash_detail: reportedCashDetail,
        // Havale ayrı satırda gösteriliyorsa burada tekrar listeleme
        bank_receipts: wireIsSeparate ? 0 : bankReceiptTotal,
        has_reported_cash: reportedCash !== null,
        has_bank_receipt: !wireIsSeparate && bankReceiptTotal > 0,
        has_gift_voucher: giftVoucherTotal > 0,
        has_expenses: masrafToplam > 0,
        corporate: corporateInCash,
        has_corporate: corporateInCash > TOLERANCE_TL,
        cheques: chequeTotal,
        has_cheques: chequeTotal > TOLERANCE_TL,
      },
    },
    // Havale satırı — özette havale ayrı kalem ise (ya da Mavi kuralıyla
    // dekont varsa) göster. Aksi halde dekont nakit kaynaklarına eklendi.
    ...(showWireRow
      ? [
          {
            label: maviWireRule ? "Havale (İBAN Dekontu ↔ Kasa Raporu)" : "Havale (İban Dekontu)",
            document_total: bankReceiptTotal,
            summary_total: summaryWire,
            difference: bankReceiptTotal - summaryWire,
            matches: Math.abs(bankReceiptTotal - summaryWire) <= TOLERANCE_TL,
          } as ComparisonRow,
        ]
      : []),
    // Kartuş Puan is a Mavi thing (IT POS loyalty); Derimod has none, so
    // the row would only ever read 0 ↔ 0 there (owner, 29.09.2026).
    ...(isMavi
      ? [
          {
            label: "Kartuş Puan",
            document_total: loyalty,
            summary_total: loyalty,
            difference: 0,
            matches: true,
          } as ComparisonRow,
        ]
      : []),
    // Kurumsal & Yönetim Alışverişi — fiziksel ödeme yok, satışa dahil.
    // Bir "ödeme kanalı" gibi GENEL TOPLAM'a katkı verir; karşılaştırma değil.
    ...(corporatePurchaseTotal > TOLERANCE_TL
      ? [
          {
            label: corporateInCash > 0
              ? "Kurumsal & Yönetim Alışverişi (nakitte sayıldı)"
              : "Kurumsal & Yönetim Alışverişi",
            document_total: corporatePurchaseTotal,
            summary_total: corporatePurchaseTotal,
            difference: 0,
            matches: true,
          } as ComparisonRow,
        ]
      : []),
    {
      label:
        zReportTotal > 0 && manualInvoiceTotal > 0
          ? "Toplam Z (Z Raporu + El Faturası)"
          : zReportTotal > 0
            ? "Z Raporu"
            : manualInvoiceTotal > 0
              ? "El Faturası (Z yerine)"
              : "Toplam Z",
      document_total: combinedZ,
      // Reference olarak Visa eşiği — alt sınır
      summary_total: visaFloor,
      // Pozitif = Visa üstünde (sağlıklı), negatif = altta
      difference: combinedZ - visaFloor,
      matches: zStatus === "passed",
      z_compliance: {
        status: zStatus,
        z_report_total: zReportTotal,
        manual_invoice_total: manualInvoiceTotal,
        visa_total: posSumTRY,
        visa_floor: visaFloor,
        sales_ceiling: salesCeiling,
        cash_present: cashPresent,
        summary_card: ccTotal,
        // Uploaded POS slips total; the summary's card line only when no
        // slip was uploaded (owner, 01.10.2026).
        hard_floor: zHardFloor,
        ...(posSumTRY > 0 && ccTotal - posSumTRY > POS_SHORT_WARN_TL ? { pos_short: ccTotal - posSumTRY } : {}),
      },
    },
    {
      label: "GENEL TOPLAM",
      document_total: expected_total,
      summary_total: actual_total,
      difference,
      matches: Math.abs(difference) <= TOLERANCE_TL,
    },
  ];

  // ── SAP Bayi Raporu satırları (varsa) ──
  // Ham SAP verisi mağaza özeti ile karşılaştırılır — manipülasyon tespiti.
  // Birleşmede (Mavi kasa birleşmesi) SON günün raporu grubun TAMAMININ SAP
  // toplamıdır (process-upload → runDealerDailyReport: son günün dosyası +
  // önceki günlerin kendi dosyaları, her gün bir kez). Önceki günlerin kendi
  // raporları burada ayrıca toplanmaz — çift sayım olurdu.
  const sapReport = isMerge
    ? (records[records.length - 1]?.dealer_daily_report ?? null)
    : (records[0]?.dealer_daily_report ?? null);
  if (sapReport) {
    const sapNet = num(sapReport.net_sales_try);
    const sapLoyalty = num(sapReport.loyalty_try);
    const netDiff = sapNet - summarySales; // SAP − özet (negatif = özet daha yüksek)
    const loyDiff = sapLoyalty - loyalty;
    rows.splice(rows.length - 1, 0, {
      label: "SAP Net Satış (Bayi Raporu)",
      document_total: sapNet,
      summary_total: summarySales,
      difference: netDiff,
      matches: Math.abs(netDiff) <= TOLERANCE_TL,
    });
    rows.splice(rows.length - 1, 0, {
      label: "SAP Kartuş Puan (Bayi Raporu)",
      document_total: sapLoyalty,
      summary_total: loyalty,
      difference: loyDiff,
      matches: Math.abs(loyDiff) <= TOLERANCE_TL,
    });
    // Payment breakdown (reports parsed from 2026-09-19 on). Checked against
    // three real days: SAP Nakit = summary nakit and Σ bank = summary kredi
    // kartı, to the kuruş. A summary that keeps the total but shifts money
    // between cash and card is caught here.
    if (sapReport.cash_try !== null && sapReport.card_try !== null) {
      const sapCash = num(sapReport.cash_try);
      const sapCard = num(sapReport.card_try);
      rows.splice(rows.length - 1, 0, {
        label: "SAP Nakit (Bayi Raporu)",
        document_total: sapCash,
        summary_total: summaryCash,
        difference: sapCash - summaryCash,
        matches: Math.abs(sapCash - summaryCash) <= TOLERANCE_TL,
      });
      rows.splice(rows.length - 1, 0, {
        label: "SAP Kredi Kartı (Bayi Raporu)",
        document_total: sapCard,
        summary_total: ccTotal,
        difference: sapCard - ccTotal,
        matches: Math.abs(sapCard - ccTotal) <= TOLERANCE_TL,
      });
    }
    // Havale: the third look at IBAN payments (dekont ↔ kasa ↔ SAP).
    const sapWire = sapReport.wire_try !== null ? num(sapReport.wire_try) : null;
    if (sapWire !== null && (Math.abs(sapWire) > TOLERANCE_TL || summaryWire > TOLERANCE_TL)) {
      rows.splice(rows.length - 1, 0, {
        label: "SAP Havale (Bayi Raporu)",
        document_total: sapWire,
        summary_total: summaryWire,
        difference: sapWire - summaryWire,
        matches: Math.abs(sapWire - summaryWire) <= TOLERANCE_TL,
      });
    }
    // Gift-card payments are part of SAP net sales; shown for context when a
    // day's net differs from the summary. Information only.
    const sapGift = num(sapReport.gift_card_try);
    if (Math.abs(sapGift) > 0.005) {
      rows.splice(rows.length - 1, 0, {
        label: "SAP Hediye Kart (bilgi)",
        document_total: sapGift,
        summary_total: sapGift,
        difference: 0,
        matches: true,
      });
    }
  }

  // Every comparison row must hold, not only GENEL TOPLAM: a missing POS
  // slip (−1.000 on the card row) and an over-counted cash (+1.000) used
  // to cancel out and show the day as matched. Info rows (Kartuş Puan,
  // Kurumsal) and the Z floor are not comparisons.
  const comparisonRows = rows.filter(
    (r) => !r.z_compliance && r.label !== "Kartuş Puan" && !r.label.startsWith("Kurumsal")
  );
  const status: DayComputeResult["status"] = comparisonRows.every((r) => r.matches)
    ? "match"
    : "mismatch";

  // Nakit kaynak uyarısı.
  // Yeni denklem: Hediye + Masraf + (Sayım + Dekont) ↔ Özet Nakit
  // cashSourcesTotal − summaryCash: negatif = kaynak az (eksik/kayıp), pozitif = fazla
  const fmtTL = (n: number) =>
    n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cashRow = rows[1];
  // Dekont nakit kaynağı sayılır mı? Havale ayrı kalem ise HAYIR.
  const dekontCountsAsCash = !wireIsSeparate && bankReceiptTotal > 0;
  const noCashSource =
    summaryCash > TOLERANCE_TL &&
    reportedCash === null &&
    !dekontCountsAsCash &&
    giftVoucherTotal === 0 &&
    masrafToplam === 0 &&
    corporateInCash <= TOLERANCE_TL;
  // Card and cash off by the same amount in opposite directions: one sale was
  // rung up with the wrong payment type in the kasa (Mavi Lefkoşa 21/24/25.09:
  // ±1.055 / ±3.508 / ±2.170, GENEL within tolerance). Not a loss — say so
  // instead of "kayıp riski". posRow.difference = slips − kasa card.
  const posRow = rows[0];
  const paymentTypeSwap =
    !posRow.matches &&
    !cashRow.matches &&
    Math.abs(posRow.difference + cashRow.difference) <= 2 * TOLERANCE_TL;
  const cashMismatch = noCashSource
    ? `Özette ${fmtTL(summaryCash)} ₺ nakit satış var ama hiçbir kaynak girilmemiş (sayım/dekont/hediye/masraf). Lütfen en az birini ekleyin.`
    : paymentTypeSwap
      ? `Kart ↔ nakit karışması: yaklaşık ${fmtTL(Math.abs(posRow.difference))} ₺'lik bir satış kasaya yanlış ödeme tipiyle girilmiş (${
          posRow.difference > 0 ? "kartla ödenmiş, nakit girilmiş" : "nakit ödenmiş, kart girilmiş"
        }). Toplam tutuyor — para eksik değil.`
    : !cashRow.matches
      ? cashRow.difference < 0
        ? `Nakit eksik: Kaynaklar ${fmtTL(cashSourcesTotal)} ₺, özette ${fmtTL(summaryCash)} ₺ → ${fmtTL(Math.abs(cashRow.difference))} ₺ kayıp riski.`
        : `Nakit fazla: Kaynaklar ${fmtTL(cashSourcesTotal)} ₺, özette ${fmtTL(summaryCash)} ₺ → ${fmtTL(cashRow.difference)} ₺ fazla.`
      : null;

  // IBAN ↔ Havale, in words (Mavi rule).
  const wireDiff = bankReceiptTotal - summaryWire;
  const wireNote = !maviWireRule || Math.abs(wireDiff) <= TOLERANCE_TL
    ? null
    : summaryWire <= TOLERANCE_TL
      ? `${fmtTL(bankReceiptTotal)} ₺ IBAN dekontu yüklendi ama kasa raporunda Havale yok — IBAN ödemesi kasada Havale olarak girilmeli.`
      : bankReceiptTotal <= TOLERANCE_TL
        ? `Kasa raporunda ${fmtTL(summaryWire)} ₺ Havale var ama IBAN dekontu yüklenmedi.`
        : `Havale tutmuyor: IBAN dekontları ${fmtTL(bankReceiptTotal)} ₺, kasa raporunda Havale ${fmtTL(summaryWire)} ₺.`;

  const noteParts: string[] = [];
  if (cashMismatch) noteParts.push(cashMismatch);
  if (wireNote) noteParts.push(wireNote);
  if (status !== "match") {
    noteParts.push(
      `Genel fark ${fmtTL(difference)} ₺ (tolerans ±${TOLERANCE_TL} ₺).`
    );
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    rows,
    expected_total,
    actual_total,
    difference,
    status,
    notes: noteParts.length > 0 ? noteParts.join(" ") : null,
    summary_parts: {
      sales: summarySales,
      cash: summaryCash,
      card: ccTotal,
      loyalty,
      shopping_voucher: summaryShoppingVoucher,
      wire: summaryWire,
      other: round2(
        summarySales - summaryCash - ccTotal - loyalty - summaryShoppingVoucher - summaryWire
      ),
    },
  };
}

/** Persist verification result to DB (upsert by daily_record_id). */
export async function persistVerification(
  prisma: PrismaClient,
  dailyRecordId: string,
  result: DayComputeResult
): Promise<void> {
  if (result.status === "no_data") return;

  await prisma.verification.upsert({
    where: { daily_record_id: dailyRecordId },
    update: {
      expected_total: result.expected_total,
      actual_total: result.actual_total,
      difference: result.difference,
      status:
        result.status === "match"
          ? "match"
          : result.status === "mismatch"
            ? "mismatch"
            : "mismatch", // no_summary → mismatch (eksik veri)
      notes: result.notes,
    },
    create: {
      daily_record_id: dailyRecordId,
      expected_total: result.expected_total,
      actual_total: result.actual_total,
      difference: result.difference,
      status: result.status === "match" ? "match" : "mismatch",
      notes: result.notes,
    },
  });
}
