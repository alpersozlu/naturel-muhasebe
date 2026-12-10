import "server-only";
import type { StaffInvoiceView, StaffPersonView, StaffStatus } from "@/server/services/staff-shopping/check";
import { newWorkbook, writeHeader, writeTable, workbookToBase64 } from "./_workbook";

export const STAFF_STATUS_LABEL: Record<StaffStatus, string> = {
  ok: "Onaylı",
  over: "Fazla indirim",
  outlet: "Outlet / Blink'te indirim",
  under: "Eksik indirim",
  none: "İndirimsiz",
  na: "Kapsam dışı",
  unregistered: "Kadro dışı",
  double: "Çift indirim",
  return: "İade",
};
const KIND_LABEL: Record<StaffInvoiceView["kind"], string> = { campaign: "Nebim kampanyası", manual: "Elle", none: "İndirimsiz" };
const dmy = (iso: string) => iso.split("-").reverse().join(".");
const TRY = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Personel Alışveriş Excel — "Fişler" (fiş başına bir satır, denetim sonucuyla) ve
 * "Ürünler" (ürün satırları). Ekrandaki seçimle aynı kişiler / dönem.
 */
export async function buildStaffShoppingExcel(opts: {
  people: StaffPersonView[];
  period: string;
  scope: string;
}): Promise<{ base64: string; filename: string }> {
  const wb = newWorkbook({ title: `Derimod Personel Alışveriş — ${opts.period}` });
  const invoices = opts.people.flatMap((p) => p.invoices.map((i) => ({ p, i }))).sort((a, b) => a.p.name.localeCompare(b.p.name, "tr") || b.i.date.localeCompare(a.i.date));
  const net = invoices.reduce((a, x) => a + x.i.net, 0);

  type Inv = {
    kisi: string; kadro: string; tarih: string; fis: string; magaza: string; satici: string; sekil: string; durum: string;
    etiket: number; iskonto: number; net: number; beklenen: number | null; fark: number | null; aciklama: string; notu: string;
  };
  const ws = wb.addWorksheet("Fişler");
  let row = writeHeader(ws, {
    title: "Derimod Personel Alışveriş (%44)",
    subtitle: `${opts.scope} · ${opts.period} · ${opts.people.length} kişi · ${invoices.length} fiş · net ${TRY.format(net)} ₺`,
    columnCount: 15,
  });
  row = writeTable<Inv>(ws, {
    startRow: row,
    columns: [
      { header: "Kişi", key: "kisi", width: 26 },
      { header: "Kadro", key: "kadro", width: 20 },
      { header: "Tarih", key: "tarih", width: 12 },
      { header: "Fiş", key: "fis", width: 14 },
      { header: "Mağaza", key: "magaza", width: 11 },
      { header: "Satıcı", key: "satici", width: 22 },
      { header: "İndirim şekli", key: "sekil", width: 16 },
      { header: "Denetim", key: "durum", width: 22 },
      { header: "Etiket", key: "etiket", width: 14, format: "money", align: "right" },
      { header: "İskonto", key: "iskonto", width: 14, format: "money", align: "right" },
      { header: "Net ödenen", key: "net", width: 14, format: "money", align: "right" },
      { header: "Beklenen", key: "beklenen", width: 14, format: "money", align: "right" },
      { header: "Fark", key: "fark", width: 12, format: "money", align: "right" },
      { header: "Açıklama", key: "aciklama", width: 60 },
      { header: "Fiş notu", key: "notu", width: 50 },
    ],
    data: invoices.map(({ p, i }) => ({
      kisi: p.name,
      kadro: p.registered ? p.home_store ?? "" : "Kadro dışı",
      tarih: dmy(i.date),
      fis: i.invoice_ref,
      magaza: i.store_name,
      satici: i.salesperson_name ?? "",
      sekil: KIND_LABEL[i.kind],
      durum: STAFF_STATUS_LABEL[i.status],
      etiket: i.label,
      iskonto: i.discount,
      net: i.net,
      beklenen: i.expected,
      fark: i.diff || null,
      aciklama: i.reason ?? "",
      notu: (i.note ?? "").replace(/\s+/g, " "),
    })),
  });

  type Line = { kisi: string; tarih: string; fis: string; kod: string; urun: string; renk_beden: string; adet: number; etiket: number; iskonto: number; net: number; kampanya: string; kapsam: string };
  const wl = wb.addWorksheet("Ürünler");
  let lrow = writeHeader(wl, { title: "Derimod Personel Alışveriş — ürün satırları", subtitle: `${opts.scope} · ${opts.period}`, columnCount: 12 });
  lrow = writeTable<Line>(wl, {
    startRow: lrow,
    columns: [
      { header: "Kişi", key: "kisi", width: 26 },
      { header: "Tarih", key: "tarih", width: 12 },
      { header: "Fiş", key: "fis", width: 14 },
      { header: "Ürün kodu", key: "kod", width: 16 },
      { header: "Ürün", key: "urun", width: 30 },
      { header: "Renk / beden", key: "renk_beden", width: 16 },
      { header: "Adet", key: "adet", width: 8, format: "int", align: "right" },
      { header: "Etiket", key: "etiket", width: 14, format: "money", align: "right" },
      { header: "İskonto", key: "iskonto", width: 14, format: "money", align: "right" },
      { header: "Net", key: "net", width: 14, format: "money", align: "right" },
      { header: "Kampanya", key: "kampanya", width: 36 },
      { header: "%44 kapsamı", key: "kapsam", width: 24 },
    ],
    data: invoices.flatMap(({ p, i }) =>
      i.lines.map((l) => ({
        kisi: p.name,
        tarih: dmy(i.date),
        fis: i.invoice_ref,
        kod: l.item_code ?? "",
        urun: l.item_desc ?? "",
        renk_beden: [l.color, l.size].filter(Boolean).join(" / "),
        adet: l.qty,
        etiket: l.label,
        iskonto: l.discount,
        net: l.net,
        kampanya: l.campaign ?? "",
        kapsam: l.excluded ? `Hariç: ${l.excluded}` : "Kapsamda",
      }))
    ),
    totals: true,
  });
  void row;
  void lrow;

  const stamp = new Date().toISOString().slice(0, 10);
  const slug = opts.people.length === 1 ? opts.people[0]!.name.toLocaleLowerCase("tr").replace(/[^a-z0-9ğüşöçı]+/g, "-") : "tum";
  return { base64: await workbookToBase64(wb), filename: `derimod-personel-alisveris_${slug}_${stamp}.xlsx` };
}
