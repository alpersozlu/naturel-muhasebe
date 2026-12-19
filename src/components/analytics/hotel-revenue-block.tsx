"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { trpc } from "@/lib/trpc";
import { ChartSkeleton } from "@/components/shared/skeleton";
import type { HotelRevenue, HotelRevenueTotals } from "@/server/services/merit/revenue";
import { AXIS_TICK, GRID, InkTooltip, Panel, SrTable } from "./revenue-dashboard";

/*
 * OTEL ANLAŞMALI SATIŞ GELİRİ (sahibi, 18.12.2026). Derimod'da anlaşmalı otel
 * personeline indirimle yapılan satışlardan müşterinin ÖDEDİĞİ tutar — etiket
 * tutarı değil — sonradan iade edilen ürünler düşülmüş. Seçili ay + yılın
 * tamamı; kurum ve mağaza kırılımı. Fişlerin kendisi ve kart kontrolü
 * Derimod Satışları › Analiz › Otel %10'da.
 * Tek seri, tek renk (Derimod'un marka rengi); seçili ay dolu, diğerleri soluk.
 */

const TRY2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const AXIS_FMT = new Intl.NumberFormat("tr-TR", { notation: "compact", maximumFractionDigits: 1 });
const fmt = (n: number) => TRY2.format(n);
const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
const MONTHS_SHORT = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
const INK = "#e87ba4"; // Derimod (Gelir Analizi paletindeki marka rengi)
const dmy = (iso: string) => iso.split("-").reverse().join(".");

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
      <dd className="mt-0.5 text-xs text-muted-foreground">{sub}</dd>
    </div>
  );
}

function Amount({ t }: { t: HotelRevenueTotals }) {
  if (t.invoices === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <>
      {fmt(t.net)} ₺<div className="text-xs font-normal text-muted-foreground">{t.invoices} fiş</div>
    </>
  );
}

function Breakdown({ title, rows, monthLabel, yearLabel }: { title: string; rows: Array<{ key: string; label: string; month: HotelRevenueTotals; year: HotelRevenueTotals }>; monthLabel: string; yearLabel: string }) {
  const max = Math.max(0, ...rows.map((r) => r.year.net));
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-xs text-muted-foreground">
          <th scope="col" className="pb-2 text-left font-normal">{title}</th>
          <th scope="col" className="pb-2 pl-3 text-right font-normal">{monthLabel}</th>
          <th scope="col" className="pb-2 pl-3 text-right font-normal">{yearLabel}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-t border-border align-top">
            <th scope="row" className="py-2.5 text-left font-medium">
              {r.label}
              <div aria-hidden className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full" style={{ width: `${max > 0 ? Math.max(0, (r.year.net / max) * 100) : 0}%`, background: INK }} />
              </div>
            </th>
            <td className="whitespace-nowrap py-2.5 pl-3 text-right tabular-nums"><Amount t={r.month} /></td>
            <td className="whitespace-nowrap py-2.5 pl-3 text-right font-medium tabular-nums"><Amount t={r.year} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Saf görünüm — veri dışarıdan (önizleme ve test için ayrı). */
export function HotelRevenueView({ data }: { data: HotelRevenue }) {
  const { year, month, month_total: m, year_total: y } = data;
  if (y.invoices === 0) return null;
  const monthLabel = MONTHS[month - 1]!;
  const chart = data.by_month.map((r) => ({ ...r, label: MONTHS_SHORT[r.month - 1]! }));

  return (
    <Panel
      title="Otel anlaşmalı satışlar"
      subtitle="Derimod · anlaşmalı otel personeline indirimle yapılan satışlardan müşterinin ödediği tutar (KDV dahil). Sonradan iade edilen ürünler düşülmüştür."
    >
      <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-3">
        <Stat
          label={`${monthLabel} ${year} geliri`}
          value={`${fmt(m.net)} ₺`}
          sub={m.invoices === 0 ? "bu ay otel indirimli satış yok" : `${m.invoices} fiş · KDV hariç ${fmt(m.ex_vat)} ₺`}
        />
        <Stat label={`${year} toplamı`} value={`${fmt(y.net)} ₺`} sub={`${y.invoices} fiş · KDV hariç ${fmt(y.ex_vat)} ₺`} />
        <Stat label={`Verilen otel indirimi · ${year}`} value={`${fmt(y.hotel_discount)} ₺`} sub={`${monthLabel} ayında ${fmt(m.hotel_discount)} ₺`} />
      </dl>

      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-6 lg:grid-cols-2">
        <div>
          <h4 className="mb-2 text-xs text-muted-foreground">Aylara göre gelir · {year}</h4>
          <div aria-hidden className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 6, right: 0, left: 0, bottom: 0 }} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} interval={0} />
                <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(n: number) => AXIS_FMT.format(n)} width={44} />
                <Tooltip
                  cursor={{ fill: "hsl(var(--muted))" }}
                  content={({ active, payload }) => {
                    const r = payload?.[0]?.payload as (typeof chart)[number] | undefined;
                    if (!active || !r) return null;
                    return (
                      <InkTooltip
                        title={`${MONTHS[r.month - 1]} ${year} · ${r.invoices} fiş`}
                        rows={[
                          { label: "Gelir", value: r.net, color: INK },
                          { label: "KDV hariç", value: r.ex_vat },
                          ...(r.returned > 0 ? [{ label: "İade edilen (düşüldü)", value: r.returned }] : []),
                          { label: "Verilen otel indirimi", value: r.hotel_discount },
                        ]}
                      />
                    );
                  }}
                />
                <Bar dataKey="net" maxBarSize={28} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                  {chart.map((r) => (
                    <Cell key={r.month} fill={INK} fillOpacity={r.month === month ? 1 : 0.4} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <SrTable
            caption={`Otel anlaşmalı satış geliri, ${year} ayları`}
            head={["Ay", "Fiş", "Gelir (₺)", "KDV hariç (₺)"]}
            rows={chart.map((r) => [MONTHS[r.month - 1]!, r.invoices, fmt(r.net), fmt(r.ex_vat)])}
          />
        </div>

        <div className="space-y-6">
          <Breakdown title="Kurum" monthLabel={monthLabel} yearLabel={String(year)} rows={data.by_hotel.map((h) => ({ key: h.hotel, label: h.hotel, month: h.month, year: h.year }))} />
          {data.by_store.length >= 2 ? (
            <Breakdown title="Mağaza" monthLabel={monthLabel} yearLabel={String(year)} rows={data.by_store.map((s) => ({ key: s.store_id ?? s.store_name, label: s.store_name, month: s.month, year: s.year }))} />
          ) : null}
        </div>
      </div>

      <p className="mt-5 border-t border-border pt-3 text-xs text-muted-foreground">
        {y.returned > 0 ? `${year} içinde ${fmt(y.returned)} ₺'lik otel satışı sonradan iade edildi; gelirden düşüldü. ` : ""}
        Kaynak: Nebim fişleri{data.last_invoice_date ? ` (son otel fişi ${dmy(data.last_invoice_date)})` : ""}. Fişlerin dökümü ve kart kontrolü: Derimod Satışları › Analiz › Otel %10.
      </p>
    </Panel>
  );
}

export function HotelRevenueBlock({ brandId, storeId, year, month }: { brandId: string; storeId: string; year: number; month: number }) {
  const { data, isLoading } = trpc.merit.revenue.useQuery(
    { brand_id: brandId || undefined, store_id: storeId || undefined, year, month },
    { staleTime: 5 * 60_000, refetchOnWindowFocus: false }
  );
  // Marka seçiliyken (ör. Mavi) blok hiç çıkmayabilir — boşuna iskelet göstermeyelim.
  if (isLoading) return brandId ? null : <div className="mt-4" aria-busy="true" aria-label="Otel anlaşmalı satışlar yükleniyor"><ChartSkeleton height={220} /></div>;
  if (!data || data.year_total.invoices === 0) return null;
  return (
    <div className="mt-4">
      <HotelRevenueView data={data} />
    </div>
  );
}
