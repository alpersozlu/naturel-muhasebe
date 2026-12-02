"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { FX_CASH_CURRENCIES, FX_META, type FxCashCurrency } from "@/lib/fx-cash";

const TR2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const trDate = (iso: string) => iso.split("-").reverse().join(".");

/**
 * ŞİRKET ALIŞ KURLARI (sahibi, 02.12.2026) — mağaza kasasındaki Euro / Sterlin
 * bu kurla TL'ye çevrilir. Salt okunur özet + ayrı "Kuru değiştir"; geçmiş kapalı.
 */
export function FxRatesCard() {
  const utils = trpc.useUtils();
  const confirm = useConfirm();
  const { data, isLoading } = trpc.fxRate.list.useQuery();
  const [open, setOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [currency, setCurrency] = useState<FxCashCurrency>("EUR");
  const [rate, setRate] = useState<number | undefined>(undefined);
  const [validFrom, setValidFrom] = useState("");

  const effectText = (e: { restamped: number; locked_kept: number }) =>
    [
      e.restamped > 0 ? `${e.restamped} açık gün yeni kurla yeniden hesaplandı` : null,
      e.locked_kept > 0 ? `${e.locked_kept} kilitli gün kendi kuruyla kaldı` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const save = trpc.fxRate.set.useMutation({
    onSuccess: (r) => {
      toast.success(`${r.label} kuru kaydedildi`, { description: effectText(r) || undefined });
      utils.fxRate.invalidate();
      setOpen(false);
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.fxRate.remove.useMutation({
    onSuccess: (r) => {
      toast.success("Kur kaydı kaldırıldı", { description: effectText(r) || undefined });
      utils.fxRate.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const openFor = (c: FxCashCurrency) => {
    setCurrency(c);
    setRate(data?.current.find((r) => r.currency === c)?.rate);
    setValidFrom(data?.today ?? new Date().toISOString().slice(0, 10));
    setOpen(true);
  };

  const current = data?.current ?? [];
  const missing = FX_CASH_CURRENCIES.filter((c) => !current.some((r) => r.currency === c));

  return (
    <Card className="mb-6">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold">Alış Kurları</h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              Mağazaların Günlük Nakit&apos;e yazdığı döviz bu kurlarla TL&apos;ye çevrilir.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => openFor(current[0]?.currency ?? "EUR")} disabled={isLoading}>
            Kuru değiştir
          </Button>
        </div>

        {isLoading ? (
          <div className="mt-4 text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Yükleniyor
          </div>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {current.map((r) => (
              <button
                key={r.currency}
                type="button"
                onClick={() => openFor(r.currency)}
                className="text-left rounded-lg border px-4 py-3 hover:border-primary/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="text-xs text-muted-foreground">{FX_META[r.currency].label}</div>
                <div className="mt-0.5 text-2xl font-semibold tabular-nums">
                  {TR2.format(r.rate)} <span className="text-base font-medium text-muted-foreground">₺</span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  1 {FX_META[r.currency].symbol} · {trDate(r.valid_from)} tarihinden beri
                </div>
              </button>
            ))}
            {current.length === 0 ? (
              <div className="text-sm text-muted-foreground">Henüz kur girilmedi — mağazalar yalnız TL yazabilir.</div>
            ) : null}
          </div>
        )}

        {!isLoading && missing.length > 0 && current.length > 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {missing.map((c) => FX_META[c].label).join(", ")} için kur girilmedi; mağaza ekranında o satır kapalı görünür.{" "}
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => openFor(missing[0])}>
              Kur ekle
            </button>
          </p>
        ) : null}

        {data && data.history.length > current.length ? (
          <div className="mt-3">
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={() => setShowHistory((v) => !v)}
            >
              {showHistory ? "Geçmişi gizle" : `Kur geçmişi (${data.history.length})`}
            </button>
          </div>
        ) : null}
        {showHistory && data ? (
          <ul className="mt-2 divide-y rounded-lg border text-sm">
            {data.history.map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="tabular-nums">
                  {trDate(h.valid_from)} · {FX_META[h.currency].label}{" "}
                  <span className="font-medium">{TR2.format(h.rate)} ₺</span>
                  {h.created_by_name ? <span className="text-muted-foreground"> · {h.created_by_name}</span> : null}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                  aria-label={`${trDate(h.valid_from)} ${FX_META[h.currency].label} kurunu kaldır`}
                  disabled={remove.isPending}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: "Kur kaydı kaldırılsın mı?",
                        description: `${trDate(h.valid_from)} tarihli ${FX_META[h.currency].label} kuru (${TR2.format(h.rate)} ₺) silinir; o tarihten itibaren bir önceki kur geçerli olur.`,
                        confirmLabel: "Kaldır",
                      })
                    )
                      remove.mutate({ id: h.id });
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Alış kurunu değiştir</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!rate || rate <= 0) {
                toast.error("Kuru yazın");
                return;
              }
              save.mutate({ currency, rate, valid_from: validFrom });
            }}
          >
            <div className="space-y-2">
              <Label>Para birimi</Label>
              <div className="grid grid-cols-3 gap-2">
                {FX_CASH_CURRENCIES.map((c) => (
                  <Button
                    key={c}
                    type="button"
                    variant={c === currency ? "default" : "outline"}
                    onClick={() => {
                      setCurrency(c);
                      setRate(current.find((r) => r.currency === c)?.rate);
                    }}
                  >
                    {FX_META[c].label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="fx-rate">1 {FX_META[currency].symbol} = kaç ₺</Label>
                <MoneyInput id="fx-rate" placeholder="0,00" value={rate} onChange={setRate} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="fx-from">Geçerlilik tarihi</Label>
                <Input id="fx-from" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} required />
              </div>
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Bu tarihten itibaren girilen günler yeni kurla hesaplanır. Kilitlenmemiş günler yeniden
              hesaplanır; kilitli günler kendi kuruyla kalır.
            </p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                İptal
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
                Kaydet
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
