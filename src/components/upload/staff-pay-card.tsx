"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { UserCheck, Loader2, Trash2, CheckCircle2, Clock } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { STAFF_PAY_POSITIONS, STARTER_DAY_RATE } from "@/lib/staff-pay";

const NEW = "__new__";
const MONTHS_TR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const fmt = (n: number) => n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const dmy = (s: string) => s.split("-").reverse().join(".");

const selectCls =
  "mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * Personel Ödemesi (kasadan) — kısa süre çalışan personele çalıştığı günün
 * ücreti kasadan nakit ödenince: kişi + çalıştığı gün + verilen tutar.
 * Kasada nakit çıkışı olur, Maaşlar'a "nakit ödendi" olarak düşer.
 */
export function StaffPayCard({ storeId, date }: { storeId: string; date: string }) {
  const disabled = !storeId || !date;
  const utils = trpc.useUtils();

  const [person, setPerson] = useState("");
  const [newName, setNewName] = useState("");
  const [newPos, setNewPos] = useState<(typeof STAFF_PAY_POSITIONS)[number]>("Satış Asistanı");
  const [newStart, setNewStart] = useState(date);
  const [days, setDays] = useState("");
  const [left, setLeft] = useState(false);
  const [endDate, setEndDate] = useState(date);
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [amountTouched, setAmountTouched] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    setNewStart(date);
    setEndDate(date);
  }, [date]);

  const options = trpc.staffPay.options.useQuery({ store_id: storeId }, { enabled: !!storeId });
  const today = trpc.staffPay.listForStoreDate.useQuery({ store_id: storeId, date }, { enabled: !disabled });

  const reset = () => {
    setPerson("");
    setNewName("");
    setDays("");
    setLeft(false);
    setAmount(undefined);
    setAmountTouched(false);
    setNote("");
  };
  const refresh = () => {
    utils.staffPay.listForStoreDate.invalidate({ store_id: storeId, date });
    utils.staffPay.options.invalidate({ store_id: storeId });
    utils.cashAdvance.listForStoreDate.invalidate({ store_id: storeId, date });
    utils.dailyRecord.entriesForStoreDate.invalidate({ store_id: storeId, date });
  };

  const create = trpc.staffPay.create.useMutation({
    onSuccess: (r) => {
      const p = r.payroll;
      toast.success(
        p.linked
          ? `${r.employee_name}: ödeme Maaşlar'a işlendi (${p.period})`
          : `${r.employee_name}: ödeme kaydedildi — maaş dönemi açılınca Maaşlar'a işlenecek`
      );
      reset();
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.cashAdvance.delete.useMutation({
    onSuccess: () => {
      toast.success("Ödeme silindi");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const chosen = options.data?.find((o) => o.id === person) ?? null;
  const rate = person === NEW ? STARTER_DAY_RATE : chosen?.day_rate ?? null;
  const dayNum = Number(days.replace(",", "."));
  const validDays = Number.isFinite(dayNum) && dayNum > 0 && dayNum <= 31 && Math.round(dayNum * 2) === dayNum * 2;
  const expected = rate != null && validDays ? r2(rate * dayNum) : null;

  // Tutar elle değiştirilmediyse hesaplanan tutarı öner
  useEffect(() => {
    if (!amountTouched) setAmount(expected ?? undefined);
  }, [expected, amountTouched]);

  // Maaşlar'da bekleyen gün ücreti: gün ve tutar dolu gelsin (mağaza değiştirebilir).
  const due = chosen?.due ?? null;
  useEffect(() => {
    if (!due) {
      setAmountTouched(false);
      return;
    }
    setDays(String(due.days).replace(".", ","));
    setAmount(due.amount);
    setAmountTouched(true);
  }, [due?.year, due?.month, due?.days, due?.amount, person]); // eslint-disable-line react-hooks/exhaustive-deps

  const differs = expected != null && amount != null && Math.abs(amount - expected) > 1;
  const personOk = person === NEW ? newName.trim().length >= 3 && !!newStart : !!chosen;
  const canSubmit =
    !disabled && personOk && validDays && amount != null && amount > 0 && (!differs || note.trim().length > 0) && !create.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || amount == null) return;
    create.mutate({
      store_id: storeId,
      date,
      ...(person === NEW
        ? { new_person: { full_name: newName.trim(), position: newPos, start_date: newStart } }
        : { employee_id: person }),
      worked_days: dayNum,
      end_date: left ? endDate : undefined,
      amount,
      note: note.trim() || undefined,
    });
  };

  const optionLabel = useMemo(
    () => (o: NonNullable<typeof options.data>[number]) => {
      const tail = o.left && o.end_date ? ` · ayrıldı ${dmy(o.end_date)}` : o.start_date ? ` · giriş ${dmy(o.start_date)}` : "";
      return `${o.full_name} — ${o.position}${tail}`;
    },
    []
  );

  return (
    <Card className={disabled ? "opacity-50" : ""}>
      <CardContent className="p-5">
        <div className="h-12 w-12 rounded-xl flex items-center justify-center bg-emerald-50 text-emerald-600 mb-3">
          <UserCheck className="h-6 w-6" />
        </div>
        <div className="font-medium mb-1">Personel Ödemesi</div>
        <div className="text-xs text-muted-foreground mb-3">
          {disabled
            ? "Önce mağaza ve tarih seç"
            : "Çalıştığı günün ücretini kasadan nakit ödediğin personel — Maaşlar'a ödendi olarak düşer"}
        </div>

        <form onSubmit={submit} className="space-y-3">
          <div>
            <Label htmlFor="sp-person" className="text-xs">
              Kişi
            </Label>
            <select
              id="sp-person"
              className={selectCls}
              value={person}
              onChange={(e) => setPerson(e.target.value)}
              disabled={disabled}
            >
              <option value="">Seçin…</option>
              {(options.data ?? []).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
              <option value={NEW}>+ Listede yok — yeni kişi</option>
            </select>
          </div>

          {person === NEW ? (
            <div className="space-y-3">
              <div>
                <Label htmlFor="sp-name" className="text-xs">
                  Ad soyad
                </Label>
                <Input id="sp-name" className="mt-1" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label htmlFor="sp-pos" className="text-xs">
                    Görevi
                  </Label>
                  <select
                    id="sp-pos"
                    className={selectCls}
                    value={newPos}
                    onChange={(e) => setNewPos(e.target.value as (typeof STAFF_PAY_POSITIONS)[number])}
                  >
                    {STAFF_PAY_POSITIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="sp-start" className="text-xs">
                    İşe giriş
                  </Label>
                  <Input id="sp-start" type="date" className="mt-1" value={newStart} max={date} onChange={(e) => setNewStart(e.target.value)} />
                </div>
              </div>
            </div>
          ) : null}

          {due ? (
            <p className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
              Maaşlar'da bekleyen ödeme: <span className="font-medium">{MONTHS_TR[due.month - 1]} {due.year}</span> —{" "}
              {String(due.days).replace(".", ",")} gün, <span className="font-medium tabular-nums">{fmt(due.amount)} ₺</span>. Ödeyince kaydedin;
              o ayın maaşı ödendi olarak işlenir.
            </p>
          ) : null}

          {person ? (
            <>
              <div>
                <Label htmlFor="sp-days" className="text-xs">
                  Çalıştığı gün (bu ödemenin karşılığı)
                </Label>
                <Input
                  id="sp-days"
                  className="mt-1"
                  inputMode="decimal"
                  placeholder="Örn. 6"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
                {days && !validDays ? (
                  <p className="text-[11px] text-rose-700 mt-1">1 ile 31 arasında, tam ya da yarım gün girin (örn. 5,5).</p>
                ) : null}
              </div>

              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={left} onChange={(e) => setLeft(e.target.checked)} className="h-4 w-4" />
                İşten ayrıldı
              </label>
              {left ? (
                <div>
                  <Label htmlFor="sp-end" className="text-xs">
                    Son çalıştığı gün
                  </Label>
                  <Input id="sp-end" type="date" className="mt-1" value={endDate} max={date} onChange={(e) => setEndDate(e.target.value)} />
                </div>
              ) : null}

              <div>
                <Label htmlFor="sp-amount" className="text-xs">
                  Verilen tutar (TL)
                </Label>
                {expected != null && rate != null ? (
                  <p className="text-[11px] text-muted-foreground mb-1 tabular-nums">
                    Hesaplanan: {days} gün × {fmt(rate)} = <span className="font-medium text-foreground">{fmt(expected)} ₺</span>
                  </p>
                ) : null}
                <MoneyInput
                  id="sp-amount"
                  placeholder="0,00"
                  value={amount}
                  onChange={(v) => {
                    setAmountTouched(true);
                    setAmount(v);
                  }}
                />
              </div>

              <div>
                <Label htmlFor="sp-note" className="text-xs">
                  {differs ? "Neden farklı tutar verildi? (zorunlu)" : "Not (opsiyonel)"}
                </Label>
                <Input
                  id="sp-note"
                  className="mt-1"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={300}
                  placeholder={differs ? "Örn. yarım gün çalıştı, anlaşma böyleydi" : ""}
                />
              </div>
            </>
          ) : null}

          <Button type="submit" className="w-full" disabled={!canSubmit}>
            {create.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
            Ödemeyi Kaydet
          </Button>
        </form>

        {(today.data ?? []).length > 0 ? (
          <div className="mt-3 pt-3 border-t space-y-1.5">
            {today.data!.map((r) => (
              <div key={r.id} className="flex items-start gap-1.5 text-[11px]">
                {r.payroll_linked ? (
                  <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-emerald-600" aria-label="Maaşlar'a işlendi" />
                ) : (
                  <Clock className="h-3 w-3 mt-0.5 shrink-0 text-amber-600" aria-label="Dönem açılınca işlenecek" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{r.name}</span> · {r.worked_days.toLocaleString("tr-TR")} gün ·{" "}
                  <span className="tabular-nums">{fmt(r.amount)} ₺</span>
                  <span className="text-muted-foreground">
                    {" "}
                    — {r.payroll_linked ? "Maaşlar'a işlendi" : "dönem açılınca işlenecek"}
                  </span>
                </span>
                {!r.day_locked ? (
                  <button
                    type="button"
                    onClick={() => remove.mutate({ id: r.id })}
                    disabled={remove.isPending}
                    className="text-muted-foreground hover:text-rose-700"
                    aria-label={`${r.name} ödemesini sil`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
