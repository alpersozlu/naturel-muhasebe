"use client";

import { corporatePurchaseTypeLabel } from "@/lib/zod-schemas/corporate-purchase";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { tr } from "date-fns/locale";
import {
  FileText,
  Receipt,
  Building,
  Banknote,
  Wallet,
  Trash2,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  Check,
  Calculator,
  ScanLine,
  Sparkles,
  ShieldCheck,
  ShieldAlert,
  Building2,
  Coins,
  Gift,
  PenLine,
  ScrollText,
} from "lucide-react";
import type {
  UploadType,
  UploadStatus,
  PosSlip,
  StoreSummary,
  BankReceipt,
  Expense,
  ZReport,
  DealerDailyReport,
  CorporatePurchase,
  Cheque,
} from "@prisma/client";
import { trpc } from "@/lib/trpc";
import { isPosReportKindRefusal } from "@/lib/pos-report-kind";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  PosSlipDetails,
  StoreSummaryDetails,
  BankReceiptDetails,
  ExpenseDetails,
} from "./parsed-details";
import { ZApprovalGate } from "./z-approval-gate";

const TRY_FMT = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "object" && v !== null && "toNumber" in v) {
    return (v as { toNumber: () => number }).toNumber();
  }
  return Number(v);
}

const TYPE_META: Record<
  UploadType,
  { label: string; icon: typeof FileText; color: string; bg: string }
> = {
  bank_receipt: {
    label: "İban Dekontu",
    icon: Building,
    color: "text-blue-600",
    bg: "bg-blue-50",
  },
  pos_slip: {
    label: "POS Fişi",
    icon: Receipt,
    color: "text-purple-600",
    bg: "bg-purple-50",
  },
  store_summary: {
    label: "Mağaza Özeti",
    icon: FileText,
    color: "text-amber-600",
    bg: "bg-amber-50",
  },
  expense: {
    label: "Masraf/Fatura",
    icon: Wallet,
    color: "text-rose-600",
    bg: "bg-rose-50",
  },
  cash_advance: {
    label: "Faturasız Peşin Ödeme",
    icon: Banknote,
    color: "text-emerald-600",
    bg: "bg-emerald-50",
  },
  z_report: {
    label: "Z Raporu",
    icon: Calculator,
    color: "text-cyan-600",
    bg: "bg-cyan-50",
  },
  dealer_daily_report: {
    label: "Bayi Gün Sonu (SAP)",
    icon: ShieldCheck,
    color: "text-indigo-600",
    bg: "bg-indigo-50",
  },
  corporate_receipt: {
    label: "Kurumsal Alışveriş Fişi",
    icon: Building2,
    color: "text-violet-600",
    bg: "bg-violet-50",
  },
  cheque: {
    label: "Banka Çeki",
    icon: ScrollText,
    color: "text-teal-600",
    bg: "bg-teal-50",
  },
};

// Typed-in entries (no file) — shown in the same list as the uploads.
type EntryKind =
  | "daily_cash"
  | "gift_voucher"
  | "mavi_gift_voucher"
  | "cash_advance"
  | "manual_invoice"
  | "corporate_purchase";
const ENTRY_META: Record<
  EntryKind,
  { label: string; unit: string; icon: typeof FileText; color: string; bg: string }
> = {
  daily_cash: { label: "Günlük Nakit", unit: "TRY · Sayılan nakit", icon: Coins, color: "text-amber-600", bg: "bg-amber-50" },
  gift_voucher: { label: "Hediye Çeki", unit: "TRY · Hediye çeki", icon: Gift, color: "text-pink-600", bg: "bg-pink-50" },
  mavi_gift_voucher: { label: "Mavi Hediye Çeki", unit: "TRY · Mavi çeki", icon: Gift, color: "text-sky-600", bg: "bg-sky-50" },
  cash_advance: { label: "Faturasız Peşin Ödeme", unit: "TRY · Nakitten ödendi", icon: Banknote, color: "text-emerald-600", bg: "bg-emerald-50" },
  manual_invoice: { label: "El Faturası", unit: "TRY · El faturası", icon: PenLine, color: "text-slate-600", bg: "bg-slate-100" },
  corporate_purchase: { label: "Kurumsal & Yönetim Alışverişi", unit: "TRY · Satış", icon: Building2, color: "text-violet-600", bg: "bg-violet-50" },
};
type EntryRow = {
  id: string;
  kind: EntryKind;
  amount_try: number;
  note: string | null;
  /** Dövizli günlük nakdin dökümü (TL · Euro · Sterlin) */
  detail?: string | null;
  who: string | null;
  at: Date;
  nebim?: {
    status: "match" | "amount_mismatch" | "not_found";
    invoice_refs: string[];
    customer_name: string | null;
    nebim_net: number | null;
    amount_only_ref: string | null;
    via_gift_recipient?: boolean;
  } | null;
};

/** Derimod kurumsal/yönetim alışverişi ↔ NEBİM fişi sonucu (tek satır). */
function NebimCheckLine({ n, amount }: { n: NonNullable<EntryRow["nebim"]>; amount: number }) {
  if (n.status === "match")
    return (
      <div className="mt-1 text-[11px] text-emerald-700">
        ✓ Nebim&apos;de var: {n.invoice_refs.join(" + ")} · {n.customer_name}{n.via_gift_recipient ? " (hediye edilen)" : ""} · net {TRY_FMT.format(n.nebim_net ?? 0)} ₺
      </div>
    );
  if (n.status === "amount_mismatch")
    return (
      <div className="mt-1 text-[11px] text-amber-800">
        Nebim&apos;de {n.customer_name} adına fiş var ({n.invoice_refs.join(" + ")}) ama net {TRY_FMT.format(n.nebim_net ?? 0)} ₺, girilen {TRY_FMT.format(amount)} ₺ — tutarı kontrol edin.
      </div>
    );
  return (
    <div className="mt-1 text-[11px] text-rose-700">
      Nebim&apos;de bu isimde fiş yok{n.amount_only_ref ? ` (aynı tutarda isimsiz fiş: ${n.amount_only_ref})` : ""} — aktarım saatlik; satış girilmediyse ya da ad farklıysa kontrol edin. Satış hediye edilen kişinin adına girildiyse kayda &quot;Hediye Edilen Kişi&quot;yi yazın.
    </div>
  );
}

function EntryRowItem({ entry }: { entry: EntryRow }) {
  const meta = ENTRY_META[entry.kind];
  const Icon = meta.icon;
  return (
    <div className="px-5 py-4 hover:bg-muted/10 transition-colors">
      <div className="flex items-stretch gap-4">
        <div className="flex items-start gap-3 min-w-0 flex-1 lg:max-w-xs">
          <div className={`h-14 w-14 rounded-xl flex items-center justify-center shrink-0 ${meta.bg} ${meta.color}`}>
            <Icon className="h-6 w-6" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-sm text-foreground">{meta.label}</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              Elle girildi{entry.who ? ` · ${entry.who}` : ""}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {formatDistanceToNow(entry.at, { addSuffix: true, locale: tr })}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider font-medium px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">
                <Check className="h-2.5 w-2.5" /> Girildi
              </span>
            </div>
          </div>
        </div>
        <div className="hidden lg:flex items-center border-l border-r border-border/60 px-5 flex-1 min-w-0">
          <div className="min-w-0">
            {entry.note ? (
              <>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Not</div>
                <div className="text-sm text-foreground truncate">{entry.note}</div>
              </>
            ) : entry.detail ? null : (
              <div className="text-xs text-muted-foreground">Not girilmedi</div>
            )}
            {entry.detail ? (
              <div className={`text-xs text-muted-foreground tabular-nums ${entry.note ? "mt-1" : ""}`}>{entry.detail}</div>
            ) : null}
            {entry.nebim ? <NebimCheckLine n={entry.nebim} amount={entry.amount_try} /> : null}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="text-right pr-2">
            <div className="text-2xl lg:text-3xl font-bold tabular-nums tracking-tight text-foreground">
              {TRY_FMT.format(entry.amount_try)}
            </div>
            <div className="text-xs font-medium text-muted-foreground tracking-wider uppercase">{meta.unit}</div>
          </div>
          <div className="flex flex-col gap-1.5 w-8" aria-hidden />
        </div>
      </div>
      {entry.note ? (
        <div className="lg:hidden mt-2 text-xs text-muted-foreground">{entry.note}</div>
      ) : null}
      {entry.detail ? (
        <div className="lg:hidden mt-1 text-xs text-muted-foreground tabular-nums">{entry.detail}</div>
      ) : null}
      {entry.nebim ? <div className="lg:hidden"><NebimCheckLine n={entry.nebim} amount={entry.amount_try} /></div> : null}
    </div>
  );
}

const STATUS_META: Record<
  UploadStatus,
  { label: string; cls: string }
> = {
  pending: {
    label: "Bekliyor",
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  },
  processing: {
    label: "İşleniyor",
    cls: "bg-blue-100 text-blue-700 border-blue-200",
  },
  parsed: {
    label: "İşlendi",
    cls: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  confirmed: {
    label: "Onaylandı",
    cls: "bg-emerald-100 text-emerald-800 border-emerald-300",
  },
  failed: {
    label: "Başarısız",
    cls: "bg-rose-100 text-rose-700 border-rose-200",
  },
};

type UploadRow = {
  id: string;
  type: UploadType;
  status: UploadStatus;
  file_size_bytes: number;
  uploaded_at: Date;
  uploaded_by_user: { full_name: string | null; email: string };
  date_mismatch?: boolean;
  error_message?: string | null;
  /** Modelin ham çıktısı — reddedilen yüklemede de dolu (`stashRaw`). */
  raw_ocr_json?: unknown;
  /** ok | suspicious | synthetic | cleared — see services/authenticity. */
  authenticity_verdict?: string | null;
  /** Admins only (the server blanks it for everyone else). */
  authenticity_json?: unknown;
  pos_slips?: PosSlip[];
  user_meta_json?: unknown;
  parsed_data_json?: unknown;
  store_summary?: StoreSummary | null;
  bank_receipt?: BankReceipt | null;
  cheque?: Cheque | null;
  expense?: Expense | null;
  z_report?: ZReport | null;
  dealer_daily_report?: DealerDailyReport | null;
  /** Kurumsal / yönetim alışverişinin bilgi fişi — tutar ve kim aldı (CorporatePurchase) */
  corporate_purchase?: CorporatePurchase | null;
};

export function UploadList({ storeId, date }: { storeId: string; date: string }) {
  const confirmDialog = useConfirm();
  const utils = trpc.useUtils();
  const { data: entries } = trpc.dailyRecord.entriesForStoreDate.useQuery(
    { store_id: storeId, date },
    { enabled: !!storeId && !!date }
  );
  const { data, isLoading } = trpc.upload.listForStoreDate.useQuery(
    { store_id: storeId, date },
    {
      enabled: !!storeId && !!date,
      refetchInterval: (query) => {
        const list = query.state.data;
        const hasInflight = list?.some(
          (u) => u.status === "pending" || u.status === "processing"
        );
        return hasInflight ? 3000 : false;
      },
    }
  );

  const del = trpc.upload.delete.useMutation({
    onSuccess: () => {
      toast.success("Silindi");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  const confirmMut = trpc.upload.confirm.useMutation({
    onSuccess: () => {
      toast.success("Onaylandı");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  // Admin-only: re-run a Nebim-rejected store summary without the cross-check
  // (the bridge carries documents Nebim later cancelled; see acceptNebimGap).
  const { data: me } = trpc.user.me.useQuery();
  const isAdmin = me?.role === "admin";
  // Yönetici: POS gün sonu alınamadığında bankadan öğrenilen tutarı elle fiş olarak ekler.
  const [manualPos, setManualPos] = useState(false);
  const addManual = trpc.upload.addManualPosSlip.useMutation({
    onSuccess: (r) => {
      toast.success(`Elle POS fişi eklendi · gün farkı ${TRY_FMT.format(r.difference)} ₺`);
      setManualPos(false);
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  // Yönetici: dekont çekilmemişse bankada görülen havaleyi elle dekont olarak ekler.
  const [manualBank, setManualBank] = useState(false);
  const [manualCheque, setManualCheque] = useState(false);
  const addManualBank = trpc.upload.addManualBankReceipt.useMutation({
    onSuccess: (r) => {
      toast.success(`Elle dekont eklendi · gün farkı ${TRY_FMT.format(r.difference)} ₺`);
      setManualBank(false);
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const addManualChequeM = trpc.upload.addManualCheque.useMutation({
    onSuccess: (r) => {
      toast.success(`Elle banka çeki eklendi · gün farkı ${TRY_FMT.format(r.difference)} ₺`);
      setManualCheque(false);
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const acceptGap = trpc.upload.acceptNebimGap.useMutation({
    onSuccess: () => {
      toast.success("Yeniden okunuyor — Nebim farkı bilerek kabul edildi");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  // Failed row → run the OCR again on the same photo (no re-upload).
  const reviewAuth = trpc.upload.reviewAuthenticity.useMutation({
    onSuccess: (r) => {
      toast.success(r.reprocessing ? "Belge kabul edildi, yeniden okunuyor" : "İnceleme kaydedildi");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const forwardIskonto = trpc.upload.forwardToIskonto.useMutation({
    onSuccess: (r) => {
      toast.success(r.status === "done" ? "Manuel indirim sistemine aktarıldı" : "Dosya teslim edildi, analiz sürüyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => {
      toast.error(e.message);
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
  });
  const acceptDayEnd = trpc.upload.acceptAsDayEnd.useMutation({
    onSuccess: () => {
      toast.success("Gün sonu olarak kabul edildi, yeniden okunuyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const acceptDistinct = trpc.upload.acceptAsDistinct.useMutation({
    onSuccess: () => {
      toast.success("Farklı belge olarak kabul edildi, yeniden okunuyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const acceptOnThisDay = trpc.upload.acceptOnThisDay.useMutation({
    onSuccess: () => {
      toast.success("Bu güne kabul edildi, yeniden okunuyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const fixAmount = trpc.upload.fixExpenseAmount.useMutation({
    onSuccess: () => {
      toast.success("Tutar alındı, fatura yeniden okunuyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  // Fatura tutarı okumaları çelişti: mağaza doğru tutarı onaylar (27.11.2026).
  const confirmAmount = trpc.upload.confirmExpenseAmount.useMutation({
    onSuccess: () => {
      toast.success("Tutar onaylandı");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  // Banka çeki: iki okuma tutmadıysa mağaza tutarı onaylar; tarih / tutar düzeltilir (22.12.2026).
  const fixCheque = trpc.upload.fixCheque.useMutation({
    onSuccess: () => {
      toast.success("Çek güncellendi");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const fixReceipt = trpc.upload.fixReceiptAmount.useMutation({
    onSuccess: () => {
      toast.success("Tutar alındı, dekont yeniden okunuyor");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const reread = trpc.upload.reread.useMutation({
    onSuccess: () => {
      toast.success("Belge yeniden okunuyor…");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });
  const retry = trpc.upload.retry.useMutation({
    onSuccess: () => {
      toast.success("Yeniden okunuyor…");
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  const openFile = async (id: string) => {
    // iOS Safari only honours window.open inside the tap itself; open the
    // tab first, then point it at the signed URL.
    const tab = window.open("", "_blank");
    try {
      const res = await utils.upload.signedUrl.fetch({ id });
      if (tab) tab.location.href = res.url;
      else window.location.assign(res.url);
    } catch (e) {
      tab?.close();
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  if (!storeId || !date) return null;

  return (
    <Card className="mt-6">
      <CardContent className="p-0">
        <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b">
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Bu güne ait yüklemeler</div>
            <div className="text-xs text-muted-foreground">
              {new Date(`${date}T00:00:00.000Z`).toLocaleDateString("tr-TR", { timeZone: "UTC" })} —{" "}
              {data?.length ?? 0} dosya
              {entries && entries.length > 0 ? ` · ${entries.length} elle giriş` : ""}
            </div>
          </div>
          {isAdmin ? (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setManualPos(true)} title="POS gün sonu alınamadıysa bankadan öğrenilen tutarı fiş olarak ekle">
                Elle POS fişi ekle
              </Button>
              <Button size="sm" variant="outline" onClick={() => setManualBank(true)} title="Dekont çekilmemişse bankada görülen havaleyi dekont olarak ekle">
                Elle dekont ekle
              </Button>
              <Button size="sm" variant="outline" onClick={() => setManualCheque(true)} title="Çekin fotoğrafı yoksa banka çekini elle ekle (nakit sayılır)">
                Elle çek ekle
              </Button>
            </div>
          ) : null}
        </div>
        {manualBank ? (
          <ManualBankDialog
            date={date}
            pending={addManualBank.isPending}
            onClose={() => setManualBank(false)}
            onSave={(v) => addManualBank.mutate({ store_id: storeId, date, ...v })}
          />
        ) : null}
        {manualCheque ? (
          <ManualChequeDialog
            date={date}
            pending={addManualChequeM.isPending}
            onClose={() => setManualCheque(false)}
            onSave={(v) => addManualChequeM.mutate({ store_id: storeId, date, ...v })}
          />
        ) : null}
        {manualPos ? (
          <ManualPosDialog
            date={date}
            banks={Array.from(new Set((data ?? []).flatMap((u) => (u.pos_slips ?? []).map((p) => p.bank_name)).filter((b): b is string => !!b)))}
            pending={addManual.isPending}
            onClose={() => setManualPos(false)}
            onSave={(v) => addManual.mutate({ store_id: storeId, date, ...v })}
          />
        ) : null}

        {isLoading ? (
          <div className="px-4 py-3 space-y-3">
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 py-3">
                <div className="h-14 w-14 rounded-xl animate-pulse bg-muted/60" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-32 rounded animate-pulse bg-muted/60" />
                  <div className="h-3 w-48 rounded animate-pulse bg-muted/50" />
                </div>
                <div className="h-8 w-32 rounded animate-pulse bg-muted/60" />
              </div>
            ))}
          </div>
        ) : (!data || data.length === 0) && (!entries || entries.length === 0) ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            Henüz yükleme ya da giriş yok.
          </div>
        ) : (
          <div className="divide-y">
            {/* Typed-in entries first (cash count, vouchers, hand invoices…), newest on top */}
            {(entries ?? []).map((e) => (
              <EntryRowItem key={e.id} entry={{ ...e, at: new Date(e.at) }} />
            ))}
            {(data ?? []).map((u) => (
              <UploadRowItem
                key={u.id}
                upload={u as unknown as UploadRow}
                onOpen={() => openFile(u.id)}
                onDelete={async () => {
                  if (
                    await confirmDialog({
                      title: "Dosya silinsin mi?",
                      description: `${TYPE_META[u.type as UploadRow["type"]]?.label ?? "Belge"} ve ondan okunan kayıtlar bu günden kaldırılır.`,
                      confirmLabel: "Sil",
                      destructive: true,
                    })
                  ) {
                    del.mutate({ id: u.id });
                  }
                }}
                onConfirm={() => confirmMut.mutate({ id: u.id })}
                onRetry={() => retry.mutate({ id: u.id })}
                onFixExpenseAmount={
                  isAdmin && u.type === "expense" && (u.status === "parsed" || u.status === "confirmed")
                    ? () => {
                        const raw = window.prompt("Faturadaki doğru tutar (₺), ör. 2200 ya da 2.200,00:");
                        if (raw == null) return;
                        const n = Number(raw.trim().replace(/\./g, "").replace(",", "."));
                        if (!Number.isFinite(n) || n <= 0) {
                          toast.error("Tutar anlaşılamadı");
                          return;
                        }
                        fixAmount.mutate({ id: u.id, amount: Math.round(n * 100) / 100 });
                      }
                    : undefined
                }
                onConfirmAmount={
                  u.status !== "parsed" && u.status !== "confirmed"
                    ? undefined
                    : u.type === "expense"
                      ? (amount: number) => confirmAmount.mutate({ id: u.id, amount })
                      : // Çekin tutarını yalnız yönetici onaylar; mağazaya sorulmaz (22.12.2026).
                        u.type === "cheque" && isAdmin
                        ? (amount: number) => fixCheque.mutate({ id: u.id, amount })
                        : undefined
                }
                confirmingAmount={confirmAmount.isPending || fixCheque.isPending}
                onFixChequeDate={
                  u.type === "cheque" && (u.status === "parsed" || u.status === "confirmed")
                    ? (cheque_date: string) => fixCheque.mutate({ id: u.id, cheque_date })
                    : undefined
                }
                onFixReceiptAmount={
                  isAdmin && u.type === "bank_receipt" && u.status !== "pending" && u.status !== "processing"
                    ? () => {
                        const raw = window.prompt("Dekonttaki transfer tutarı (₺) — ücretler hariç, ör. 13847 veya 13.847,00:");
                        if (raw == null) return;
                        const n = Number(raw.trim().replace(/\./g, "").replace(",", "."));
                        if (!Number.isFinite(n) || n <= 0) {
                          toast.error("Tutar anlaşılamadı");
                          return;
                        }
                        fixReceipt.mutate({ id: u.id, amount: Math.round(n * 100) / 100 });
                      }
                    : undefined
                }
                onReread={
                  isAdmin && (u.status === "parsed" || u.status === "confirmed")
                    ? async () => {
                        if (
                          await confirmDialog({
                            title: "Belge yeniden okunsun mu?",
                            description: "Aynı fotoğraf güncel okuyucuyla baştan okunur; bu belgeden çıkan rakamlar yeni okumayla değişir.",
                            confirmLabel: "Yeniden oku",
                          })
                        ) {
                          reread.mutate({ id: u.id });
                        }
                      }
                    : undefined
                }
                onForwardIskonto={
                  isAdmin && !forwardIskonto.isPending ? () => forwardIskonto.mutate({ id: u.id }) : undefined
                }
                forwardingIskonto={forwardIskonto.isPending && forwardIskonto.variables?.id === u.id}
                onReviewAuthenticity={
                  isAdmin
                    ? async (decision) => {
                        if (
                          await confirmDialog(
                            decision === "cleared"
                              ? {
                                  title: "Belge gerçek sayılsın mı?",
                                  description:
                                    "İşaret kaldırılır ve belge güne sayılır. Reddedilmişse yeniden okunur.",
                                  confirmLabel: "Gerçek, kabul et",
                                }
                              : {
                                  title: "Belge geçersiz sayılsın mı?",
                                  description:
                                    "Bu belgeden okunan kayıtlar günden çıkarılır. Mağaza belgenin aslını yeniden yüklemek zorunda kalır.",
                                  confirmLabel: "Geçersiz say",
                                  destructive: true,
                                }
                          )
                        ) {
                          reviewAuth.mutate({ id: u.id, decision });
                        }
                      }
                    : undefined
                }
                onAcceptDayEnd={
                  isAdmin
                    ? async () => {
                        if (
                          await confirmDialog({
                            title: "Bu slip gün sonu olarak kabul edilsin mi?",
                            description:
                              "Slip ara rapor / grup raporu olarak okundu. Görsele bakıp günün kapanışı olduğundan eminseniz kabul edin; bu kontrol atlanarak yeniden okunur.",
                            confirmLabel: "Gün sonu, kabul et",
                          })
                        ) {
                          acceptDayEnd.mutate({ id: u.id });
                        }
                      }
                    : undefined
                }
                onAcceptDistinct={
                  isAdmin
                    ? async () => {
                        if (
                          await confirmDialog({
                            title: "Bu belge farklı bir belge mi?",
                            description:
                              "Sistem bunu daha önce yüklenmiş bir belgenin tekrarı saydı (aynı tarih, tutar ve kimlik bilgileri). Görsele bakıp gerçekten AYRI bir belge olduğundan eminseniz kabul edin; mükerrer kontrolü atlanarak yeniden okunur.",
                            confirmLabel: "Farklı belge, kabul et",
                          })
                        ) {
                          acceptDistinct.mutate({ id: u.id });
                        }
                      }
                    : undefined
                }
                onFixAmount={
                  isAdmin
                    ? () => {
                        const raw = window.prompt("Faturanın toplam tutarı (₺) — fotoğraftan okuyup yazın, ör. 1140 veya 1.140,00:");
                        if (raw == null) return;
                        const n = Number(raw.trim().replace(/\./g, "").replace(",", "."));
                        if (!Number.isFinite(n) || n <= 0) {
                          toast.error("Tutar anlaşılamadı");
                          return;
                        }
                        fixAmount.mutate({ id: u.id, amount: Math.round(n * 100) / 100 });
                      }
                    : undefined
                }
                onAcceptOnThisDay={
                  isAdmin
                    ? async () => {
                        if (
                          await confirmDialog({
                            title: "Belge bu günün belgesi mi?",
                            description:
                              "Belgedeki tarih bu günden farklı (ör. para bir gün sonra geçmiş). Bu günün belgesi olduğundan eminseniz kabul edin: günün tarihiyle kaydedilir, yüklemede 'tarih farklı' izi kalır.",
                            confirmLabel: "Bu güne kabul et",
                          })
                        ) {
                          acceptOnThisDay.mutate({ id: u.id });
                        }
                      }
                    : undefined
                }
                onAcceptGap={
                  isAdmin
                    ? async () => {
                        if (
                          await confirmDialog({
                            title: "Nebim farkı bilerek kabul edilsin mi?",
                            description:
                              "Basılı rapor doğru sayılır ve özet Nebim kontrolü olmadan yeniden okunur.",
                            confirmLabel: "Kabul et",
                          })
                        ) {
                          acceptGap.mutate({ id: u.id });
                        }
                      }
                    : undefined
                }
                expectedDate={date}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function IskontoForwardLine({
  status,
  detail,
  busy,
  onForward,
}: {
  status: string | null;
  detail: string | null;
  busy: boolean;
  onForward?: () => void;
}) {
  const ok = status === "done" || status === "sent" || status === "sending";
  // Store staff only need to know it went through; the rest is for the admin.
  if (!onForward && !ok) return null;
  const text =
    status === "done"
      ? "Manuel indirim sistemine aktarıldı"
      : status === "sent"
        ? "Manuel indirim sistemine teslim edildi, işlendiği birazdan doğrulanacak"
        : status === "sending"
          ? "Manuel indirim sistemine aktarılıyor…"
          : status === "unconfirmed"
            ? `Manuel indirim sistemine gönderildi ama işlenmedi: ${detail ?? ""}`
          : status === "failed"
            ? `Manuel indirim sistemine aktarılamadı: ${detail ?? "bilinmeyen hata"} — 10 dakika içinde kendiliğinden yeniden denenecek.`
            : status === "skipped"
              ? "Manuel indirim sistemine aktarım kapalı (parola tanımlı değil)"
              : "Manuel indirim sistemine sırada, birazdan aktarılacak";
  return (
    <div
      className={`mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs ${
        ok ? "border-border/60 bg-muted/40 text-muted-foreground" : "border-amber-300 bg-amber-50 text-amber-900"
      }`}
    >
      <span className="leading-relaxed">{text}</span>
      {onForward ? (
        <button
          type="button"
          disabled={busy}
          onClick={onForward}
          className="font-medium underline underline-offset-2 disabled:opacity-50"
        >
          {busy || status === "sending" ? "Aktarılıyor…" : ok ? "Yeniden aktar" : "Şimdi aktar"}
        </button>
      ) : null}
    </div>
  );
}

function readAuthReasons(json: unknown): string[] {
  if (json && typeof json === "object" && "reasons" in json) {
    const r = (json as { reasons?: unknown }).reasons;
    if (Array.isArray(r)) return r.filter((x): x is string => typeof x === "string").slice(0, 8);
  }
  return ["Ayrıntı kaydı yok."];
}

function UploadRowItem({
  upload,
  onOpen,
  onDelete,
  onConfirm,
  onRetry,
  onReread,
  onFixReceiptAmount,
  onConfirmAmount,
  confirmingAmount,
  onFixChequeDate,
  onForwardIskonto,
  forwardingIskonto,
  onReviewAuthenticity,
  onAcceptGap,
  onAcceptDayEnd,
  onAcceptDistinct,
  onAcceptOnThisDay,
  onFixAmount,
  onFixExpenseAmount,
  expectedDate,
}: {
  upload: UploadRow;
  onOpen: () => void;
  onDelete: () => void;
  onConfirm: () => void;
  /** Failed rows: run the OCR again on the same file. */
  onRetry?: () => void;
  /** Admin only, accepted rows: read the same file again with the current reader. */
  onReread?: () => void;
  /** Admin only, bank receipts: write the transfer amount by hand and re-read. */
  onFixReceiptAmount?: () => void;
  onConfirmAmount?: (amount: number) => void;
  confirmingAmount?: boolean;
  /** Cheques: write the date on the cheque by hand (YYYY-MM-DD). */
  onFixChequeDate?: (chequeDate: string) => void;
  /** Admin only: hand the dealer report to the discount-control system (again). */
  onForwardIskonto?: () => void;
  forwardingIskonto?: boolean;
  /** Admin only: close an authenticity flag. */
  onReviewAuthenticity?: (decision: "cleared" | "confirmed_fake") => void;
  /** Admin only; set when the row is a store summary rejected by the Nebim cross-check. */
  onAcceptGap?: () => void;
  /** Admin only; set on a POS slip refused as an interim report. */
  onAcceptDayEnd?: () => void;
  /** Admin only; set on an upload refused as a replay of an earlier document. */
  onAcceptDistinct?: () => void;
  onAcceptOnThisDay?: () => void;
  onFixAmount?: () => void;
  /** Okunmuş faturanın tutarını düzelt (el yazısı yanlış okunduysa). */
  onFixExpenseAmount?: () => void;
  expectedDate: string;
}) {
  const meta = TYPE_META[upload.type];
  const Icon = meta.icon;
  const status = STATUS_META[upload.status];
  const heroAmount = getHeroAmount(upload);

  return (
    <div className="px-5 py-4 hover:bg-muted/10 transition-colors">
      <div className="flex items-stretch gap-4">
        {/* SOL: Icon + filename + status */}
        <div className="flex items-start gap-3 min-w-0 flex-1 lg:max-w-xs">
          <div
            className={`h-14 w-14 rounded-xl flex items-center justify-center shrink-0 ${meta.bg} ${meta.color}`}
          >
            <Icon className="h-6 w-6" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 font-semibold text-sm text-foreground">
              {meta.label}
              {(upload.user_meta_json as { manual_pos?: boolean } | null)?.manual_pos || (upload.user_meta_json as { manual_bank_receipt?: boolean } | null)?.manual_bank_receipt || (upload.user_meta_json as { manual_z?: boolean } | null)?.manual_z || (upload.user_meta_json as { manual_summary?: boolean } | null)?.manual_summary || (upload.user_meta_json as { manual_expense?: boolean } | null)?.manual_expense ? (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 ring-1 ring-amber-200" title={String((upload.user_meta_json as { reason?: string }).reason ?? "")}>
                  Elle giriş
                </span>
              ) : null}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {(upload.file_size_bytes / 1024).toFixed(0)} KB ·{" "}
              {upload.uploaded_by_user.full_name ?? upload.uploaded_by_user.email}
            </div>
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {formatDistanceToNow(upload.uploaded_at, {
                addSuffix: true,
                locale: tr,
              })}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span
                className={`inline-flex items-center gap-1 text-[10px] uppercase tracking-wider font-medium px-2 py-0.5 rounded-full border ${status.cls}`}
              >
                {upload.status === "parsed" || upload.status === "confirmed" ? (
                  <Check className="h-2.5 w-2.5" />
                ) : null}
                {status.label}
              </span>
              {upload.date_mismatch ? (
                <span
                  className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider font-medium px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200"
                  title="Slip tarihi seçtiğin günle uyuşmuyor"
                >
                  <AlertCircle className="h-2.5 w-2.5" />
                  Tarih uyumsuz
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* ORTA: Key fields (dikey ayraçlar) */}
        <div className="hidden lg:flex items-center border-l border-r border-border/60 px-5 flex-1 min-w-0">
          <ParsedFields upload={upload} expectedDate={expectedDate} onConfirmAmount={onConfirmAmount} confirmingAmount={confirmingAmount} onFixChequeDate={onFixChequeDate} />
        </div>

        {/* SAĞ: BIG amount + actions */}
        <div className="flex items-center gap-2 shrink-0">
          {heroAmount ? (
            <div className="text-right pr-2">
              <div className="text-2xl lg:text-3xl font-bold tabular-nums tracking-tight text-foreground">
                {TRY_FMT.format(heroAmount.value)}
              </div>
              <div className="text-xs font-medium text-muted-foreground tracking-wider uppercase">
                {heroAmount.unit}
              </div>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            {upload.status === "parsed" ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-emerald-700 hover:text-emerald-700 hover:bg-emerald-50"
                title="Onayla"
                onClick={onConfirm}
              >
                <Check className="h-4 w-4" />
              </Button>
            ) : null}
            {upload.status === "failed" && onRetry ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title="Yeniden analiz et"
                onClick={onRetry}
              >
                <RefreshCw className="h-4 w-4" />
              </Button>
            ) : null}
            {onReread ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                title="Yeniden oku (yönetici)"
                onClick={onReread}
              >
                <RefreshCw className="h-4 w-4" />
              </Button>
            ) : null}
            {onFixExpenseAmount ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                title="Fatura tutarını elle düzelt (yönetici)"
                onClick={onFixExpenseAmount}
              >
                Tutarı düzelt
              </Button>
            ) : null}
            {onFixReceiptAmount ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                title="Dekont tutarını elle düzelt (yönetici)"
                onClick={onFixReceiptAmount}
              >
                Tutarı düzelt
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Dosyayı aç"
              onClick={onOpen}
            >
              <ExternalLink className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-destructive hover:text-destructive"
              title="Sil"
              onClick={onDelete}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* MOBİL: Key fields aşağıda */}
      <div className="lg:hidden mt-3 pt-3 border-t border-border/40">
        <ParsedFields upload={upload} expectedDate={expectedDate} onConfirmAmount={onConfirmAmount} confirmingAmount={confirmingAmount} onFixChequeDate={onFixChequeDate} />
      </div>

      {/* Z onay kapı paneli (sadece Z için) */}
      {upload.z_report &&
      (upload.status === "parsed" || upload.status === "confirmed") ? (
        <div className="mt-3 -mx-5 -mb-4">
          <ZApprovalGate
            uploadId={upload.id}
            data={upload.z_report}
            dateMismatch={upload.date_mismatch}
            expectedDate={expectedDate}
          />
        </div>
      ) : null}

      {/* Hand-over of the dealer day-end file to the discount-control system. */}
      {upload.dealer_daily_report && upload.status !== "failed" ? (
        <IskontoForwardLine
          status={upload.dealer_daily_report.iskonto_status ?? null}
          detail={upload.dealer_daily_report.iskonto_detail ?? null}
          busy={!!forwardingIskonto}
          onForward={onForwardIskonto}
        />
      ) : null}

      {/* Authenticity screening. Admins see why and decide; everyone else
          only learns that the document is being looked at. */}
      {upload.authenticity_verdict === "suspicious" || upload.authenticity_verdict === "synthetic" ? (
        onReviewAuthenticity ? (
          <div className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-900">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-3.5 w-3.5" />
              {upload.authenticity_verdict === "synthetic"
                ? "Üretilmiş görsel — belge reddedildi"
                : "Sahtelik şüphesi — incelemenizi bekliyor"}
            </div>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 leading-relaxed">
              {readAuthReasons(upload.authenticity_json).map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onReviewAuthenticity("cleared")}
                className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium hover:bg-rose-100"
              >
                Gerçek, kabul et
              </button>
              {upload.authenticity_verdict === "suspicious" ? (
                <button
                  type="button"
                  onClick={() => onReviewAuthenticity("confirmed_fake")}
                  className="rounded-md border border-rose-400 bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                >
                  Sahte, geçersiz say
                </button>
              ) : null}
            </div>
          </div>
        ) : upload.authenticity_verdict === "suspicious" ? (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Bu belge yönetici incelemesinde. İnceleme bitene kadar gün kilitlenemez.
          </div>
        ) : null
      ) : upload.authenticity_verdict === "cleared" && onReviewAuthenticity ? (
        <p className="mt-2 text-[11px] text-muted-foreground">Belge denetimi: yönetici inceledi ve kabul etti.</p>
      ) : null}

      {/* Hata mesajı (failed durumu) */}
      {upload.status === "failed" && upload.error_message ? (
        <div className="mt-3 rounded-lg bg-rose-50/60 border border-rose-200 px-3 py-2 flex items-start gap-2 text-xs text-rose-700">
          <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap leading-relaxed">
            {upload.error_message}
            {/* Modelin kendi özeti: "tarih 21/06 okundu, yan çekilmiş" gibi —
                personel neden reddedildiğini yeniden çekmeden anlasın. */}
            {readCheckNotes(upload.raw_ocr_json) ? (
              <span className="block mt-1 text-[11px] text-rose-700/70">
                Okunan: {readCheckNotes(upload.raw_ocr_json)}
              </span>
            ) : null}
            {/* The icon in the action column has no label on a phone; say it
                in words where the error is read. */}
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="block mt-2 text-[11px] font-medium underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Aynı fotoğrafı yeniden analiz et
              </button>
            ) : null}
            {/* Nebim cross-check rejections: the photo may be right and the
                bridge wrong (a cancelled document). Admin decides. */}
            {onAcceptDayEnd && upload.type === "pos_slip" && isPosReportKindRefusal(upload.error_message) ? (
              <button
                type="button"
                onClick={onAcceptDayEnd}
                className="block mt-2 text-[11px] underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Bu gün sonu raporu, kabul et
              </button>
            ) : null}
            {onAcceptDistinct && /zaten (yüklü|kayıtlı)/.test(upload.error_message) ? (
              <button
                type="button"
                onClick={onAcceptDistinct}
                className="block mt-2 text-[11px] underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Farklı belge, kabul et
              </button>
            ) : null}
            {onFixAmount && upload.type === "expense" && upload.error_message.includes("tutar okunamadı") ? (
              <button
                type="button"
                onClick={onFixAmount}
                className="block mt-2 text-[11px] underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Tutarı elle gir, kabul et
              </button>
            ) : null}
            {onAcceptOnThisDay && upload.error_message.includes("gününe yüklenmeye çalışıldı") ? (
              <button
                type="button"
                onClick={onAcceptOnThisDay}
                className="block mt-2 text-[11px] underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Bu günün belgesi, kabul et
              </button>
            ) : null}
            {onAcceptGap &&
            upload.type === "store_summary" &&
            upload.error_message.includes("Nebim'e göre") ? (
              <button
                type="button"
                onClick={onAcceptGap}
                className="block mt-2 text-[11px] underline underline-offset-2 text-rose-800 hover:text-rose-900"
              >
                Rapor doğru, Nebim farkını bilerek kabul et
              </button>
            ) : null}
          </span>
        </div>
      ) : null}

      {/* POS toplamı doğrulanamadı: toplam tek okumaya dayanıyor, fişin kendi
          döküm satırları başka tutar veriyor (Derimod Lefkoşa 27.11.2026:
          203.900 → 209.900 okundu). Mağaza fişe bakıp karşılaştırsın. */}
      {upload.status !== "failed" && readUnverifiedTotals(upload.raw_ocr_json).length > 0 ? (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 leading-relaxed">
          <span className="font-medium">Toplam doğrulanamadı — fişteki NET tutarla karşılaştırın.</span>{" "}
          {readUnverifiedTotals(upload.raw_ocr_json).join(" · ")}. Tutar yanlışsa fişi yakından, yalnız fiş görünecek
          şekilde (uzun fişi iki parça halinde) yeniden çekip yükleyin.
        </div>
      ) : null}

      {/* Yırtık POS slibi (Optimum + Yapı Kredi): parçanın sonundaki özet
          raporu öbür bankanın toplamını da yazar — o banka kendi parçasından
          yüklenir; ya da parçanın taşıdığı bölüm bu güne zaten kayıtlıydı.
          Hata değil, bilgi. */}
      {upload.status !== "failed" &&
      (readSkippedSections(upload.raw_ocr_json).length > 0 ||
        readSummaryOnlyBanks(upload.raw_ocr_json).length > 0) ? (
        <div className="mt-3 rounded-lg bg-muted/40 border border-border/60 px-3 py-2 text-xs text-muted-foreground leading-relaxed space-y-0.5">
          {readSummaryOnlyBanks(upload.raw_ocr_json).length > 0 ? (
            <div>
              {readSummaryOnlyBanks(upload.raw_ocr_json).join(", ")} bu parçada yalnız özet
              raporunda görünüyor; kendi bölümü ayrı parçadan yüklenir.
            </div>
          ) : null}
          {readSkippedSections(upload.raw_ocr_json).length > 0 ? (
            <div>
              Zaten kayıtlı olduğu için atlandı: {readSkippedSections(upload.raw_ocr_json).join(", ")}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** `check_notes` from the model's raw output, if that OCR type produces one. */
function readCheckNotes(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const notes = (raw as { check_notes?: unknown }).check_notes;
  return typeof notes === "string" && notes.trim() ? notes.trim() : null;
}

/** "21.01.2027" / "21/1/27" → "2027-01-21"; takvimde olmayan gün ya da anlaşılmayan yazı → null. */
export function parseTrDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Banks the parser dropped because they only appeared in the closing summary. */
function readSummaryOnlyBanks(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const v = (raw as { summary_only_banks?: unknown }).summary_only_banks;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Banks whose POS total could not be backed by a second source on the slip. */
function readUnverifiedTotals(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const v = (raw as { unverified_totals?: unknown }).unverified_totals;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** POS sections the server skipped because the day already had them. */
function readSkippedSections(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const v = (raw as { skipped_sections?: unknown }).skipped_sections;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function getHeroAmount(
  upload: UploadRow
): { value: number; unit: string } | null {
  if (upload.status !== "parsed" && upload.status !== "confirmed") return null;
  if (upload.pos_slips && upload.pos_slips.length > 0) {
    // Birden fazla banka → toplam; birim satırı kaç banka olduğunu söyler
    const slips = upload.pos_slips;
    const total = slips.reduce((s, p) => s + num(p.net_amount), 0);
    const cur = slips[0]?.currency ?? "TRY";
    return {
      value: total,
      unit: slips.length > 1 ? `${cur} · Net · ${slips.length} banka` : `${cur} · Net`,
    };
  }
  if (upload.store_summary) {
    return {
      value: num(upload.store_summary.sales_total),
      unit: `${upload.store_summary.currency ?? "TRY"} · Toplam Satış`,
    };
  }
  if (upload.bank_receipt) {
    return {
      value: num(upload.bank_receipt.amount),
      unit:
        upload.bank_receipt.currency && upload.bank_receipt.currency !== "TRY"
          ? num(upload.bank_receipt.amount_try) > 0
            ? `${upload.bank_receipt.currency} · Dekont · kasada ${TRY_FMT.format(num(upload.bank_receipt.amount_try))} ₺`
            : `${upload.bank_receipt.currency} · Dekont · TL girilmedi`
          : `${upload.bank_receipt.currency ?? "TRY"} · Dekont`,
    };
  }
  if (upload.cheque) {
    const waiting = (upload.parsed_data_json as { amount_needs_review?: boolean } | null)?.amount_needs_review;
    return {
      value: num(upload.cheque.amount),
      unit: waiting
        ? `${upload.cheque.currency ?? "TRY"} · Banka çeki · tutar onay bekliyor`
        : `${upload.cheque.currency ?? "TRY"} · Banka çeki (nakit sayılır)`,
    };
  }
  if (upload.expense) {
    return {
      value: num(upload.expense.amount),
      unit: `${upload.expense.currency ?? "TRY"} · Gider`,
    };
  }
  if (upload.z_report) {
    return {
      value: num(upload.z_report.net_sales),
      unit: `${upload.z_report.currency ?? "TRY"} · Z Net`,
    };
  }
  if (upload.dealer_daily_report) {
    return {
      value: num(upload.dealer_daily_report.net_sales_try),
      unit: "TRY · SAP Net Satış",
    };
  }
  if (upload.corporate_purchase) {
    const c = upload.corporate_purchase;
    return {
      value: num(c.amount),
      unit: `${c.currency ?? "TRY"} · ${c.type === "staff_premium" ? "Personel primi (alışveriş)" : `${corporatePurchaseTypeLabel(c.type)} alışveriş`}`,
    };
  }
  return null;
}

function ParsedFields({
  upload,
  expectedDate,
  onConfirmAmount,
  confirmingAmount,
  onFixChequeDate,
}: {
  upload: UploadRow;
  expectedDate?: string;
  onConfirmAmount?: (amount: number) => void;
  confirmingAmount?: boolean;
  onFixChequeDate?: (chequeDate: string) => void;
}) {
  if (upload.pos_slips && upload.pos_slips.length > 0) {
    // Her banka kendi satırında: ortak terminal slibinde iki banka görünür,
    // tek bankalı slipte tek satır.
    return (
      <div className="w-full space-y-2">
        {upload.pos_slips.map((p) => {
          const dateStr = p.slip_date
            ? new Date(p.slip_date).toLocaleDateString("tr-TR")
            : "—";
          return (
            <div key={p.id} className="grid grid-cols-2 lg:grid-cols-4 gap-4 w-full">
              <MiniField label="Banka" value={p.bank_name ?? "—"} />
              <MiniField label="Tarih" value={dateStr} />
              <MiniField label="Terminal" value={p.terminal_no ?? "—"} />
              <MiniField
                label="Net"
                value={`${TRY_FMT.format(num(p.net_amount))} ₺${
                  p.sales_count != null ? ` · ${p.sales_count} işlem` : ""
                }`}
              />
            </div>
          );
        })}
      </div>
    );
  }
  if (upload.corporate_purchase) {
    const c = upload.corporate_purchase;
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 w-full">
        <MiniField label="Kim aldı" value={c.person_name} />
        <MiniField label="Şirket" value={c.company_name ?? (c.type === "corporate" ? "—" : corporatePurchaseTypeLabel(c.type))} />
        <MiniField label="Tutar" value={`${TRY_FMT.format(num(c.amount))} ${c.currency ?? "TRY"}`} />
        <MiniField label="Ödeme" value={c.type === "staff_premium" ? "Prim karşılığı" : c.type === "corporate" ? "Kasadan ödeme yok · firma hesabına işlenir" : "Kasadan ödeme yok · yönetim alışverişi"} />
      </div>
    );
  }
  if (upload.store_summary) {
    const s = upload.store_summary;
    const dateStr = expectedDate
      ? new Date(`${expectedDate}T00:00:00.000Z`).toLocaleDateString("tr-TR")
      : "—";
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 w-full">
        <MiniField label="Tarih" value={dateStr} />
        <MiniField label="Nakit" value={`${TRY_FMT.format(num(s.cash_sales))} ₺`} />
        <MiniField
          label="Kredi Kartı"
          value={`${TRY_FMT.format(num(s.credit_card_total))} ₺`}
        />
        <MiniField
          label="Kartuş Puan"
          value={`${TRY_FMT.format(num(s.loyalty_points_total))} ₺`}
        />
      </div>
    );
  }
  if (upload.bank_receipt) {
    const b = upload.bank_receipt;
    const dateStr = b.deposit_date
      ? new Date(b.deposit_date).toLocaleDateString("tr-TR")
      : "—";
    return (
      <div className="w-full space-y-3">
        <div className="grid grid-cols-3 gap-4 w-full">
          <MiniField label="Banka" value={b.bank_name ?? "—"} />
          <MiniField label="Tarih" value={dateStr} />
          <MiniField label={b.iban?.startsWith("Local Pay") ? "Referans" : "IBAN"} value={b.iban ?? "—"} />
        </div>
        {b.currency && b.currency !== "TRY" ? <ForeignReceiptTry upload={upload} receipt={b} /> : null}
      </div>
    );
  }
  if (upload.cheque) {
    const c = upload.cheque;
    // Çek iki kez okunur; iki okuma tutmadıysa tutar YÖNETİCİ onayı bekler
    // (adaylar mağazaya gösterilmez, sorulmaz), tarih akla yatkın
    // okunamadıysa boş kalır (22.12.2026).
    const p = upload.parsed_data_json as {
      amount_note?: string | null;
      amount_needs_review?: boolean;
      amount_candidates?: number[] | null;
      date_note?: string | null;
    } | null;
    const askOther = () => {
      const raw = window.prompt("Çekteki doğru tutar (₺), ör. 18140 ya da 18.140,00:");
      if (raw == null) return;
      const n = Number(raw.trim().replace(/\./g, "").replace(",", "."));
      if (!Number.isFinite(n) || n <= 0) {
        toast.error("Tutar anlaşılamadı");
        return;
      }
      onConfirmAmount?.(Math.round(n * 100) / 100);
    };
    const askDate = () => {
      const raw = window.prompt("Çekin üstündeki tarih (GG.AA.YYYY), ör. 21.01.2027:");
      if (raw == null) return;
      const iso = parseTrDate(raw);
      if (!iso) {
        toast.error("Tarih anlaşılamadı — GG.AA.YYYY yazın");
        return;
      }
      onFixChequeDate?.(iso);
    };
    return (
      <div className="w-full space-y-2">
        <div className="grid grid-cols-3 gap-4 w-full">
          <MiniField label="Banka" value={[c.bank_name, c.branch].filter(Boolean).join(" · ") || "—"} />
          <MiniField label="Çek No" value={c.cheque_no ?? "—"} />
          <MiniField
            label="Çek tarihi"
            value={c.cheque_date ? new Date(c.cheque_date).toLocaleDateString("tr-TR") : "—"}
          />
        </div>
        {p?.amount_needs_review && onConfirmAmount ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-amber-200">
            <span className="text-sm font-medium text-amber-900">Çekteki doğru tutar hangisi?</span>
            {(p.amount_candidates ?? []).map((v) => (
              <Button
                key={v}
                size="sm"
                variant="outline"
                className="h-8 bg-white tabular-nums"
                disabled={confirmingAmount}
                onClick={() => onConfirmAmount(v)}
              >
                {TRY_FMT.format(v)} ₺
              </Button>
            ))}
            <Button size="sm" variant="ghost" className="h-8" disabled={confirmingAmount} onClick={askOther}>
              Başka tutar
            </Button>
            <span className="w-full text-xs text-amber-800">
              {p.amount_note ? `${p.amount_note} ` : ""}Tutar onaylanmadan gün kilitlenemez.
            </span>
          </div>
        ) : null}
        {p?.amount_needs_review && !onConfirmAmount ? (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            Çekin tutarı yönetici onayı bekliyor. Yöneticinize bildirin; onaylanmadan gün kilitlenemez.
          </p>
        ) : null}
        {!c.cheque_date && onFixChequeDate ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-amber-200">
            <span className="text-sm text-amber-900">{p?.date_note ?? "Çek tarihi okunamadı."}</span>
            <Button size="sm" variant="outline" className="h-8 bg-white" disabled={confirmingAmount} onClick={askDate}>
              Tarihi gir
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  if (upload.expense) {
    const e = upload.expense;
    const dateStr = e.expense_date
      ? new Date(e.expense_date).toLocaleDateString("tr-TR")
      : "—";
    // El yazısı faturada tutar birkaç yerde geçer; okumalar çelişti ya da
    // düzeltildiyse sebebini burada söyle (16.11.2026).
    const p = upload.parsed_data_json as {
      amount_note?: string | null;
      amount_needs_review?: boolean;
      amount_candidates?: number[] | null;
    } | null;
    const askOther = () => {
      const raw = window.prompt("Faturadaki doğru tutar (₺), ör. 470 ya da 1.799,90:");
      if (raw == null) return;
      const n = Number(raw.trim().replace(/\./g, "").replace(",", "."));
      if (!Number.isFinite(n) || n <= 0) {
        toast.error("Tutar anlaşılamadı");
        return;
      }
      onConfirmAmount?.(Math.round(n * 100) / 100);
    };
    return (
      <div className="w-full space-y-2">
        <div className="grid grid-cols-3 gap-4 w-full">
          <MiniField label="Tarih" value={dateStr} />
          <MiniField label="Kategori" value={e.category} />
          <MiniField label="Belge no" value={e.document_no && e.document_no !== "?" ? e.document_no : "—"} />
          <MiniField label="Açıklama" value={e.description ?? "—"} />
        </div>
        {p?.amount_note ? (
          <p
            className={`rounded-lg px-3 py-2 text-sm ${
              p.amount_needs_review
                ? "bg-amber-50 text-amber-900 ring-1 ring-amber-200"
                : "bg-muted/50 text-muted-foreground"
            }`}
          >
            {p.amount_needs_review ? "⚠ " : ""}
            {p.amount_note}
          </p>
        ) : null}
        {p?.amount_needs_review && onConfirmAmount ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-amber-200">
            <span className="text-sm font-medium text-amber-900">Faturadaki doğru tutar hangisi?</span>
            {(p.amount_candidates ?? []).map((c) => (
              <Button
                key={c}
                size="sm"
                variant="outline"
                className="h-8 bg-white tabular-nums"
                disabled={confirmingAmount}
                onClick={() => onConfirmAmount(c)}
              >
                {TRY_FMT.format(c)} ₺
              </Button>
            ))}
            <Button size="sm" variant="ghost" className="h-8" disabled={confirmingAmount} onClick={askOther}>
              Başka tutar
            </Button>
            <span className="w-full text-xs text-amber-800">Tutar onaylanmadan gün kilitlenemez.</span>
          </div>
        ) : null}
      </div>
    );
  }
  if (upload.z_report) {
    const z = upload.z_report;
    const dateStr = z.report_date
      ? new Date(z.report_date).toLocaleDateString("tr-TR")
      : "—";
    return (
      <div className="grid grid-cols-3 gap-4 w-full">
        <MiniField label="Z No" value={z.report_no ?? "—"} />
        <MiniField label="Tarih" value={dateStr} />
        <MiniField
          label="Brüt Satış"
          value={`${TRY_FMT.format(num(z.gross_sales))} ₺`}
        />
      </div>
    );
  }
  if (upload.dealer_daily_report) {
    const d = upload.dealer_daily_report;
    const dateStr = d.report_date
      ? new Date(d.report_date).toLocaleDateString("tr-TR")
      : "—";
    return (
      <div className="grid grid-cols-3 gap-4 w-full">
        <MiniField
          label="Mağaza"
          value={d.store_code ? `${d.store_code}` : "—"}
        />
        <MiniField label="Tarih" value={dateStr} />
        <MiniField
          label="Kartuş Puan"
          value={`${TRY_FMT.format(num(d.loyalty_try))} ₺`}
        />
        {d.cash_try != null ? (
          <MiniField label="Nakit" value={`${TRY_FMT.format(num(d.cash_try))} ₺`} />
        ) : null}
        {d.card_try != null ? (
          <MiniField label="Kredi Kartı" value={`${TRY_FMT.format(num(d.card_try))} ₺`} />
        ) : null}
        {d.gift_card_try != null && Math.abs(num(d.gift_card_try)) > 0.005 ? (
          <MiniField label="Hediye Kart" value={`${TRY_FMT.format(num(d.gift_card_try))} ₺`} />
        ) : null}
        <MiniField label="Fiş Sayısı" value={String(d.transaction_count)} />
        <MiniField label="Satır" value={String(d.line_count)} />
        <MiniField
          label="İade"
          value={
            d.refund_total_try != null && Math.abs(num(d.refund_total_try)) > 0.005
              ? `${d.refund_count} satır · ${TRY_FMT.format(num(d.refund_total_try))} ₺`
              : String(d.refund_count)
          }
        />
      </div>
    );
  }
  // OCR henüz tamamlanmadı — animasyonlu aşama göstergesi
  if (upload.status === "pending" || upload.status === "processing") {
    return <OcrProgressIndicator />;
  }
  return null;
}

// Görsel amaçlı 3-aşama OCR göstergesi.
// Gerçek backend aşaması değil — sadece kullanıcıya "iş yapılıyor" hissi verir.
function OcrProgressIndicator() {
  const stages = [
    { icon: ScanLine, label: "Tanıma" },
    { icon: Sparkles, label: "Çıkarım" },
    { icon: ShieldCheck, label: "Doğrulama" },
  ] as const;
  const [active, setActive] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setActive((v) => (v + 1) % stages.length);
    }, 1100);
    return () => clearInterval(id);
  }, [stages.length]);

  return (
    <div className="flex flex-col items-center gap-1.5 py-1">
      <div className="flex items-center gap-1.5">
        {stages.map((s, idx) => {
          const Icon = s.icon;
          const isActive = idx === active;
          const isDone = idx < active;
          return (
            <div key={s.label} className="flex items-center gap-1.5">
              <div
                className={`relative h-7 w-7 rounded-full flex items-center justify-center transition-all duration-500 ${
                  isActive
                    ? "bg-violet-500 text-white shadow-md shadow-violet-500/40 scale-110"
                    : isDone
                      ? "bg-violet-100 text-violet-600"
                      : "bg-slate-100 text-slate-400"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {isActive && (
                  <span className="absolute inset-0 rounded-full bg-violet-400/30 animate-ping" />
                )}
              </div>
              {idx < stages.length - 1 && (
                <div
                  className={`h-0.5 w-6 rounded-full transition-colors duration-500 ${
                    idx < active ? "bg-violet-400" : "bg-slate-200"
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="text-[11px] font-medium text-violet-600 tabular-nums tracking-wide">
        {stages[active]!.label}…
      </div>
    </div>
  );
}

function MiniField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
        {label}
      </div>
      <div className="text-sm font-medium text-foreground truncate mt-0.5">
        {value}
      </div>
    </div>
  );
}

// Eski detail panellerini hâlâ export ediyoruz (başka yerden kullanılabilir).
void PosSlipDetails;
void StoreSummaryDetails;
void BankReceiptDetails;

/**
 * DÖVİZ DEKONTU (sahibi, 29.11.2026): dekont kendi para biriminde okunur;
 * mağaza kasada kaç TL saydığını YAZAR, sistem kuru gösterir (TL ÷ döviz).
 * TL girilmeden dekont kasada 0 sayılır ve mağaza günü kilitleyemez.
 */
function ForeignReceiptTry({ upload, receipt }: { upload: UploadRow; receipt: BankReceipt }) {
  const utils = trpc.useUtils();
  const meta = (upload.user_meta_json as {
    receipt_amount_try?: number;
    receipt_try_by_name?: string;
    receipt_try_at?: string;
  } | null) ?? {};
  const fx = num(receipt.amount);
  const tl = meta.receipt_amount_try ?? null;
  const rate = receipt.fx_rate_used != null ? num(receipt.fx_rate_used) : tl != null && fx > 0 ? tl / fx : null;
  const [editing, setEditing] = useState(tl == null);
  const [value, setValue] = useState<number | undefined>(tl ?? undefined);
  const save = trpc.upload.setReceiptTry.useMutation({
    onSuccess: () => {
      toast.success("TL karşılığı kaydedildi");
      setEditing(false);
      utils.upload.listForStoreDate.invalidate();
      utils.dailyRecord.entriesForStoreDate.invalidate();
      utils.dailyRecord.reconciliation.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const cur = receipt.currency;
  const preview = value != null && value > 0 && fx > 0 ? value / fx : null;

  if (!editing && tl != null && rate != null) {
    return (
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-sm">
        <span>
          Kasada sayılan: <span className="font-semibold tabular-nums">{TRY_FMT.format(tl)} ₺</span>
        </span>
        <span className="tabular-nums">
          Kur: <span className="font-semibold">{TRY_FMT.format(rate)}</span>
          <span className="text-muted-foreground">
            {" "}
            ({TRY_FMT.format(tl)} ÷ {TRY_FMT.format(fx)} {cur})
          </span>
        </span>
        {meta.receipt_try_by_name ? (
          <span className="text-xs text-muted-foreground">
            {meta.receipt_try_by_name}
            {meta.receipt_try_at ? ` · ${new Date(meta.receipt_try_at).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
        ) : null}
        <button type="button" onClick={() => setEditing(true)} className="text-xs font-medium text-primary hover:underline">
          Değiştir
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950">
      <div className="font-semibold">
        Bu dekont {TRY_FMT.format(fx)} {cur}. Kasada kaç TL olarak saydınız?
      </div>
      <div className="mt-0.5 text-xs text-amber-900/80">
        TL karşılığı yazılmadan dekont kasada sayılmaz ve gün kilitlenemez.
      </div>
      <form
        className="mt-2 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (value == null || value <= 0) return;
          save.mutate({ id: upload.id, amount_try: Math.round(value * 100) / 100 });
        }}
      >
        <div className="w-44">
          <MoneyInput placeholder="0,00" value={value} onChange={setValue} aria-label="Kasada sayılan TL" />
        </div>
        <span className="text-xs">₺</span>
        <Button type="submit" size="sm" disabled={value == null || value <= 0 || save.isPending}>
          Kaydet
        </Button>
        {preview != null ? (
          <span className="text-xs tabular-nums text-amber-900/80">
            Kur: {TRY_FMT.format(preview)} ({cur} başına)
          </span>
        ) : null}
      </form>
    </div>
  );
}
void ExpenseDetails;

/**
 * Yönetici: POS gün sonu alınamadığında bankadan öğrenilen tutarı fiş olarak
 * ekler. Banka listesi o günün diğer fişlerinden gelir; serbest yazılabilir.
 */
/** Yönetici: çekin fotoğrafı yoksa banka çekini elle ekler (nakit sayılır). */
function ManualChequeDialog({
  date,
  pending,
  onClose,
  onSave,
}: {
  date: string;
  pending: boolean;
  onClose: () => void;
  onSave: (v: {
    bank_name: string;
    branch?: string;
    cheque_no?: string;
    drawer_name?: string;
    cheque_date?: string;
    amount: number;
    note: string;
  }) => void;
}) {
  const [bank, setBank] = useState("");
  const [branch, setBranch] = useState("");
  const [no, setNo] = useState("");
  const [drawer, setDrawer] = useState("");
  const [chequeDate, setChequeDate] = useState(date);
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [note, setNote] = useState("");
  const ok = bank.trim().length >= 2 && !!amount && amount > 0 && note.trim().length >= 5;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Elle banka çeki — {date.split("-").reverse().join(".")}</DialogTitle>
          <DialogDescription>
            Çekin fotoğrafı yüklenemediyse tutarı buradan girin. Gerçek çek gibi kasada nakit
            sayılır, &quot;Elle giriş&quot; etiketiyle görünür ve gün doğrulaması yeniden hesaplanır.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Banka</Label>
            <Input value={bank} onChange={(e) => setBank(e.target.value)} placeholder="Near East Bank" autoFocus />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Şube</Label>
            <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="isteğe bağlı" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Çek No</Label>
            <Input value={no} onChange={(e) => setNo(e.target.value)} placeholder="isteğe bağlı" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Çeki veren</Label>
            <Input value={drawer} onChange={(e) => setDrawer(e.target.value)} placeholder="isteğe bağlı" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Çek tarihi</Label>
            <Input type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Tutar (₺)</Label>
            <MoneyInput value={amount} onChange={setAmount} />
          </div>
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-muted-foreground">Kaynak (zorunlu)</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Çek elde, fotoğrafı çekilmedi — Alp gördü" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
          <Button
            disabled={!ok || pending}
            onClick={() =>
              onSave({
                bank_name: bank.trim(),
                branch: branch.trim() || undefined,
                cheque_no: no.trim() || undefined,
                drawer_name: drawer.trim() || undefined,
                cheque_date: chequeDate || undefined,
                amount: amount!,
                note: note.trim(),
              })
            }
          >
            {pending ? "Ekleniyor…" : "Çeki ekle"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ManualBankDialog({
  date,
  pending,
  onClose,
  onSave,
}: {
  date: string;
  pending: boolean;
  onClose: () => void;
  onSave: (v: { bank_name: string; reference?: string; amount: number; note: string }) => void;
}) {
  const KNOWN = ["Türkiye İş Bankası", "Garanti", "Ziraat", "Halkbank", "Yapı Kredi", "Koopbank", "Nova Bank", "Asbank", "Limasol Türk Kooperatif Bankası", "Local Pay"];
  const [bank, setBank] = useState("");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [note, setNote] = useState("");
  const ok = bank.trim().length >= 2 && !!amount && amount > 0 && note.trim().length >= 5;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Elle İban dekontu — {date.split("-").reverse().join(".")}</DialogTitle>
          <DialogDescription>
            Mağaza dekont fotoğrafını çekmediyse ve havalenin bankaya yattığı kontrol edildiyse tutarı girin. Gerçek dekont gibi sayılır, &quot;Elle giriş&quot;
            etiketiyle görünür ve gün doğrulaması yeniden hesaplanır.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-muted-foreground">Banka (paranın yattığı hesap)</Label>
            <Input list="manual-bank-names" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="Garanti" autoFocus />
            <datalist id="manual-bank-names">
              {KNOWN.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Referans / gönderen</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="isteğe bağlı" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Tutar (₺)</Label>
            <MoneyInput value={amount} onChange={setAmount} />
          </div>
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-muted-foreground">Kaynak (zorunlu)</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Banka hesabında görüldü — dekont çekilmemiş, Alp 25.10" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
          <Button disabled={!ok || pending} onClick={() => onSave({ bank_name: bank.trim(), reference: reference.trim() || undefined, amount: amount!, note: note.trim() })}>
            {pending ? "Ekleniyor…" : "Dekontu ekle"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ManualPosDialog({
  date,
  banks,
  pending,
  onClose,
  onSave,
}: {
  date: string;
  banks: string[];
  pending: boolean;
  onClose: () => void;
  onSave: (v: { bank_name: string; terminal_no?: string; amount: number; note: string }) => void;
}) {
  const KNOWN = ["Türkiye İş Bankası", "Yapı Kredi", "Koopbank", "Nova Bank", "Ziraat", "Garanti", "Halkbank", "Asbank", "Limasol Türk Kooperatif Bankası"];
  const options = Array.from(new Set([...banks, ...KNOWN]));
  const [bank, setBank] = useState(banks[0] ?? "");
  const [terminal, setTerminal] = useState("");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [note, setNote] = useState("");
  const ok = bank.trim().length >= 2 && !!amount && amount > 0 && note.trim().length >= 5;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Elle POS fişi — {date.split("-").reverse().join(".")}</DialogTitle>
          <DialogDescription>
            POS cihazından gün sonu alınamadıysa bankadan öğrenilen net tutarı girin. Gerçek fiş gibi sayılır, &quot;Elle giriş&quot; etiketiyle görünür ve
            gün doğrulaması yeniden hesaplanır.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-muted-foreground">Banka</Label>
            <Input list="manual-pos-banks" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="Türkiye İş Bankası" autoFocus />
            <datalist id="manual-pos-banks">
              {options.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Terminal / cihaz</Label>
            <Input value={terminal} onChange={(e) => setTerminal(e.target.value)} placeholder="yazar kasa POS" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Net tutar (₺)</Label>
            <MoneyInput value={amount} onChange={setAmount} />
          </div>
          <div className="col-span-2 space-y-1">
            <Label className="text-xs text-muted-foreground">Kaynak (zorunlu)</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Banka ekstresi — gün sonu alınamadı, Alp 12.10" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
          <Button disabled={!ok || pending} onClick={() => onSave({ bank_name: bank.trim(), terminal_no: terminal.trim() || undefined, amount: amount!, note: note.trim() })}>
            {pending ? "Ekleniyor…" : "Fişi ekle"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
