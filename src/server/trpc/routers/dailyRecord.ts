import { zBelowVisa, zEqualMessage, zFloorMessage, zSalesMismatch } from "@/server/services/verification/z-floor";
import { corporatePurchaseTypeLabel } from "@/lib/zod-schemas/corporate-purchase";
import { TRPCError } from "@trpc/server";
import {
  assertPriorDaysLocked,
  closeDayNoSales,
  getOrCreateDailyRecord,
  loadNoSalesFacts,
  noSalesBlocker,
} from "@/server/services/daily-record";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { FX_META, buildFxLines, cashBreakdownText, cashTotalTry, parseFxLines } from "@/lib/fx-cash";
import { fxRatesForDay } from "@/server/services/fx-rates";
import { giftVoucherLockBlocker, giftVoucherSummaryMatch } from "@/server/services/gift-voucher/summary-match";
import { router, protectedProcedure } from "../trpc";
import {
  dailyRecordIdSchema,
  setReportedCashSchema,
  setGiftVoucherSchema,
  setMaviGiftVoucherSchema,
  setCumulativePrevSchema,
} from "@/lib/zod-schemas/verification";
import { withAudit, withAuditProtected } from "../middleware/audit";
import { assertCanAccessStore, isAdmin } from "@/lib/auth/permissions";
import {
  computeDay,
  persistVerification,
} from "@/server/services/verification/compute";
import { computeNebimDaySummary } from "@/server/services/nebim/day-summary";
import { computeOptimumShare } from "@/server/services/verification/optimum-share";
import { loadInvoiceNets, matchCorporateToInvoices, type CorporateNebimCheck } from "@/server/services/nebim/corporate-check";

const dailyAdmin = withAudit("DailyRecord");
// Kilitleme mağaza kullanıcılarına da açık — yetki kontrolü prosedürün içinde
// (assertCanAccessStore). Kilidi AÇMAK yalnız admin'de kalır.
const dailyScoped = withAuditProtected("DailyRecord");

export const dailyRecordRouter = router({
  /**
   * Compute verification + mark day approved+locked.
   * Anyone with store access can approve; lock prevents non-admin edits.
   * Mismatch days can still be approved (admin override) but the
   * Verification row records the difference.
   */
  /**
   * Sadece DOĞRULAMA — verification kaydı oluşturur, status'u 'approved' yapar.
   * Kilitlemez (locked değil) — müdür/admin /upload sayfasından kullanabilir.
   * Kilit için ayrı /verification sayfasında admin `approveAndLock` çağırır.
   */
  approve: dailyAdmin
    .input(dailyRecordIdSchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { id: input.id },
        include: { store_summary: true },
      });
      if (!dr) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, dr.store_id);

      if (!dr.store_summary) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Mağaza Özeti yüklenmeden gün onaylanamaz",
        });
      }
      if (dr.status === "locked") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün zaten kilitli — admin Doğrulama Sistemi'nden açabilir",
        });
      }

      const result = await computeDay(ctx.prisma, input.id);
      await persistVerification(ctx.prisma, input.id, result);

      return ctx.prisma.dailyRecord.update({
        where: { id: input.id },
        data: {
          status: "approved",
          approved_by: ctx.user.id,
          approved_at: new Date(),
        },
        include: { verification: true },
      });
    }),

  approveAndLock: dailyScoped
    .input(dailyRecordIdSchema)
    .mutation(async ({ ctx, input }) => {
      const lockInclude = {
        store_summary: true,
        dealer_daily_report: true,
        store: { include: { brand: true } },
        uploads: { select: { status: true } },
        z_reports: { select: { id: true } },
        manual_invoices: { select: { id: true } },
        pos_slips: { select: { upload: { select: { status: true } } } },
        cumulative_prev: {
          select: {
            store_summary: { select: { sales_total_try: true, loyalty_points_total_try: true } },
          },
        },
      } as const;
      let dr = await ctx.prisma.dailyRecord.findUnique({
        where: { id: input.id },
        include: lockInclude,
      });
      if (!dr) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, dr.store_id);
      // A merged group is locked through the day that holds its summary (the
      // last one). "Günü Kilitle" pressed on an earlier day of the group
      // means the same thing — it used to answer "özet yüklenmeden
      // onaylanamaz" although the group's summary was on file.
      if (dr.merge_group_id && !dr.store_summary) {
        const holder = await ctx.prisma.dailyRecord.findFirst({
          where: { merge_group_id: dr.merge_group_id, store_summary: { isNot: null } },
          include: lockInclude,
        });
        if (holder) dr = holder;
      }

      if (dr.status === "locked") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Bu gün zaten kilitli.",
        });
      }
      if (!dr.store_summary) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Mağaza Özeti yüklenmeden gün onaylanamaz",
        });
      }

      // Completeness — the button used to accept a day with a failed Z
      // upload and no POS slip at all. Admin may still force a lock.
      if (!isAdmin(ctx.user)) {
        const agg = dr.merge_group_id
          ? await ctx.prisma.dailyRecord.findMany({
              where: { merge_group_id: dr.merge_group_id },
              include: lockInclude,
            })
          : [dr];
        const inflight = agg.flatMap((r) => r.uploads).filter((u) =>
          u.status === "failed" || u.status === "pending" || u.status === "processing"
        );
        if (inflight.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Başarısız ya da hâlâ işlenen bir yükleme varken gün kilitlenemez. " +
              "Kırmızı satırı silin ya da \"Yeniden analiz et\" ile tekrar okutun.",
          });
        }
        const hasZ = agg.some((r) => r.z_reports.length > 0 || r.manual_invoices.length > 0);
        const posCount = agg
          .flatMap((r) => r.pos_slips)
          .filter((p) => p.upload.status === "parsed" || p.upload.status === "confirmed").length;
        if (!hasZ || posCount === 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Z raporu (ya da el faturası) ve en az bir POS fişi yüklenmeden gün kilitlenemez.",
          });
        }
      }

      // Fatura tutarı okumaları çelişti ve mağaza doğru tutarı henüz onaylamadı
      // (sahibi, 27.11.2026). Yanlış tutar kasaya girmesin diye gün bekler.
      if (!isAdmin(ctx.user)) {
        const unconfirmed = await ctx.prisma.upload.count({
          where: {
            type: "expense",
            status: { in: ["parsed", "confirmed"] },
            parsed_data_json: { path: ["amount_needs_review"], equals: true },
            daily_record: dr.merge_group_id ? { merge_group_id: dr.merge_group_id } : { id: dr.id },
          },
        });
        // Banka çeki: iki okuma tutmadı, yönetici çekteki tutarı henüz onaylamadı
        // (sahibi, 22.12.2026 — 18.140,00'lık çek 18.467,00 okunmuştu; tutar
        // mağazaya sorulmaz).
        const chequeUnconfirmed = await ctx.prisma.upload.count({
          where: {
            type: "cheque",
            status: { in: ["parsed", "confirmed"] },
            parsed_data_json: { path: ["amount_needs_review"], equals: true },
            daily_record: dr.merge_group_id ? { merge_group_id: dr.merge_group_id } : { id: dr.id },
          },
        });
        if (chequeUnconfirmed > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Tutarı yönetici onayı bekleyen banka çeki var: çekin tutarı iki okumada tutmadı. " +
              "Yöneticinize bildirin; tutarı o onayladıktan sonra günü kilitleyin.",
          });
        }
        if (unconfirmed > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Tutarı onay bekleyen fatura var: faturadaki tutar birkaç yerde farklı okundu. " +
              "Fatura kartındaki doğru tutara basın, sonra günü kilitleyin.",
          });
        }
      }

      // Döviz dekontu (GBP/EUR/USD): kasada kaç TL sayıldığı yazılmadan gün kapanmaz (29.11.2026).
      if (!isAdmin(ctx.user)) {
        const fxOpen = await ctx.prisma.upload.count({
          where: {
            type: "bank_receipt",
            status: { in: ["parsed", "confirmed"] },
            parsed_data_json: { path: ["fx_needs_try"], equals: true },
            daily_record: dr.merge_group_id ? { merge_group_id: dr.merge_group_id } : { id: dr.id },
          },
        });
        if (fxOpen > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Döviz (GBP/EUR/USD) dekontu var: kasada kaç TL olarak saydığınızı dekont kartına yazın, sonra günü kilitleyin.",
          });
        }
      }

      // A document flagged by the authenticity screening waits for an admin.
      // Until then only an admin can close the day.
      if (!isAdmin(ctx.user)) {
        const flagged = await ctx.prisma.upload.count({
          where: {
            authenticity_verdict: "suspicious",
            daily_record: dr.merge_group_id
              ? { merge_group_id: dr.merge_group_id }
              : { id: dr.id },
          },
        });
        if (flagged > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Bu günde yönetici incelemesi bekleyen bir belge var. İnceleme bitince gün kilitlenebilir.",
          });
        }
      }

      const brandLower = dr.store.brand.name.toLocaleLowerCase("tr");

      // Derimod: özette görünen barkodlu hediye çeki okutulmadan mağaza günü
      // kapatamaz (sahibi, 02.12.2026). Eski barkodsuz çek özete yansımaz, sayılmaz.
      // Marka adı "DERIMOD": Türkçe küçültmede "derımod" olur — yerelden bağımsız eşleştir.
      if (!isAdmin(ctx.user) && /derimod/i.test(dr.store.brand.name)) {
        const blocker = giftVoucherLockBlocker(
          await giftVoucherSummaryMatch(ctx.prisma, dr.store_id, dr.date.toISOString().slice(0, 10))
        );
        if (blocker) throw new TRPCError({ code: "BAD_REQUEST", message: blocker });
      }

      // ── 3. Aşama: SAP Bayi Raporu kontrolü (Mavi mağazalar için zorunlu) ──
      const isMaviBrand = brandLower.includes("mavi");
      if (isMaviBrand) {
        if (!dr.dealer_daily_report) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "3. Aşama eksik: Bayi Gün Sonu (SAP) yüklenmemiş. Mavi mağazalarda SAP raporu kontrolü zorunlu — yüklemeden gün kilitlenemez.",
          });
        }
        const TOL = 5;
        const sapNet = dr.dealer_daily_report.net_sales_try?.toNumber() ?? 0;
        const sapLoy = dr.dealer_daily_report.loyalty_try?.toNumber() ?? 0;
        // A cumulative day's summary includes the previous day; SAP is
        // always single-day — compare like the reconciliation engine does.
        const prevSum = dr.cumulative_prev?.store_summary ?? null;
        const sumNet =
          (dr.store_summary.sales_total_try?.toNumber() ?? 0) -
          (prevSum?.sales_total_try?.toNumber() ?? 0);
        const sumLoy =
          (dr.store_summary.loyalty_points_total_try?.toNumber() ?? 0) -
          (prevSum?.loyalty_points_total_try?.toNumber() ?? 0);
        const netDiff = sapNet - sumNet;
        const loyDiff = sapLoy - sumLoy;
        if (Math.abs(netDiff) > TOL || Math.abs(loyDiff) > TOL) {
          const fmt = (n: number) =>
            n.toLocaleString("tr-TR", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            });
          const parts: string[] = [];
          if (Math.abs(netDiff) > TOL) {
            parts.push(
              `Net Satış SAP=${fmt(sapNet)} ↔ Özet=${fmt(sumNet)} (fark ${fmt(netDiff)})`
            );
          }
          if (Math.abs(loyDiff) > TOL) {
            parts.push(
              `Kartuş SAP=${fmt(sapLoy)} ↔ Özet=${fmt(sumLoy)} (fark ${fmt(loyDiff)})`
            );
          }
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `3. Aşama uyumsuz: SAP Bayi Raporu Mağaza Özeti'nden farklı. ${parts.join(" · ")}. Manipülasyon riski — kilitleme reddedildi.`,
          });
        }
      }

      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);

      // Z may never be below the day's card sales (store staff; the admin
      // keeps an override and is asked to confirm in the UI).
      const zShort = zBelowVisa(result.rows);
      if (zShort && !isAdmin(ctx.user)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: zFloorMessage(zShort) });
      }
      // Yıl sonu (25–31 Aralık): Toplam Z günün satışına eşit olmalı. Mağaza
      // kapatamaz; yönetici, Visa kuralındaki gibi, onayla kapatabilir.
      if (!zShort && !isAdmin(ctx.user)) {
        const span = dr.merge_group_id
          ? await ctx.prisma.dayMergeGroup.findUnique({
              where: { id: dr.merge_group_id },
              select: { start_date: true, end_date: true },
            })
          : null;
        const dayIso = dr.date.toISOString().slice(0, 10);
        const zDiff = zSalesMismatch(
          result.rows,
          span?.start_date.toISOString().slice(0, 10) ?? dayIso,
          span?.end_date.toISOString().slice(0, 10) ?? dayIso
        );
        if (zDiff) throw new TRPCError({ code: "BAD_REQUEST", message: zEqualMessage(zDiff) });
      }

      const now = new Date();
      const locked = await ctx.prisma.dailyRecord.update({
        where: { id: dr.id },
        data: {
          status: "locked",
          approved_by: ctx.user.id,
          approved_at: now,
          locked_at: now,
        },
        include: { verification: true },
      });
      // A merge group closes as one: the summary lives on its last day and
      // the earlier days have no summary of their own to lock with.
      if (dr.merge_group_id) {
        await ctx.prisma.dailyRecord.updateMany({
          where: { merge_group_id: dr.merge_group_id, status: { not: "locked" } },
          data: { status: "locked", approved_by: ctx.user.id, approved_at: now, locked_at: now },
        });
      }
      return locked;
    }),

  /**
   * SATIŞ OLMADI — mağaza açıktı ama gün boyu hiç satış yapılmadı. Belge
   * istenmez; gün 0,00 ile kapanır ve kilitlenir (sahibi, 10.11.2026).
   * Mağaza kullanıcısına da açık; kilidi açmak (ve işareti kaldırmak) yöneticide.
   */
  closeNoSales: dailyScoped
    .input(setReportedCashSchema.pick({ store_id: true, date: true }))
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      await assertPriorDaysLocked(ctx.prisma, ctx.user, input.store_id, input.date);
      return closeDayNoSales(ctx.prisma, ctx.user.id, input.store_id, input.date);
    }),

  /**
   * Gün uzlaşması özeti — /upload sayfasında "Gün Uzlaşması" panelinde
   * kullanılır. Hangi belgeler var, hangileri eksik, mutabakat durumu
   * (yapılabiliyorsa) ve müdür kasa sayım tespiti.
   */
  reconciliation: protectedProcedure
    .input(setReportedCashSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        include: {
          uploads: { select: { id: true, type: true, status: true } },
          store_summary: true,
          approved_by_user: { select: { full_name: true } },
          z_reports: { select: { id: true } },
          pos_slips: {
            select: {
              id: true,
              upload: { select: { status: true } },
            },
          },
          bank_receipts: { select: { id: true } },
          cheques: { select: { id: true, amount_try: true } },
          manual_invoices: { select: { id: true, amount_try: true } },
          expenses: { select: { id: true } },
          cash_advances: { select: { id: true } },
          merge_group: {
            include: {
              daily_records: {
                orderBy: { date: "asc" },
                select: { id: true, date: true, merge_index: true },
              },
            },
          },
          cumulative_prev: {
            select: { date: true, store_summary: { select: { id: true } } },
          },
        },
      });

      if (!dr) {
        const facts = await loadNoSalesFacts(ctx.prisma, input.store_id, input.date);
        return {
          exists: false,
          no_sales: false,
          can_close_no_sales: noSalesBlocker(facts) === null,
          status: "empty" as const,
          has_z: false,
          has_z_report: false,
          has_manual_invoice: false,
          has_summary: false,
          pos_count: 0,
          has_reported_cash: false,
          has_bank_receipt: false,
          has_gift_voucher: false,
          has_cheque: false,
          cheque_total: 0,
          has_expenses: false,
          gift_voucher_total: 0,
          requires_cash_proof: false,
          manual_invoice_count: 0,
          failed_count: 0,
          daily_record_status: null,
          daily_record_id: null,
          reconciliation_notes: null,
          reconciliation_notes_at: null,
          merge: null,
          verification: null,
          nebim_summary: null,
          optimum: null,
        };
      }

      // Gün birleşmesi: grup varsa checklist flag'leri TÜM günler boyunca.
      // Mağaza özeti grubun son gününde olur; uzlaşma o gün üzerinden hesaplanır.
      const groupRecords = dr.merge_group_id
        ? await ctx.prisma.dailyRecord.findMany({
            where: { merge_group_id: dr.merge_group_id },
            orderBy: { date: "asc" },
            include: {
              store_summary: true,
              z_reports: { select: { id: true } },
              pos_slips: {
                select: { id: true, upload: { select: { status: true } } },
              },
              bank_receipts: { select: { id: true } },
              cheques: { select: { id: true, amount_try: true } },
              manual_invoices: { select: { id: true } },
              expenses: { select: { id: true } },
              cash_advances: { select: { id: true } },
            },
          })
        : null;

      // Agregasyon kaynağı: grup varsa tüm günler, yoksa sadece bu gün.
      const agg = groupRecords ?? [dr];

      // "Z" = Z raporu fişi VEYA el faturası (ya da ikisi). Toplam Z = ikisinin toplamı.
      const hasZReport = agg.some((r) => r.z_reports.length > 0);
      const hasManualInvoice = agg.some((r) => r.manual_invoices.length > 0);
      const hasZ = hasZReport || hasManualInvoice;
      // Özet: grup varsa son günde (herhangi biri dolu), tek günde kendi günü
      const summaryRec = agg.find((r) => r.store_summary !== null);
      const hasSummary = !!summaryRec;
      const posCount = agg
        .flatMap((r) => r.pos_slips)
        .filter(
          (p) => p.upload.status === "parsed" || p.upload.status === "confirmed"
        ).length;
      const hasReportedCash = agg.some((r) => r.reported_cash_try !== null);
      // Dekont nakit kaynağı sayılır mı? Havale ayrı kalem ise sayılmaz.
      const summaryWire =
        summaryRec?.store_summary?.wire_transfer_total_try?.toNumber() ?? 0;
      const wireIsSeparate = summaryWire > 5;
      const hasBankReceipt =
        agg.some((r) => r.bank_receipts.length > 0) && !wireIsSeparate;
      // Banka çeki de nakit kaynağıdır (sahibi, 14.11.2026).
      const chequeTotal = agg
        .flatMap((r) => r.cheques)
        .reduce((s, c) => s + (c.amount_try?.toNumber() ?? 0), 0);
      const hasCheque = chequeTotal > 0;
      const giftVoucherTotal = agg.reduce(
        (s, r) => s + (r.gift_voucher_try?.toNumber() ?? 0),
        0
      );
      const hasGiftVoucher = giftVoucherTotal > 0;
      const hasExpenses = agg.some(
        (r) => r.expenses.length > 0 || r.cash_advances.length > 0
      );
      const failedCount = dr.uploads.filter((u) => u.status === "failed").length;
      // Mağaza özeti nakit > 0 ise dekont/sayım gerekli; 0 ise POS-only gün, gerekmez
      const cashSales =
        summaryRec?.store_summary?.cash_sales_try?.toNumber() ?? 0;
      const requiresCashProof = hasSummary && cashSales > 0.01;

      // Mutabakat — özetin bulunduğu gün üzerinden (merge'de son gün).
      // computeDay merge-aware: grup varsa tüm günleri toplar.
      const computeRecordId = summaryRec?.id ?? dr.id;
      const verification = hasSummary
        ? await computeDay(ctx.prisma, computeRecordId)
        : null;

      // NEBİM canlı server karşılaştırması (3. kontrol — Derimod). Varsa hesapla.
      const nebimSummary = await computeNebimDaySummary(ctx.prisma, dr.id);
      // Optimum payı (sahibi, 29.10.2026): Yapı Kredi + Koopbank gün sonları
      // diğer bankaları geçmeli; geçmiyorsa kapatmadan önce uyarı (engel değil).
      const optimum = await computeOptimumShare(ctx.prisma, dr.id);

      let status:
        | "empty"
        | "incomplete"
        | "ready"
        | "match"
        | "mismatch"
        | "locked"
        | "error";
      // Özette nakit > 0 ise nakit kaynağı (sayım/dekont/hediye/masraf) zorunlu
      const cashSourceMissing =
        requiresCashProof &&
        !hasReportedCash &&
        !hasBankReceipt &&
        !hasGiftVoucher &&
        !hasCheque &&
        !hasExpenses;

      if (dr.status === "locked") status = "locked";
      else if (failedCount > 0) status = "error";
      else if (!hasSummary || !hasZ || posCount === 0 || cashSourceMissing)
        status = "incomplete";
      else if (!verification) status = "ready";
      else if (verification.status === "match") status = "match";
      else status = "mismatch";

      // "Satış olmadı" tuşu yalnız içi boş, açık günde sunulur (kuralın
      // tamamı sunucuda: noSalesBlocker).
      const canCloseNoSales =
        dr.status !== "locked" && !hasSummary && !hasZ && posCount === 0
          ? noSalesBlocker(await loadNoSalesFacts(ctx.prisma, input.store_id, input.date)) === null
          : false;

      return {
        exists: true,
        no_sales: dr.no_sales,
        can_close_no_sales: canCloseNoSales,
        status,
        has_z: hasZ,
        has_z_report: hasZReport,
        has_manual_invoice: hasManualInvoice,
        has_summary: hasSummary,
        pos_count: posCount,
        has_reported_cash: hasReportedCash,
        has_bank_receipt: hasBankReceipt,
        has_gift_voucher: hasGiftVoucher,
        has_cheque: hasCheque,
        cheque_total: chequeTotal,
        has_expenses: hasExpenses,
        gift_voucher_total: giftVoucherTotal,
        requires_cash_proof: requiresCashProof,
        manual_invoice_count: dr.manual_invoices.length,
        failed_count: failedCount,
        daily_record_status: dr.status,
        daily_record_id: dr.id,
        // Kilit izi — panelde "kim, ne zaman kilitledi" gösterilir
        locked_at: dr.locked_at,
        locked_by_name: dr.approved_by_user?.full_name ?? null,
        reconciliation_notes: dr.reconciliation_notes,
        reconciliation_notes_at: dr.reconciliation_notes_at,
        nebim_summary: nebimSummary,
        optimum,
        // Gün birleşmesi bağlamı (varsa) — panel grup bilgisini gösterir
        merge: dr.merge_group
          ? {
              group_id: dr.merge_group.id,
              start_date: dr.merge_group.start_date.toISOString().slice(0, 10),
              end_date: dr.merge_group.end_date.toISOString().slice(0, 10),
              day_count: dr.merge_group.daily_records.length,
              this_index: dr.merge_index ?? null,
              is_last_day: summaryRec?.id === dr.id || dr.merge_index === dr.merge_group.daily_records.length,
            }
          : null,
        // Kümülatif kasa birleşmesi (Mavi) — özet bu günden önceki günü içerir
        cumulative: dr.cumulative_prev_id
          ? {
              prev_date:
                dr.cumulative_prev?.date.toISOString().slice(0, 10) ?? null,
              prev_has_summary: !!dr.cumulative_prev?.store_summary,
            }
          : null,
        verification: verification
          ? {
              status: verification.status,
              z_floor: zBelowVisa(verification.rows),
              z_equal: zSalesMismatch(
                verification.rows,
                dr.merge_group?.start_date.toISOString().slice(0, 10) ?? dr.date.toISOString().slice(0, 10),
                dr.merge_group?.end_date.toISOString().slice(0, 10) ?? dr.date.toISOString().slice(0, 10)
              ),
              expected_total: verification.expected_total,
              actual_total: verification.actual_total,
              difference: verification.difference,
              notes: verification.notes,
              rows: verification.rows,
            }
          : null,
      };
    }),

  /**
   * Everything the store TYPED IN for the day (no file): the cash count,
   * gift vouchers, hand invoices, cash advances, corporate purchases
   * without a receipt. Listed under "Bu güne ait yüklemeler" next to the
   * uploads, so the staff see in one place what they entered (owner,
   * 29.09.2026: these only showed as a small line under each form).
   */
  entriesForStoreDate: protectedProcedure
    .input(setReportedCashSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const day = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: day } },
        select: {
          id: true,
          reported_cash_try: true,
          reported_cash_tl: true,
          reported_cash_fx: true,
          reported_cash_note: true,
          reported_cash_at: true,
          gift_voucher_try: true,
          gift_voucher_note: true,
          gift_voucher_at: true,
          mavi_gift_voucher_try: true,
          mavi_gift_voucher_note: true,
          mavi_gift_voucher_at: true,
          cash_advances: {
            orderBy: { created_at: "desc" },
            include: { employee: { select: { full_name: true, email: true } } },
          },
          manual_invoices: {
            orderBy: { created_at: "desc" },
            include: { created_by_user: { select: { full_name: true, email: true } } },
          },
          corporate_purchases: { where: { upload_id: null }, orderBy: { created_at: "desc" } },
          store: { select: { brand: { select: { name: true } } } },
        },
      });
      if (!dr) return [];
      type Entry = {
        id: string;
        kind:
          | "daily_cash"
          | "gift_voucher"
          | "mavi_gift_voucher"
          | "cash_advance"
          | "manual_invoice"
          | "corporate_purchase";
        amount_try: number;
        note: string | null;
        /** Günlük nakit dövizliyse dökümü: "TL … · 100,00 € × 55,00 = 5.500,00 ₺" */
        detail?: string | null;
        /** Derimod kurumsal/yönetim alışverişi: NEBİM fişiyle karşılaştırma (Mavi'de yok) */
        nebim?: CorporateNebimCheck | null;
        who: string | null;
        at: Date;
      };
      const out: Entry[] = [];
      if (dr.reported_cash_try !== null) {
        out.push({
          id: `cash-${dr.id}`,
          kind: "daily_cash",
          amount_try: dr.reported_cash_try.toNumber(),
          note: dr.reported_cash_note,
          detail: cashBreakdownText(
            dr.reported_cash_tl != null ? dr.reported_cash_tl.toNumber() : null,
            parseFxLines(dr.reported_cash_fx)
          ),
          who: null,
          at: dr.reported_cash_at ?? day,
        });
      }
      if (dr.gift_voucher_try !== null) {
        out.push({
          id: `gift-${dr.id}`,
          kind: "gift_voucher",
          amount_try: dr.gift_voucher_try.toNumber(),
          note: dr.gift_voucher_note,
          who: null,
          at: dr.gift_voucher_at ?? day,
        });
      }
      if (dr.mavi_gift_voucher_try !== null) {
        out.push({
          id: `mavigift-${dr.id}`,
          kind: "mavi_gift_voucher",
          amount_try: dr.mavi_gift_voucher_try.toNumber(),
          note: dr.mavi_gift_voucher_note,
          who: null,
          at: dr.mavi_gift_voucher_at ?? day,
        });
      }
      for (const a of dr.cash_advances) {
        out.push({
          id: `adv-${a.id}`,
          kind: "cash_advance",
          amount_try: a.amount_try.toNumber(),
          note: [a.category, a.description].filter(Boolean).join(" · ") || null,
          who: a.employee?.full_name ?? a.employee?.email ?? a.staff_name ?? null,
          at: a.created_at,
        });
      }
      for (const m of dr.manual_invoices) {
        out.push({
          id: `inv-${m.id}`,
          kind: "manual_invoice",
          amount_try: m.amount_try.toNumber(),
          note: [m.invoice_no ? `No ${m.invoice_no}` : null, m.description].filter(Boolean).join(" · ") || null,
          who: m.created_by_user.full_name ?? m.created_by_user.email,
          at: m.created_at,
        });
      }
      // Derimod: fiş fotoğrafı istenmez, satış NEBİM'den gelir → elle girilen tutar
      // o günün fişleriyle (isim + net toplam) karşılaştırılır (sahibi, 17.10.2026).
      const isDerimod = /derimod/i.test(dr.store.brand.name);
      const nets = isDerimod && dr.corporate_purchases.length > 0 ? await loadInvoiceNets(ctx.prisma, input.store_id, day) : null;
      for (const c of dr.corporate_purchases) {
        out.push({
          id: `corp-${c.id}`,
          kind: "corporate_purchase",
          amount_try: c.amount_try.toNumber(),
          note: [corporatePurchaseTypeLabel(c.type), c.person_name, c.company_name ? `(${c.company_name})` : null, c.gift_recipient_name ? `hediye: ${c.gift_recipient_name}` : null, c.type === "staff_premium" ? "prim karşılığı" : c.is_paid ? "ödendi" : "borç"].filter(Boolean).join(" · "),
          who: null,
          at: c.created_at,
          nebim: nets ? matchCorporateToInvoices({ person_name: c.person_name, company_name: c.company_name, amount_try: c.amount_try.toNumber(), gift_recipient_name: c.gift_recipient_name }, nets) : null,
        });
      }
      return out.sort((a, b) => b.at.getTime() - a.at.getTime());
    }),

  /** Mevcut müdür nakit girişini oku (form'u doldurmak için). */
  getReportedCash: protectedProcedure
    .input(setReportedCashSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        select: {
          reported_cash_try: true,
          reported_cash_tl: true,
          reported_cash_fx: true,
          reported_cash_note: true,
          reported_cash_at: true,
        },
      });
      if (!dr) return null;
      return { ...dr, reported_cash_fx: parseFxLines(dr.reported_cash_fx) };
    }),

  /**
   * Mutabakat farkı için müdür/admin notu kaydet.
   * Fark varsa açıklama, müşteri fazla ödedi vb. Kilitli günler hariç
   * herkes (mağaza yetkisi olan) güncelleyebilir.
   */
  saveReconciliationNotes: protectedProcedure
    .input(
      z.object({
        store_id: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        notes: z.string().max(1000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);

      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: dateObj } },
        select: { id: true, status: true },
      });
      if (!dr) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Bu gün için kayıt bulunamadı — önce belge yükleyin",
        });
      }
      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli — sadece admin not güncelleyebilir",
        });
      }

      const trimmed = input.notes.trim();
      return ctx.prisma.dailyRecord.update({
        where: { id: dr.id },
        data: {
          reconciliation_notes: trimmed.length > 0 ? trimmed : null,
          reconciliation_notes_by: ctx.user.id,
          reconciliation_notes_at: new Date(),
        },
        select: {
          id: true,
          reconciliation_notes: true,
          reconciliation_notes_at: true,
        },
      });
    }),

  /**
   * Müdür/admin'in günü kapatırken elden saydığı nakit toplamını kaydet.
   * StoreSummary.cash_sales ile karşılaştırılır — fark çıkarsa kasa
   * eksikliği/fazlalığı uyarısı verilir.
   */
  setReportedCash: protectedProcedure
    .input(setReportedCashSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      // Önceki günler kilitlenmeden yeni güne kayıt girilemez.
      await assertPriorDaysLocked(
        ctx.prisma,
        ctx.user,
        input.store_id,
        input.date
      );
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      // Locked day: refuse BEFORE writing (the old order saved the value
      // and then threw, changing a closed day's evidence).
      {
        const cur = await ctx.prisma.dailyRecord.findUnique({
          where: { store_id_date: { store_id: input.store_id, date: dateObj } },
          select: { status: true },
        });
        if (cur?.status === "locked" && !isAdmin(ctx.user)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
        }
      }

      // DÖVİZ (sahibi, 02.12.2026): Euro / Sterlin adedi günün ŞİRKET ALIŞ KURUYLA
      // TL'ye çevrilir; `reported_cash_try` = TL + Σ döviz karşılığı (toplam).
      // Kur istemciden alınmaz — sunucu tablodan okur ve kayda damgalar.
      const wantsFx = (input.fx ?? []).some((f) => f.amount > 0);
      const { lines: fxLines, missing } = buildFxLines(
        input.fx ?? [],
        wantsFx ? await fxRatesForDay(ctx.prisma, input.date) : []
      );
      if (missing.length > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${missing.map((c) => FX_META[c].label).join(", ")} için bu tarihte şirket alış kuru tanımlı değil. Kuru yönetici girer; o zamana kadar yalnız TL yazın.`,
        });
      }
      const cash = {
        reported_cash_try: cashTotalTry(input.amount, fxLines),
        reported_cash_tl: input.amount,
        reported_cash_fx: fxLines.length > 0 ? (fxLines as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        reported_cash_note: input.note ?? null,
        reported_cash_at: new Date(),
      };

      // DailyRecord yoksa oluştur (lazy)
      const dr = await ctx.prisma.dailyRecord.upsert({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        create: { store_id: input.store_id, date: dateObj, status: "draft", ...cash },
        update: cash,
      });

      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin değiştirebilir",
        });
      }
      return dr;
    }),

  /** Mevcut hediye çeki girişini oku. */
  getGiftVoucher: protectedProcedure
    .input(setGiftVoucherSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        select: {
          gift_voucher_try: true,
          gift_voucher_note: true,
          gift_voucher_at: true,
        },
      });
      return dr;
    }),

  /**
   * Gün için hediye çeki toplamı (manuel giriş — kullanıcı dosya yüklemez).
   * Nakit denkleminde: hediye + masraf + (sayım + dekont) = StoreSummary.cash_sales
   */
  setGiftVoucher: protectedProcedure
    .input(setGiftVoucherSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      // Önceki günler kilitlenmeden yeni güne kayıt girilemez.
      await assertPriorDaysLocked(
        ctx.prisma,
        ctx.user,
        input.store_id,
        input.date
      );
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      // Locked day: refuse BEFORE writing (the old order saved the value
      // and then threw, changing a closed day's evidence).
      {
        const cur = await ctx.prisma.dailyRecord.findUnique({
          where: { store_id_date: { store_id: input.store_id, date: dateObj } },
          select: { status: true },
        });
        if (cur?.status === "locked" && !isAdmin(ctx.user)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
        }
      }

      const dr = await ctx.prisma.dailyRecord.upsert({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        create: {
          store_id: input.store_id,
          date: dateObj,
          status: "draft",
          gift_voucher_try: input.amount,
          gift_voucher_note: input.note ?? null,
          gift_voucher_at: new Date(),
        },
        update: {
          gift_voucher_try: input.amount,
          gift_voucher_note: input.note ?? null,
          gift_voucher_at: new Date(),
        },
      });

      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin değiştirebilir",
        });
      }
      return dr;
    }),

  /** Mevcut Mavi Hediye Çeki girişini oku (Derimod). */
  getMaviGiftVoucher: protectedProcedure
    .input(setMaviGiftVoucherSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        select: {
          mavi_gift_voucher_try: true,
          mavi_gift_voucher_note: true,
          mavi_gift_voucher_at: true,
        },
      });
      return dr;
    }),

  /**
   * Mavi Hediye Çeki (Derimod'da kullanılan) — kasa ile alakasız, istatistik.
   * Mavi'de yüksek alışveriş yapan müşterilere verilen, Derimod'da kullanılan
   * hediye çekleri. Gün başına manuel toplam tutar.
   */
  setMaviGiftVoucher: protectedProcedure
    .input(setMaviGiftVoucherSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      // Önceki günler kilitlenmeden yeni güne kayıt girilemez.
      await assertPriorDaysLocked(
        ctx.prisma,
        ctx.user,
        input.store_id,
        input.date
      );
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      // Locked day: refuse BEFORE writing (the old order saved the value
      // and then threw, changing a closed day's evidence).
      {
        const cur = await ctx.prisma.dailyRecord.findUnique({
          where: { store_id_date: { store_id: input.store_id, date: dateObj } },
          select: { status: true },
        });
        if (cur?.status === "locked" && !isAdmin(ctx.user)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
        }
      }

      const dr = await ctx.prisma.dailyRecord.upsert({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        create: {
          store_id: input.store_id,
          date: dateObj,
          status: "draft",
          mavi_gift_voucher_try: input.amount,
          mavi_gift_voucher_note: input.note ?? null,
          mavi_gift_voucher_at: new Date(),
        },
        update: {
          mavi_gift_voucher_try: input.amount,
          mavi_gift_voucher_note: input.note ?? null,
          mavi_gift_voucher_at: new Date(),
        },
      });

      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin değiştirebilir",
        });
      }
      return dr;
    }),

  /** Mevcut kümülatif kasa birleşmesi bağlamını oku (Mavi). */
  getCumulativePrev: protectedProcedure
    .input(setCumulativePrevSchema.pick({ store_id: true, date: true }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: dateObj } },
        select: {
          cumulative_prev_id: true,
          cumulative_prev: { select: { date: true } },
        },
      });
      if (!dr?.cumulative_prev_id) return null;
      return {
        prev_id: dr.cumulative_prev_id,
        prev_date: dr.cumulative_prev?.date.toISOString().slice(0, 10) ?? null,
      };
    }),

  /**
   * Kümülatif kasa birleşmesi ayarla (Mavi). Bu günün özeti kümülatiftir
   * (önceki günün satışlarını da içerir). Gerçek bugün = bu özet − önceki gün
   * özeti. prev_date önceki bir gün olmalı ve mağaza özeti yüklenmiş olmalı.
   */
  setCumulativePrev: protectedProcedure
    .input(setCumulativePrevSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      if (input.prev_date >= input.date) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Birleşilen gün, bu günden ÖNCE olmalı.",
        });
      }
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      // Locked day: refuse BEFORE writing (the old order saved the value
      // and then threw, changing a closed day's evidence).
      {
        const cur = await ctx.prisma.dailyRecord.findUnique({
          where: { store_id_date: { store_id: input.store_id, date: dateObj } },
          select: { status: true },
        });
        if (cur?.status === "locked" && !isAdmin(ctx.user)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
        }
      }
      const prevObj = new Date(`${input.prev_date}T00:00:00.000Z`);

      const prev = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: prevObj } },
        include: { store_summary: { select: { id: true, sales_total_try: true } } },
      });
      if (!prev || !prev.store_summary) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${input.prev_date} için mağaza özeti bulunamadı. Önce o günü (mağaza özetiyle) yükleyin.`,
        });
      }

      // Bu günü oluştur/güncelle, cumulative_prev'i bağla
      const dr = await ctx.prisma.dailyRecord.upsert({
        where: {
          store_id_date: { store_id: input.store_id, date: dateObj },
        },
        create: {
          store_id: input.store_id,
          date: dateObj,
          status: "draft",
          cumulative_prev_id: prev.id,
        },
        update: { cumulative_prev_id: prev.id },
      });
      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin değiştirebilir",
        });
      }
      return dr;
    }),

  /** Kümülatif kasa birleşmesini kaldır (Mavi). */
  clearCumulativePrev: protectedProcedure
    .input(setCumulativePrevSchema.pick({ store_id: true, date: true }))
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: dateObj } },
        select: { id: true, status: true },
      });
      if (!dr) return { ok: true };
      if (dr.status === "locked" && !isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin değiştirebilir",
        });
      }
      await ctx.prisma.dailyRecord.update({
        where: { id: dr.id },
        data: { cumulative_prev_id: null },
      });
      return { ok: true };
    }),

  /** Unlock a locked day. Admin only. */
  unlock: dailyAdmin
    .input(dailyRecordIdSchema)
    .mutation(async ({ ctx, input }) => {
      if (!isAdmin(ctx.user)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Sadece admin kilidi açabilir",
        });
      }
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { id: input.id },
      });
      if (!dr) throw new TRPCError({ code: "NOT_FOUND" });
      const open = {
        status: "draft" as const,
        approved_by: null,
        approved_at: null,
        locked_at: null,
        // "Satış olmadı" kapanışı kilitle birlikte kalkar: gün yeniden boş taslaktır.
        no_sales: false,
      };
      // Locking closes every day of a merge group together; opening only one
      // of them would leave the siblings refusing the documents that belong
      // to the same reconciliation.
      if (dr.merge_group_id) {
        await ctx.prisma.dailyRecord.updateMany({
          where: { merge_group_id: dr.merge_group_id, status: "locked" },
          data: open,
        });
      }
      return ctx.prisma.dailyRecord.update({ where: { id: input.id }, data: open });
    }),

  /**
   * YÖNETİCİ: belgesiz kilit (sahibi, 01.12.2026 — Derimod Mağusa 24–26.11
   * "kilitle ki diğer günleri girebilsinler"). Mağaza özeti / belge olmadan
   * günü kapatır; gün yoksa açılır. Mutabakat yapılmaz, neden zorunlu ve
   * günün mutabakat notuna yazılır. Kilidi açmak için olağan "unlock".
   */
  lockWithoutDocuments: dailyAdmin
    .input(
      z.object({
        store_id: z.string().uuid(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        note: z.string().trim().min(5, "Nedenini yazın").max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!isAdmin(ctx.user)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Sadece yönetici belgesiz kilitleyebilir" });
      }
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      if (dr.status === "locked") return dr;
      if (dr.merge_group_id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Gün bir birleşmenin içinde — birleşmeyle birlikte kilitlenir." });
      }
      const now = new Date();
      const by = ctx.user.full_name ?? ctx.user.email;
      const locked = await ctx.prisma.dailyRecord.update({
        where: { id: dr.id },
        data: {
          status: "locked",
          approved_by: ctx.user.id,
          approved_at: now,
          locked_at: now,
          reconciliation_notes: [dr.reconciliation_notes, `Yönetici kilidi — belgesiz (${by}): ${input.note}`].filter(Boolean).join("\n"),
          reconciliation_notes_at: now,
          reconciliation_notes_by: ctx.user.id,
        },
      });
      // Rakamları elle girilmiş gün (elle özet + sayım, 15.12.2026): kilitlenirken
      // doğrulama son haliyle kaydedilir — sayım ve peşin ödeme girişleri kaydı
      // yenilemez, kilit de yenilemezse analizler eski farkı gösterir.
      const hasSummary = await ctx.prisma.storeSummary.findUnique({ where: { daily_record_id: dr.id }, select: { id: true } });
      if (hasSummary) {
        const result = await computeDay(ctx.prisma, dr.id);
        await persistVerification(ctx.prisma, dr.id, result);
      }
      return locked;
    }),
});
