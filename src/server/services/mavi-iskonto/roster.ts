import { brandCodeFromName, getMasrafBrand } from "@/lib/masraf/brands";

/**
 * MAVİ MAĞAZA KADROSU → İndirim Kontrol (mavi-iskonto-sistemi).
 *
 * İndirim Kontrol'ün "Etiket Farkı" sayfası kesintiyi o ay mağazada çalışan
 * personele bölüştürür; kadroyu eskiden yönetici orada elle tutuyordu ve işe
 * giren / ayrılan kişi orada ayrıca girilmedikçe bölüşüm yanlış çıkıyordu
 * (sahibi, 07.12.2026: "entegre olsun; işten duran veya işe aldığımız
 * elemanları eklesin, çıkarsın"). Kadronun tek kaynağı Maaşlar'daki personel
 * kartıdır; İndirim Kontrol bu listeyi çekip kendi kadrosunu günceller.
 *
 * Yalnız kadro bilgisi gider: ad, mağaza, görev, giriş/çıkış. Maaş, banka,
 * not gibi alanlar BU LİSTEYE GİRMEZ.
 */
export type MaviRosterPerson = {
  /** Maaşlar personel kartının kimliği — İndirim Kontrol satırı buna bağlar. */
  id: string;
  /** SAP mağaza kodu: 9400 Lefkoşa · 9401 Girne · 9402 Mağusa · 9403 Güzelyurt */
  store_code: string;
  full_name: string;
  /** SAP / KPI / İK'daki diğer yazımlar — ad eşleştirmesine yardımcı. */
  aliases: string[];
  position: string;
  /** Kasiyer etiket farkı bölüşümüne girmez. */
  is_cashier: boolean;
  start_date: string | null;
  end_date: string | null;
  status: "active" | "inactive" | "left";
};

type EmployeeRow = {
  id: string;
  full_name: string;
  aliases: string[];
  position: string;
  start_date: Date | null;
  end_date: Date | null;
  status: "active" | "inactive" | "left";
  store: { name: string; brand: { name: string } };
};

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const fold = (s: string) => s.toLocaleLowerCase("tr").replace(/ı/g, "i");

export function isCashierPosition(position: string): boolean {
  return fold(position).includes("kasiyer");
}

/** Mavi mağazalarının personel kartlarından köprü listesi. Mavi olmayan ve kodu çözülemeyen mağazalar atlanır. */
export function buildMaviRoster(employees: EmployeeRow[]): MaviRosterPerson[] {
  const mavi = getMasrafBrand("mavi");
  const out: MaviRosterPerson[] = [];
  for (const e of employees) {
    if (!fold(e.store.brand.name).includes("mavi")) continue;
    const code = brandCodeFromName(mavi, e.store.name);
    if (!code) continue;
    out.push({
      id: e.id,
      store_code: code,
      full_name: e.full_name.trim(),
      aliases: e.aliases.map((a) => a.trim()).filter(Boolean),
      position: e.position,
      is_cashier: isCashierPosition(e.position),
      start_date: iso(e.start_date),
      end_date: iso(e.end_date),
      status: e.status,
    });
  }
  return out.sort((a, b) => a.store_code.localeCompare(b.store_code) || a.full_name.localeCompare(b.full_name, "tr"));
}
