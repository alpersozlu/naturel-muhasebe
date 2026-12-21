import { describe, expect, it } from "vitest";
import { STAFF_MANAGEMENT, auditStaffInvoice, isStaffCampaign, isStaffNote, joinNotes, staffExcludedReason, staffNameMatches, type ScopeContext } from "@/server/services/staff-shopping/check";

const ctx = (sold = false, barcodes: string[] = []): ScopeContext => ({ outletBarcodes: new Set(barcodes), soldWithCampaign: () => sold });

describe("personel alışveriş — ad eşleşmesi", () => {
  it("kart adı personel adının parçasıysa eşleşir", () => {
    expect(staffNameMatches(["Yağmur Mevlüde Sağlamoğlu"], "YAĞMUR SAĞLAMOĞLU")).toBe(true);
    expect(staffNameMatches(["Kaan Han Kılıç", "Kaan Kılıç"], "KAAN KILIÇ")).toBe(true);
    expect(staffNameMatches(["Oguzhan Özçetin"], "OĞUZHAN ÖZÇETİN")).toBe(true);
  });
  it("takma ad ve çift harf farkı", () => {
    expect(staffNameMatches(["Döne Konmaz", "DÖNE Casun"], "DÖNE CASUN")).toBe(true);
    expect(staffNameMatches(["Dervişe Gursoy", "Dervişe Rizza"], "DERVİŞE RIZA")).toBe(true);
  });
  it("benzer ad başka kişidir", () => {
    expect(staffNameMatches(["Maral Rahmanova"], "MARAL AMANOVA")).toBe(false);
    expect(staffNameMatches(["Hakan Kokur"], "HASAN KOKUR")).toBe(false);
    expect(staffNameMatches(["Meryem Aslan", "Meryem"], "MERYEM GÜL")).toBe(false);
    expect(staffNameMatches(["Elçin"], "ELÇİN ARSLAN")).toBe(false);
  });
  it("yönetim kartları yönetim listesiyle eşleşir, soyadı tutan başkası eşleşmez", () => {
    for (const card of ["ALP ERSÖZLÜ", "MİNE ERSÖZLÜ", "SAİT ERSÖZLÜ", "MERT ERSÖZLÜ"]) {
      expect(STAFF_MANAGEMENT.some((n) => staffNameMatches([n], card))).toBe(true);
    }
    expect(STAFF_MANAGEMENT.some((n) => staffNameMatches([n], "AYŞE ERSÖZLÜ"))).toBe(false);
  });
});

describe("personel alışveriş — not ve kampanya", () => {
  it("personel indirimi notları", () => {
    expect(isStaffNote("personel indirimi mavi", null)).toBe(true);
    expect(isStaffNote("%44 Kaan bey indirim", null)).toBe(true);
    expect(isStaffNote("PERSONEL İNDİRİMİ AYŞE HANIM", null)).toBe(true);
    expect(isStaffNote(null, "44 ındırım 5600 alındı")).toBe(true);
  });
  it("anlaşmalı kurum personeli personel indirimi değildir", () => {
    expect(isStaffNote("merit personel", null)).toBe(false);
    expect(isStaffNote("CRATOS PERSONEL", null)).toBe(false);
    expect(isStaffNote("%10 merit", "MERİT PERSONEL %10 OPTİMUM")).toBe(false);
    expect(isStaffNote("kredi çeki 500", null)).toBe(false);
  });
  it("Nebim PERSONEL kampanyası", () => {
    expect(isStaffCampaign("PERSONEL İNDİRİMİ %44")).toBe(true);
    expect(isStaffCampaign("PERSONEL İNDİRİMİ %44 - MÜDÜR GİRNE")).toBe(true);
    expect(isStaffCampaign("İndirim Kampanyası | MERİT KAMPANYASI")).toBe(false);
  });
  it("aynı not iki yerde yazıldıysa bir kez", () => {
    expect(joinNotes("3864 tl optımum", "3864 tl optımum")).toBe("3864 tl optımum");
    expect(joinNotes("personel", "%44 INDIRIM KOOP 1400")).toBe("personel · %44 INDIRIM KOOP 1400");
    expect(joinNotes(null, null)).toBeNull();
  });
});

describe("personel alışveriş — %44 kapsamı", () => {
  const line = (item_code: string, price: number, campaign: string | null = "İndirim Kampanyası", barcode: string | null = null) => ({ item_code, price, campaign, barcode });
  it("Blink, outlet kampanyası, sayım, eski ceket hariç", () => {
    expect(staffExcludedReason(line("B-8410", 260, null), "2026-08-05", ctx())).toBe("Blink");
    expect(staffExcludedReason(line("26SFT480518", 4099.99, "TASFIYE 1499 SABIT FIYAT KAMPANYASI"), "2026-09-03", ctx())).toBe("Outlet kampanyası");
    expect(staffExcludedReason(line("24WFD140918", 1999.99, "22/23 BOT OUTLET - 2499,99 / 2. VE SONRAKI BOTA 500 TL"), "2026-11-06", ctx())).toBe("Outlet kampanyası");
    expect(staffExcludedReason(line("23WFE400016", 1999.99, null, "868"), "2026-04-16", ctx(false, ["868"]))).toBe("Outlet (sayım)");
    expect(staffExcludedReason(line("19WGM58207B", 9999.99), "2026-11-27", ctx())).toBe("Eski sezon ceket");
    expect(staffExcludedReason(line("7223 S700", 1799, null), "2026-12-16", ctx())).toBe("Eski sezon ceket");
    expect(staffExcludedReason(line("5467 1M00", 1099, null), "2026-12-16", ctx())).toBe("Eski sezon ceket");
  });
  it("eski sezon kampanyasız: yalnız düşük etiketli ve başka fişte de kampanyasızsa", () => {
    expect(staffExcludedReason(line("24WFD181318", 3999.99, null), "2026-04-01", ctx(false))).toBe("Eski sezon kampanyasız");
    expect(staffExcludedReason(line("24SBD30006F", 2499.99, null), "2026-07-04", ctx(true))).toBeNull();
    expect(staffExcludedReason(line("24SFT69016F", 4999.99, null), "2026-04-13", ctx(false))).toBeNull();
  });
  it("yeni sezon, aksesuar ve kampanyalı ürün kapsamda", () => {
    expect(staffExcludedReason(line("26PFD120218", 9999.99, null), "2026-05-08", ctx())).toBeNull();
    expect(staffExcludedReason(line("000A2C35116F", 199.99), "2026-01-28", ctx())).toBeNull();
    expect(staffExcludedReason(line("AF450005DS", 8149.99), "2026-12-06", ctx())).toBeNull();
    expect(staffExcludedReason(line("25WFD160718", 8839.99, "2. CIFTE EK %20"), "2026-12-06", ctx())).toBeNull();
  });

  it("bakım ürünü 15.12.2026'dan itibaren indirim almaz; aksesuar almaya devam eder", () => {
    expect(staffExcludedReason(line("000A2BM08910", 149.99), "2026-12-15", ctx())).toBe("Bakım ürünü");
    expect(staffExcludedReason(line("000A2BM06050", 100), "2026-12-20", ctx())).toBe("Bakım ürünü");
    expect(staffExcludedReason(line("F-6050", 349.99), "2027-01-04", ctx())).toBe("Bakım ürünü");
    expect(staffExcludedReason(line("8681558498482", 269.99), "2026-12-15", ctx())).toBe("Bakım ürünü");
    // karardan önceki fişte kapsamdaydı
    expect(staffExcludedReason(line("000A2BM08910", 149.99), "2026-12-14", ctx())).toBeNull();
    // aksesuar bakım ürünü değildir
    expect(staffExcludedReason(line("000A2C35116F", 199.99), "2026-12-20", ctx())).toBeNull();
    expect(staffExcludedReason(line("000A2D310718", 1899.99), "2026-12-20", ctx())).toBeNull();
    // Blink zaten hariç, nedeni değişmez
    expect(staffExcludedReason(line("B-8910", 199.99), "2026-12-20", ctx())).toBe("Blink");
  });
});

describe("personel alışveriş — fiş denetimi", () => {
  it("etiketin %56'sı: doğru (1-R-7-97828)", () => {
    const r = auditStaffInvoice([{ label: 8149.99, line_disc: 1650, net: 4564, excluded: false }]);
    expect(r.verdict).toBe("ok");
    expect(r.expected_low).toBe(4563.99);
  });
  it("karışık sepet: outlet satırı indirim almaz (1-R-7-83778)", () => {
    const r = auditStaffInvoice([
      { label: 3999.99, line_disc: 0, net: 3409.13, excluded: true },
      { label: 4849.99, line_disc: 970, net: 3306.85, excluded: false },
    ]);
    expect(r.verdict).toBe("ok");
    expect(r.expected_low).toBe(6715.98);
  });
  it("müşteri kampanyası daha ucuzsa o fiyat da, düz %44 de doğru (1-R-7-85732)", () => {
    const r = auditStaffInvoice([
      { label: 1499.99, line_disc: 0, net: 1060.71, excluded: true },
      { label: 9999.99, line_disc: 0, net: 7071.44, excluded: false },
      { label: 4999.99, line_disc: 2500, net: 1767.85, excluded: false },
    ]);
    expect(r.verdict).toBe("ok");
    expect(r.expected_low).toBeLessThan(r.expected_high);
  });
  it("Blink'e de %44 verilmiş → outlet (1-R-7-90717)", () => {
    const r = auditStaffInvoice([
      { label: 3437.49, line_disc: 687.5, net: 1924.99, excluded: false },
      { label: 260, line_disc: 0, net: 145.6, excluded: true },
    ]);
    expect(r.verdict).toBe("outlet");
    expect(r.diff).toBe(-114.4);
  });
  it("etiketin yarısı → fazla indirim (1-R-7-97183)", () => {
    const r = auditStaffInvoice([{ label: 21249.99, line_disc: 0, net: 10000, excluded: false }]);
    expect(r.verdict).toBe("over");
    expect(r.diff).toBe(-1899.99);
  });
  it("%40 → eksik indirim (1-R-7-89221)", () => {
    const r = auditStaffInvoice([{ label: 2499.99, line_disc: 0, net: 1499.99, excluded: false }]);
    expect(r.verdict).toBe("under");
    expect(r.diff).toBe(100);
  });
  it("yuvarlama payı: 3.499,99 yerine 3.500 doğru", () => {
    expect(auditStaffInvoice([{ label: 6249.99, line_disc: 1250, net: 3500, excluded: false }]).verdict).toBe("ok");
  });
});
