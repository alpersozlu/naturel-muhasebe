"use client";

import { useState } from "react";
import { Building, Building2, ChevronDown, Gift, Link2, MoreHorizontal, Pencil, Plus, Store as StoreIcon, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  CORPORATE_PAYMENT_METHODS,
  CORPORATE_PAYMENT_METHOD_LABELS,
  corporatePaymentMethodLabel,
  type CorporatePaymentMethodKey,
  type LedgerRow,
} from "@/lib/corporate/accounts";
import type {
  CorporateAccountSummary,
  CorporateEntry,
  CorporateParty,
  CorporateSummary,
  CorporateUnassigned,
} from "@/server/services/analytics/corporate";

/**
 * KURUMSAL & YÖNETİM sayfasının görünümü (veri ve işlemler dışarıdan gelir).
 *
 * Sahibi, 29.12.2026: kurumsal müşteri alışveriş yapar ve ödemez; borç firma
 * hesabında birikir, ödeme kaydedilince düşer. Yönetim alışverişi borç değildir.
 */
const TRY2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => TRY2.format(n);
const fmtDate = (iso: string) => iso.split("-").reverse().join(".");
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export type PaymentInput = { account_id: string; date: string; amount: number; method: CorporatePaymentMethodKey; note?: string };
export type AccountInput = { id?: string; name: string; aliases: string[]; purchase_ids: string[] };

export type CorporateDashboardViewProps = {
  data: CorporateSummary;
  busy: boolean;
  onAddPayment: (input: PaymentInput) => Promise<boolean>;
  onVoidPayment: (payment: { id: string; amount: number; date: string; account_name: string }) => void;
  onSaveAccount: (input: AccountInput) => Promise<boolean>;
  onAssign: (purchase_ids: string[], account_id: string | null) => void;
};

type AccountDraft = { id?: string; name: string; aliases: string; purchase_ids: string[] };

export function CorporateDashboardView({ data, busy, onAddPayment, onVoidPayment, onSaveAccount, onAssign }: CorporateDashboardViewProps) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [payFor, setPayFor] = useState<CorporateAccountSummary | null>(null);
  const [accountDraft, setAccountDraft] = useState<AccountDraft | null>(null);
  const accountOptions = data.accounts.map((a) => ({ id: a.id, name: a.name }));

  return (
    <div className="space-y-8">
      {/* Üstte üç rakam */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Firmaların kalan borcu" value={money(data.debt_total)} tone={data.debt_total > 0.005 ? "debt" : "muted"} hint="bugüne kadar biriken" />
        <Stat label={`${data.period_label} · firma alışverişi`} value={money(data.month_total)} />
        <Stat label={`${data.period_label} · alınan ödeme`} value={money(data.month_collected)} tone={data.month_collected > 0.005 ? "paid" : "muted"} />
      </div>

      {/* Firma hesapları */}
      <section>
        <SectionHead
          icon={Building}
          title="Firma hesapları"
          note={data.filtered ? "Hesaplar ve borçlar mağaza seçiminden bağımsızdır: tüm mağazaları kapsar." : "Alışveriş hesapta birikir; ödeme kaydedince borçtan düşer."}
          action={
            <Button variant="outline" size="sm" onClick={() => setAccountDraft({ name: "", aliases: "", purchase_ids: [] })}>
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Hesap aç
            </Button>
          }
        />
        {data.accounts.length === 0 ? (
          <EmptyLine>Henüz firma hesabı yok. “Hesap aç” ile firmayı ekleyin; alışverişleri kendiliğinden bağlanır.</EmptyLine>
        ) : (
          <Card>
            <CardContent className="divide-y divide-border/60 p-0">
              {data.accounts.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  expanded={!!open[a.id]}
                  onToggle={() => setOpen((o) => ({ ...o, [a.id]: !o[a.id] }))}
                  onPay={() => setPayFor(a)}
                  onEdit={() => setAccountDraft({ id: a.id, name: a.name, aliases: a.aliases.join(", "), purchase_ids: [] })}
                  accounts={accountOptions}
                  onAssign={onAssign}
                  onVoidPayment={onVoidPayment}
                  busy={busy}
                />
              ))}
            </CardContent>
          </Card>
        )}
      </section>

      {/* Hesaba bağlanmamış kurumsal alışverişler */}
      {data.unassigned.length > 0 ? (
        <section>
          <SectionHead icon={Link2} title="Hesaba bağlanmamış kurumsal alışverişler" note="Borca sayılır. Ödeme kaydedebilmek için firmayı bir hesaba bağlayın." />
          <Card>
            <CardContent className="divide-y divide-border/60 p-0">
              {data.unassigned.map((u) => (
                <UnassignedRow
                  key={u.name}
                  group={u}
                  accounts={accountOptions}
                  busy={busy}
                  onAssign={onAssign}
                  onOpenAccount={() => setAccountDraft({ name: u.name, aliases: u.name, purchase_ids: u.entries.map((e) => e.id) })}
                />
              ))}
            </CardContent>
          </Card>
        </section>
      ) : null}

      {/* Yönetim — borç değildir */}
      {data.management.length > 0 ? (
        <section>
          <SectionHead
            icon={User}
            title="Yönetim alışverişleri"
            note={`Borç sayılmaz. ${data.period_label} ${money(data.management_month_total)} · ${data.year} toplamı ${money(data.management_year_total)}`}
          />
          <PeopleCard people={data.management} periodLabel={data.period_label} year={data.year} accounts={accountOptions} onAssign={onAssign} busy={busy} />
        </section>
      ) : null}

      {/* Personel primi — ilk ayında çalışana prim kıyafet olarak verilir (sahibi, 23.12.2026) */}
      {data.staff_premium.length > 0 ? (
        <section>
          <SectionHead
            icon={Gift}
            title="Personel primi"
            note={`İlk ayında çalışana prim kıyafet olarak verilir; alışveriş borcu değildir. ${data.year} toplamı ${money(data.staff_premium_year_total)}`}
          />
          <PeopleCard people={data.staff_premium} periodLabel={data.period_label} year={data.year} busy={busy} />
        </section>
      ) : null}

      <PaymentDialog account={payFor} busy={busy} onClose={() => setPayFor(null)} onSubmit={onAddPayment} />
      <AccountDialog draft={accountDraft} busy={busy} onClose={() => setAccountDraft(null)} onSubmit={onSaveAccount} />
    </div>
  );
}

/* ───────────────────────── Firma hesabı satırı ───────────────────────── */

function BalanceText({ balance, className }: { balance: number; className?: string }) {
  if (balance > 0.005) return <span className={cn("font-semibold tabular-nums text-rose-700", className)}>{money(balance)} ₺</span>;
  if (balance < -0.005) return <span className={cn("font-medium tabular-nums text-sky-700", className)}>{money(-balance)} ₺ fazla ödeme</span>;
  return <span className={cn("font-medium text-emerald-700", className)}>Borç yok</span>;
}

function AccountRow({
  account: a,
  expanded,
  onToggle,
  onPay,
  onEdit,
  accounts,
  onAssign,
  onVoidPayment,
  busy,
}: {
  account: CorporateAccountSummary;
  expanded: boolean;
  onToggle: () => void;
  onPay: () => void;
  onEdit: () => void;
  accounts: { id: string; name: string }[];
  onAssign: (ids: string[], account_id: string | null) => void;
  onVoidPayment: CorporateDashboardViewProps["onVoidPayment"];
  busy: boolean;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 basis-full items-center gap-3 rounded-md text-left sm:basis-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200", expanded && "rotate-180")} aria-hidden />
          <span className="min-w-0">
            <span className="block truncate font-semibold">{a.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {a.last_purchase_date ? `Son alışveriş ${fmtDate(a.last_purchase_date)} · ` : "Alışveriş yok · "}
              toplam {money(a.purchased)} · ödenen {money(a.paid)}
            </span>
          </span>
        </button>
        <div className="ml-auto flex items-center gap-3">
          <div className="text-right">
            <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Kalan borç</div>
            <BalanceText balance={a.balance} className="text-base" />
          </div>
          <Button size="sm" onClick={onPay} disabled={busy}>
            Ödeme kaydet
          </Button>
        </div>
      </div>

      {expanded ? (
        <div className="border-t border-border/60 bg-muted/20 px-4 pb-4 pt-3 sm:px-5">
          {a.ledger.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">Bu hesapta henüz alışveriş ya da ödeme yok.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] text-sm">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    <th className="py-1.5 pr-3 text-left font-medium">Tarih</th>
                    <th className="py-1.5 pr-3 text-left font-medium">İşlem</th>
                    <th className="py-1.5 pr-3 text-right font-medium">Tutar</th>
                    <th className="py-1.5 pr-1 text-right font-medium">Kalan borç</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {a.ledger.map((r) => (
                    <LedgerLine key={`${r.kind}-${r.id}`} row={r} account={a} accounts={accounts} onAssign={onAssign} onVoidPayment={onVoidPayment} busy={busy} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              Eşleşme sözcükleri: <span className="text-foreground">{a.aliases.length > 0 ? a.aliases.join(", ") : "yok"}</span>
            </span>
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded underline-offset-2 hover:text-foreground hover:underline">
              <Pencil className="h-3 w-3" aria-hidden /> Düzenle
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LedgerLine({
  row: r,
  account,
  accounts,
  onAssign,
  onVoidPayment,
  busy,
}: {
  row: LedgerRow;
  account: CorporateAccountSummary;
  accounts: { id: string; name: string }[];
  onAssign: (ids: string[], account_id: string | null) => void;
  onVoidPayment: CorporateDashboardViewProps["onVoidPayment"];
  busy: boolean;
}) {
  const voided = r.kind === "payment" && r.voided;
  return (
    <tr className="border-t border-border/50 align-top">
      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{fmtDate(r.date)}</td>
      <td className="py-2 pr-3">
        {r.kind === "purchase" ? (
          <>
            <div>Alışveriş</div>
            <div className="text-xs text-muted-foreground">
              {r.store_name} · {r.person_name}
              {r.gift_recipient_name ? ` · hediye: ${r.gift_recipient_name}` : ""}
              {r.note ? ` · ${r.note}` : ""}
            </div>
          </>
        ) : (
          <>
            <div className={cn("text-emerald-700", voided && "text-muted-foreground line-through")}>Ödeme · {corporatePaymentMethodLabel(r.method)}</div>
            {voided || r.note ? (
              <div className="text-xs text-muted-foreground">
                {voided ? "İptal edildi" : ""}
                {voided && r.note ? " · " : ""}
                {r.note ?? ""}
              </div>
            ) : null}
          </>
        )}
      </td>
      <td className={cn("whitespace-nowrap py-2 pr-3 text-right tabular-nums", r.kind === "payment" && "text-emerald-700", voided && "text-muted-foreground line-through")}>
        {r.kind === "payment" ? "−" : ""}
        {money(r.amount)}
      </td>
      <td className="whitespace-nowrap py-2 pr-1 text-right font-medium tabular-nums">{voided ? "" : money(r.balance)}</td>
      <td className="py-1 text-right">
        {voided ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" disabled={busy} aria-label="Satır işlemleri">
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {r.kind === "payment" ? (
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={() => onVoidPayment({ id: r.id, amount: r.amount, date: r.date, account_name: account.name })}
                >
                  Ödemeyi iptal et
                </DropdownMenuItem>
              ) : (
                <MoveItems purchaseId={r.id} accounts={accounts.filter((x) => x.id !== account.id)} onAssign={onAssign} allowRemove />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </td>
    </tr>
  );
}

/** Alışverişi bir firma hesabına taşıma menüsü. */
function MoveItems({
  purchaseId,
  accounts,
  onAssign,
  allowRemove,
}: {
  purchaseId: string;
  accounts: { id: string; name: string }[];
  onAssign: (ids: string[], account_id: string | null) => void;
  allowRemove?: boolean;
}) {
  return (
    <>
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Firma hesabına taşı</DropdownMenuLabel>
      {accounts.length === 0 ? (
        <DropdownMenuItem disabled>Başka hesap yok</DropdownMenuItem>
      ) : (
        accounts.map((x) => (
          <DropdownMenuItem key={x.id} onSelect={() => onAssign([purchaseId], x.id)}>
            {x.name}
          </DropdownMenuItem>
        ))
      )}
      {allowRemove ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onAssign([purchaseId], null)}>Hesaptan çıkar</DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}

/* ───────────────────── Hesaba bağlanmamış kurumsal ───────────────────── */

function UnassignedRow({
  group: u,
  accounts,
  busy,
  onAssign,
  onOpenAccount,
}: {
  group: CorporateUnassigned;
  accounts: { id: string; name: string }[];
  busy: boolean;
  onAssign: (ids: string[], account_id: string | null) => void;
  onOpenAccount: () => void;
}) {
  const ids = u.entries.map((e) => e.id);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
      <div className="min-w-0 flex-1 basis-full sm:basis-0">
        <div className="truncate font-semibold">{u.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {u.entries.length} alışveriş · {u.entries.map((e) => `${fmtDate(e.date)} ${e.store_name}`).slice(0, 3).join(" · ")}
          {u.entries.length > 3 ? " …" : ""}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-3">
        <span className="font-semibold tabular-nums text-rose-700">{money(u.total)} ₺</span>
        {accounts.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={busy}>
                Hesaba bağla
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {accounts.map((x) => (
                <DropdownMenuItem key={x.id} onSelect={() => onAssign(ids, x.id)}>
                  {x.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <Button size="sm" onClick={onOpenAccount} disabled={busy}>
          Hesap aç
        </Button>
      </div>
    </div>
  );
}

/* ─────────────────────── Yönetim / personel primi ─────────────────────── */

function PeopleCard({
  people,
  periodLabel,
  year,
  accounts,
  onAssign,
  busy,
}: {
  people: CorporateParty[];
  periodLabel: string;
  year: number;
  /** verilirse satırlar bir firma hesabına taşınabilir (yönetim) */
  accounts?: { id: string; name: string }[];
  onAssign?: (ids: string[], account_id: string | null) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <Card>
      <CardContent className="divide-y divide-border/60 p-0">
        {people.map((p) => {
          const expanded = !!open[p.name];
          const has = p.entries.length > 0;
          return (
            <div key={p.name}>
              <button
                type="button"
                disabled={!has}
                onClick={() => setOpen((o) => ({ ...o, [p.name]: !o[p.name] }))}
                aria-expanded={has ? expanded : undefined}
                className="flex w-full items-center gap-3 px-4 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5"
              >
                <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200", expanded && "rotate-180", !has && "opacity-0")} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {year} toplamı {money(p.year_total)}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{periodLabel}</span>
                  <span className={cn("block tabular-nums", has ? "font-semibold" : "text-muted-foreground")}>{has ? `${money(p.month_total)} ₺` : "alım yok"}</span>
                </span>
              </button>
              {expanded && has ? (
                <div className="border-t border-border/60 bg-muted/20 px-4 pb-3 pt-2 sm:px-5">
                  <table className="w-full text-sm">
                    <tbody>
                      {p.entries.map((e) => (
                        <EntryLine key={e.id} entry={e} accounts={accounts} onAssign={onAssign} busy={busy} />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function EntryLine({
  entry: e,
  accounts,
  onAssign,
  busy,
}: {
  entry: CorporateEntry;
  accounts?: { id: string; name: string }[];
  onAssign?: (ids: string[], account_id: string | null) => void;
  busy: boolean;
}) {
  return (
    <tr className="border-t border-border/50 align-top first:border-t-0">
      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{fmtDate(e.date)}</td>
      <td className="py-2 pr-3 text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <StoreIcon className="h-3 w-3 shrink-0" aria-hidden />
          {e.store_name}
        </span>
        {e.gift_recipient_name || e.note ? (
          <div className="text-xs">
            {e.gift_recipient_name ? `hediye: ${e.gift_recipient_name}` : ""}
            {e.gift_recipient_name && e.note ? " · " : ""}
            {e.note ?? ""}
          </div>
        ) : null}
      </td>
      <td className="whitespace-nowrap py-2 text-right font-medium tabular-nums">{money(e.amount)}</td>
      {accounts && onAssign ? (
        <td className="w-8 py-1 text-right">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" disabled={busy} aria-label="Satır işlemleri">
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <MoveItems purchaseId={e.id} accounts={accounts} onAssign={onAssign} />
            </DropdownMenuContent>
          </DropdownMenu>
        </td>
      ) : null}
    </tr>
  );
}

/* ───────────────────────────── Pencereler ───────────────────────────── */

function PaymentDialog({
  account,
  busy,
  onClose,
  onSubmit,
}: {
  account: CorporateAccountSummary | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: PaymentInput) => Promise<boolean>;
}) {
  return (
    <Dialog open={!!account} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">{account ? <PaymentForm key={account.id} account={account} busy={busy} onClose={onClose} onSubmit={onSubmit} /> : null}</DialogContent>
    </Dialog>
  );
}

function PaymentForm({
  account,
  busy,
  onClose,
  onSubmit,
}: {
  account: CorporateAccountSummary;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: PaymentInput) => Promise<boolean>;
}) {
  const debt = account.balance > 0.005 ? account.balance : 0;
  const [date, setDate] = useState(todayIso);
  const [amount, setAmount] = useState<number | undefined>(debt || undefined);
  const [method, setMethod] = useState<CorporatePaymentMethodKey>("transfer");
  const [note, setNote] = useState("");
  const a = amount ?? 0;
  const after = Math.round((account.balance - a) * 100) / 100;
  const valid = a > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date);

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid || busy) return;
        const ok = await onSubmit({ account_id: account.id, date, amount: a, method, note: note.trim() || undefined });
        if (ok) onClose();
      }}
      className="space-y-4"
    >
      <DialogHeader>
        <DialogTitle>Ödeme kaydet · {account.name}</DialogTitle>
        <DialogDescription>
          Kalan borç <BalanceText balance={account.balance} />. Ödeme yalnız bu hesaba işlenir; mağaza kasasını değiştirmez.
        </DialogDescription>
      </DialogHeader>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="cp-amount">Tutar</Label>
          <MoneyInput id="cp-amount" value={amount} onChange={setAmount} className="text-right" autoFocus />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cp-date">Tarih</Label>
          <Input id="cp-date" type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      {debt > 0 && Math.abs(a - debt) > 0.005 ? (
        <button type="button" onClick={() => setAmount(debt)} className="-mt-2 block text-xs text-primary underline-offset-2 hover:underline">
          Borcun tamamı: {money(debt)}
        </button>
      ) : null}

      <div className="space-y-1.5">
        <Label>Ödeme şekli</Label>
        <Select value={method} onValueChange={(v) => setMethod(v as CorporatePaymentMethodKey)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CORPORATE_PAYMENT_METHODS.map((m) => (
              <SelectItem key={m} value={m}>
                {CORPORATE_PAYMENT_METHOD_LABELS[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="cp-note">Not (isteğe bağlı)</Label>
        <Input id="cp-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Dekont no, kim getirdi…" />
      </div>

      {a > 0 ? (
        <p className="text-sm text-muted-foreground">
          Ödemeden sonra: <BalanceText balance={after} />
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Vazgeç
        </Button>
        <Button type="submit" disabled={!valid || busy}>
          Kaydet
        </Button>
      </DialogFooter>
    </form>
  );
}

function AccountDialog({
  draft,
  busy,
  onClose,
  onSubmit,
}: {
  draft: AccountDraft | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: AccountInput) => Promise<boolean>;
}) {
  return (
    <Dialog open={!!draft} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">{draft ? <AccountForm key={draft.id ?? `new-${draft.name}`} draft={draft} busy={busy} onClose={onClose} onSubmit={onSubmit} /> : null}</DialogContent>
    </Dialog>
  );
}

function AccountForm({
  draft,
  busy,
  onClose,
  onSubmit,
}: {
  draft: AccountDraft;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: AccountInput) => Promise<boolean>;
}) {
  const [name, setName] = useState(draft.name);
  const [aliases, setAliases] = useState(draft.aliases);
  const valid = name.trim().length >= 2;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid || busy) return;
        const list = aliases.split(",").map((s) => s.trim()).filter(Boolean);
        const ok = await onSubmit({ id: draft.id, name: name.trim(), aliases: list, purchase_ids: draft.purchase_ids });
        if (ok) onClose();
      }}
      className="space-y-4"
    >
      <DialogHeader>
        <DialogTitle>{draft.id ? "Hesabı düzenle" : "Firma hesabı aç"}</DialogTitle>
        <DialogDescription>Firmanın alışverişleri bu hesapta birikir; ödemeler buradan düşülür.</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="ca-name">Hesap adı</Label>
        <Input id="ca-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Kanerler" autoFocus />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ca-aliases">Eşleşme sözcükleri</Label>
        <Input id="ca-aliases" value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="kaner" />
        <p className="text-xs leading-relaxed text-muted-foreground">
          Mağazanın yazdığı adda bu sözcüklerden biri geçen alışveriş bu hesaba kendiliğinden bağlanır. Birden çoksa virgülle ayırın. Boş bırakırsanız hesap adı kullanılır.
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Vazgeç
        </Button>
        <Button type="submit" disabled={!valid || busy}>
          {draft.id ? "Kaydet" : "Hesabı aç"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/* ───────────────────────────── Küçük parçalar ───────────────────────────── */

function Stat({ label, value, hint, tone = "default" }: { label: string; value: string; hint?: string; tone?: "default" | "debt" | "paid" | "muted" }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div
          className={cn(
            "mt-1 text-2xl font-semibold tabular-nums tracking-tight",
            tone === "debt" && "text-rose-700",
            tone === "paid" && "text-emerald-700",
            tone === "muted" && "text-muted-foreground"
          )}
        >
          {value} <span className="text-base font-medium">₺</span>
        </div>
        {hint ? <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div> : null}
      </CardContent>
    </Card>
  );
}

function SectionHead({ icon: Icon, title, note, action }: { icon: typeof Building2; title: string; note?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          {title}
        </h2>
        {note ? <p className="mt-0.5 text-sm text-muted-foreground">{note}</p> : null}
      </div>
      {action}
    </div>
  );
}

function EmptyLine({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{children}</div>;
}
