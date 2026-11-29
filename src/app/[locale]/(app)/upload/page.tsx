"use client";

import { useState } from "react";
import {
  Receipt,
  FileText,
  Building,
  Calculator,
  ShieldCheck,
  CalendarRange,
  CalendarDays,
  ScrollText,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { PageHeader } from "@/components/shared/page-header";
import {
  UploadSelectors,
  type UploadSelection,
} from "@/components/upload/upload-selectors";
import { UploadCard } from "@/components/upload/upload-card";
import { CashAdvanceCard } from "@/components/upload/cash-advance-card";
import { CorporatePurchaseCard } from "@/components/upload/corporate-purchase-card";
import { DailyCashCard } from "@/components/upload/daily-cash-card";
import { ManualInvoiceCard } from "@/components/upload/manual-invoice-card";
import { MasrafFaturaCard } from "@/components/upload/masraf-fatura-card";
import { GiftVoucherCard } from "@/components/upload/gift-voucher-card";
import { MaviGiftVoucherCard } from "@/components/upload/mavi-gift-voucher-card";
import { CumulativeMergeCard } from "@/components/upload/cumulative-merge-card";
import { HotelCardUpload } from "@/components/upload/hotel-card-upload";
import { PosFaultCard } from "@/components/upload/pos-fault-card";
import { StaffPayCard } from "@/components/upload/staff-pay-card";
import { UploadList } from "@/components/upload/upload-list";
import { ReconciliationPanel } from "@/components/upload/reconciliation-panel";
import { MergeWizard } from "@/components/upload/merge-wizard";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export default function UploadPage() {
  const [sel, setSel] = useState<UploadSelection>({
    brandId: "",
    storeId: "",
    date: todayIso(),
  });
  // "single" = normal tek gün; "merge" = gün birleşmesi sihirbazı (Derimod)
  const [mode, setMode] = useState<"single" | "merge">("single");

  const { data: me } = trpc.user.me.useQuery();
  const isAdmin = me?.role === "admin";

  // Seçili marka Derimod mu? (Mavi Hediye Çeki kartı sadece Derimod'da görünür)
  const { data: brands } = trpc.brand.list.useQuery();
  const selectedBrand = brands?.find((b) => b.id === sel.brandId);
  const isDerimod =
    !!selectedBrand &&
    selectedBrand.name
      .toLocaleLowerCase("tr")
      .replace(/ı/g, "i")
      .includes("derimod");
  const isMavi =
    !!selectedBrand &&
    selectedBrand.name.toLocaleLowerCase("tr").replace(/ı/g, "i").includes("mavi");

  // An unfinished merge group must be visible from "Tek Gün" too: that is
  // where the manager lands after a reload, and where the lock gate then
  // refuses the next day.
  const openMerge = trpc.mergeGroup.getOpenForStore.useQuery(
    { store_id: sel.storeId },
    { enabled: (isDerimod || isMavi) && !!sel.storeId }
  );
  const fmtTr = (d: string | Date) =>
    new Date(d).toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });

  return (
    <div>
      <PageHeader
        title="Yükle ve Analiz Et"
        description="Marka, mağaza ve gün seçimi yaparak gün sonu belgelerini yükleyin."
      />

      <UploadSelectors value={sel} onChange={setSel} />

      {/* Mod seçimi — Gün Birleşmesi sadece Derimod'da */}
      {isDerimod && sel.storeId ? (
        <div className="mb-6 inline-flex items-center gap-1 rounded-xl border border-border bg-card p-1">
          <button
            type="button"
            onClick={() => setMode("single")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === "single"
                ? "bg-violet-600 text-white"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" />
            Tek Gün
          </button>
          <button
            type="button"
            onClick={() => setMode("merge")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === "merge"
                ? "bg-violet-600 text-white"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <CalendarRange className="h-3.5 w-3.5" />
            Gün Birleşmesi
          </button>
        </div>
      ) : null}

      {isDerimod && sel.storeId && mode === "single" && openMerge.data ? (
        <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-violet-300 bg-violet-50 px-4 py-3 text-sm text-violet-900">
          <span>
            <span className="font-semibold">
              {fmtTr(openMerge.data.start_date)} – {fmtTr(openMerge.data.end_date)} gün birleşmesi açık.
            </span>{" "}
            Yeni güne geçmeden önce son güne ({fmtTr(openMerge.data.end_date)}) mağaza özetini yükleyip
            &quot;Günü Kilitle&quot; deyin; birleşmenin tüm günleri birlikte kilitlenir.
          </span>
          <button
            type="button"
            onClick={() => setMode("merge")}
            className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700"
          >
            Birleşmeye devam et
          </button>
        </div>
      ) : null}

      {/* Mavi: birlikte kapatılacak günler (Kasa Birleşmesi kartından) —
          sihirbaz yok, her gün kendi sayfasında; buradan günler arası geçilir. */}
      {isMavi && sel.storeId && openMerge.data ? (
        <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-orange-300 bg-orange-50 px-4 py-3 text-sm text-orange-900">
          <span className="min-w-0 flex-1 basis-80">
            <span className="font-semibold">
              {fmtTr(openMerge.data.start_date)} – {fmtTr(openMerge.data.end_date)} birlikte kapatılacak (kasa birleşmesi).
            </span>{" "}
            Her günün fişini, Z raporunu ve nakdini kendi gününe girin; mağaza özeti ve bayi gün sonu dosyası son güne (
            {fmtTr(openMerge.data.end_date)}) yüklenir. Son günde &quot;Günü Kilitle&quot; günlerin hepsini birlikte kilitler.
          </span>
          <span className="flex flex-wrap gap-1.5">
            {openMerge.data.daily_records.map((d, i) => {
              const iso = new Date(d.date).toISOString().slice(0, 10);
              const isLast = i === openMerge.data!.daily_records.length - 1;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSel({ ...sel, date: iso })}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    iso === sel.date ? "bg-orange-600 text-white" : "bg-white text-orange-800 ring-1 ring-orange-300 hover:bg-orange-100"
                  }`}
                >
                  {fmtTr(d.date)}
                  {isLast ? " · özet" : ""}
                </button>
              );
            })}
          </span>
        </div>
      ) : null}

      {isDerimod && sel.storeId && mode === "merge" ? (
        <MergeWizard storeId={sel.storeId} isAdmin={isAdmin} />
      ) : (
      <>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <UploadCard
          type="z_report"
          label="Z Raporu"
          icon={Calculator}
          iconBg="bg-cyan-50"
          iconColor="text-cyan-600"
          storeId={sel.storeId}
          date={sel.date}
        />
        <UploadCard
          type="pos_slip"
          label="POS Fişi"
          icon={Receipt}
          iconBg="bg-purple-50"
          iconColor="text-purple-600"
          storeId={sel.storeId}
          date={sel.date}
          multiple
        />
        <UploadCard
          type="store_summary"
          label="Mağaza Özeti"
          icon={FileText}
          iconBg="bg-amber-50"
          iconColor="text-amber-600"
          storeId={sel.storeId}
          date={sel.date}
        />
        <UploadCard
          type="bank_receipt"
          label="İban Dekontu"
          icon={Building}
          iconBg="bg-blue-50"
          iconColor="text-blue-600"
          storeId={sel.storeId}
          date={sel.date}
        />
        <UploadCard
          type="cheque"
          label="Banka Çeki"
          icon={ScrollText}
          iconBg="bg-teal-50"
          iconColor="text-teal-600"
          storeId={sel.storeId}
          date={sel.date}
          multiple
        />
        <DailyCashCard storeId={sel.storeId} date={sel.date} />
        <GiftVoucherCard storeId={sel.storeId} date={sel.date} />
        <ManualInvoiceCard storeId={sel.storeId} date={sel.date} />
        <CashAdvanceCard storeId={sel.storeId} date={sel.date} />
        {/* Personel Ödemesi — kasadan günlük ücret; kasada nakit çıkışı + Maaşlar'a ödendi */}
        <StaffPayCard storeId={sel.storeId} date={sel.date} />
        <CorporatePurchaseCard
          storeId={sel.storeId}
          date={sel.date}
          requireReceipt={isMavi}
        />
        {/* Mavi Hediye Çeki — SADECE Derimod mağazaları */}
        {isDerimod ? (
          <MaviGiftVoucherCard storeId={sel.storeId} date={sel.date} />
        ) : null}
        {/* Otel Anlaşması (Merit %10) — SADECE Derimod: personel kartı fotoğrafı → fiş doğrulaması */}
        {isDerimod && sel.storeId ? <HotelCardUpload storeId={sel.storeId} date={sel.date} /> : null}
        <MasrafFaturaCard storeId={sel.storeId} date={sel.date} />
        {/* Bayi Gün Sonu (SAP) — SADECE Mavi (Derimod NEBIM kullanır, SAP yok) */}
        {isMavi ? (
          <UploadCard
            type="dealer_daily_report"
            label="Bayi Gün Sonu (SAP)"
            icon={ShieldCheck}
            iconBg="bg-indigo-50"
            iconColor="text-indigo-600"
            storeId={sel.storeId}
            date={sel.date}
          />
        ) : null}
        {/* Kasa birleşmesi (kümülatif ya da birlikte kapanış) — SADECE Mavi */}
        {isMavi && sel.storeId ? (
          <CumulativeMergeCard storeId={sel.storeId} date={sel.date} onJump={(iso) => setSel({ ...sel, date: iso })} />
        ) : null}
        {/* POS Arızası — bankanın POS cihazı bozulunca bildirim; yöneticinin panosuna alarm */}
        <PosFaultCard storeId={sel.storeId} date={sel.date} />
      </div>

      <UploadList storeId={sel.storeId} date={sel.date} />

      <ReconciliationPanel
        storeId={sel.storeId}
        date={sel.date}
        canApprove={isAdmin}
      />
      </>
      )}
    </div>
  );
}
