"use client";

import { Fragment, useState, type ComponentType, type ReactNode } from "react";
import { ChevronRight, ExternalLink, MoreHorizontal, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  CORPORATE_PAYMENT_METHODS,
  CORPORATE_PAYMENT_METHOD_LABELS,
  corporatePaymentMethodLabel,
  type CorporatePaymentMethodKey,
  type LedgerRow,
} from "@/lib/corporate/accounts";
import type { CorporateAccountSummary, CorporateParty, CorporateSummary, CorporateUnassigned } from "@/server/services/analytics/corporate";
import type { PurchaseDetail } from "@/server/services/corporate-purchase-detail";

/**
 * KURUMSAL & YÖNETİM sayfasının görünümü (veri ve işlemler dışarıdan gelir).
 *
 * Sahibi, 29.12.2026: kurumsal müşteri alışveriş yapar ve ödemez; borç firma
 * hesabında birikir, ödeme kaydedilince düşer. İlk sürümü beğenmedi ("basit,
 * detaylı bir ekran olsun; istediğimde tek tek alışverişlerini görebileyim,
 * ne aldılar ne zaman aldılar") → cari hesap düzeni: solda firmalar ve
 * borçları, sağda seçilen firmanın alışverişleri (satıra tıklayınca ürün ürün
 * döküm) ve ödemeleri. Süs yok; rakamlar sağa hizalı ve eş genişlikli.
 */
const TRY2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const QTY = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 2 });
const money = (n: number) => TRY2.format(n);
const fmtDate = (iso: string) => iso.split("-").reverse().join(".");
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export type PaymentInput = { account_id: string; date: string; amount: number; method: CorporatePaymentMethodKey; note?: string };
export type AccountInput = { id?: string; name: string; aliases: string[]; purchase_ids: string[] };
export type ItemsState = { loading: boolean; error: string | null; data: PurchaseDetail | null };
/** Bir alışverişin ürün dökümünü getirip `children`'a veren parça (veri katmanı sağlar). */
export type ItemsLoader = ComponentType<{ purchaseId: string; children: (state: ItemsState) => ReactNode }>;

export type CorporateDashboardViewProps = {
  data: CorporateSummary;
  busy: boolean;
  ItemsLoader: ItemsLoader;
  onAddPayment: (input: PaymentInput) => Promise<boolean>;
  onVoidPayment: (payment: { id: string; amount: number; date: string; account_name: string }) => void;
  onSaveAccount: (input: AccountInput) => Promise<boolean>;
  onAssign: (purchase_ids: string[], account_id: string | null) => void;
};

type AccountDraft = { id?: string; name: string; aliases: string; purchase_ids: string[] };
type AccountRef = { id: string; name: string };

/* Tablo hücreleri — sayfanın tek ölçüsü */
const TH = "whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground";
const TD = "px-3 py-2.5 align-top";
const NUM = "text-right tabular-nums whitespace-nowrap";

export function CorporateDashboardView({ data, busy, ItemsLoader, onAddPayment, onVoidPayment, onSaveAccount, onAssign }: CorporateDashboardViewProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [payFor, setPayFor] = useState<CorporateAccountSummary | null>(null);
  const [accountDraft, setAccountDraft] = useState<AccountDraft | null>(null);
  const accountRefs: AccountRef[] = data.accounts.map((a) => ({ id: a.id, name: a.name }));

  // Seçim: hesap "a:<id>", hesabı açılmamış firma "u:<ad>". Seçim yoksa ilk satır.
  const firstKey = data.accounts[0] ? `a:${data.accounts[0].id}` : data.unassigned[0] ? `u:${data.unassigned[0].name}` : null;
  const keyExists = (k: string | null) => !!k && (data.accounts.some((a) => `a:${a.id}` === k) || data.unassigned.some((u) => `u:${u.name}` === k));
  const activeKey = keyExists(selected) ? selected : firstKey;
  const activeAccount = data.accounts.find((a) => `a:${a.id}` === activeKey) ?? null;
  const activeUnassigned = data.unassigned.find((u) => `u:${u.name}` === activeKey) ?? null;
  const firmCount = data.accounts.length + data.unassigned.length;

  return (
    <div className="space-y-6">
      {/* Üç rakam, tek şerit */}
      <Card className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <Figure label="Firmaların kalan borcu" value={data.debt_total} tone={data.debt_total > 0.005 ? "debt" : "default"} hint="bugüne kadar biriken, tüm mağazalar" />
        <Figure label={`${data.period_label} firma alışverişi`} value={data.month_total} />
        <Figure label={`${data.period_label} alınan ödeme`} value={data.month_collected} />
      </Card>

      <Tabs defaultValue="firms">
        <TabsList className="max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="firms">Firmalar · {firmCount}</TabsTrigger>
          <TabsTrigger value="management">Yönetim · {data.management.length}</TabsTrigger>
          {data.staff_premium.length > 0 ? <TabsTrigger value="premium">Personel primi · {data.staff_premium.length}</TabsTrigger> : null}
        </TabsList>

        {/* ── Firmalar: solda liste, sağda hesap ── */}
        <TabsContent value="firms" className="mt-4">
          <div className="grid items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
            <Card className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Firma · kalan borç</span>
                <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setAccountDraft({ name: "", aliases: "", purchase_ids: [] })}>
                  <Plus className="h-3.5 w-3.5" aria-hidden /> Hesap aç
                </Button>
              </div>
              {firmCount === 0 ? (
                <p className="px-3 py-6 text-sm text-muted-foreground">Henüz firma hesabı yok. “Hesap aç” ile firmayı ekleyin; alışverişleri kendiliğinden bağlanır.</p>
              ) : (
                <ul>
                  {data.accounts.map((a) => (
                    <FirmItem key={a.id} name={a.name} sub={`${a.ledger.filter((r) => r.kind === "purchase").length} alışveriş`} amount={a.balance} active={activeKey === `a:${a.id}`} onClick={() => setSelected(`a:${a.id}`)} />
                  ))}
                  {data.unassigned.map((u) => (
                    <FirmItem key={u.name} name={u.name} sub="hesabı açılmamış" amount={u.total} active={activeKey === `u:${u.name}`} onClick={() => setSelected(`u:${u.name}`)} />
                  ))}
                </ul>
              )}
            </Card>

            {activeAccount ? (
              <AccountPanel
                key={activeAccount.id}
                account={activeAccount}
                accounts={accountRefs}
                busy={busy}
                ItemsLoader={ItemsLoader}
                onPay={() => setPayFor(activeAccount)}
                onEdit={() => setAccountDraft({ id: activeAccount.id, name: activeAccount.name, aliases: activeAccount.aliases.join(", "), purchase_ids: [] })}
                onAssign={onAssign}
                onVoidPayment={onVoidPayment}
              />
            ) : activeUnassigned ? (
              <UnassignedPanel
                key={activeUnassigned.name}
                group={activeUnassigned}
                accounts={accountRefs}
                busy={busy}
                ItemsLoader={ItemsLoader}
                onAssign={onAssign}
                onOpenAccount={() => setAccountDraft({ name: activeUnassigned.name, aliases: activeUnassigned.name, purchase_ids: activeUnassigned.entries.map((e) => e.id) })}
              />
            ) : null}
          </div>
        </TabsContent>

        {/* ── Yönetim: borç değildir ── */}
        <TabsContent value="management" className="mt-4">
          <PeopleTable
            people={data.management}
            periodLabel={data.period_label}
            year={data.year}
            monthTotal={data.management_month_total}
            yearTotal={data.management_year_total}
            note="Yönetim alışverişleri borç sayılmaz. Kişiye tıklayınca seçili ayın alışverişleri, alışverişe tıklayınca ürünleri açılır."
            ItemsLoader={ItemsLoader}
            accounts={accountRefs}
            onAssign={onAssign}
            busy={busy}
          />
        </TabsContent>

        {/* ── Personel primi: ilk ayında çalışana prim kıyafet olarak verilir (sahibi, 23.12.2026) ── */}
        {data.staff_premium.length > 0 ? (
          <TabsContent value="premium" className="mt-4">
            <PeopleTable
              people={data.staff_premium}
              periodLabel={data.period_label}
              year={data.year}
              monthTotal={data.staff_premium_month_total}
              yearTotal={data.staff_premium_year_total}
              note="İlk ayında çalışana prim kıyafet olarak verilir; alışveriş borcu değildir."
              ItemsLoader={ItemsLoader}
              busy={busy}
            />
          </TabsContent>
        ) : null}
      </Tabs>

      <PaymentDialog account={payFor} busy={busy} onClose={() => setPayFor(null)} onSubmit={onAddPayment} />
      <AccountDialog draft={accountDraft} busy={busy} onClose={() => setAccountDraft(null)} onSubmit={onSaveAccount} />
    </div>
  );
}

/* ───────────────────────────── Üst şerit ───────────────────────────── */

function Figure({ label, value, hint, tone = "default" }: { label: string; value: number; hint?: string; tone?: "default" | "debt" }) {
  return (
    <div className="px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-0.5 text-xl font-semibold tabular-nums tracking-tight", tone === "debt" && "text-rose-700")}>
        {money(value)} <span className="text-sm font-normal text-muted-foreground">₺</span>
      </div>
      {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/* ───────────────────────────── Sol liste ───────────────────────────── */

function FirmItem({ name, sub, amount, active, onClick }: { name: string; sub: string; amount: number; active: boolean; onClick: () => void }) {
  return (
    <li className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 border-l-2 px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          active ? "border-l-primary bg-muted/60" : "border-l-transparent hover:bg-muted/40"
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{sub}</span>
        </span>
        <Balance value={amount} className="text-sm" />
      </button>
    </li>
  );
}

function Balance({ value, className }: { value: number; className?: string }) {
  if (value > 0.005) return <span className={cn("font-semibold tabular-nums text-rose-700", className)}>{money(value)}</span>;
  if (value < -0.005) return <span className={cn("tabular-nums text-sky-700", className)}>+{money(-value)}</span>;
  return <span className={cn("text-emerald-700", className)}>Kapalı</span>;
}

/* ───────────────────────────── Hesap paneli ───────────────────────────── */

type PurchaseRow = { id: string; date: string; store_name: string; title: string; sub: string | null; receipt_ref?: string | null; line_count?: number | null; amount: number };

function AccountPanel({
  account: a,
  accounts,
  busy,
  ItemsLoader,
  onPay,
  onEdit,
  onAssign,
  onVoidPayment,
}: {
  account: CorporateAccountSummary;
  accounts: AccountRef[];
  busy: boolean;
  ItemsLoader: ItemsLoader;
  onPay: () => void;
  onEdit: () => void;
  onAssign: (ids: string[], account_id: string | null) => void;
  onVoidPayment: CorporateDashboardViewProps["onVoidPayment"];
}) {
  const purchases = a.ledger.filter((r): r is Extract<LedgerRow, { kind: "purchase" }> => r.kind === "purchase");
  const payments = a.ledger.filter((r): r is Extract<LedgerRow, { kind: "payment" }> => r.kind === "payment");
  const rows: PurchaseRow[] = purchases.map((p) => ({
    id: p.id,
    date: p.date,
    store_name: p.store_name,
    title: p.person_name,
    sub: [p.gift_recipient_name ? `hediye: ${p.gift_recipient_name}` : null, p.note].filter(Boolean).join(" · ") || null,
    receipt_ref: p.receipt_ref,
    line_count: p.line_count,
    amount: p.amount,
  }));
  const others = accounts.filter((x) => x.id !== a.id);

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight">{a.name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Eşleşme sözcükleri: {a.aliases.length > 0 ? a.aliases.join(", ") : "yok"} ·{" "}
            <button type="button" onClick={onEdit} className="cursor-pointer underline underline-offset-2 hover:text-foreground">
              Düzenle
            </button>
          </p>
        </div>
        <Button size="sm" onClick={onPay} disabled={busy}>
          Ödeme kaydet
        </Button>
      </div>

      {/* Hesap özeti: alışveriş − ödenen = kalan */}
      <dl className="mt-4 grid grid-cols-3 divide-x divide-border border-y border-border">
        <Sum label="Toplam alışveriş" value={money(a.purchased)} />
        <Sum label="Ödenen" value={money(a.paid)} />
        <Sum label="Kalan borç" value={a.balance > 0.005 ? money(a.balance) : a.balance < -0.005 ? `+${money(-a.balance)}` : "0,00"} tone={a.balance > 0.005 ? "debt" : a.balance < -0.005 ? "credit" : "closed"} />
      </dl>

      <SectionTitle hint="Satıra tıklayınca ürünler açılır">Alışverişler · {purchases.length}</SectionTitle>
      {rows.length === 0 ? (
        <Empty>Bu hesapta henüz alışveriş yok.</Empty>
      ) : (
        <PurchaseTable
          rows={rows}
          ItemsLoader={ItemsLoader}
          busy={busy}
          menu={(r) => (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Başka hesaba taşı</DropdownMenuLabel>
              {others.length === 0 ? (
                <DropdownMenuItem disabled>Başka hesap yok</DropdownMenuItem>
              ) : (
                others.map((x) => (
                  <DropdownMenuItem key={x.id} onSelect={() => onAssign([r.id], x.id)}>
                    {x.name}
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onAssign([r.id], null)}>Hesaptan çıkar</DropdownMenuItem>
            </>
          )}
        />
      )}

      <SectionTitle>Ödemeler · {payments.filter((p) => !p.voided).length}</SectionTitle>
      {payments.length === 0 ? (
        <Empty>Henüz ödeme kaydedilmedi.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead>
              <tr className="border-y border-border bg-muted/30">
                <th className={cn(TH, "pl-4")}>Tarih</th>
                <th className={TH}>Ödeme şekli</th>
                <th className={TH}>Not</th>
                <th className={cn(TH, "text-right")}>Tutar</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className={cn("border-b border-border/60 last:border-b-0", p.voided && "text-muted-foreground")}>
                  <td className={cn(TD, "whitespace-nowrap pl-4 tabular-nums", p.voided && "line-through")}>{fmtDate(p.date)}</td>
                  <td className={TD}>{corporatePaymentMethodLabel(p.method)}</td>
                  <td className={cn(TD, "text-muted-foreground")}>
                    {p.voided ? "İptal edildi" : ""}
                    {p.voided && p.note ? " · " : ""}
                    {p.note ?? (p.voided ? "" : "—")}
                  </td>
                  <td className={cn(TD, NUM, "font-medium", p.voided && "font-normal line-through")}>{money(p.amount)}</td>
                  <td className="px-1 py-1 text-right">
                    {p.voided ? null : (
                      <RowMenu busy={busy}>
                        <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onVoidPayment({ id: p.id, amount: p.amount, date: p.date, account_name: a.name })}>
                          Ödemeyi iptal et
                        </DropdownMenuItem>
                      </RowMenu>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function UnassignedPanel({
  group: u,
  accounts,
  busy,
  ItemsLoader,
  onAssign,
  onOpenAccount,
}: {
  group: CorporateUnassigned;
  accounts: AccountRef[];
  busy: boolean;
  ItemsLoader: ItemsLoader;
  onAssign: (ids: string[], account_id: string | null) => void;
  onOpenAccount: () => void;
}) {
  const ids = u.entries.map((e) => e.id);
  const rows: PurchaseRow[] = u.entries.map((e) => ({
    id: e.id,
    date: e.date,
    store_name: e.store_name,
    title: e.person_name,
    sub: [e.gift_recipient_name ? `hediye: ${e.gift_recipient_name}` : null, e.note].filter(Boolean).join(" · ") || null,
    amount: e.amount,
  }));
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight">{u.name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Bu firmanın hesabı açılmamış. Borca sayılır; ödeme kaydedebilmek için hesap açın ya da bir hesaba bağlayın.</p>
        </div>
        <div className="flex items-center gap-2">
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
      <dl className="mt-4 grid grid-cols-3 divide-x divide-border border-y border-border">
        <Sum label="Toplam alışveriş" value={money(u.total)} />
        <Sum label="Ödenen" value="—" />
        <Sum label="Kalan borç" value={money(u.total)} tone="debt" />
      </dl>
      <SectionTitle hint="Satıra tıklayınca ürünler açılır">Alışverişler · {rows.length}</SectionTitle>
      <PurchaseTable rows={rows} ItemsLoader={ItemsLoader} busy={busy} />
    </Card>
  );
}

function Sum({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "debt" | "credit" | "closed" }) {
  return (
    <div className="px-4 py-3">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 text-base font-semibold tabular-nums", tone === "debt" && "text-rose-700", tone === "credit" && "text-sky-700", tone === "closed" && "text-emerald-700")}>{value}</dd>
    </div>
  );
}

function SectionTitle({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 pb-2 pt-5">
      <h3 className="text-sm font-semibold">{children}</h3>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">{children}</p>;
}

function RowMenu({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" disabled={busy} aria-label="Satır işlemleri">
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ─────────────────── Alışveriş tablosu + ürün dökümü ─────────────────── */

function PurchaseTable({ rows, ItemsLoader, busy, menu }: { rows: PurchaseRow[]; ItemsLoader: ItemsLoader; busy: boolean; menu?: (row: PurchaseRow) => ReactNode }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const showReceipt = rows.some((r) => r.receipt_ref);
  const cols = 4 + (showReceipt ? 1 : 0) + (menu ? 1 : 0);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] text-sm">
        <thead>
          <tr className="border-y border-border bg-muted/30">
            <th className={cn(TH, "pl-4")}>Tarih</th>
            <th className={TH}>Mağaza</th>
            <th className={TH}>Alan kişi</th>
            {showReceipt ? <th className={TH}>Fiş</th> : null}
            <th className={cn(TH, "text-right")}>Tutar</th>
            {menu ? <th className="w-10" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const isOpen = !!open[r.id];
            const toggle = () => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }));
            return (
              <Fragment key={r.id}>
                <tr className={cn("cursor-pointer border-b border-border/60 transition-colors duration-150 hover:bg-muted/40", isOpen && "bg-muted/40")} onClick={toggle}>
                  <td className={cn(TD, "whitespace-nowrap pl-2 tabular-nums")}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={`${fmtDate(r.date)} alışverişinin ürünlerini ${isOpen ? "gizle" : "göster"}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle();
                      }}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <ChevronRight className={cn("h-4 w-4 text-muted-foreground transition-transform duration-150", isOpen && "rotate-90")} aria-hidden />
                      {fmtDate(r.date)}
                    </button>
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>{r.store_name}</td>
                  <td className={TD}>
                    <div>{r.title}</div>
                    {r.sub ? <div className="text-xs text-muted-foreground">{r.sub}</div> : null}
                  </td>
                  {showReceipt ? (
                    <td className={cn(TD, "whitespace-nowrap")}>
                      {r.receipt_ref ? (
                        <>
                          <div className="font-mono text-xs">{r.receipt_ref}</div>
                          {r.line_count ? <div className="text-xs text-muted-foreground">{r.line_count} kalem</div> : null}
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  ) : null}
                  <td className={cn(TD, NUM, "font-medium")}>{money(r.amount)}</td>
                  {menu ? (
                    <td className="px-1 py-1 text-right" onClick={(e) => e.stopPropagation()}>
                      <RowMenu busy={busy}>{menu(r)}</RowMenu>
                    </td>
                  ) : null}
                </tr>
                {isOpen ? (
                  <tr className="border-b border-border/60 bg-muted/20">
                    <td colSpan={cols} className="px-4 pb-4 pt-1 sm:pl-9">
                      <ItemsLoader purchaseId={r.id}>{(s) => <Items state={s} />}</ItemsLoader>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Items({ state }: { state: ItemsState }) {
  if (state.loading) {
    return (
      <p className="py-3 text-sm text-muted-foreground" role="status">
        Ürünler okunuyor…
      </p>
    );
  }
  if (state.error || !state.data) return <p className="py-3 text-sm text-rose-700">Ürünler okunamadı{state.error ? `: ${state.error}` : "."}</p>;
  const d = state.data;
  const discount = d.items.reduce((s, i) => s + (i.discount ?? 0), 0);
  const meta = [
    d.customer_name ? `Müşteri: ${d.customer_name}` : null,
    d.salesperson ? `Satış: ${d.salesperson}` : null,
    d.source === "nebim" && d.receipt_refs.length > 0 ? `Nebim fişi: ${d.receipt_refs.join(", ")}` : null,
  ].filter((m): m is string => !!m);
  return (
    <div>
      {d.missing ? (
        <p className="py-2 text-sm text-muted-foreground">{d.missing}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border">
              <th className={cn(TH, "w-full pl-0")}>Ürün</th>
              <th className={TH}>Beden</th>
              <th className={cn(TH, "text-right")}>Adet</th>
              <th className={cn(TH, "text-right")}>Birim fiyat</th>
              <th className={cn(TH, "text-right")}>İndirim</th>
              <th className={cn(TH, "pr-0 text-right")}>Tutar</th>
            </tr>
          </thead>
          <tbody>
            {d.items.map((i, n) => (
              <tr key={n} className="border-b border-border/50">
                <td className="py-1.5 pr-3">
                  <div>{i.name}</div>
                  {i.code ? <div className="font-mono text-[11px] text-muted-foreground">{i.code}</div> : null}
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 text-muted-foreground">{i.variant ?? "—"}</td>
                <td className={cn("px-3 py-1.5", NUM)}>{QTY.format(i.qty)}</td>
                <td className={cn("px-3 py-1.5 text-muted-foreground", NUM)}>{i.unit_price != null ? money(i.unit_price) : "—"}</td>
                <td className={cn("px-3 py-1.5 text-muted-foreground", NUM)}>{i.discount ? money(i.discount) : "—"}</td>
                <td className={cn("py-1.5 pl-3", NUM)}>{money(i.net)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-medium">
              <td className="py-2 pr-3">Toplam</td>
              <td />
              <td className={cn("px-3 py-2", NUM)}>{QTY.format(d.items_qty)}</td>
              <td />
              <td className={cn("px-3 py-2", NUM)}>{discount > 0.005 ? money(discount) : "—"}</td>
              <td className={cn("py-2 pl-3", NUM)}>{money(d.items_total)}</td>
            </tr>
          </tfoot>
        </table>
      )}
      {d.warning ? <p className="mt-1 text-xs text-amber-700">{d.warning}</p> : null}
      {meta.length > 0 || d.photo_url ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
          {d.photo_url ? (
            <a href={d.photo_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">
              Fişin fotoğrafı <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/* ─────────────────────── Yönetim / personel primi ─────────────────────── */

function PeopleTable({
  people,
  periodLabel,
  year,
  monthTotal,
  yearTotal,
  note,
  ItemsLoader,
  accounts,
  onAssign,
  busy,
}: {
  people: CorporateParty[];
  periodLabel: string;
  year: number;
  monthTotal: number;
  yearTotal: number;
  note: string;
  ItemsLoader: ItemsLoader;
  /** verilirse alışveriş bir firma hesabına taşınabilir (yönetim) */
  accounts?: AccountRef[];
  onAssign?: (ids: string[], account_id: string | null) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (people.length === 0) return <Card className="px-4 py-6 text-sm text-muted-foreground">{year} yılında kayıt yok.</Card>;
  return (
    <Card className="overflow-hidden">
      <p className="px-4 py-3 text-xs text-muted-foreground">{note}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem] text-sm">
          <thead>
            <tr className="border-y border-border bg-muted/30">
              <th className={cn(TH, "pl-4")}>Kişi</th>
              <th className={cn(TH, "text-right")}>{periodLabel}</th>
              <th className={cn(TH, "pr-4 text-right")}>{year} toplamı</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => {
              const has = p.entries.length > 0;
              const isOpen = has && !!open[p.name];
              const toggle = () => {
                if (has) setOpen((o) => ({ ...o, [p.name]: !o[p.name] }));
              };
              return (
                <Fragment key={p.name}>
                  <tr className={cn("border-b border-border/60 transition-colors duration-150", has && "cursor-pointer hover:bg-muted/40", isOpen && "bg-muted/40")} onClick={toggle}>
                    <td className={cn(TD, "pl-2")}>
                      <button
                        type="button"
                        disabled={!has}
                        aria-expanded={has ? isOpen : undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggle();
                        }}
                        className={cn("inline-flex items-center gap-1.5 rounded font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", has && "cursor-pointer")}
                      >
                        <ChevronRight className={cn("h-4 w-4 text-muted-foreground transition-transform duration-150", isOpen && "rotate-90", !has && "opacity-0")} aria-hidden />
                        {p.name}
                      </button>
                    </td>
                    <td className={cn(TD, NUM, !has && "text-muted-foreground")}>{has ? money(p.month_total) : "—"}</td>
                    <td className={cn(TD, NUM, "pr-4 font-medium")}>{money(p.year_total)}</td>
                  </tr>
                  {isOpen ? (
                    <tr className="border-b border-border/60">
                      <td colSpan={3} className="p-0 sm:pl-7">
                        <PurchaseTable
                          rows={p.entries.map((e) => ({
                            id: e.id,
                            date: e.date,
                            store_name: e.store_name,
                            title: e.gift_recipient_name ? `hediye: ${e.gift_recipient_name}` : e.person_name,
                            sub: e.note,
                            amount: e.amount,
                          }))}
                          ItemsLoader={ItemsLoader}
                          busy={busy}
                          menu={
                            accounts && onAssign
                              ? (r) => (
                                  <>
                                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Firma hesabına taşı</DropdownMenuLabel>
                                    {accounts.length === 0 ? (
                                      <DropdownMenuItem disabled>Firma hesabı yok</DropdownMenuItem>
                                    ) : (
                                      accounts.map((x) => (
                                        <DropdownMenuItem key={x.id} onSelect={() => onAssign([r.id], x.id)}>
                                          {x.name}
                                        </DropdownMenuItem>
                                      ))
                                    )}
                                  </>
                                )
                              : undefined
                          }
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-muted/30 font-medium">
              <td className={cn(TD, "pl-4")}>Toplam</td>
              <td className={cn(TD, NUM)}>{money(monthTotal)}</td>
              <td className={cn(TD, NUM, "pr-4")}>{money(yearTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  );
}

/* ───────────────────────────── Pencereler ───────────────────────────── */

function PaymentDialog({ account, busy, onClose, onSubmit }: { account: CorporateAccountSummary | null; busy: boolean; onClose: () => void; onSubmit: (input: PaymentInput) => Promise<boolean> }) {
  return (
    <Dialog open={!!account} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">{account ? <PaymentForm key={account.id} account={account} busy={busy} onClose={onClose} onSubmit={onSubmit} /> : null}</DialogContent>
    </Dialog>
  );
}

function PaymentForm({ account, busy, onClose, onSubmit }: { account: CorporateAccountSummary; busy: boolean; onClose: () => void; onSubmit: (input: PaymentInput) => Promise<boolean> }) {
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
          Kalan borç {debt > 0 ? `${money(debt)} ₺` : "yok"}. Ödeme yalnız bu hesaba işlenir; mağaza kasasını değiştirmez.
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
        <button type="button" onClick={() => setAmount(debt)} className="-mt-2 block cursor-pointer text-xs text-primary underline-offset-2 hover:underline">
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
          Ödemeden sonra kalan: <span className="font-medium tabular-nums text-foreground">{after > 0.005 ? `${money(after)} ₺` : after < -0.005 ? `${money(-after)} ₺ fazla ödeme` : "borç kapanır"}</span>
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

function AccountDialog({ draft, busy, onClose, onSubmit }: { draft: AccountDraft | null; busy: boolean; onClose: () => void; onSubmit: (input: AccountInput) => Promise<boolean> }) {
  return (
    <Dialog open={!!draft} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md">{draft ? <AccountForm key={draft.id ?? `new-${draft.name}`} draft={draft} busy={busy} onClose={onClose} onSubmit={onSubmit} /> : null}</DialogContent>
    </Dialog>
  );
}

function AccountForm({ draft, busy, onClose, onSubmit }: { draft: AccountDraft; busy: boolean; onClose: () => void; onSubmit: (input: AccountInput) => Promise<boolean> }) {
  const [name, setName] = useState(draft.name);
  const [aliases, setAliases] = useState(draft.aliases);
  const valid = name.trim().length >= 2;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid || busy) return;
        const list = aliases
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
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
