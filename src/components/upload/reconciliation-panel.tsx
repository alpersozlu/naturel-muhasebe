"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "sonner";
import {
  ShieldCheck,
  Check,
  X,
  AlertTriangle,
  AlertCircle,
  ShieldAlert,
  Layers,
  Lock,
  LockOpen,
  Loader2,
  XCircle,
  Save,
  RefreshCw,
  Pencil,
  Radio,
  CalendarClock,
  Clock,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { incompleteNotice, summaryCheck, summaryWaivedHere } from "./merge-wording";
import { OptimumShareCard } from "@/components/shared/optimum-share-card";
import { fmtShare, type OptimumShare } from "@/lib/optimum-share";
import { awaitingSyncText, nebimCompareState, storeClock } from "@/lib/nebim-compare-state";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

function fmtDateShort(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

const TRY_FMT = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Gün sonu Mutabakat / Uzlaşma paneli — /upload sayfasının altında durur.
 * Üst kısım: hangi belgeler var/eksik (checklist).
 * Orta kısım: belge tutarı vs mağaza özeti karşılaştırma tablosu + kasa farkı.
 * Alt kısım: notlar (fark açıklaması) + Kaydet + Yeniden + (admin) Kilitle.
 */
export function ReconciliationPanel({
  storeId,
  date,
  canApprove,
}: {
  storeId: string;
  date: string;
  canApprove: boolean;
}) {
  const confirmDialog = useConfirm();
  const disabled = !storeId || !date;
  const utils = trpc.useUtils();
  const { data, isLoading, refetch, isRefetching } =
    trpc.dailyRecord.reconciliation.useQuery(
      { store_id: storeId, date },
      { enabled: !disabled, refetchInterval: 5000 }
    );

  const approve = trpc.dailyRecord.approve.useMutation({
    onSuccess: () => {
      toast.success("Gün doğrulandı (kilit için Doğrulama Sistemi)");
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  const lockDay = trpc.dailyRecord.approveAndLock.useMutation({
    onSuccess: () => {
      toast.success("Gün kilitlendi — artık değişiklik yapılamaz");
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  // "Hiç satış olmadı": the day closes with 0,00 and locks, no document asked.
  const closeNoSales = trpc.dailyRecord.closeNoSales.useMutation({
    onSuccess: () => {
      toast.success("Gün satışsız olarak 0,00 ₺ ile kapatıldı");
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  // Admin only (the server enforces it): reopen a locked day to add or fix
  // documents, then lock it again.
  const { data: me } = trpc.user.me.useQuery();
  const isAdminUser = me?.role === "admin";
  const unlockDay = trpc.dailyRecord.unlock.useMutation({
    onSuccess: () => {
      toast.success("Kilit açıldı — belge ekleyip günü yeniden kilitleyebilirsiniz");
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  const saveNotes = trpc.dailyRecord.saveReconciliationNotes.useMutation({
    onSuccess: () => {
      toast.success("Notlar kaydedildi");
      utils.dailyRecord.reconciliation.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  // Local notes state — server'dan gelen notla initialize edilir
  const [notes, setNotes] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  // Doğrulama onay modal'ı için uyarı listesi (boş = modal kapalı)
  const [confirmWarnings, setConfirmWarnings] = useState<string[] | null>(null);
  useEffect(() => {
    if (!notesDirty && data?.reconciliation_notes !== undefined) {
      setNotes(data?.reconciliation_notes ?? "");
    }
  }, [data?.reconciliation_notes, notesDirty]);

  if (disabled || isLoading || !data) {
    return null;
  }

  // Doğrulamayı gerçekten çalıştır (not varsa önce kaydet)
  const runApprove = () => {
    if (!data.daily_record_id) return;
    if (notesDirty) {
      saveNotes.mutate(
        { store_id: storeId, date, notes },
        {
          onSuccess: () => {
            setNotesDirty(false);
            approve.mutate({ id: data.daily_record_id! });
          },
        }
      );
    } else {
      approve.mutate({ id: data.daily_record_id! });
    }
  };

  // Doğrula butonuna basınca: uyarı varsa modal aç, yoksa direkt doğrula
  const handleApproveClick = () => {
    const warnings: string[] = [];
    if (!data.has_z) {
      warnings.push(
        "Z Raporu / El Faturası YOK. Toplam Z sıfır — bu büyük bir eksiklik."
      );
    }
    const diff = data.verification?.difference ?? 0;
    if (Math.abs(diff) > 5) {
      const fmt = TRY_FMT.format(Math.abs(diff));
      warnings.push(
        diff < 0
          ? `GENEL TOPLAM ${fmt} ₺ EKSİK — belge özetten az, kayıp riski.`
          : `GENEL TOPLAM ${fmt} ₺ FAZLA — belge özetten yüksek.`
      );
    }
    if (warnings.length > 0) {
      setConfirmWarnings(warnings);
    } else {
      runApprove();
    }
  };

  const isLocked = data.daily_record_status === "locked";
  const v = data.verification;

  if (data.no_sales) {
    const nebimLines = data.nebim_summary?.line_count ?? 0;
    return (
      <Card className="mt-6">
        <CardContent className="p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
              <Lock className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold leading-tight">Satış olmadı</div>
              <div className="mt-1 text-sm text-muted-foreground">
                {fmtDateShort(date)} günü <span className="font-medium text-foreground tabular-nums">0,00 ₺</span> ile
                kapatıldı ve kilitlendi. Bu gün için belge beklenmez.
              </div>
              {"locked_at" in data && data.locked_at ? (
                <div className="mt-2 text-xs text-muted-foreground tabular-nums">
                  {data.locked_by_name ? `${data.locked_by_name} · ` : ""}
                  {new Date(data.locked_at).toLocaleString("tr-TR", {
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </div>
              ) : null}
            </div>
            {isAdminUser && data.daily_record_id ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={unlockDay.isPending}
                onClick={async () => {
                  if (
                    await confirmDialog({
                      title: "Kilit açılsın mı?",
                      description:
                        "\"Satış olmadı\" kapanışı kalkar; gün yeniden boş ve açık olur, belge yüklenebilir.",
                      confirmLabel: "Kilidi aç",
                    })
                  ) {
                    unlockDay.mutate({ id: data.daily_record_id! });
                  }
                }}
              >
                {unlockDay.isPending ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LockOpen className="mr-1.5 h-3.5 w-3.5" />
                )}
                Kilidi aç
              </Button>
            ) : null}
          </div>
          {nebimLines > 0 ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-rose-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="text-sm">
                <span className="font-semibold">Nebim&apos;de bu gün satış görünüyor:</span>{" "}
                net <span className="tabular-nums">{TRY_FMT.format(data.nebim_summary?.net ?? 0)} ₺</span> ({nebimLines} satır).
                Gün satışsız kapatılmış olamaz — yönetici kilidi açmalı, belgeler yüklenmeli.
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="mt-6 border-primary/30">
      <CardContent className="p-6">
        <div className="flex items-start gap-3 mb-5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="flex-1">
            <div className="text-base font-semibold leading-tight flex items-center gap-2 flex-wrap">
              {data.merge ? "Grup Uzlaşması (Birleşik Günler)" : "Gün Uzlaşması"}
              {data.merge ? (
                <span className="inline-flex items-center rounded-full bg-violet-100 text-violet-700 px-2 py-0.5 text-[11px] font-medium">
                  {data.merge.day_count} gün · {fmtDateShort(data.merge.start_date)} → {fmtDateShort(data.merge.end_date)}
                </span>
              ) : null}
            </div>
            <div className="text-sm text-muted-foreground mt-0.5">
              {data.merge
                ? "Birleşik günlerin TOPLAM belgeleri ile tek Mağaza Özeti karşılaştırılır."
                : "Yüklenen belgeleri Mağaza Özeti ile karşılaştır — kasa farkını tespit et."}
            </div>
            {data.cumulative ? (
              <div className="mt-2 inline-flex items-start gap-2 rounded-lg bg-orange-50 border border-orange-200 px-3 py-1.5 text-[11px] text-orange-900">
                <Layers className="h-3.5 w-3.5 shrink-0 mt-0.5 text-orange-600" />
                <span>
                  Kümülatif kasa: bu günün özetinden{" "}
                  {data.cumulative.prev_date
                    ? fmtDateShort(data.cumulative.prev_date)
                    : "önceki gün"}{" "}
                  özeti düşülüyor — gerçek satış = bugün − önceki gün.
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {/* Checklist */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-5">
          <CheckItem
            ok={data.has_z}
            label={
              data.has_z_report && data.has_manual_invoice
                ? "Z Raporu + El Faturası"
                : data.has_z_report
                  ? "Z Raporu"
                  : data.has_manual_invoice
                    ? "El Faturası (Z yerine)"
                    : "Z Raporu veya El Faturası"
            }
          />
          <CheckItem
            ok={data.pos_count > 0}
            label={
              data.pos_count > 0
                ? `${data.pos_count} POS Fişi`
                : "POS Fişi (en az 1)"
            }
          />
          {(() => {
            // Birleşik günlerde özet yalnız son güne yüklenir; önceki günlerde istenmez.
            const sc = summaryCheck(data.merge, data.has_summary, fmtDateShort);
            return <CheckItem ok={data.has_summary} label={sc.label} waived={sc.waived} />;
          })()}
          <CheckItem
            ok={
              !data.requires_cash_proof ||
              data.has_reported_cash ||
              data.has_bank_receipt ||
              data.has_gift_voucher ||
              data.has_cheque ||
              data.has_expenses
            }
            optional={!data.requires_cash_proof}
            label={
              !data.requires_cash_proof
                ? data.has_summary
                  ? "Nakit Yok (POS-only gün)"
                  : "Nakit Kaynağı (özet bekleniyor)"
                : (() => {
                    const parts: string[] = [];
                    if (data.has_reported_cash) parts.push("Sayım");
                    if (data.has_bank_receipt) parts.push("Dekont");
                    if (data.has_gift_voucher) parts.push("Hediye");
                    if (data.has_cheque) parts.push("Çek");
                    if (data.has_expenses) parts.push("Masraf");
                    return parts.length > 0
                      ? `Nakit Kaynağı (${parts.join(" + ")})`
                      : "Nakit Kaynağı (Sayım / Dekont / Hediye / Çek / Masraf)";
                  })()
            }
          />
        </div>

        {/* Status banner — incomplete/error/locked durumları */}
        <StatusBanner data={data} />

        {/* Hiç satış olmadı — yalnız içi boş, açık günde (kural sunucuda) */}
        {data.can_close_no_sales && !isLocked ? (
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-muted-foreground">
              Mağaza açıktı ama hiç satış yapılmadıysa belge yüklemeden günü kapatın.
            </div>
            <Button
              variant="outline"
              className="shrink-0"
              disabled={closeNoSales.isPending}
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: "Gün satışsız kapatılsın mı?",
                    description: `${fmtDateShort(date)} günü 0,00 ₺ ile kapanır ve kilitlenir. Bu güne belge eklenemez; kilidi yalnızca yönetici açabilir.`,
                    confirmLabel: "Satış olmadı, kapat",
                  })
                ) {
                  closeNoSales.mutate({ store_id: storeId, date });
                }
              }}
            >
              {closeNoSales.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Hiç satış olmadı
            </Button>
          </div>
        ) : null}

        {/* Z eksik — özel kritik uyarı (Toplam Z sıfır = büyük eksiklik) */}
        {data.exists && !data.has_z && !isLocked ? (
          <div className="mt-3 rounded-2xl border-2 border-rose-300 bg-gradient-to-r from-rose-50 to-rose-50/40 p-4 flex items-start gap-3 animate-fade-in shadow-sm">
            <AlertCircle className="h-6 w-6 text-rose-600 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm text-rose-900">
                🚨 Z Raporu / El Faturası eksik — Toplam Z sıfır!
              </div>
              <div className="text-xs text-rose-700/90 mt-1">
                Gün sonu Z raporu (veya yerine geçen el faturası) yüklenmedi.
                Bu olmadan satışların mali kaydı doğrulanamaz. Lütfen Z raporunu
                yükleyin — yoksa el faturası girin.
              </div>
            </div>
          </div>
        ) : null}

        {/* 25–31 Aralık: Toplam Z = günün satışı. Tutmazsa gün kapatılamaz. */}
        {v?.z_equal && !isLocked ? (
          <div className="mt-3 rounded-2xl border-2 border-rose-300 bg-gradient-to-r from-rose-50 to-rose-50/40 p-4 flex items-start gap-3 shadow-sm">
            <AlertCircle className="h-6 w-6 text-rose-600 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm text-rose-900">
                Toplam Z satışa eşit değil — gün kapatılamaz
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">Toplam Z</div>
                  <div className="tabular-nums font-semibold text-rose-900">{TRY_FMT.format(v.z_equal.combined)} ₺</div>
                </div>
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">Toplam satış</div>
                  <div className="tabular-nums font-semibold text-rose-900">{TRY_FMT.format(v.z_equal.sales)} ₺</div>
                </div>
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">{v.z_equal.diff < 0 ? "Eksik" : "Fazla"}</div>
                  <div className="tabular-nums font-semibold text-rose-700">{TRY_FMT.format(Math.abs(v.z_equal.diff))} ₺</div>
                </div>
              </div>
              {v.z_equal.manual_invoice > 0.005 ? (
                <div className="text-[11px] text-rose-700/80 mt-1.5">
                  Toplam Z = Z raporu {TRY_FMT.format(v.z_equal.z_report)} ₺ + El Faturası {TRY_FMT.format(v.z_equal.manual_invoice)} ₺.
                </div>
              ) : null}
              <div className="text-xs text-rose-800 mt-2 leading-relaxed">
                25–31 Aralık arasında Toplam Z, günün toplam satışına eşit olmalı.{" "}
                {v.z_equal.diff < 0 ? (
                  <>
                    Kalan tutar için Z kesin ya da <span className="font-semibold">El Faturası</span> ekleyin.
                  </>
                ) : (
                  <>
                    Z raporunu ve El Faturalarını kontrol edin; aynı satış hem Z&apos;de hem El Faturası&apos;nda olabilir.
                  </>
                )}{" "}
                Tutarlar eşitlenince &quot;Günü Kilitle&quot; açılır.
              </div>
            </div>
          </div>
        ) : null}

        {/* Z below Visa — the day cannot be closed until it is fixed.
            Eşitlik uyarısı varken gösterilmez: satışa ulaşan Z, Visa'yı da geçer. */}
        {v?.z_floor && !v?.z_equal && !isLocked ? (
          <div className="mt-3 rounded-2xl border-2 border-rose-300 bg-gradient-to-r from-rose-50 to-rose-50/40 p-4 flex items-start gap-3 shadow-sm">
            <AlertCircle className="h-6 w-6 text-rose-600 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm text-rose-900">
                Z raporu Visa&apos;nın altında — gün kapatılamaz
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">Toplam Z</div>
                  <div className="tabular-nums font-semibold text-rose-900">{TRY_FMT.format(v.z_floor.combined)} ₺</div>
                </div>
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">Visa (kart satışı)</div>
                  <div className="tabular-nums font-semibold text-rose-900">{TRY_FMT.format(v.z_floor.visa)} ₺</div>
                </div>
                <div className="rounded-lg bg-white/80 border border-rose-200 px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-rose-700/80">Eksik</div>
                  <div className="tabular-nums font-semibold text-rose-700">{TRY_FMT.format(v.z_floor.shortfall)} ₺</div>
                </div>
              </div>
              <div className="text-[11px] text-rose-700/80 mt-1.5">
                Visa = yüklenen POS fişleri toplamı ({TRY_FMT.format(v.z_floor.pos_total)} ₺). Mağaza özeti kredi kartı{" "}
                {TRY_FMT.format(v.z_floor.summary_card)} ₺ yalnız fiş yüklenmediyse taban olur.
              </div>
              <div className="text-xs text-rose-800 mt-2 leading-relaxed">
                Z en az Visa kadar olmalı. Z raporunu kontrol edin; kartla yapılan bir satış yazar
                kasadan geçmediyse aradaki farkı <span className="font-semibold">El Faturası</span> ile
                tamamlayın. Z tutarı Visa&apos;ya ulaşınca &quot;Günü Kilitle&quot; açılır.
              </div>
            </div>
          </div>
        ) : null}

        {/* Optimum payı (sahibi, 29.10.2026): Yapı Kredi + Koopbank ↔ diğer bankalar. Uyarı, engel değil. */}
        {data.optimum && data.optimum.status !== "no_pos" ? (
          <div className="mt-3">
            <OptimumShareCard share={data.optimum} />
          </div>
        ) : null}

        {/* SAP Bayi Raporu vs Müdür Özeti — fark uyarı banner'ı (varsa) */}
        {v && v.rows ? <SapAlertBanner rows={v.rows} /> : null}

        {/* Comparison table — sadece verification varsa */}
        {v && v.rows && v.rows.length > 0 ? (
          <ComparisonTable rows={v.rows} difference={v.difference} />
        ) : null}

        {/* NEBİM canlı server karşılaştırması (3. kontrol — Derimod) */}
        {data.nebim_summary ? (
          <NebimCompareBanner n={data.nebim_summary} />
        ) : null}

        {/* Notes — sadece tablo gösteriliyorsa veya kilitli notlar varsa */}
        {(v || data.reconciliation_notes) ? (
          <div className="mt-5">
            <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Pencil className="h-3.5 w-3.5" />
              Mutabakat Notu
              {data.reconciliation_notes_at ? (
                <span className="text-[10px] text-muted-foreground/70 normal-case font-normal tracking-normal ml-1">
                  · son güncelleme{" "}
                  {new Date(data.reconciliation_notes_at).toLocaleString("tr-TR", {
                    day: "2-digit",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              ) : null}
            </label>
            <textarea
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                setNotesDirty(true);
              }}
              placeholder={
                v && Math.abs(v.difference) > 1
                  ? "Farkı açıkla: örn. müşteri fazla nakit verdi, üstü unutuldu; POS terminali iade yaptı; vb."
                  : "Bu gün için not (opsiyonel)..."
              }
              rows={2}
              disabled={isLocked && !canApprove}
              className="mt-2 w-full text-sm rounded-lg border border-input bg-background px-3 py-2 resize-y focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        ) : null}

        {/* Action bar — sol açıklama + sağda dikey status/aksiyon paneli */}
        <div className="mt-5 pt-5 border-t flex flex-col sm:flex-row items-stretch gap-4">
          {/* Sol: durum metni + ufak utility butonlar */}
          <div className="flex-1 flex flex-col gap-3 justify-between min-w-0">
            <div className="text-xs text-muted-foreground leading-relaxed">
              {isLocked
                ? "Bu gün kilitli — değişiklik yapılamaz."
                : data.status === "match"
                  ? "Tüm kalemler tutuyor — onaylamaya hazır."
                  : data.status === "mismatch"
                    ? "Fark var. Notla açıklayıp kaydedebilir, admin onayına bırakabilirsin."
                    : data.status === "incomplete"
                      ? "Eksik belgeler tamamlanınca mutabakat hesaplanır."
                      : "Doğrulamaya hazır."}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-3"
                onClick={() => {
                  setNotesDirty(false);
                  refetch();
                }}
                disabled={isRefetching}
              >
                {isRefetching ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                )}
                <span className="text-xs">Yeniden Mutabakat</span>
              </Button>
              {!isLocked && (v || notesDirty) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 px-3"
                  onClick={() => {
                    saveNotes.mutate(
                      { store_id: storeId, date, notes },
                      {
                        onSuccess: () => setNotesDirty(false),
                      }
                    );
                  }}
                  disabled={saveNotes.isPending || !notesDirty}
                >
                  {saveNotes.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  <span className="text-xs">Notu Kaydet</span>
                </Button>
              ) : null}
            </div>
          </div>

          {/* Sağ: dikey status pill + ana aksiyon butonu */}
          <div className="flex flex-col gap-2 sm:w-60 shrink-0">
            <StatusPill
              status={data.status}
              isLocked={isLocked}
              note={
                data.status === "incomplete" && summaryWaivedHere(data.merge, data.has_summary)
                  ? `Özet ${fmtDateShort(data.merge!.end_date)} gününe yüklenecek`
                  : undefined
              }
            />
            {canApprove && !isLocked && data.daily_record_id ? (
              <button
                type="button"
                onClick={handleApproveClick}
                disabled={
                  approve.isPending ||
                  saveNotes.isPending ||
                  !data.has_summary
                }
                className="flex items-center justify-center gap-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold px-5 py-4 transition-colors shadow-sm"
              >
                {approve.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                <span>Doğrula</span>
              </button>
            ) : null}

            {/* Kilitleme — doğrulandıktan sonra, gün kapanışı.
                Kilidi yalnız yönetici açabilir. */}
            {!isLocked && data.daily_record_id && data.has_summary ? (
              <button
                type="button"
                onClick={async () => {
                  const zf = v?.z_floor;
                  const ze = v?.z_equal;
                  if (ze && !isAdminUser) {
                    toast.error(
                      `Toplam Z satışa eşit değil: ${TRY_FMT.format(Math.abs(ze.diff))} ₺ ${ze.diff < 0 ? "eksik" : "fazla"}. 25–31 Aralık'ta eşitlenmeden gün kilitlenemez.`
                    );
                    return;
                  }
                  if (zf && !isAdminUser) {
                    toast.error(
                      `Z Visa'nın altında: ${TRY_FMT.format(zf.shortfall)} ₺ eksik. Farkı El Faturası ile tamamlayın, sonra kilitleyin.`
                    );
                    return;
                  }
                  // Optimum payı düşükse kapatmadan önce uyar (sahibi, 29.10.2026) — engel değil.
                  const op = data.optimum;
                  if (!zf && !ze && op && op.status === "low") {
                    const goOn = await confirmDialog({
                      title: `Optimum payı düşük (${fmtShare(op.share)}) — yine de kilitlensin mi?`,
                      description: `Optimum cihazı (Yapı Kredi + Koopbank) ${TRY_FMT.format(op.optimum)} ₺, diğer bankalar ${TRY_FMT.format(op.other)} ₺. Kural: Optimum gün sonu toplamı diğer bankaların toplamını geçmeli; kartla ödemelerde önce Optimum cihazını kullanın. Günü yine de kapatabilirsiniz, yönetici bu günü işaretli görür.`,
                      confirmLabel: "Yine de kilitle",
                      destructive: true,
                    });
                    if (!goOn) return;
                  }
                  if (
                    await confirmDialog(
                      ze
                        ? {
                            title: "Toplam Z satışa eşit değil — yine de kilitlensin mi?",
                            description: `Toplam Z ${TRY_FMT.format(ze.combined)} ₺, toplam satış ${TRY_FMT.format(ze.sales)} ₺ (${TRY_FMT.format(Math.abs(ze.diff))} ₺ ${ze.diff < 0 ? "eksik" : "fazla"}). 25–31 Aralık'ta mağaza bu durumda günü kapatamaz; yönetici olarak siz kapatabilirsiniz.`,
                            confirmLabel: "Yine de kilitle",
                            destructive: true,
                          }
                        : zf
                        ? {
                            title: "Z Visa'nın altında — yine de kilitlensin mi?",
                            description: `Toplam Z ${TRY_FMT.format(zf.combined)} ₺, Visa ${TRY_FMT.format(zf.visa)} ₺ (${TRY_FMT.format(zf.shortfall)} ₺ eksik). Mağaza bu durumda günü kapatamaz; yönetici olarak siz kapatabilirsiniz.`,
                            confirmLabel: "Yine de kilitle",
                            destructive: true,
                          }
                        : data.merge
                          ? {
                              title: "Birleşik günler kilitlensin mi?",
                              description: `${fmtDateShort(data.merge.start_date)} → ${fmtDateShort(data.merge.end_date)} günlerinin hepsi birlikte kilitlenir. Kilitledikten sonra bu günlere belge eklenemez, değiştirilemez ve silinemez. Kilidi yalnızca yönetici açabilir.`,
                              confirmLabel: "Günleri kilitle",
                            }
                          : {
                              title: "Gün kilitlensin mi?",
                              description:
                                "Kilitledikten sonra bu güne belge eklenemez, değiştirilemez ve silinemez. Kilidi yalnızca yönetici açabilir.",
                              confirmLabel: "Günü kilitle",
                            }
                    )
                  ) {
                    lockDay.mutate({ id: data.daily_record_id! });
                  }
                }}
                title={
                  v?.z_equal && !isAdminUser
                    ? "Toplam Z satışa eşit değil — 25–31 Aralık'ta eşitlenmeden kilitlenemez"
                    : v?.z_floor && !isAdminUser
                      ? "Z Visa'nın altında — önce farkı El Faturası ile tamamlayın"
                      : undefined
                }
                disabled={lockDay.isPending || approve.isPending || ((!!v?.z_floor || !!v?.z_equal) && !isAdminUser)}
                className="flex items-center justify-center gap-2 rounded-2xl border-2 border-slate-900 text-slate-900 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed font-semibold px-5 py-3 transition-colors"
              >
                {lockDay.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Lock className="h-4 w-4" />
                )}
                <span>Günü Kilitle</span>
              </button>
            ) : null}

            {isLocked && data.locked_at ? (
              <div className="rounded-2xl bg-slate-100 px-4 py-3 text-center">
                <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  <Lock className="h-3 w-3" />
                  Kilitli
                </div>
                <div className="mt-1 text-xs text-slate-700 tabular-nums">
                  {new Date(data.locked_at).toLocaleString("tr-TR", {
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </div>
                {data.locked_by_name ? (
                  <div className="text-[11px] text-slate-500">
                    {data.locked_by_name}
                  </div>
                ) : null}
                {isAdminUser && data.daily_record_id ? (
                  <button
                    type="button"
                    disabled={unlockDay.isPending}
                    onClick={async () => {
                      if (
                        await confirmDialog({
                          title: "Kilit açılsın mı?",
                          description:
                            "Gün yeniden düzenlenebilir olur: belge eklenebilir, silinebilir. İşiniz bitince günü yeniden kilitleyin.",
                          confirmLabel: "Kilidi aç",
                        })
                      ) {
                        unlockDay.mutate({ id: data.daily_record_id! });
                      }
                    }}
                    className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {unlockDay.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <LockOpen className="h-3.5 w-3.5" />
                    )}
                    Kilidi Aç
                  </button>
                ) : (
                  <div className="mt-1 text-[11px] text-slate-500">
                    Kilidi yalnız yönetici açabilir
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </CardContent>

      {/* Doğrulama onay modal'ı — Z eksik / fark varsa */}
      <ApproveConfirmDialog
        warnings={confirmWarnings}
        onCancel={() => setConfirmWarnings(null)}
        onConfirm={() => {
          setConfirmWarnings(null);
          runApprove();
        }}
        pending={approve.isPending || saveNotes.isPending}
      />
    </Card>
  );
}

/** Doğrulama öncesi uyarı onay modal'ı (Z eksik / GENEL TOPLAM farkı) */
function ApproveConfirmDialog({
  warnings,
  onCancel,
  onConfirm,
  pending,
}: {
  warnings: string[] | null;
  onCancel: () => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  const open = warnings !== null && warnings.length > 0;
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onCancel() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-600">
            <AlertTriangle className="h-7 w-7" />
          </div>
          <DialogTitle className="text-center">Bu günde sorun var</DialogTitle>
          <DialogDescription className="text-center">
            Aşağıdaki eksiklik/fark tespit edildi. Yine de doğrulamak istiyor
            musunuz?
          </DialogDescription>
        </DialogHeader>

        <ul className="space-y-2 my-2">
          {(warnings ?? []).map((w, i) => (
            <li
              key={i}
              className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{w}</span>
            </li>
          ))}
        </ul>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onCancel} disabled={pending}>
            Vazgeç
          </Button>
          <Button
            onClick={onConfirm}
            disabled={pending}
            className="bg-amber-600 hover:bg-amber-700"
          >
            {pending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Check className="h-4 w-4 mr-2" />
            )}
            Yine de Doğrula
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Sağ panelin üstündeki büyük status pill — duruma göre renk değişir */
function StatusPill({
  status,
  isLocked,
  note,
}: {
  status: ReconData["status"];
  isLocked: boolean;
  /** "Eksik Belge Var" yerine yazılacak sakin not (birleşik günün özetsiz günü). */
  note?: string;
}) {
  // Locked durumu rengi belirler — kilitli + match birleşik
  if (isLocked) {
    return (
      <div className="rounded-2xl bg-emerald-500 text-white px-5 py-4 flex items-center gap-2.5 shadow-sm">
        <Lock className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Gün Doğrulandı ve Kilitlendi
        </span>
      </div>
    );
  }
  if (status === "match") {
    return (
      <div className="rounded-2xl bg-amber-500 text-white px-5 py-4 flex items-center gap-2.5 shadow-sm">
        <Check className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Gün Mutabakatı Sağlandı
        </span>
      </div>
    );
  }
  if (status === "mismatch") {
    return (
      <div className="rounded-2xl bg-rose-500 text-white px-5 py-4 flex items-center gap-2.5 shadow-sm">
        <XCircle className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Mutabakat Sağlanmadı
        </span>
      </div>
    );
  }
  if (status === "ready") {
    return (
      <div className="rounded-2xl bg-sky-500 text-white px-5 py-4 flex items-center gap-2.5 shadow-sm">
        <Check className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Doğrulamaya Hazır
        </span>
      </div>
    );
  }
  if (status === "incomplete" && note) {
    return (
      <div className="rounded-2xl bg-orange-50 text-orange-900 border border-orange-200 px-5 py-4 flex items-center gap-2.5">
        <CalendarClock className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">{note}</span>
      </div>
    );
  }
  if (status === "incomplete") {
    return (
      <div className="rounded-2xl bg-amber-100 text-amber-800 border border-amber-200 px-5 py-4 flex items-center gap-2.5">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Eksik Belge Var
        </span>
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="rounded-2xl bg-rose-100 text-rose-800 border border-rose-200 px-5 py-4 flex items-center gap-2.5">
        <XCircle className="h-4 w-4 shrink-0" />
        <span className="font-semibold text-sm leading-tight">
          Yükleme Hatası
        </span>
      </div>
    );
  }
  return (
    <div className="rounded-2xl bg-slate-100 text-slate-700 border border-slate-200 px-5 py-4 flex items-center gap-2.5">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="font-semibold text-sm leading-tight">
        Henüz Yükleme Yok
      </span>
    </div>
  );
}

function CheckItem({
  ok,
  label,
  optional,
  waived,
}: {
  ok: boolean;
  label: string;
  optional?: boolean;
  /** Bu günde istenmiyor (birleşik günlerde özet son güne yüklenir) — eksik sayılmaz. */
  waived?: boolean;
}) {
  const cls = waived
    ? "bg-orange-50 text-orange-900"
    : optional
      ? "bg-slate-50 text-slate-600"
      : ok
        ? "bg-emerald-50 text-emerald-800"
        : "bg-muted/30 text-muted-foreground";
  return (
    <div
      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm ${cls}`}
      title={label}
    >
      {waived ? (
        <CalendarClock className="h-4 w-4 shrink-0" />
      ) : ok ? (
        <Check className="h-4 w-4 shrink-0" />
      ) : (
        <X className="h-4 w-4 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </div>
  );
}

type ReconData = {
  exists?: boolean;
  merge?: {
    group_id: string;
    start_date: string;
    end_date: string;
    day_count: number;
    this_index: number | null;
    is_last_day: boolean;
  } | null;
  cumulative?: {
    prev_date: string | null;
    prev_has_summary: boolean;
  } | null;
  status:
    | "empty"
    | "incomplete"
    | "ready"
    | "match"
    | "mismatch"
    | "locked"
    | "error";
  failed_count: number;
  has_z: boolean;
  has_z_report: boolean;
  has_manual_invoice: boolean;
  has_summary: boolean;
  pos_count: number;
  // Nakit kaynak kontrolü (özetteki nakit > 0 ise en az biri zorunlu)
  requires_cash_proof?: boolean;
  has_reported_cash?: boolean;
  has_bank_receipt?: boolean;
  has_gift_voucher?: boolean;
  has_cheque?: boolean;
  has_expenses?: boolean;
  /** Optimum payı (Yapı Kredi + Koopbank ↔ diğer bankalar); fiş yoksa no_pos. */
  optimum?: OptimumShare | null;
  verification: {
    status: "match" | "mismatch" | "no_data" | "no_summary";
    /** Set when the day's total Z is below its card sales (blocks the lock). */
    z_floor?: {
      combined: number;
      z_report: number;
      manual_invoice: number;
      visa: number;
      pos_total: number;
      summary_card: number;
      shortfall: number;
    } | null;
    /** 25–31 Aralık: Toplam Z günün satışına eşit değil (kilidi engeller). diff: eksi = eksik, artı = fazla. */
    z_equal?: {
      combined: number;
      z_report: number;
      manual_invoice: number;
      sales: number;
      diff: number;
    } | null;
    expected_total: number;
    actual_total: number;
    difference: number;
    notes: string | null;
  } | null;
};

function StatusBanner({ data }: { data: ReconData }) {
  if (data.status === "empty") {
    return (
      <Banner
        tone="muted"
        icon={<AlertTriangle className="h-4 w-4" />}
        title="Henüz yükleme yok"
        message="Bu güne henüz hiçbir belge yüklenmemiş."
      />
    );
  }
  if (data.status === "incomplete") {
    const missing: string[] = [];
    if (!data.has_z) missing.push("Z Raporu veya El Faturası");
    if (data.pos_count === 0) missing.push("POS Fişi");
    // Özette nakit varsa nakit kaynağı (sayım/dekont/hediye/masraf) zorunlu
    if (
      data.requires_cash_proof &&
      !data.has_reported_cash &&
      !data.has_bank_receipt &&
      !data.has_gift_voucher &&
      !data.has_cheque &&
      !data.has_expenses
    ) {
      missing.push("Nakit Kaynağı (Sayım / Dekont / Hediye / Çek / Masraf)");
    }
    // Mağaza özeti: birleşik günlerde yalnız son günde istenir (merge-wording.ts)
    const notice = incompleteNotice({ merge: data.merge, has_summary: data.has_summary, missing, fmt: fmtDateShort });
    return (
      <Banner
        tone={notice.tone}
        icon={notice.tone === "slate" ? <CalendarClock className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
        title={notice.title}
        message={notice.message}
      />
    );
  }
  if (data.status === "error") {
    return (
      <Banner
        tone="rose"
        icon={<XCircle className="h-4 w-4" />}
        title={`${data.failed_count} hatalı yükleme`}
        message="Başarısız olan yüklemeleri kontrol et veya yeniden yükle."
      />
    );
  }
  if (data.status === "locked") {
    return (
      <Banner
        tone="slate"
        icon={<Lock className="h-4 w-4" />}
        title="Gün kilitli"
        message="Bu gün kilitlendi; değişiklik yapılamaz. Kilidi yalnız yönetici açabilir."
      />
    );
  }
  return null;
}

function Banner({
  tone,
  icon,
  title,
  message,
}: {
  tone: "emerald" | "rose" | "amber" | "muted" | "slate";
  icon: React.ReactNode;
  title: string;
  message: string;
}) {
  const cls = {
    emerald: "bg-emerald-50 border-emerald-200 text-emerald-800",
    rose: "bg-rose-50 border-rose-200 text-rose-800",
    amber: "bg-amber-50 border-amber-200 text-amber-800",
    muted: "bg-muted/30 border-border text-muted-foreground",
    slate: "bg-slate-100 border-slate-300 text-slate-700",
  }[tone];

  return (
    <div className={`rounded-lg border px-4 py-3 flex items-start gap-2.5 ${cls}`}>
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div>
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs mt-0.5 leading-relaxed">{message}</div>
      </div>
    </div>
  );
}

// ───────────────── SAP Bayi Raporu vs Özet Uyarısı ─────────────────
/**
 * SAP Bayi Raporu yüklendiğinde Mağaza Özeti ile karşılaştırır.
 * Sign konvansiyonu: difference = SAP − özet
 *  - Pozitif → SAP > özet → MÜDÜR ÖZETİ AZ → hırsızlık sinyali (rose)
 *  - Negatif → SAP < özet → MÜDÜR ÖZETİ ŞİŞMİŞ → anomali (amber)
 *  - 0/tolerans → uyumlu (yeşil rozet, dikkat çekmez)
 */
function SapAlertBanner({ rows }: { rows: Row[] }) {
  const netRow = rows.find((r) => r.label === "SAP Net Satış (Bayi Raporu)");
  const loyRow = rows.find((r) => r.label === "SAP Kartuş Puan (Bayi Raporu)");
  if (!netRow && !loyRow) return null; // SAP yüklenmemiş

  const netDiff = netRow?.difference ?? 0;
  const loyDiff = loyRow?.difference ?? 0;
  const allMatch =
    (!netRow || netRow.matches) && (!loyRow || loyRow.matches);

  // Tümü uyumluysa: küçük yeşil bilgilendirme şeridi
  if (allMatch) {
    return (
      <div className="mt-4 rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-white px-4 py-2.5 flex items-center gap-2.5 text-xs animate-fade-in">
        <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
        <span className="font-medium text-emerald-900">
          SAP Bayi Raporu Mağaza Özeti ile uyumlu
        </span>
        <span className="text-emerald-700/70">— manipülasyon sinyali yok</span>
      </div>
    );
  }

  // En kritik fark hangisi? Pozitif (özet az) > Negatif (özet fazla) önceliği
  const criticalNet = netRow && !netRow.matches && netDiff > 0;
  const criticalLoy = loyRow && !loyRow.matches && loyDiff > 0;
  const isCritical = criticalNet || criticalLoy;

  const tone = isCritical
    ? {
        bar: "border-rose-300 bg-gradient-to-r from-rose-50 to-rose-50/40",
        icon: "text-rose-600",
        title: "text-rose-900",
        Icon: ShieldAlert,
        label: "Manipülasyon Riski",
        explainer:
          "SAP Bayi Raporu Mağaza Özeti'nden YÜKSEK — müdür özeti olduğundan daha az gösterilmiş olabilir.",
      }
    : {
        bar: "border-amber-300 bg-gradient-to-r from-amber-50 to-amber-50/40",
        icon: "text-amber-600",
        title: "text-amber-900",
        Icon: AlertTriangle,
        label: "SAP ↔ Özet Farkı",
        explainer:
          "Mağaza Özeti SAP Bayi Raporu'ndan YÜKSEK — anomali, kontrol edilmeli.",
      };
  const Icon = tone.Icon;

  return (
    <div
      className={`mt-4 rounded-2xl border-2 ${tone.bar} p-4 animate-fade-in shadow-sm`}
    >
      <div className="flex items-start gap-3">
        <div className={`shrink-0 ${tone.icon}`}>
          <Icon className="h-6 w-6" />
        </div>
        <div className="flex-1 min-w-0">
          <div className={`font-semibold text-sm ${tone.title}`}>
            🚨 {tone.label}
          </div>
          <div className="text-xs text-foreground/80 mt-1">{tone.explainer}</div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            {netRow && !netRow.matches ? (
              <SapDiffRow
                label="Net Satış"
                sap={netRow.document_total}
                summary={netRow.summary_total}
                diff={netDiff}
              />
            ) : null}
            {loyRow && !loyRow.matches ? (
              <SapDiffRow
                label="Kartuş Puan"
                sap={loyRow.document_total}
                summary={loyRow.summary_total}
                diff={loyDiff}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function SapDiffRow({
  label,
  sap,
  summary,
  diff,
}: {
  label: string;
  sap: number;
  summary: number;
  diff: number;
}) {
  const isShortage = diff > 0; // SAP > özet → özet az → eksik
  const sign = diff > 0 ? "+" : "";
  return (
    <div className="rounded-lg bg-white/80 border border-foreground/5 px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
        {label}
      </div>
      <div className="flex items-baseline justify-between gap-2 mt-0.5">
        <div className="text-xs text-foreground/70 tabular-nums">
          <span title="SAP Bayi Raporu">{TRY_FMT.format(sap)}</span>
          <span className="text-muted-foreground mx-1">↔</span>
          <span title="Mağaza Özeti">{TRY_FMT.format(summary)}</span>
        </div>
        <div
          className={`text-sm font-semibold tabular-nums ${
            isShortage ? "text-rose-700" : "text-amber-700"
          }`}
        >
          {sign}
          {TRY_FMT.format(diff)} ₺
        </div>
      </div>
      <div
        className={`text-[10px] font-medium mt-0.5 ${
          isShortage ? "text-rose-700" : "text-amber-700"
        }`}
      >
        {isShortage ? "Müdür Özeti az" : "Müdür Özeti fazla"}
      </div>
    </div>
  );
}

// ───────────────── Comparison Table ─────────────────

type Row = {
  label: string;
  document_total: number;
  summary_total: number;
  difference: number;
  matches: boolean;
  z_compliance?: {
    status: "passed" | "below_visa" | "above_sales" | "no_z";
    z_report_total: number;
    manual_invoice_total: number;
    visa_total: number;
    visa_floor: number;
    sales_ceiling: number;
    cash_present: boolean;
    summary_card?: number;
    pos_short?: number;
  };
  cash_breakdown?: {
    gift_voucher: number;
    expenses: number;
    reported_cash: number;
    reported_cash_detail?: string | null;
    bank_receipts: number;
    has_reported_cash: boolean;
    has_bank_receipt: boolean;
    has_gift_voucher: boolean;
    has_expenses: boolean;
    corporate?: number;
    has_corporate?: boolean;
    cheques?: number;
    has_cheques?: boolean;
  };
};

function ComparisonTable({
  rows,
  difference: dayDiff,
}: {
  rows: Row[];
  difference: number;
}) {
  return (
    <div className="mt-4 rounded-lg border border-border overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="bg-muted/40 text-[10px] uppercase tracking-wider text-muted-foreground">
            <th className="text-left font-medium py-2 px-3">Belge Türü</th>
            <th className="text-right font-medium py-2 px-3">Belge Tutarı</th>
            <th className="py-2 px-1 w-6"></th>
            <th className="text-right font-medium py-2 px-3">Mağaza Özeti</th>
            <th className="text-right font-medium py-2 px-3">Kasa Farkı</th>
            <th className="text-right font-medium py-2 px-3 w-24">Durum</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const isTotal = r.label === "GENEL TOPLAM";
            const isZ = r.z_compliance !== undefined;
            return (
              <tr
                key={i}
                className={
                  isTotal
                    ? "border-t-2 border-border bg-slate-50/60 font-semibold"
                    : isZ
                      ? "border-t border-border/60 bg-sky-50/30"
                      : "border-t border-border/60"
                }
              >
                <td className="py-2.5 px-3 text-foreground">
                  {r.label}
                  {r.cash_breakdown ? (
                    <div className="text-[10px] text-muted-foreground mt-0.5 tabular-nums flex flex-wrap gap-x-2">
                      {r.cash_breakdown.has_reported_cash ? (
                        <span title={r.cash_breakdown.reported_cash_detail ?? undefined}>
                          Sayım: {TRY_FMT.format(r.cash_breakdown.reported_cash)}
                          {r.cash_breakdown.reported_cash_detail ? ` (${r.cash_breakdown.reported_cash_detail})` : ""}
                        </span>
                      ) : null}
                      {r.cash_breakdown.has_bank_receipt ? (
                        <span>+ Dekont: {TRY_FMT.format(r.cash_breakdown.bank_receipts)}</span>
                      ) : null}
                      {r.cash_breakdown.has_expenses ? (
                        <span>+ Masraf: {TRY_FMT.format(r.cash_breakdown.expenses)}</span>
                      ) : null}
                      {r.cash_breakdown.has_gift_voucher ? (
                        <span>+ Hediye: {TRY_FMT.format(r.cash_breakdown.gift_voucher)}</span>
                      ) : null}
                      {r.cash_breakdown.has_cheques ? (
                        <span>+ Çek: {TRY_FMT.format(r.cash_breakdown.cheques ?? 0)}</span>
                      ) : null}
                      {r.cash_breakdown.has_corporate ? (
                        <span>+ Kurumsal: {TRY_FMT.format(r.cash_breakdown.corporate ?? 0)}</span>
                      ) : null}
                      {!r.cash_breakdown.has_reported_cash &&
                      !r.cash_breakdown.has_bank_receipt &&
                      !r.cash_breakdown.has_expenses &&
                      !r.cash_breakdown.has_gift_voucher &&
                      !r.cash_breakdown.has_cheques &&
                      !r.cash_breakdown.has_corporate ? (
                        <span className="text-rose-600 font-medium">
                          ⚠ Hiç kaynak girilmemiş
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {isZ && r.z_compliance ? (
                    <div className="text-[10px] text-muted-foreground mt-0.5 tabular-nums">
                      {r.z_compliance.z_report_total > 0
                        ? `Z: ${TRY_FMT.format(r.z_compliance.z_report_total)}`
                        : null}
                      {r.z_compliance.z_report_total > 0 &&
                      r.z_compliance.manual_invoice_total > 0
                        ? " + "
                        : ""}
                      {r.z_compliance.manual_invoice_total > 0
                        ? `El Fat: ${TRY_FMT.format(r.z_compliance.manual_invoice_total)}`
                        : null}
                    </div>
                  ) : null}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {TRY_FMT.format(r.document_total)} ₺
                </td>
                <td className="py-2.5 px-1 text-center text-muted-foreground">→</td>
                <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">
                  {isZ && r.z_compliance ? (
                    <span title="Alt sınır: Visa (nakit varsa ×1.05)">
                      {TRY_FMT.format(r.z_compliance.visa_floor)} ₺
                      <div className="text-[10px] opacity-70">
                        {r.z_compliance.cash_present ? "Visa × 1.05" : "Visa"}
                      </div>
                      {r.z_compliance.pos_short ? (
                        <div className="text-[10px] text-amber-700">
                          Özet kart {TRY_FMT.format(r.z_compliance.summary_card ?? 0)} · fiş eksik{" "}
                          {TRY_FMT.format(r.z_compliance.pos_short)}
                        </div>
                      ) : null}
                    </span>
                  ) : (
                    <>{TRY_FMT.format(r.summary_total)} ₺</>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {isZ ? (
                    <ZFarkBadge diff={r.difference} status={r.z_compliance!.status} />
                  ) : (
                    <KasaFarki diff={r.difference} matches={r.matches} />
                  )}
                </td>
                <td className="py-2.5 px-3 text-right">
                  {isZ && r.z_compliance ? (
                    <ZStatusBadge status={r.z_compliance.status} posShort={r.z_compliance.pos_short} />
                  ) : (
                    <StatusBadge matches={r.matches} isTotal={isTotal} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* Toplam kasa farkı vurgusu */}
      <ToplamKasaFarkiFooter difference={dayDiff} />
    </div>
  );
}

function KasaFarki({ diff, matches }: { diff: number; matches: boolean }) {
  if (Math.abs(diff) < 0.01) {
    return <span className="text-emerald-600">0,00 ₺</span>;
  }
  const positive = diff > 0;
  const tone = matches
    ? "text-emerald-600"
    : positive
      ? "text-emerald-700"
      : "text-rose-700";
  return (
    <span className={`${tone} font-medium`}>
      {positive ? "+" : ""}
      {TRY_FMT.format(diff)} ₺
    </span>
  );
}

function ZStatusBadge({
  status,
  posShort,
}: {
  status: "passed" | "below_visa" | "above_sales" | "no_z";
  posShort?: number;
}) {
  // Z yüklenen fişlere göre geçti ama özetin kart satışı fişlerden belirgin
  // fazla: fiş eksik olabilir, "Uygun" yanıltır (30.11.2026).
  if (status === "passed" && posShort) {
    return (
      <span
        title="Mağaza özetindeki kart satışı yüklenen POS fişlerinden fazla — eksik POS fişi olabilir"
        className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200"
      >
        <AlertTriangle className="h-3 w-3" />
        POS eksik
      </span>
    );
  }
  if (status === "passed") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <Check className="h-3 w-3" />
        Uygun
      </span>
    );
  }
  if (status === "below_visa") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
        <AlertTriangle className="h-3 w-3" />
        Visa Altı
      </span>
    );
  }
  if (status === "above_sales") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
        <AlertTriangle className="h-3 w-3" />
        Satış Üstü
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-muted/40 text-muted-foreground border border-border">
      Veri Yok
    </span>
  );
}

function ZFarkBadge({
  diff,
  status,
}: {
  diff: number;
  status: "passed" | "below_visa" | "above_sales" | "no_z";
}) {
  if (status === "no_z") {
    return <span className="text-muted-foreground">—</span>;
  }
  // Passed but under the ×1,05 target (over the card total) → amber, not green.
  const tone =
    status === "passed"
      ? diff < 0
        ? "text-amber-700"
        : "text-emerald-700"
      : status === "below_visa"
        ? "text-rose-700"
        : "text-amber-700";
  const sign = diff > 0 ? "+" : "";
  return (
    <span className={`${tone} font-medium`}>
      {sign}
      {TRY_FMT.format(diff)} ₺
    </span>
  );
}

function StatusBadge({
  matches,
  isTotal,
}: {
  matches: boolean;
  isTotal?: boolean;
}) {
  if (matches) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <Check className="h-3 w-3" />
        Eşleşti
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border ${
        isTotal
          ? "bg-rose-50 text-rose-700 border-rose-200"
          : "bg-amber-50 text-amber-700 border-amber-200"
      }`}
    >
      <XCircle className="h-3 w-3" />
      Eşleşmiyor
    </span>
  );
}

function ToplamKasaFarkiFooter({ difference }: { difference: number }) {
  const TOLERANCE = 5;
  const abs = Math.abs(difference);
  if (abs <= TOLERANCE) {
    return (
      <div className="bg-emerald-50/60 border-t border-emerald-200/60 px-4 py-2.5 text-xs flex items-center justify-between">
        <span className="text-emerald-800 font-medium">
          ✓ Toplam Kasa Farkı (tolerans içinde)
        </span>
        <span className="tabular-nums text-emerald-700 font-semibold">
          {difference >= 0 ? "+" : ""}
          {TRY_FMT.format(difference)} ₺
        </span>
      </div>
    );
  }
  const positive = difference > 0;
  return (
    <div
      className={`border-t px-4 py-2.5 text-xs flex items-center justify-between ${
        positive
          ? "bg-amber-50 border-amber-200 text-amber-900"
          : "bg-rose-50 border-rose-200 text-rose-900"
      }`}
    >
      <span className="font-medium">
        {positive
          ? "↑ Toplam Kasa Farkı (FAZLA — belgelerimiz özetten fazla)"
          : "↓ Toplam Kasa Farkı (EKSİK — özette belgelerimizden fazla satış görünüyor)"}
      </span>
      <span className="tabular-nums font-semibold text-base">
        {positive ? "+" : ""}
        {TRY_FMT.format(difference)} ₺
      </span>
    </div>
  );
}

/**
 * NEBİM canlı server karşılaştırması (3. kontrol aşaması — Derimod).
 * Günün Nebim'e kayıtlı net satış toplamı (iadeler düşülü) ↔ Mağaza Özeti satış
 * toplamı. "Server'da gerçekten o kadar satış oldu mu" kontrolü.
 * difference = Nebim net − Mağaza Özeti satış:
 *  - 0/tolerans → uyumlu (yeşil)
 *  - > 0 → server > özet → ÖZET AZ (gerçekte daha çok satış var) → kritik (rose)
 *  - < 0 → server < özet → ÖZET FAZLA (server'da daha az görünüyor) → anomali (amber)
 */
export function NebimCompareBanner({
  n,
}: {
  n: {
    net: number;
    sales: number;
    returns: number;
    line_count: number;
    invoice_count: number;
    summary_sales: number;
    difference: number;
    synced_at?: string | null;
    summary_uploaded_at?: string | null;
  };
}) {
  const state = nebimCompareState(n);
  const syncedClock = storeClock(n.synced_at);
  const tone = state === "match"
    ? {
        bar: "border-emerald-200 bg-gradient-to-r from-emerald-50 to-white",
        icon: "text-emerald-600",
        title: "text-emerald-900",
        Icon: ShieldCheck,
        label: "Nebim Server ile uyumlu",
        explainer: "Mağaza Özeti, server'daki gerçek satışla tutuyor.",
      }
    : state === "summary_low"
      ? {
          bar: "border-rose-300 bg-gradient-to-r from-rose-50 to-rose-50/40",
          icon: "text-rose-600",
          title: "text-rose-900",
          Icon: ShieldAlert,
          label: "Özet, server'dan AZ",
          explainer:
            "Nebim server'da bu günün satışı Mağaza Özeti'nden yüksek — özette daha az satış gösterilmiş olabilir.",
        }
      : state === "awaiting_sync"
      ? {
          bar: "border-slate-200 bg-slate-50",
          icon: "text-slate-500",
          title: "text-slate-800",
          Icon: Clock,
          label: "Nebim verisi özetten eski",
          explainer: awaitingSyncText(n),
        }
      : {
          bar: "border-amber-300 bg-gradient-to-r from-amber-50 to-amber-50/40",
          icon: "text-amber-600",
          title: "text-amber-900",
          Icon: AlertTriangle,
          label: "Özet, server'dan FAZLA",
          explainer:
            "Mağaza Özeti server'daki satıştan yüksek — özette server'da olmayan satış var, kontrol et.",
        };
  const Icon = tone.Icon;

  return (
    <div className={`mt-4 rounded-2xl border-2 ${tone.bar} p-4 animate-fade-in shadow-sm`}>
      <div className="flex items-start gap-3">
        <div className={`shrink-0 ${tone.icon}`}>
          <Icon className="h-6 w-6" />
        </div>
        <div className="flex-1 min-w-0">
          <div className={`font-semibold text-sm ${tone.title} flex items-center gap-2`}>
            📡 Nebim Server Karşılaştırması — {tone.label}
            <span className="inline-flex items-center gap-1 text-[10px] font-medium rounded-full bg-slate-900/5 px-2 py-0.5 text-slate-600">
              <Radio className="h-3 w-3" /> {syncedClock ? `son aktarım ${syncedClock}` : "3. kontrol"}
            </span>
          </div>
          <div className="text-xs text-foreground/80 mt-1">{tone.explainer}</div>

          <div className="grid grid-cols-3 gap-2 mt-3">
            <div className="rounded-lg bg-white/70 border border-border/60 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Server Net Satış
              </div>
              <div className="tabular-nums font-semibold text-sm">
                {TRY_FMT.format(n.net)} ₺
              </div>
            </div>
            <div className="rounded-lg bg-white/70 border border-border/60 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Mağaza Özeti
              </div>
              <div className="tabular-nums font-semibold text-sm">
                {TRY_FMT.format(n.summary_sales)} ₺
              </div>
            </div>
            <div className="rounded-lg bg-white/70 border border-border/60 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Fark
              </div>
              <div className={`tabular-nums font-semibold text-sm ${tone.icon}`}>
                {n.difference >= 0 ? "+" : ""}
                {TRY_FMT.format(n.difference)} ₺
              </div>
            </div>
          </div>

          <div className="text-[11px] text-muted-foreground mt-2">
            {n.invoice_count} fiş · {n.line_count} satır
            {n.returns < 0 ? ` · iade düşülü ${TRY_FMT.format(Math.abs(n.returns))} ₺` : ""}
          </div>
        </div>
      </div>
    </div>
  );
}
