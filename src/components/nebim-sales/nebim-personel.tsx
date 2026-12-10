"use client";

import { useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ExportExcelButton } from "@/components/analytics/export-button";
import type { StaffInvoiceView, StaffPersonView, StaffStatus } from "@/server/services/staff-shopping/check";

/**
 * Personel Alışveriş (sahibi, 09.12.2026): Derimod'da şirket personelinin kendi
 * alışverişleri ve %44 personel indiriminin (etiketten; outlet ve Blink hariç; yalnız
 * kayıtlı personele) doğru uygulanıp uygulanmadığı — kişi kişi. Düzen Mavi İndirim
 * Kontrol'deki "Personel Alışveriş" sayfasını izler: mağaza sekmeleri, dönem + kıyas,
 * dört özet rakam, solda kişiler, sağda seçili kişinin ay ay fişleri.
 * Veri tek sorguda gelir; mağaza / dönem / tip süzgeçleri tarayıcıda uygulanır.
 */

const TRY = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => TRY.format(n);
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");
const pct = (r: number) => `%${(r * 100).toFixed(1).replace(".", ",").replace(/,0$/, "")}`;
const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

const STATUS: Record<StaffStatus, { label: string; cls: string }> = {
  ok: { label: "Onaylı", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  over: { label: "Fazla indirim", cls: "bg-rose-50 text-rose-800 ring-rose-200" },
  outlet: { label: "Outlet / Blink'te indirim", cls: "bg-rose-50 text-rose-800 ring-rose-200" },
  unregistered: { label: "Kadro dışı", cls: "bg-rose-50 text-rose-800 ring-rose-200" },
  double: { label: "Çift indirim", cls: "bg-rose-50 text-rose-800 ring-rose-200" },
  under: { label: "Eksik indirim", cls: "bg-amber-50 text-amber-900 ring-amber-200" },
  none: { label: "İndirimsiz", cls: "bg-amber-50 text-amber-900 ring-amber-200" },
  na: { label: "Kapsam dışı", cls: "bg-muted text-muted-foreground ring-border" },
  return: { label: "İade", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
};
const STATUS_ORDER: StaffStatus[] = ["unregistered", "double", "outlet", "over", "under", "none", "ok", "na", "return"];
const ISSUE = new Set<StaffStatus>(["over", "outlet", "unregistered", "double"]);

type Tip = "all" | "discounted" | "plain" | "issues";
const TIPS: Array<{ value: Tip; label: string }> = [
  { value: "all", label: "Tümü" },
  { value: "discounted", label: "İndirimli" },
  { value: "plain", label: "İndirimsiz" },
  { value: "issues", label: "Sorunlu" },
];
const TIP_FILTER: Record<Tip, (i: StaffInvoiceView) => boolean> = {
  all: () => true,
  discounted: (i) => i.kind !== "none",
  plain: (i) => i.kind === "none",
  issues: (i) => ISSUE.has(i.status),
};

type Preset = "1m" | "3m" | "6m" | "1y" | "all" | "custom";
const PRESETS: Array<{ value: Preset; label: string; months?: number }> = [
  { value: "1m", label: "Son 1 ay", months: 1 },
  { value: "3m", label: "Son 3 ay", months: 3 },
  { value: "6m", label: "Son 6 ay", months: 6 },
  { value: "1y", label: "Son 1 yıl", months: 12 },
  { value: "all", label: "Tümü" },
  { value: "custom", label: "Özel" },
];
type Range = { from: string; to: string };
const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
};
const addDays = (s: string, n: number) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return isoOf(d);
};
const addMonths = (s: string, n: number) => {
  const d = parse(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return isoOf(d);
};
const dayCount = (r: Range) => Math.round((parse(r.to).getTime() - parse(r.from).getTime()) / 86400000) + 1;

type Sort = "net" | "count" | "discount" | "issues" | "name";
const SORTS: Record<Sort, string> = { net: "Net tutar", count: "Alışveriş sayısı", discount: "İskonto", issues: "Sorunlu önce", name: "Ada göre" };

type Agg = { net: number; label: number; discount: number; count: number; units: number; days: number; issues: number; plain: number; missed: number; last: string | null };
function aggregate(invoices: StaffInvoiceView[]): Agg {
  const a: Agg = { net: 0, label: 0, discount: 0, count: 0, units: 0, days: 0, issues: 0, plain: 0, missed: 0, last: null };
  const days = new Set<string>();
  for (const i of invoices) {
    a.net += i.net;
    a.label += i.label;
    a.discount += i.discount;
    a.units += i.units;
    if (i.is_return) continue;
    a.count += 1;
    days.add(i.date);
    if (ISSUE.has(i.status)) a.issues += 1;
    if (i.status === "none") {
      a.plain += 1;
      a.missed += i.diff;
    }
    if (!a.last || i.date > a.last) a.last = i.date;
  }
  a.days = days.size;
  return a;
}

export function NebimPersonel() {
  const q = trpc.staffShopping.check.useQuery(undefined, { refetchOnWindowFocus: false, staleTime: 5 * 60 * 1000 });
  const exportMutation = trpc.staffShopping.exportExcel.useMutation();

  const [store, setStore] = useState<string>("");
  const [preset, setPreset] = useState<Preset>("all");
  const today = useMemo(() => isoOf(new Date()), []);
  const [custom, setCustom] = useState<Range>({ from: addMonths(today, -1), to: today });
  const [compare, setCompare] = useState(false);
  const [tip, setTip] = useState<Tip>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("net");
  const [selected, setSelected] = useState<string | null>(null);

  const range: Range | null = useMemo(() => {
    if (preset === "all") return null;
    if (preset === "custom") return custom.from && custom.to && custom.from <= custom.to ? custom : null;
    const months = PRESETS.find((p) => p.value === preset)?.months ?? 1;
    return { from: addDays(addMonths(today, -months), 1), to: today };
  }, [preset, custom, today]);
  const prev: Range | null = useMemo(() => (range && compare ? { from: addDays(range.from, -dayCount(range)), to: addDays(range.from, -1) } : null), [range, compare]);

  const data = q.data;
  const view = useMemo(() => {
    const people = data?.people ?? [];
    const within = (i: StaffInvoiceView, r: Range | null) => !r || (i.date >= r.from && i.date <= r.to);
    const keep = (r: Range | null) => (i: StaffInvoiceView) => (!store || i.store_code === store) && within(i, r) && TIP_FILTER[tip](i);
    const rows = people
      .map((p) => {
        const invoices = p.invoices.filter(keep(range));
        return { p, invoices, agg: aggregate(invoices), before: prev ? aggregate(p.invoices.filter(keep(prev))) : null };
      })
      .filter((r) => r.invoices.length > 0 || (r.before && r.before.count > 0));
    const visible = rows.filter((r) => r.invoices.length > 0);
    const total = aggregate(visible.flatMap((r) => r.invoices));
    const totalBefore = prev ? aggregate(people.flatMap((p) => p.invoices.filter(keep(prev)))) : null;
    const peopleBefore = prev ? people.filter((p) => p.invoices.some((i) => keep(prev)(i) && !i.is_return)).length : null;
    // mağaza sekmeleri: dönem içindeki fiş + sorunlu sayısı (tip süzgecinden bağımsız)
    const tabs = [{ code: "", name: "Tümü" }, ...(data?.stores ?? [])].map((s) => {
      const inv = people.flatMap((p) => p.invoices.filter((i) => (!s.code || i.store_code === s.code) && within(i, range) && !i.is_return));
      return { ...s, count: inv.length, issues: inv.filter((i) => ISSUE.has(i.status)).length };
    });
    return { rows: visible, total, totalBefore, peopleBefore, tabs };
  }, [data, store, range, prev, tip]);

  const list = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("tr");
    const rows = needle ? view.rows.filter((r) => r.p.name.toLocaleLowerCase("tr").includes(needle)) : [...view.rows];
    const by: Record<Sort, (a: (typeof rows)[number], b: (typeof rows)[number]) => number> = {
      net: (a, b) => b.agg.net - a.agg.net,
      count: (a, b) => b.agg.count - a.agg.count,
      discount: (a, b) => b.agg.discount - a.agg.discount,
      issues: (a, b) => b.agg.issues - a.agg.issues || b.agg.plain - a.agg.plain || b.agg.net - a.agg.net,
      name: (a, b) => a.p.name.localeCompare(b.p.name, "tr"),
    };
    return rows.sort(by[sort]);
  }, [view.rows, search, sort]);

  if (q.isLoading || !data) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
          Personel alışverişleri okunuyor…
        </CardContent>
      </Card>
    );
  }

  const current = list.find((r) => r.p.key === selected) ?? list[0] ?? null;
  const maxNet = list.reduce((m, r) => Math.max(m, r.agg.net), 0);
  const campaignStores = Object.entries(data.campaign_first);
  const exportInput = { store_code: store || undefined, date_from: range?.from, date_to: range?.to, tip };

  return (
    <Card>
      <CardContent className="space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold tracking-tight">Personel Alışveriş</h3>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              Personel indirimi etiketten {pct(data.rate)} · outlet ve Blink hariç · yalnız kadrodaki personele ve yönetime.{" "}
              {campaignStores.length === 0
                ? "Nebim PERSONEL kampanyası henüz hiçbir fişte görünmedi; fişler elle iskontoyla."
                : `Nebim kampanyası: ${campaignStores.map(([code, d]) => `${data.stores.find((s) => s.code === code)?.name ?? code} ${dmy(d)}`).join(" · ")} tarihinden beri.`}
            </p>
          </div>
          <ExportExcelButton label="Excel" onExport={() => exportMutation.mutateAsync(exportInput)} />
        </div>

        {/* Mağaza sekmeleri */}
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-b border-border">
          {view.tabs.map((t) => (
            <button
              key={t.code || "all"}
              type="button"
              onClick={() => setStore(t.code)}
              aria-pressed={store === t.code}
              className={cn(
                "-mb-px flex items-baseline gap-2 border-b-2 px-0.5 pb-2 text-sm transition-colors",
                store === t.code ? "border-foreground font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {t.name}
              <span className="text-[13px] font-normal tabular-nums text-muted-foreground">{t.count}</span>
              {t.issues > 0 ? <span className="text-[13px] font-medium tabular-nums text-rose-700">{t.issues} sorunlu</span> : null}
            </button>
          ))}
        </div>

        {/* Dönem + kıyas + tip */}
        <div className="flex flex-wrap items-center gap-3">
          <Segment label="Dönem" options={PRESETS} value={preset} onChange={setPreset} />
          {preset === "custom" ? (
            <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
              <Input type="date" aria-label="Dönem başı" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-8 w-[150px]" />
              –
              <Input type="date" aria-label="Dönem sonu" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-8 w-[150px]" />
            </span>
          ) : null}
          <label className={cn("flex items-center gap-2 text-[13px]", range ? "text-foreground" : "text-muted-foreground")}>
            <input type="checkbox" className="h-4 w-4 rounded border-border" checked={compare && !!range} disabled={!range} onChange={(e) => setCompare(e.target.checked)} />
            Önceki dönemle kıyasla
          </label>
          <div className="max-w-full sm:ml-auto">
            <Segment label="Alışveriş tipi" options={TIPS} value={tip} onChange={setTip} />
          </div>
        </div>
        <p className="-mt-2 text-[13px] tabular-nums text-muted-foreground">
          {range ? (
            <>
              <span className="font-medium text-foreground">
                {dmy(range.from)} – {dmy(range.to)}
              </span>
              {prev ? ` · kıyas: ${dmy(prev.from)} – ${dmy(prev.to)}` : null}
            </>
          ) : preset === "custom" ? (
            <span className="text-amber-800">Başlangıç tarihi bitişten sonra olamaz.</span>
          ) : (
            <>
              Bütün kayıtlar{data.date_min && data.date_max ? ` (${dmy(data.date_min)} – ${dmy(data.date_max)})` : ""}. Kıyas için bir dönem seç.
            </>
          )}
        </p>

        {/* Özet */}
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 lg:grid-cols-4">
          <Stat label="Net harcama" value={money(view.total.net)} now={view.total.net} before={view.totalBefore?.net} beforeText={view.totalBefore ? money(view.totalBefore.net) : undefined} />
          <Stat
            label="İskonto"
            value={money(view.total.discount)}
            sub={view.total.label > 0 ? `etiketin ${pct(view.total.discount / view.total.label)}'i` : undefined}
            now={view.total.discount}
            before={view.totalBefore?.discount}
            beforeText={view.totalBefore ? money(view.totalBefore.discount) : undefined}
          />
          <Stat
            label="Alışveriş"
            value={String(view.total.count)}
            sub={view.total.issues > 0 ? `${view.total.issues} sorunlu` : undefined}
            subTone={view.total.issues > 0 ? "text-rose-700" : undefined}
            now={view.total.count}
            before={view.totalBefore?.count}
            beforeText={view.totalBefore ? String(view.totalBefore.count) : undefined}
          />
          <Stat
            label="Alışveriş yapan kişi"
            value={String(view.rows.filter((r) => r.agg.count > 0).length)}
            sub={(() => {
              const out = view.rows.filter((r) => r.agg.count > 0 && !r.p.registered).length;
              return out > 0 ? `${out} kişi kadro dışı` : `kadroda ${data.roster.active} aktif kişi`;
            })()}
            subTone={view.rows.some((r) => r.agg.count > 0 && !r.p.registered) ? "text-rose-700" : undefined}
            now={view.rows.filter((r) => r.agg.count > 0).length}
            before={view.peopleBefore ?? undefined}
            beforeText={view.peopleBefore != null ? String(view.peopleBefore) : undefined}
          />
        </dl>

        {/* Kişiler + seçili kişi */}
        <div className="grid gap-x-6 gap-y-5 border-t border-border pt-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-32 lg:max-h-[calc(100vh-9rem)] lg:self-start lg:overflow-y-auto lg:border-r lg:border-border lg:pr-5">
            <div className="flex items-center gap-2 pb-2">
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input type="search" aria-label="Kişi ara" placeholder="Kişi ara" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 pl-8" />
              </div>
              <select
                aria-label="Sıralama"
                value={sort}
                onChange={(e) => setSort(e.target.value as Sort)}
                className="h-8 rounded-md border border-input bg-background px-2 text-[13px] focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {(Object.keys(SORTS) as Sort[]).map((s) => (
                  <option key={s} value={s}>
                    {SORTS[s]}
                  </option>
                ))}
              </select>
            </div>
            {list.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-muted-foreground">{range ? "Bu dönemde personel alışverişi yok." : "Eşleşen kişi yok."}</p>
            ) : (
              <ul>
                {list.map((r) => (
                  <li key={r.p.key}>
                    <PersonRow person={r.p} agg={r.agg} before={r.before} active={current?.p.key === r.p.key} maxNet={maxNet} onClick={() => setSelected(r.p.key)} />
                  </li>
                ))}
              </ul>
            )}
          </aside>

          {current ? (
            <PersonDetail
              key={current.p.key}
              person={current.p}
              invoices={current.invoices}
              agg={current.agg}
              before={current.before}
              rate={data.rate}
              onExport={() => exportMutation.mutateAsync({ ...exportInput, person_key: current.p.key })}
            />
          ) : (
            <p className="py-12 text-center text-[13px] text-muted-foreground">Gösterilecek alışveriş yok.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Segment<T extends string>({ label, options, value, onChange }: { label: string; options: Array<{ value: T; label: string }>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg bg-muted p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "whitespace-nowrap rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors",
            value === o.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Delta({ now, before }: { now: number; before: number }) {
  if (Math.abs(before) < 0.005) return now > 0.005 ? <span className="text-muted-foreground">yeni</span> : null;
  const r = (now - before) / Math.abs(before);
  if (Math.abs(r) < 0.0005) return <span className="text-muted-foreground">aynı</span>;
  return <span className="font-medium text-foreground/80">{`${r > 0 ? "▲" : "▼"} ${pct(Math.abs(r))}`}</span>;
}

function Stat({
  label,
  value,
  sub,
  subTone,
  now,
  before,
  beforeText,
}: {
  label: string;
  value: string;
  sub?: string;
  subTone?: string;
  now?: number;
  before?: number;
  beforeText?: string;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
      {sub ? <dd className={cn("text-[13px] tabular-nums text-muted-foreground", subTone)}>{sub}</dd> : null}
      {before != null && now != null ? (
        <dd className="text-[13px] tabular-nums text-muted-foreground">
          önceki {beforeText} <Delta now={now} before={before} />
        </dd>
      ) : null}
    </div>
  );
}

function PersonRow({ person, agg, before, active, maxNet, onClick }: { person: StaffPersonView; agg: Agg; before: Agg | null; active: boolean; maxNet: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("w-full rounded-lg px-3 py-2.5 text-left transition-colors", active ? "bg-muted" : "hover:bg-muted/50")}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-sm font-medium">{person.name}</span>
        <span className="shrink-0 text-sm font-semibold tabular-nums">{money(agg.net)}</span>
      </div>
      <div className="mt-1 h-1 rounded-full bg-border/60">
        <div className="h-1 rounded-full bg-foreground/50" style={{ width: `${maxNet > 0 ? Math.max(0, Math.min(100, (agg.net / maxNet) * 100)) : 0}%` }} />
      </div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-[13px] tabular-nums text-muted-foreground">
        <span>{agg.count} alışveriş</span>
        <span>iskonto {money(agg.discount)}</span>
        {before ? (
          <span>
            <Delta now={agg.net} before={before.net} />
          </span>
        ) : null}
      </div>
      {!person.registered || agg.issues > 0 || agg.plain > 0 ? (
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-[13px] font-medium tabular-nums">
          {!person.registered ? <span className="text-rose-700">Kadro dışı</span> : null}
          {person.registered && agg.issues > 0 ? <span className="text-rose-700">{agg.issues} sorunlu</span> : null}
          {agg.plain > 0 ? <span className="text-amber-800">{agg.plain} indirimsiz</span> : null}
        </div>
      ) : null}
    </button>
  );
}

function PersonDetail({
  person,
  invoices,
  agg,
  before,
  rate,
  onExport,
}: {
  person: StaffPersonView;
  invoices: StaffInvoiceView[];
  agg: Agg;
  before: Agg | null;
  rate: number;
  onExport: () => Promise<{ base64: string; filename: string }>;
}) {
  const counts = useMemo(() => {
    const m = new Map<StaffStatus, number>();
    for (const i of invoices) m.set(i.status, (m.get(i.status) ?? 0) + 1);
    return STATUS_ORDER.filter((s) => m.has(s)).map((s) => ({ status: s, n: m.get(s)! }));
  }, [invoices]);
  const months = useMemo(() => {
    const m = new Map<string, StaffInvoiceView[]>();
    for (const i of invoices) {
      const ym = i.date.slice(0, 7);
      const l = m.get(ym);
      if (l) l.push(i);
      else m.set(ym, [i]);
    }
    return Array.from(m.entries())
      .map(([ym, list]) => ({ ym, list, agg: aggregate(list) }))
      .sort((a, b) => b.ym.localeCompare(a.ym));
  }, [invoices]);
  const maxLabel = months.reduce((mx, m) => Math.max(mx, m.agg.label), 0);
  const cardNote = person.cards.filter((c) => c.name && c.name.toLocaleLowerCase("tr") !== person.name.toLocaleLowerCase("tr"));

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-lg font-semibold tracking-tight">{person.name}</h4>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {person.registered ? (
              <>
                {[person.home_store, person.position].filter(Boolean).join(" · ")} · İndirim hakkı {pct(rate)}
                {person.left_on ? <span className="font-medium text-amber-800"> · {dmy(person.left_on)} tarihinde ayrıldı</span> : null}
              </>
            ) : (
              <span className="font-medium text-rose-700">Maaşlar kadrosunda yok — personel indirimi hakkı görünmüyor</span>
            )}
            {agg.last ? ` · Son alışveriş ${dmy(agg.last)}` : null}
          </p>
          {cardNote.length > 0 ? <p className="text-[13px] text-muted-foreground">Nebim müşteri kartı: {cardNote.map((c) => `${c.name} (${c.code})`).join(", ")}</p> : null}
        </div>
        <ExportExcelButton label="Excel" onExport={onExport} />
      </div>

      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 xl:grid-cols-4">
        <Stat label="Net ödenen" value={money(agg.net)} sub={`etiket ${money(agg.label)}`} now={agg.net} before={before?.net} beforeText={before ? money(before.net) : undefined} />
        <Stat label="İskonto" value={money(agg.discount)} sub={agg.label > 0 ? `etiketin ${pct(agg.discount / agg.label)}'i` : undefined} />
        <Stat label="Alışveriş" value={String(agg.count)} sub={`${agg.days} gün · ${agg.units} ürün`} />
        <Stat
          label="İndirimsiz alışveriş"
          value={String(agg.plain)}
          sub={agg.plain > 0 ? `%44 ile ${money(agg.missed)} daha az ödenirdi` : "indirim hakkı kullanılmamış fiş yok"}
          subTone={agg.plain > 0 ? "text-amber-800" : undefined}
        />
      </dl>

      <div>
        <SectionTitle>Denetim sonucu</SectionTitle>
        <div className="mt-2 flex flex-wrap gap-2">
          {counts.map((c) => (
            <span key={c.status} className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium ring-1 ring-inset", STATUS[c.status].cls)}>
              {STATUS[c.status].label}
              <span className="tabular-nums">{c.n}</span>
            </span>
          ))}
        </div>
      </div>

      {months.length > 1 ? (
        <div>
          <SectionTitle>Ay ay harcama</SectionTitle>
          <div className="mt-2 flex items-center gap-4 text-[13px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-foreground/70" /> ödenen net
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/50" /> iskonto
            </span>
          </div>
          <ul className="mt-2 space-y-1.5">
            {[...months].reverse().map((m) => {
              const net = Math.max(0, m.agg.net);
              const disc = Math.max(0, m.agg.discount);
              return (
                <li key={m.ym} className="grid grid-cols-[92px_minmax(0,1fr)_auto] items-center gap-3 text-[13px] tabular-nums">
                  <span className="text-muted-foreground">{monthLabel(m.ym)}</span>
                  <span className="flex h-3 overflow-hidden rounded-sm bg-muted">
                    <span className="bg-foreground/70" style={{ width: `${maxLabel > 0 ? (net / maxLabel) * 100 : 0}%` }} />
                    <span className="bg-emerald-500/50" style={{ width: `${maxLabel > 0 ? (disc / maxLabel) * 100 : 0}%` }} />
                  </span>
                  <span className="text-right">
                    <span className="font-medium text-foreground">{money(m.agg.net)}</span>
                    <span className="hidden text-muted-foreground sm:inline"> · iskonto {money(m.agg.discount)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {months.map((m) => (
        <section key={m.ym}>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-1.5">
            <SectionTitle>{monthLabel(m.ym)}</SectionTitle>
            <span className="text-[13px] tabular-nums text-muted-foreground">
              {m.agg.count} alışveriş · net {money(m.agg.net)} · iskonto {money(m.agg.discount)}
            </span>
          </div>
          <ul className="divide-y divide-border">
            {m.list.map((i) => (
              <li key={i.invoice_ref} className="py-3.5">
                <Receipt invoice={i} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h5>;
}

function Receipt({ invoice: i }: { invoice: StaffInvoiceView }) {
  const st = STATUS[i.status];
  const tone = ISSUE.has(i.status) ? "text-rose-700" : i.status === "under" || i.status === "none" ? "text-amber-800" : "text-muted-foreground";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-sm font-semibold tabular-nums">{dmy(i.date)}</span>
        <span className="text-[13px] tabular-nums text-muted-foreground">
          {i.invoice_ref}
          {i.time ? ` · ${i.time}` : ""} · {i.store_name}
          {i.salesperson_name ? ` · satıcı ${i.salesperson_name}` : ""}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {i.kind !== "none" ? (
            <span className="inline-flex rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-inset ring-border">
              {i.kind === "campaign" ? "Nebim kampanyası" : "Elle iskonto"}
            </span>
          ) : null}
          <span className={cn("inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", st.cls)}>{st.label}</span>
        </span>
      </div>
      {i.reason ? <p className={cn("text-[13px]", tone)}>{i.reason}</p> : null}
      {i.note ? <p className="text-[13px] text-muted-foreground">Not: {i.note.replace(/\s+/g, " ")}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13px] tabular-nums">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="py-1 text-left font-normal">Ürün</th>
              <th className="w-12 py-1 text-right font-normal">Adet</th>
              <th className="w-28 py-1 text-right font-normal">Etiket</th>
              <th className="w-28 py-1 text-right font-normal">İskonto</th>
              <th className="w-28 py-1 text-right font-normal">Net</th>
            </tr>
          </thead>
          <tbody>
            {i.lines.map((l, k) => (
              <tr key={k} className="align-top">
                <td className="py-1 pr-3">
                  <span className="text-foreground">{l.item_desc ?? l.item_code ?? "—"}</span>
                  <span className="text-muted-foreground"> · {[l.item_code, l.color, l.size && l.size !== "00" ? l.size : null].filter(Boolean).join(" · ")}</span>
                  {l.excluded ? <span className="ml-2 whitespace-nowrap text-xs font-medium text-slate-600">%44 dışı: {l.excluded}</span> : null}
                </td>
                <td className="py-1 text-right">{l.qty}</td>
                <td className="py-1 text-right">{money(l.label)}</td>
                <td className="py-1 text-right text-muted-foreground">
                  {money(l.discount)}
                  {Math.abs(l.label) > 0.005 ? <span className="ml-1 text-xs">{pct(l.discount / l.label)}</span> : null}
                </td>
                <td className="py-1 text-right font-medium">{money(l.net)}</td>
              </tr>
            ))}
          </tbody>
          {i.lines.length > 1 ? (
            <tfoot>
              <tr className="border-t border-border/70 font-medium">
                <td className="py-1 text-muted-foreground">Fiş toplamı</td>
                <td className="py-1 text-right">{i.units}</td>
                <td className="py-1 text-right">{money(i.label)}</td>
                <td className="py-1 text-right text-muted-foreground">
                  {money(i.discount)}
                  {i.rate != null ? <span className="ml-1 text-xs">{pct(i.rate)}</span> : null}
                </td>
                <td className="py-1 text-right">{money(i.net)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </div>
  );
}
