"use client";

import { toast } from "sonner";
import { FileSpreadsheet } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { PeriodView } from "@/server/services/payroll/period";
import { ADVANCE_WARN_SHARE } from "@/server/services/payroll/rules";
import type { BatchChoice } from "../batch-dialog";
import { dmy, money, pct } from "../format";
import { BatchList } from "./batch-list";
import { Chip, Dash, ROW, SalaryBasis, StepHeader, TD, TH } from "./parts";

/**
 * 1. ADIM — AVANS. Ay ortasında verilen avans; ay başındaki maaştan düşer.
 * Üstte üç liste düğmesi, altında bu ay avans alanlar (kimin, ne kadar,
 * maaşının yüzde kaçı) ve hazırlanan talimatlar.
 */
export function StepAdvance({
  data,
  closed,
  onBatch,
  onOpenLine,
  onChanged,
}: {
  data: PeriodView;
  closed: boolean;
  onBatch: (c: BatchChoice) => void;
  onOpenLine: (id: string) => void;
  onChanged: () => void;
}) {
  const rows = data.stores.flatMap((s) => s.lines).filter((l) => l.calc.advances_total > 0.005);
  const total = rows.reduce((s, l) => s + l.calc.advances_total, 0);
  const without = data.totals.people - rows.length;

  return (
    <div className="space-y-5">
      <StepHeader title="Avans" description="Ay ortasında verilen avans, ay başında ödenen maaştan düşülür. Naturel İK’da onayladığınız talepler listeye dolu gelir.">
        <Button variant="outline" onClick={() => onBatch({ kind: "advance", channel: "garanti" })} disabled={closed}>
          <FileSpreadsheet className="mr-2 h-4 w-4" />
          Garanti talimatı
        </Button>
        <Button variant="outline" onClick={() => onBatch({ kind: "advance", channel: "ziraat" })} disabled={closed}>
          Ziraat listesi
        </Button>
        <Button variant="outline" onClick={() => onBatch({ kind: "advance", channel: "cash" })} disabled={closed}>
          Nakit listesi
        </Button>
      </StepHeader>

      <PendingRequests periodId={data.period.id} closed={closed} onBatch={onBatch} />

      <CashAdvanceSuggestions periodId={data.period.id} onDone={onChanged} />

      <section className="overflow-hidden rounded-2xl border bg-card shadow-xs">
        <header className="flex flex-wrap items-baseline gap-3 border-b px-5 py-3.5">
          <h3 className="font-semibold tracking-tight">Bu ay avans alanlar</h3>
          <span className="text-sm text-muted-foreground">
            {rows.length} kişi{without > 0 ? ` · ${without} kişi almadı` : ""}
          </span>
          <span className="ml-auto text-sm text-muted-foreground">
            toplam <b className="text-base font-semibold tabular-nums text-foreground">{money(total)} ₺</b>
          </span>
        </header>
        {rows.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-muted-foreground">Bu ay henüz avans verilmedi. Yukarıdaki listelerden biriyle başlayın.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] table-fixed text-sm">
              <thead>
                <tr>
                  <th className={TH}>Çalışan</th>
                  <th className={cn(TH, "w-[20%] text-left")}>Mağaza</th>
                  <th className={cn(TH, "w-[14%]")}>Baz maaş</th>
                  <th className={cn(TH, "w-[14%]")}>Avans</th>
                  <th className={cn(TH, "w-[22%]")}>Maaşa oranı</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const share = l.base_salary > 0 ? l.calc.advances_total / l.base_salary : null;
                  const high = share != null && share > ADVANCE_WARN_SHARE;
                  return (
                    <tr key={l.id} className={ROW} tabIndex={0} onClick={() => onOpenLine(l.id)} onKeyDown={(e) => e.key === "Enter" && onOpenLine(l.id)}>
                      <td className={TD}>
                        <div className="font-medium">{l.full_name}</div>
                        <div className="text-sm text-muted-foreground">{l.position}</div>
                      </td>
                      <td className={cn(TD, "text-left text-muted-foreground")}>{l.store_name}</td>
                      <td className={TD}>
                        {l.base_salary > 0 ? (
                          <span className="inline-flex items-center gap-1.5">
                            {money(l.base_salary)} <SalaryBasis basis={l.salary_basis} />
                          </span>
                        ) : (
                          <Dash />
                        )}
                      </td>
                      <td className={cn(TD, "font-semibold")}>{money(l.calc.advances_total)}</td>
                      <td className={TD}>{share == null ? <Dash /> : high ? <Chip tone="wait">{pct(share)} · sınırın üstünde</Chip> : pct(share)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <BatchList data={data} kinds={["advance"]} title="Avans talimatları ve listeleri" onChanged={onChanged} />
    </div>
  );
}

const CHANNEL_LABEL: Record<string, { ad: string; buton: string }> = {
  garanti: { ad: "Garanti", buton: "Garanti talimatı" },
  ziraat: { ad: "Ziraat", buton: "Ziraat listesi" },
  cash: { ad: "Nakit", buton: "Nakit listesi" },
};

/**
 * ONAYLI AMA ÖDENMEMİŞ TALEPLER (sahibi, 16.11.2026: "İK'da onaylandı ama
 * talimat verilip para hesaplara yatmadı"). Onay ödeme değildir; bu liste
 * aradaki boşluğu ana ekranda gösterir, talimat düğmeleri hemen yanında.
 */
export function PendingRequests({
  periodId,
  closed,
  onBatch,
}: {
  periodId: string;
  closed: boolean;
  onBatch: (c: BatchChoice) => void;
}) {
  const utils = trpc.useUtils();
  const q = trpc.payroll.advanceRequests.pending.useQuery({ period_id: periodId });
  const dismissed = trpc.payroll.advanceRequests.dismissed.useQuery({ period_id: periodId });
  const dismiss = trpc.payroll.advanceRequests.dismiss.useMutation({
    onSuccess: () => {
      toast.success("Talep ödenmeyecek olarak işaretlendi");
      void utils.payroll.advanceRequests.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const undismiss = trpc.payroll.advanceRequests.undismiss.useMutation({
    onSuccess: () => {
      toast.success("Geri alındı — talep yeniden bekleyenlerde");
      void utils.payroll.advanceRequests.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  const kapat = (r: { employee_id: string; full_name: string; amount: number }) => {
    const reason = window.prompt(`${r.full_name} · ${money(r.amount)} ₺ neden ödenmeyecek?`, "İkinci talebi ödendi, bu geçersiz");
    if (reason == null || reason.trim().length < 3) return;
    dismiss.mutate({ period_id: periodId, employee_id: r.employee_id, amount: r.amount, reason: reason.trim() });
  };
  const kapatilanlar = dismissed.data ?? [];
  if (q.isLoading || !q.data?.ok || (q.data.rows.length === 0 && kapatilanlar.length === 0)) return null;
  const rows = q.data.rows;
  const byChannel = new Map<string, typeof rows>();
  for (const r of rows) byChannel.set(r.channel, [...(byChannel.get(r.channel) ?? []), r]);
  // Dosya yalnız Garanti talimatında üretilir; Ziraat ve nakit listesi şube/hesap istemez.
  const eksikBanka = rows.filter((r) => r.channel === "garanti" && !r.has_bank_details);
  return (
    <section className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50/50">
      <header className="flex flex-wrap items-baseline gap-3 px-5 py-3.5">
        <h3 className="font-semibold tracking-tight text-amber-950">
          Onaylandı, henüz ödenmedi ({rows.length} kişi)
        </h3>
        <span className="ml-auto text-sm text-amber-900/80">
          toplam <b className="text-base font-semibold tabular-nums text-amber-950">{money(q.data.total)} ₺</b>
        </span>
        <p className="w-full text-sm text-amber-900/80">
          {q.data.source === "naturel_ik" ? "Naturel İK" : "Kolay İK"}&apos;da onayladığınız talepler. Para ancak talimat
          gönderilince yatar; avans o zaman maaştan düşer.
        </p>
      </header>
      <div className="divide-y divide-amber-200/70 border-t border-amber-200/70 bg-card">
        {Array.from(byChannel.entries()).map(([ch, list]) => {
          const meta = CHANNEL_LABEL[ch];
          const toplam = list.reduce((s, r) => s + r.amount, 0);
          const hazir = list.reduce((s, r) => s + r.prepared, 0);
          const hepsiHazir = list.every((r) => r.prepared > 0.005);
          return (
            <div key={ch}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
                <span className="font-semibold tracking-tight">{meta?.ad ?? ch}</span>
                <span className="text-sm text-muted-foreground">
                  {list.length} kişi · <b className="tabular-nums text-foreground">{money(toplam)} ₺</b>
                </span>
                {meta && ch !== "other" ? (
                  <Button
                    size="sm"
                    variant={hepsiHazir ? "outline" : "default"}
                    className="ml-auto"
                    disabled={closed}
                    onClick={() => onBatch({ kind: "advance", channel: ch as "garanti" | "ziraat" | "cash" })}
                  >
                    <FileSpreadsheet className="mr-2 h-4 w-4" />
                    {meta.buton}
                  </Button>
                ) : null}
                {hazir > 0.005 ? (
                  <p className="w-full text-sm text-amber-900">
                    {money(hazir)} ₺ için talimat hazırlandı, gönderilmedi. Yeni talimat açmayın; aşağıdaki listeden
                    indirip &quot;Gönderildi / ödendi&quot; işaretleyin.
                  </p>
                ) : null}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] table-fixed text-sm">
                  <thead>
                    <tr className="border-t bg-muted/30">
                      <th className={TH}>Çalışan</th>
                      <th className={cn(TH, "w-[13%] text-left")}>Mağaza</th>
                      <th className={cn(TH, "w-[10%]")}>Talep tarihi</th>
                      <th className={cn(TH, "w-[15%]")}>Baz maaş</th>
                      <th className={cn(TH, "w-[11%]")}>Talep</th>
                      <th className={cn(TH, "w-[11%]")}>Maaşa oranı</th>
                      <th className={cn(TH, "w-[16%] text-left")}>Durum</th>
                      <th className={cn(TH, "w-[10%]")}>
                        <span className="sr-only">İşlem</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((r) => {
                      const share = r.base_salary > 0 ? r.amount / r.base_salary : null;
                      const high = share != null && share > ADVANCE_WARN_SHARE;
                      const bankaEksik = r.channel === "garanti" && !r.has_bank_details;
                      return (
                        <tr key={r.line_id} className="border-t">
                          <td className={TD}>
                            <div className="font-medium">{r.full_name}</div>
                            <div className="text-sm text-muted-foreground">{r.position}</div>
                          </td>
                          <td className={cn(TD, "whitespace-normal text-left text-muted-foreground")}>{r.store_name}</td>
                          <td className={cn(TD, "text-muted-foreground")}>{dmy(r.date)}</td>
                          <td className={TD}>
                            {r.base_salary > 0 ? (
                              <span className="inline-flex items-center gap-1.5">
                                {money(r.base_salary)} <SalaryBasis basis={r.salary_basis} />
                              </span>
                            ) : (
                              <Dash />
                            )}
                          </td>
                          <td className={cn(TD, "font-semibold")}>
                            {money(r.amount)}
                            {r.recorded ? <div className="text-xs font-normal text-amber-700">{money(r.recorded)} ödendi</div> : null}
                          </td>
                          <td className={cn(TD, high ? "font-medium text-amber-800" : "text-muted-foreground")}>
                            {share == null ? <Dash /> : pct(share)}
                            {high ? <div className="text-xs font-normal">yarıdan fazla</div> : null}
                          </td>
                          <td className={cn(TD, "whitespace-normal text-left")}>
                            <div className="flex flex-col items-start gap-1">
                              {bankaEksik ? (
                                <Chip tone="bad">Şube / hesap eksik</Chip>
                              ) : r.prepared > 0.005 ? (
                                <Chip tone="brand">Talimat hazır</Chip>
                              ) : (
                                <Chip tone="wait">Ödeme bekliyor</Chip>
                              )}
                              {bankaEksik && r.prepared > 0.005 ? <Chip tone="brand">Talimat hazır</Chip> : null}
                            </div>
                          </td>
                          <td className={TD}>
                            <button
                              type="button"
                              onClick={() => kapat(r)}
                              disabled={closed || dismiss.isPending}
                              className="rounded text-xs font-medium text-muted-foreground underline-offset-2 hover:text-rose-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              title="Bu talep ödenmeyecek — bekleyenlerden düşsün"
                            >
                              Ödenmeyecek
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
      {kapatilanlar.length > 0 ? (
        <div className="border-t border-amber-200/70 bg-card px-5 py-2.5 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Ödenmeyecek denenler:</span>{" "}
          {kapatilanlar.map((d) => (
            <span key={d.id} className="mr-3 inline-block">
              {d.full_name} {money(d.amount)} ({d.reason})
              <button
                type="button"
                onClick={() => undismiss.mutate({ id: d.id })}
                disabled={undismiss.isPending}
                className="ml-1 text-xs font-medium text-primary hover:underline"
              >
                geri al
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {eksikBanka.length > 0 ? (
        <p className="border-t border-amber-200/70 bg-card px-5 py-2.5 text-sm text-rose-700">
          {eksikBanka.length} kişinin şube/hesap bilgisi eksik; Garanti talimat dosyasında satırı boş çıkar:{" "}
          {eksikBanka.map((r) => r.full_name).join(", ")}
        </p>
      ) : null}
    </section>
  );
}

/** Mağazaların günlük kayıtlarında "avans" olarak girilen nakitler — bordroya tek tıkla işlenir. */
function CashAdvanceSuggestions({ periodId, onDone }: { periodId: string; onDone: () => void }) {
  const q = trpc.payroll.cashAdvances.suggest.useQuery({ period_id: periodId });
  const link = trpc.payroll.cashAdvances.link.useMutation({
    onSuccess: () => {
      toast.success("Kasadan yapılan ödeme bordroya işlendi");
      void q.refetch();
      onDone();
    },
    onError: (e) => toast.error(e.message),
  });
  const rows = q.data ?? [];
  if (rows.length === 0) return null;
  return (
    <section className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50/50">
      <header className="px-5 py-3.5">
        <h3 className="font-semibold tracking-tight text-amber-950">Kasadan yapılan ödemeler bordroya işlenmedi ({rows.length})</h3>
        <p className="mt-0.5 text-sm text-amber-900/80">
          Mağazaların günlük kayıtlarında maaş ya da avans olarak girilen nakitler — kişi listeden seçilmediği için
          kendiliğinden işlenemedi. Aktarınca kişinin maaşından düşer.
        </p>
      </header>
      <ul className="divide-y divide-amber-200/70 border-t border-amber-200/70 bg-card text-sm">
        {rows.map((r) => (
          <li key={r.cash_advance_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5">
            <span className="w-24 tabular-nums text-muted-foreground">{dmy(r.date)}</span>
            <span className="font-medium">{r.staff_name}</span>
            <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-900">
              {r.category === "salary" ? "Maaş" : "Avans"}
            </span>
            <span className="text-muted-foreground">{r.store_name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{r.description}</span>
            <span className="font-semibold tabular-nums">{money(r.amount)} ₺</span>
            {r.line_id ? (
              <Button size="sm" variant="outline" onClick={() => link.mutate({ line_id: r.line_id!, cash_advance_id: r.cash_advance_id })} disabled={link.isPending}>
                {r.matched_name && r.matched_name !== r.staff_name ? `${r.matched_name} olarak aktar` : "Bordroya aktar"}
              </Button>
            ) : (
              <span className="text-rose-700">Personelde eşleşme yok; Personel sayfasından takma ad ekleyin</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
