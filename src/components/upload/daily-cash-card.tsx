"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Coins, Loader2, Check } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { tr } from "date-fns/locale";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Label } from "@/components/ui/label";
import {
  FX_CASH_CURRENCIES,
  FX_META,
  cashTotalTry,
  fxLineText,
  fxToTry,
  type FxCashCurrency,
} from "@/lib/fx-cash";

const TRY_FORMATTER = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmt(n: number): string {
  return TRY_FORMATTER.format(n);
}

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "object" && v !== null && "toNumber" in v) {
    return (v as { toNumber: () => number }).toNumber();
  }
  return Number(v);
}

const HELP =
  "Elindeki nakdi say ve olduğu gibi yaz. Nakitten masraf ödendiyse sorun değil — masrafları ayrıca girersin, mutabakatta kalan nakit + masraflar günün toplam nakdi olarak hesaplanır.";

/**
 * Müdürün/admin'in elden saydığı günlük nakit girişi.
 * StoreSummary.cash_sales ile otomatik karşılaştırılır — fark çıkarsa
 * kasa eksiklik/fazlalık uyarısı verilir.
 *
 * DÖVİZ (sahibi, 02.12.2026): kasadaki nakit TL / Euro / Sterlin olarak ayrı
 * yazılır; döviz şirketin alış kuruyla TL'ye çevrilir ve toplam TL nakit
 * kaydedilir. O gün için kuru tanımlı olmayan döviz alanı hiç çıkmaz.
 */
export function DailyCashCard({
  storeId,
  date,
}: {
  storeId: string;
  date: string;
}) {
  const disabled = !storeId || !date;
  const utils = trpc.useUtils();

  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [fx, setFx] = useState<Partial<Record<FxCashCurrency, number | undefined>>>({});
  const [note, setNote] = useState<string>("");

  const { data: existing, isLoading } = trpc.dailyRecord.getReportedCash.useQuery(
    { store_id: storeId, date },
    { enabled: !disabled }
  );
  const { data: dayRates } = trpc.fxRate.forDay.useQuery({ date }, { enabled: !disabled });

  // Yüklü değeri formuna doldur (sadece bir kez)
  useEffect(() => {
    if (existing && existing.reported_cash_try !== null) {
      // Eski kayıtlarda TL kısmı ayrı tutulmuyordu: hepsi TL'dir.
      setAmount(num(existing.reported_cash_tl ?? existing.reported_cash_try));
      const next: Partial<Record<FxCashCurrency, number>> = {};
      for (const l of existing.reported_cash_fx) next[l.currency] = l.amount;
      setFx(next);
      setNote(existing.reported_cash_note ?? "");
    } else {
      setAmount(undefined);
      setFx({});
      setNote("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing?.reported_cash_at, storeId, date]);

  const save = trpc.dailyRecord.setReportedCash.useMutation({
    onSuccess: () => {
      toast.success("Günlük nakit kaydedildi");
      utils.dailyRecord.getReportedCash.invalidate({ store_id: storeId, date });
      utils.upload.listForStoreDate.invalidate({ store_id: storeId, date });
      utils.dailyRecord.entriesForStoreDate.invalidate({ store_id: storeId, date });
    },
    onError: (e) => toast.error(e.message),
  });

  // Günün kurları; kayıtlı bir döviz satırının kuru sonradan kaldırıldıysa
  // alan yine görünür (kayıttaki kurla) — yazılmış tutar ekrandan kaybolmaz.
  const rateOf = (c: FxCashCurrency): number | null =>
    dayRates?.find((r) => r.currency === c)?.rate ??
    existing?.reported_cash_fx.find((l) => l.currency === c)?.rate ??
    null;
  // Kur tanımlı bir günde üç döviz de satır olarak görünür; kuru henüz
  // girilmemiş olanın alanı kapalıdır ("Kur girilmedi") — mağaza neyin
  // eksik olduğunu görür, sistem kur uydurmaz. Hiç kur yoksa yalnız TL.
  const anyRate = FX_CASH_CURRENCIES.some((c) => rateOf(c) !== null);
  const currencies = anyRate ? FX_CASH_CURRENCIES : [];
  const fxRows = currencies.map((c) => {
    const rate = rateOf(c);
    const units = rate !== null ? (fx[c] ?? 0) : 0;
    return { currency: c, rate, units, try: rate !== null && units > 0 ? fxToTry(units, rate) : 0 };
  });
  const hasFxInput = fxRows.some((r) => r.units > 0);
  const total = cashTotalTry(amount ?? 0, fxRows);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Yalnız döviz varsa TL boş bırakılabilir (0 sayılır); hiçbiri yoksa TL şart.
    const n = amount ?? (hasFxInput ? 0 : NaN);
    if (!Number.isFinite(n) || n < 0) {
      toast.error(currencies.length > 0 ? "Kasadaki TL tutarını yaz (yoksa 0)" : "Geçerli bir tutar gir");
      return;
    }
    save.mutate({
      store_id: storeId,
      date,
      amount: n,
      fx: fxRows.filter((r) => r.units > 0).map((r) => ({ currency: r.currency, amount: r.units })),
      note: note.trim() || undefined,
    });
  };

  const hasExisting = existing?.reported_cash_try !== null && !!existing;
  const savedFx = existing?.reported_cash_fx ?? [];

  return (
    <Card className={disabled ? "opacity-50" : ""}>
      <CardContent className="p-5">
        <div className="h-12 w-12 rounded-xl flex items-center justify-center bg-yellow-50 text-yellow-600 mb-3">
          <Coins className="h-6 w-6" />
        </div>
        <div className="font-medium mb-1">Günlük Nakit</div>
        <div className="text-xs text-muted-foreground mb-3">
          {disabled
            ? "Önce mağaza ve tarih seç"
            : "Masraflar ödendikten sonra kasada KALAN nakit (zorunlu giriş)"}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {currencies.length === 0 ? (
            <div>
              <Label htmlFor="cash-amount" className="text-xs">
                Tutar (TL)
              </Label>
              <p className="text-[11px] text-muted-foreground mb-1 leading-snug">{HELP}</p>
              <MoneyInput
                id="cash-amount"
                placeholder="0,00"
                value={amount}
                onChange={setAmount}
                disabled={disabled || save.isPending}
              />
            </div>
          ) : (
            <div>
              <p className="text-[11px] text-muted-foreground mb-2 leading-snug">
                {HELP} Dövizi adet olarak yaz; TL karşılığını sistem hesaplar.
              </p>
              <div className="rounded-lg border divide-y">
                <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] items-center gap-3 px-3 py-2.5">
                  <Label htmlFor="cash-amount" className="text-sm font-medium">
                    TL
                  </Label>
                  <MoneyInput
                    id="cash-amount"
                    placeholder="0,00"
                    className="text-right tabular-nums"
                    value={amount}
                    onChange={setAmount}
                    disabled={disabled || save.isPending}
                  />
                </div>
                {fxRows.map((r) => (
                  <div key={r.currency} className="grid grid-cols-[minmax(0,1fr)_9.5rem] items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <Label htmlFor={`cash-${r.currency}`} className="text-sm font-medium">
                        {FX_META[r.currency].label}
                      </Label>
                      <div className="text-[11px] text-muted-foreground tabular-nums leading-snug">
                        {r.rate !== null ? `1 ${FX_META[r.currency].symbol} = ${fmt(r.rate)} ₺` : "Kur girilmedi"}
                      </div>
                    </div>
                    <div>
                      <MoneyInput
                        id={`cash-${r.currency}`}
                        placeholder={r.rate !== null ? "0,00" : "—"}
                        className="text-right tabular-nums"
                        value={fx[r.currency]}
                        onChange={(v) => setFx((p) => ({ ...p, [r.currency]: v }))}
                        disabled={disabled || save.isPending || r.rate === null}
                      />
                      {r.units > 0 ? (
                        <div className="mt-1 text-right text-[11px] text-muted-foreground tabular-nums">
                          = {fmt(r.try)} ₺
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
                <div className="flex items-baseline justify-between px-3 py-2.5 bg-muted/40 rounded-b-lg">
                  <span className="text-sm font-medium">Toplam nakit</span>
                  <span className="text-base font-semibold tabular-nums">{fmt(total)} ₺</span>
                </div>
              </div>
            </div>
          )}

          <div>
            <Label htmlFor="cash-note" className="text-xs">
              Not (opsiyonel)
            </Label>
            <Input
              id="cash-note"
              type="text"
              placeholder="Sabah/akşam shift, sayım notu..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={disabled || save.isPending}
              maxLength={300}
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={disabled || save.isPending || isLoading}
          >
            {save.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : hasExisting ? (
              <Check className="h-4 w-4 mr-2" />
            ) : null}
            {hasExisting ? "Güncelle" : "Kaydet"}
          </Button>
        </form>

        {hasExisting && existing?.reported_cash_at ? (
          <div className="mt-3 pt-3 border-t text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <Check className="h-3 w-3 text-emerald-600" />
              {fmt(num(existing.reported_cash_try))} ₺ ·{" "}
              {formatDistanceToNow(new Date(existing.reported_cash_at), {
                addSuffix: true,
                locale: tr,
              })}
            </div>
            {savedFx.length > 0 ? (
              <div className="mt-1 pl-[18px] tabular-nums leading-snug">
                <div>TL {fmt(num(existing.reported_cash_tl ?? 0))} ₺</div>
                {savedFx.map((l) => (
                  <div key={l.currency}>{fxLineText(l)}</div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
