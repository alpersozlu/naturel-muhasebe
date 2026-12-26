"use client";

import { useState } from "react";
import { ListOrdered, BarChart3, ShieldAlert, Users, Printer, Radio } from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { trpc } from "@/lib/trpc";
import { ExportExcelButton } from "@/components/analytics/export-button";
import type { DiscountBand } from "@/lib/zod-schemas/nebim-sales";
import {
  NebimFilters,
  type NebimSalesSelection,
} from "@/components/nebim-sales/nebim-filters";
import { NebimList } from "@/components/nebim-sales/nebim-list";
import { NebimAnaliz } from "@/components/nebim-sales/nebim-analiz";
import { NebimSuspicious } from "@/components/nebim-sales/nebim-suspicious";
import { NebimCustomers } from "@/components/nebim-sales/nebim-customers";
import { NebimHareketOzeti } from "@/components/nebim-sales/nebim-hareket-ozeti";
import { BridgeFreshness } from "@/components/nebim-sales/bridge-freshness";
import { NebimLive } from "@/components/nebim-sales/nebim-live";

function defaultSelection(): NebimSalesSelection {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const last = new Date(y, now.getMonth() + 1, 0).getDate();
  // Varsayılan: içinde bulunulan ayın TAMAMI — filtre "Ay" modunda açılır,
  // Mağaza Karnesi hedef/tahmin bloğu ilk görünümde aktif olur.
  return {
    storeId: "",
    dateFrom: `${y}-${m}-01`,
    dateTo: `${y}-${m}-${String(last).padStart(2, "0")}`,
    dates: [],
    onlyReturns: false,
    onlyPending: false,
    discountBand: "",
  };
}

type Tab = "list" | "analiz" | "hareket" | "customers" | "suspicious" | "live";

const TABS: { key: Tab; label: string; icon: typeof ListOrdered }[] = [
  { key: "list", label: "Liste", icon: ListOrdered },
  { key: "analiz", label: "Analiz", icon: BarChart3 },
  { key: "hareket", label: "Hareket Özeti", icon: Printer },
  { key: "customers", label: "Müşteriler", icon: Users },
  { key: "suspicious", label: "Şüpheli Satış", icon: ShieldAlert },
  { key: "live", label: "Canlı", icon: Radio },
];

export default function NebimSalesPage() {
  const [sel, setSel] = useState<NebimSalesSelection>(defaultSelection);
  const [tab, setTab] = useState<Tab>("list");
  const exportMutation = trpc.nebimSales.exportExcel.useMutation();

  return (
    <div>
      <PageHeader
        title="Derimod Satışları (NEBIM)"
        description="NEBIM'den otomatik aktarılan perakende satışlar. Mağaza ve tarihe göre filtreleyebilirsin."
      />
      {/* Canlı ekran aktarım durumunu kendi başlığında gösterir. */}
      {tab === "live" ? null : <BridgeFreshness />}

      {/* Sekme seçici + Excel'e aktar */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="inline-flex max-w-full overflow-x-auto rounded-xl border border-border bg-muted/40 p-1">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                tab === key
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>

        {tab === "list" ? (
          <ExportExcelButton
            onExport={() =>
              exportMutation.mutateAsync({
                store_id: sel.storeId || undefined,
                date_from: sel.dateFrom || undefined,
                date_to: sel.dateTo || undefined,
                only_returns: sel.onlyReturns || undefined,
                only_pending: sel.onlyPending || undefined,
                discount_band: (sel.discountBand || undefined) as
                  | DiscountBand
                  | undefined,
              })
            }
          />
        ) : null}
      </div>

      {/* Analiz'de Karne kartları, Liste'de mağaza kartları filtre görevi
          görür — pill'ler o sekmelerde gizli.
          Kayıt Tipi yalnız Liste + Analiz sorgusuna, İndirim bandı yalnız Liste
          sorgusuna bağlı; bağlanmadığı sekmelerde kontrol gösterilmez. */}
      {tab === "live" ? null : (
        <NebimFilters
          value={sel}
          onChange={setSel}
          hideStore={tab === "analiz" || tab === "list"}
          hideReturns={tab === "customers" || tab === "suspicious" || tab === "hareket"}
          hideDiscount={tab !== "list"}
        />
      )}

      {tab === "live" ? (
        <NebimLive />
      ) : tab === "list" ? (
        <NebimList filters={sel} onChange={setSel} />
      ) : tab === "analiz" ? (
        <NebimAnaliz filters={sel} onChange={setSel} />
      ) : tab === "hareket" ? (
        <NebimHareketOzeti filters={sel} />
      ) : tab === "customers" ? (
        <NebimCustomers filters={sel} />
      ) : (
        <NebimSuspicious filters={sel} />
      )}
    </div>
  );
}
