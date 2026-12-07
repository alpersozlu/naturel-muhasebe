import { describe, expect, it } from "vitest";
import { buildMaviRoster, isCashierPosition } from "@/server/services/mavi-iskonto/roster";

const emp = (o: Partial<Parameters<typeof buildMaviRoster>[0][number]> & { full_name: string; storeName?: string; brand?: string }) => ({
  id: o.id ?? o.full_name,
  full_name: o.full_name,
  aliases: o.aliases ?? [],
  position: o.position ?? "Satış Asistanı",
  start_date: o.start_date ?? null,
  end_date: o.end_date ?? null,
  status: o.status ?? ("active" as const),
  store: { name: o.storeName ?? "Mavi Magusa", brand: { name: o.brand ?? "Mavi" } },
});

describe("Mavi kadro köprüsü (Maaşlar → İndirim Kontrol)", () => {
  it("mağaza adını SAP koduna çevirir, Mavi olmayanı atlar", () => {
    const r = buildMaviRoster([
      emp({ full_name: "A", storeName: "Mavi Lefkosa" }),
      emp({ full_name: "B", storeName: "Mavi Girne" }),
      emp({ full_name: "C", storeName: "Mavi Magusa" }),
      emp({ full_name: "D", storeName: "Mavi Guzelyurt" }),
      emp({ full_name: "E", storeName: "DERIMOD LEFKOSA", brand: "Derimod" }),
    ]);
    expect(r.map((p) => `${p.full_name}:${p.store_code}`)).toEqual(["A:9400", "B:9401", "C:9402", "D:9403"]);
  });

  it("kasiyeri işaretler; giriş/çıkış tarihini ve durumu taşır", () => {
    const [p] = buildMaviRoster([
      emp({ full_name: " Dilber Günay ", position: "Kasiyer", start_date: new Date("2026-10-05T00:00:00Z"), end_date: new Date("2026-10-07T00:00:00Z"), status: "left", aliases: ["DİLBER GUNAY", " "] }),
    ]);
    expect(p).toMatchObject({ full_name: "Dilber Günay", is_cashier: true, start_date: "2026-10-05", end_date: "2026-10-07", status: "left", aliases: ["DİLBER GUNAY"] });
    expect(isCashierPosition("KASİYER")).toBe(true);
    expect(isCashierPosition("Satış Asistanı")).toBe(false);
  });

  it("maaş, banka ve not alanları listeye girmez", () => {
    const [p] = buildMaviRoster([{ ...emp({ full_name: "X" }), base_salary: 1, iban: "x", notes: "y" } as never]);
    expect(Object.keys(p).sort()).toEqual(["aliases", "end_date", "full_name", "id", "is_cashier", "position", "start_date", "status", "store_code"]);
  });
});
