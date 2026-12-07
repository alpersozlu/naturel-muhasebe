"use client";

import { Receipt, FileText, Building, Calculator, ShieldCheck, ScrollText } from "lucide-react";
import { UploadCard } from "./upload-card";
import { CashAdvanceCard } from "./cash-advance-card";
import { CorporatePurchaseCard } from "./corporate-purchase-card";
import { DailyCashCard } from "./daily-cash-card";
import { ManualInvoiceCard } from "./manual-invoice-card";
import { MasrafFaturaCard } from "./masraf-fatura-card";
import { GiftVoucherCard } from "./gift-voucher-card";
import { MaviGiftVoucherCard } from "./mavi-gift-voucher-card";
import { CumulativeMergeCard } from "./cumulative-merge-card";
import { HotelCardUpload } from "./hotel-card-upload";
import { PosFaultCard } from "./pos-fault-card";
import { StaffPayCard } from "./staff-pay-card";

/**
 * Bir mağaza gününün giriş kartları — "Tek Gün" sayfası ve "Gün Birleşmesi"
 * sihirbazı AYNI listeyi kullanır.
 *
 * Sihirbaz eskiden kartları kendi içinde ayrıca sayıyordu; sonradan eklenen
 * kartlar (Kurumsal Alışveriş, Banka Çeki, Personel Ödemesi, Otel Anlaşması,
 * POS Arızası) oraya hiç girmedi ve birleştirilen günlerde mağaza bunları
 * giremedi (sahibi, 07.12.2026). Yeni kart yalnız BURAYA eklenir.
 */
export function DayCards({
  storeId,
  date,
  isDerimod,
  isMavi,
  storeSummaryLabel = "Mağaza Özeti",
  onJump,
}: {
  storeId: string;
  date: string;
  isDerimod: boolean;
  isMavi: boolean;
  /** null = bu günde mağaza özeti kartı yok (birleşmenin son olmayan günleri). */
  storeSummaryLabel?: string | null;
  /** Mavi kasa birleşmesi kartı günler arası geçiş ister; verilmezse kart çizilmez. */
  onJump?: (iso: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      <UploadCard
        type="z_report"
        label="Z Raporu"
        icon={Calculator}
        iconBg="bg-cyan-50"
        iconColor="text-cyan-600"
        storeId={storeId}
        date={date}
      />
      <UploadCard
        type="pos_slip"
        label="POS Fişi"
        icon={Receipt}
        iconBg="bg-purple-50"
        iconColor="text-purple-600"
        storeId={storeId}
        date={date}
        multiple
      />
      {storeSummaryLabel ? (
        <UploadCard
          type="store_summary"
          label={storeSummaryLabel}
          icon={FileText}
          iconBg="bg-amber-50"
          iconColor="text-amber-600"
          storeId={storeId}
          date={date}
        />
      ) : null}
      <UploadCard
        type="bank_receipt"
        label="İban Dekontu"
        icon={Building}
        iconBg="bg-blue-50"
        iconColor="text-blue-600"
        storeId={storeId}
        date={date}
      />
      <UploadCard
        type="cheque"
        label="Banka Çeki"
        icon={ScrollText}
        iconBg="bg-teal-50"
        iconColor="text-teal-600"
        storeId={storeId}
        date={date}
        multiple
      />
      <DailyCashCard storeId={storeId} date={date} />
      <GiftVoucherCard storeId={storeId} date={date} />
      <ManualInvoiceCard storeId={storeId} date={date} />
      <CashAdvanceCard storeId={storeId} date={date} />
      {/* Personel Ödemesi — kasadan günlük ücret; kasada nakit çıkışı + Maaşlar'a ödendi */}
      <StaffPayCard storeId={storeId} date={date} />
      <CorporatePurchaseCard storeId={storeId} date={date} requireReceipt={isMavi} />
      {/* Mavi Hediye Çeki — SADECE Derimod mağazaları */}
      {isDerimod ? <MaviGiftVoucherCard storeId={storeId} date={date} /> : null}
      {/* Otel Anlaşması (Merit %10) — SADECE Derimod: personel kartı fotoğrafı → fiş doğrulaması */}
      {isDerimod && storeId ? <HotelCardUpload storeId={storeId} date={date} /> : null}
      <MasrafFaturaCard storeId={storeId} date={date} />
      {/* Bayi Gün Sonu (SAP) — SADECE Mavi (Derimod NEBIM kullanır, SAP yok) */}
      {isMavi ? (
        <UploadCard
          type="dealer_daily_report"
          label="Bayi Gün Sonu (SAP)"
          icon={ShieldCheck}
          iconBg="bg-indigo-50"
          iconColor="text-indigo-600"
          storeId={storeId}
          date={date}
        />
      ) : null}
      {/* Kasa birleşmesi (kümülatif ya da birlikte kapanış) — SADECE Mavi */}
      {isMavi && storeId && onJump ? <CumulativeMergeCard storeId={storeId} date={date} onJump={onJump} /> : null}
      {/* POS Arızası — bankanın POS cihazı bozulunca bildirim; yöneticinin panosuna alarm */}
      <PosFaultCard storeId={storeId} date={date} />
    </div>
  );
}
