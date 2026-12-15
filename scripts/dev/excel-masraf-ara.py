#!/usr/bin/env python3
"""
ESKİ AY FATURASI → HANGİ MAĞAZANIN? (sahibi, 09.12.2026)

Bir aya yüklenen fatura başka bir aya aitse (ör. Kasım'a yüklenen Nisan faturası)
ve o tarihte mağazanın masrafı sistemde yoksa, sahibinin günlük Excel'inde
("Naturel Ticaret Muhasebe 2026..xlsx", mağaza sayfaları, MASRAF + ACIKLAMA
sütun çiftleri) aynı tutar aranır. Bulunursa fatura O MAĞAZANINDIR; bulunmazsa
şirket faturasıdır (÷7). Yalnız OKUR, hiçbir şey yazmaz.

Kullanım:
  python3 scripts/dev/excel-masraf-ara.py 2026-04-12 22500            # tarih + tutar
  python3 scripts/dev/excel-masraf-ara.py 2026-04-12 22500 --gun 10   # ±10 gün (varsayılan 7)
  python3 scripts/dev/excel-masraf-ara.py --dok 2026-04               # ayın bütün masraf satırları
Dosya yolu: EXCEL_MASRAF ortam değişkeni ya da varsayılan masaüstü yolu.
"""
import datetime as dt
import os
import sys

import openpyxl

VARSAYILAN = os.path.expanduser("~/Desktop/04 MUHASEBE & FİNANS/Naturel Ticaret Muhasebe 2026..xlsx")
MAGAZALAR = ["Mavi Lefkosa", "Mavi Girne", "Mavi Magusa", "Mavi Guzelyurt", "Derimod Lefkosa", "Derimod Girne", "Derimod Magusa"]
SON_SATIR = 400
SON_SUTUN = 40


def tl(v):
    s = f"{v:,.2f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


def sayi(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    return None


def yukle(yol):
    """[(mağaza, tarih, tutar, açıklama, not)] — yalnız MASRAF/ACIKLAMA çiftleri."""
    wb = openpyxl.load_workbook(yol, read_only=True, data_only=True)
    out = []
    for ad in MAGAZALAR:
        if ad not in wb.sheetnames:
            print(f"UYARI: sayfa yok: {ad}", file=sys.stderr)
            continue
        rows = list(wb[ad].iter_rows(min_row=1, max_row=SON_SATIR, max_col=SON_SUTUN, values_only=True))
        bas = [str(c).strip().upper() if c is not None else "" for c in rows[0]]
        if "MASRAF" not in bas:
            print(f"UYARI: MASRAF sütunu yok: {ad}", file=sys.stderr)
            continue
        ilk = bas.index("MASRAF")
        notlar = bas.index("NOTLAR") if "NOTLAR" in bas else None
        # Sağdaki aylık özet hücreleri (YEMEK 6320 …) masraf değildir: bir sütun çifti ancak
        # sayfanın herhangi bir satırında (tutar, METİN açıklama) taşıyorsa masraf çiftidir.
        ciftler = []
        for c in range(ilk, SON_SUTUN - 1, 2):
            if any(sayi(r[c]) is not None and isinstance(r[c + 1], str) and r[c + 1].strip() not in ("", "-") for r in rows[1:] if len(r) > c + 1):
                ciftler.append(c)
            elif c > ilk and bas[c] != "MASRAF":
                break
        for r in rows[1:]:
            t = r[0]
            if not isinstance(t, (dt.datetime, dt.date)):
                continue
            gun = t.date() if isinstance(t, dt.datetime) else t
            for c in ciftler:
                tutar = sayi(r[c]) if len(r) > c else None
                if tutar is None or tutar == 0:
                    continue
                acik = r[c + 1] if len(r) > c + 1 else None
                out.append((ad, gun, tutar, str(acik).strip() if acik not in (None, "-") else "", str(r[notlar]).strip() if notlar is not None and r[notlar] not in (None, "-") else ""))
    return out


def main():
    a = sys.argv[1:]
    yol = os.environ.get("EXCEL_MASRAF", VARSAYILAN)
    if not os.path.exists(yol):
        sys.exit(f"Excel bulunamadı: {yol}")
    kayit = yukle(yol)
    if a and a[0] == "--dok":
        ay = a[1]
        for m, g, t, ac, n in sorted(kayit, key=lambda x: (x[1], x[0])):
            if g.strftime("%Y-%m") == ay:
                print(f"{g:%d.%m.%Y} | {m:16} | {tl(t):>12} | {ac}")
        return
    if len(a) < 2:
        sys.exit(__doc__)
    tarih = dt.date.fromisoformat(a[0])
    tutar = float(a[1].replace(".", "").replace(",", ".") if "," in a[1] else a[1])
    gun = int(a[a.index("--gun") + 1]) if "--gun" in a else 7
    son = max(g for _, g, _, _, _ in kayit)
    print(f"Aranan: {tarih:%d.%m.%Y} · {tl(tutar)} · ±{gun} gün | Excel'de {len(kayit)} masraf satırı, son tarih {son:%d.%m.%Y}")
    if tarih > son + dt.timedelta(days=gun):
        print("UYARI: Excel bu tarihe kadar doldurulmamış; 'bulunamadı' sonucu şirket faturası demek DEĞİL.")
    tam = [k for k in kayit if abs(k[2] - tutar) <= 0.02 and abs((k[1] - tarih).days) <= gun]
    yakin = [k for k in kayit if 0.02 < abs(k[2] - tutar) <= 1.0 and abs((k[1] - tarih).days) <= gun]
    uzak = [k for k in kayit if abs(k[2] - tutar) <= 0.02 and gun < abs((k[1] - tarih).days) <= 45]
    for bas, liste in (("TAM EŞLEŞME (tutar aynı, tarih yakın)", tam), ("YAKIN TUTAR (±1,00)", yakin), ("AYNI TUTAR, UZAK TARİH (±45 gün)", uzak)):
        print(f"\n{bas}: {len(liste)}")
        for m, g, t, ac, n in sorted(liste, key=lambda x: abs((x[1] - tarih).days)):
            print(f"   {m} | {g:%d.%m.%Y} ({(g - tarih).days:+d} gün) | {tl(t)} | {ac or '—'}{' | not: ' + n if n else ''}")
    if not tam:
        print("\nSONUÇ: mağaza sayfalarında tam eşleşme yok → şirket faturası (÷7), yüklendiği ayda.")
    elif len({k[0] for k in tam}) == 1:
        print(f"\nSONUÇ: {tam[0][0]} mağazasının masrafı.")
    else:
        print("\nSONUÇ: birden fazla mağazada aynı tutar var → açıklamaya bakıp karar ver, emin değilsen sor.")


main()
