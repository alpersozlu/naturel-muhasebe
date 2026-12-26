#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
satis_kopru.py - Derimod NEBIM V3 -> Naturel muhasebe (docuflow) perakende satis koprusu.

NEBIM SQL Server'in bulundugu Windows makinesinde calisir (localhost, Windows auth).
Her calismada:
  1. Derimod_V3 veritabanina baglanir (sadece SELECT / salt-okunur),
  2. son N gunun PERAKENDE satis satirlarini ceker (ProcessCode='R'),
  3. JSON olarak {webapp_url}/api/ingest/retail-sales adresine Bearer token ile gonderir.

Eski C:\\DerimodBridge koprusune DOKUNMAZ. Sadece satis; stok yok.

Gereksinimler: pyodbc, requests   (Python 3.9+)
Kurulum:  py -m pip install pyodbc requests

Kullanim:
  python satis_kopru.py                 normal calisma: cek -> gonder
  python satis_kopru.py --dry-run       sadece cek, ozet + magaza kodlarini yaz; GONDERME
  python satis_kopru.py --probe-stores  sadece NEBIM'deki magaza kodlarini + sayilari yaz
                                        (store_map dogru mu kontrol etmek icin)
  python satis_kopru.py --live          CANLI ekran icin dakikalik calisma: yalniz BUGUNUN
                                        fislerini ceker, degisiklik varsa gonderir

Cikis kodu: basarili 0, herhangi bir hata 1 (Gorev Zamanlayici kirmizi gostersin diye).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import sys
import time
import uuid
from datetime import date, datetime, timedelta

try:
    import requests
except Exception as exc:  # pragma: no cover
    print(f"HATA: 'requests' kurulu degil ({exc}). Calistir: py -m pip install requests",
          file=sys.stderr)
    raise

HERE = os.path.dirname(os.path.abspath(__file__))

DEFAULT_CONFIG = {
    "webapp_url": "https://naturel-muhasebe-7emg.vercel.app",
    "ingest_token": "",
    "sql_server": "localhost",
    "database": "Derimod_V3",
    "odbc_driver": None,          # null => otomatik (18 -> 17 -> "SQL Server")
    "trusted_connection": True,   # Windows hesabiyla baglan (sifre gerekmez)
    "company_code": 1,
    "currency": "TRY",
    "sales_lookback_days": 3,     # her calismada son N gunu yeniden gonderir (idempotent)
    "store_map": {                # NEBIM magaza kodu -> gorunen ad (--dry-run ile dogrula!)
        "S01": "Lefkosa Magaza",
        "S02": "Magusa Magaza",
        "S03": "Girne Magaza",
    },
    "request_timeout_seconds": 120,
    "max_retries": 3,
    "post_chunk_size": 2000,
    "log_file": "satis_kopru.log",
}

LOG = logging.getLogger("satis_kopru")


# ────────────────────────────────────────────────────────────────────────────
# CONFIG + LOGGING
# ────────────────────────────────────────────────────────────────────────────

def load_config(path: str | None = None) -> dict:
    cfg = dict(DEFAULT_CONFIG)
    cfg_path = path or os.path.join(HERE, "config.json")
    if os.path.exists(cfg_path):
        with open(cfg_path, "r", encoding="utf-8-sig") as fh:
            user = json.load(fh)
        for k, v in user.items():
            cfg[k] = v
    cfg["_config_path"] = cfg_path
    return cfg


class _SafeStreamHandler(logging.StreamHandler):
    """Windows konsolu (cp1254) Turkce karakterde patlamasin diye guvenli yazar."""
    def emit(self, record):
        try:
            msg = self.format(record)
            enc = getattr(self.stream, "encoding", None) or "utf-8"
            safe = msg.encode(enc, errors="replace").decode(enc, errors="replace")
            self.stream.write(safe + self.terminator)
            self.flush()
        except Exception:
            self.handleError(record)


def setup_logging(log_file_path: str) -> None:
    LOG.setLevel(logging.DEBUG)
    for h in list(LOG.handlers):
        LOG.removeHandler(h)
    fmt = logging.Formatter("%(asctime)s  %(levelname)-7s %(message)s",
                            datefmt="%Y-%m-%d %H:%M:%S")
    try:
        fh = logging.FileHandler(log_file_path, mode="a", encoding="utf-8")
        fh.setFormatter(fmt)
        LOG.addHandler(fh)
    except Exception as exc:  # pragma: no cover
        print(f"UYARI: log dosyasi acilamadi {log_file_path}: {exc}", file=sys.stderr)
    ch = _SafeStreamHandler(stream=sys.stdout)
    ch.setFormatter(fmt)
    LOG.addHandler(ch)


# ────────────────────────────────────────────────────────────────────────────
# SQL CONNECTION
# ────────────────────────────────────────────────────────────────────────────

def _candidate_drivers(cfg: dict) -> list[tuple[str, bool]]:
    explicit = (cfg.get("odbc_driver") or "").strip()
    if explicit:
        return [(explicit, "18" in explicit)]
    return [
        ("ODBC Driver 18 for SQL Server", True),
        ("ODBC Driver 17 for SQL Server", False),
        ("SQL Server", False),
    ]


def connect(cfg: dict):
    import pyodbc
    server = cfg.get("sql_server", "localhost")
    database = cfg.get("database", "Derimod_V3")
    trusted = bool(cfg.get("trusted_connection", True))

    available = set()
    try:
        available = set(pyodbc.drivers())
        LOG.debug("Mevcut ODBC surucu: %s", sorted(available))
    except Exception as exc:
        LOG.warning("ODBC suruculer listelenemedi: %s", exc)

    last_err = None
    for driver, needs_trust in _candidate_drivers(cfg):
        if available and driver not in available:
            continue
        parts = [f"DRIVER={{{driver}}}", f"SERVER={server}", f"DATABASE={database}"]
        if trusted:
            parts.append("Trusted_Connection=yes")
        if needs_trust:
            parts.append("TrustServerCertificate=yes")
        conn_str = ";".join(parts) + ";"
        try:
            LOG.info("Baglaniliyor: surucu '%s' -> %s/%s", driver, server, database)
            conn = pyodbc.connect(conn_str, timeout=15)
            LOG.info("Baglandi (surucu=%s).", driver)
            return conn
        except Exception as exc:
            last_err = exc
            LOG.warning("Surucu '%s' basarisiz: %s", driver, exc)
    raise RuntimeError(
        f"SQL Server'a baglanilamadi ({server}/{database}). Son hata: {last_err}. "
        f"'ODBC Driver 17 for SQL Server' kurulu mu kontrol et veya config.json'da "
        f"'odbc_driver' belirt.")


# ────────────────────────────────────────────────────────────────────────────
# SALES QUERY  (sadece perakende; renk aciklamasi join'i guvenli fallback'li)
# ────────────────────────────────────────────────────────────────────────────

_LINE_DISC = "+".join(f"c.LDiscountVI{i}" for i in (1, 2, 3, 4, 5))
_DOC_DISC = "+".join(f"c.TDiscountVI{i}" for i in (1, 2, 3, 4, 5))

_SALES_SQL = """
SELECT
    h.InvoiceNumber        AS invoice_ref,
    h.InvoiceDate          AS invoice_date,
    h.CreatedDate          AS created_date,
    h.IsReturn             AS is_return,
    h.IsCompleted          AS is_completed,
    h.OfficeCode           AS office,
    h.StoreCode            AS store_code,
    l.SortOrder            AS sort_order,
    l.ItemCode             AS item_code,
    id.ItemDescription     AS item_desc,
    l.ColorCode            AS color_code,
    {color_select}
    l.ItemDim1Code         AS size,
    l.SalespersonCode      AS salesperson_code,
    sp.FirstLastName       AS salesperson_name,
    h.CurrAccCode          AS customer_code,
    ca.FirstLastName       AS customer_name,
    h.Description           AS invoice_note,
    drd.DiscountReasonDescription AS discount_reason,
    (SELECT TOP 1 ext.DiscountReasonDescription
       FROM tpInvoiceHeaderExtension ext
       WHERE ext.InvoiceHeaderID = h.InvoiceHeaderID)  AS mgmt_note,
    STUFF((SELECT DISTINCT ' | ' + COALESCE(od.DiscountOfferDescription,
                                            CAST(o.DiscountOfferCode AS varchar(40)))
           FROM tpInvoiceDiscountOffer o
           LEFT JOIN cdDiscountOfferDesc od ON od.DiscountOfferCode = o.DiscountOfferCode
                AND od.LangCode = 'TR'
           WHERE o.InvoiceHeaderID = h.InvoiceHeaderID
             AND (o.InvoiceLineID = l.InvoiceLineID OR o.InvoiceLineID IS NULL)
           FOR XML PATH('')), 1, 3, '')               AS campaign,
    l.Qty1                 AS qty,
    c.PriceVI              AS price,
    l.VatRate              AS vat_rate,
    c.AmountVI             AS amount_vi,
    ({line_disc})          AS line_disc,
    ({doc_disc})           AS doc_disc,
    c.TaxBase              AS tax_base,
    c.Vat                  AS vat,
    c.NetAmount            AS net_amount,
    STUFF((SELECT DISTINCT ',' + CAST(pl.PaymentTypeCode AS varchar(3))
           FROM trPaymentHeader ph
           JOIN trPaymentLine pl ON pl.PaymentHeaderID = ph.PaymentHeaderID
           WHERE ph.DocumentNumber = h.InvoiceNumber AND ph.CompanyCode = h.CompanyCode
           FOR XML PATH('')), 1, 1, '')                AS payment_type_codes,
    STUFF((SELECT DISTINCT ', ' + ccd.CreditCardTypeDescription
           FROM trPaymentHeader ph
           JOIN trPaymentLine pl ON pl.PaymentHeaderID = ph.PaymentHeaderID
           JOIN trCreditCardPaymentLine ccl ON ccl.CreditCardPaymentLineID = pl.CreditCardPaymentLineID
           LEFT JOIN cdCreditCardTypeDesc ccd ON ccd.CreditCardTypeCode = ccl.CreditCardTypeCode AND ccd.LangCode = 'TR'
           WHERE ph.DocumentNumber = h.InvoiceNumber AND ph.CompanyCode = h.CompanyCode
           FOR XML PATH('')), 1, 2, '')                AS credit_card_types,
    (SELECT COALESCE(SUM(cl.CurrAccAmount), 0)
       FROM trPaymentHeader ph
       JOIN trPaymentLine pl ON pl.PaymentHeaderID = ph.PaymentHeaderID
       JOIN trCashLine cl ON cl.CashLineID = pl.CashLineID
       WHERE ph.DocumentNumber = h.InvoiceNumber AND ph.CompanyCode = h.CompanyCode
         AND pl.PaymentTypeCode = 1)                   AS pay_cash,
    (SELECT COALESCE(SUM(ccl.CurrAccAmount), 0)
       FROM trPaymentHeader ph
       JOIN trPaymentLine pl ON pl.PaymentHeaderID = ph.PaymentHeaderID
       JOIN trCreditCardPaymentLine ccl ON ccl.CreditCardPaymentLineID = pl.CreditCardPaymentLineID
       WHERE ph.DocumentNumber = h.InvoiceNumber AND ph.CompanyCode = h.CompanyCode
         AND pl.PaymentTypeCode = 2)                   AS pay_card,
    (SELECT TOP 1 bb.Barcode
       FROM prItemBarcode bb
       WHERE bb.ItemCode = l.ItemCode
         AND bb.ColorCode = l.ColorCode
         AND bb.ItemDim1Code = l.ItemDim1Code)         AS barcode
FROM trInvoiceHeader h
JOIN trInvoiceLine l
    ON  l.InvoiceHeaderID = h.InvoiceHeaderID
JOIN trInvoiceLineCurrency c
    ON  c.InvoiceLineID  = l.InvoiceLineID
    AND c.CurrencyCode   = h.LocalCurrencyCode
LEFT JOIN cdItemDesc id
    ON  id.ItemTypeCode = l.ItemTypeCode
    AND id.ItemCode     = l.ItemCode
    AND id.LangCode     = 'TR'
LEFT JOIN cdSalesperson sp
    ON  sp.SalespersonCode = l.SalespersonCode
LEFT JOIN cdCurrAcc ca
    ON  ca.CurrAccCode = h.CurrAccCode
LEFT JOIN cdDiscountReasonDesc drd
    ON  drd.DiscountReasonCode = h.DiscountReasonCode
    AND drd.LangCode = 'TR'
{color_join}
WHERE h.ProcessCode = 'R'
    AND h.CompanyCode = ?
    AND h.InvoiceDate >= ?
ORDER BY h.InvoiceDate, h.InvoiceNumber, l.SortOrder
"""

_COLOR_SELECT = "cd.ColorDescription   AS color_desc,"
_COLOR_JOIN = ("LEFT JOIN cdColorDesc cd\n"
               "    ON  cd.ColorCode = l.ColorCode\n"
               "    AND cd.LangCode  = 'TR'")


def _rows_to_dicts(cursor) -> list[dict]:
    cols = [d[0] for d in cursor.description]
    return [{col: row[i] for i, col in enumerate(cols)} for row in cursor.fetchall()]


def _invalid_object(exc: Exception) -> bool:
    m = str(exc).lower()
    return ("invalid object name" in m or "invalid column name" in m
            or "207" in m or "208" in m)


def resolve_since(cfg: dict, since_override=None):
    """Bu calismanin cektigi aralik basi (InvoiceDate >= since)."""
    lookback = int(cfg.get("sales_lookback_days", 3))
    return since_override or (datetime.now() - timedelta(days=lookback)).date()


# Zamanlanmis calisma gunlerce durursa (PC kapali, gorev bozuk — 11-15.09.2026'da
# yasandi) sabit 3 gunluk geri bakis aradaki gunleri SESSIZCE kaybeder. Sunucuya
# "son parti ne zaman geldi" diye sorup araligi bosluk kadar genisletir.
GAP_FILL_MAX_DAYS = 60


def auto_since_for_gap(cfg: dict):
    """Sunucudaki son aktarim lookback'ten eskiyse o gunun bir oncesinden cek.
    Her hata sessizce None doner (normal lookback ile devam)."""
    try:
        import requests
        base = (cfg.get("webapp_url") or "").rstrip("/")
        token = cfg.get("ingest_token") or ""
        if not base or not token:
            return None
        resp = requests.get(f"{base}/api/ingest/retail-sales",
                            headers={"Authorization": f"Bearer {token}"}, timeout=30)
        if resp.status_code != 200:
            LOG.info("Durum sorgusu HTTP %s (eski sunucu olabilir) - normal lookback.", resp.status_code)
            return None
        last = (resp.json() or {}).get("last_ingest_at")
        if not last:
            return None
        last_day = datetime.strptime(last[:10], "%Y-%m-%d").date()
        default_since = resolve_since(cfg)
        wanted = last_day - timedelta(days=1)
        if wanted >= default_since:
            return None
        floor = (datetime.now() - timedelta(days=GAP_FILL_MAX_DAYS)).date()
        wanted = max(wanted, floor)
        LOG.warning("BOSLUK: sunucuya son aktarim %s. Aralik %s'ten itibaren genisletildi "
                    "(normalde %s).", last[:16], wanted, default_since)
        return wanted
    except Exception as exc:  # noqa: BLE001 - durum sorgusu asla kopruyu durdurmasin
        LOG.info("Durum sorgusu yapilamadi (%s) - normal lookback.", exc)
        return None


# Kredi ceki anlik goruntusu buyuk (~15 bin kayit). Saatlik otomatik calismada
# her seferinde gondermek gereksiz; --auto modunda en fazla 4 saatte bir gider.
VOUCHER_MIN_INTERVAL_HOURS = 4
STATE_FILE = "kopru_durum.json"


def _state_path() -> str:
    return os.path.join(HERE, STATE_FILE)


def _read_state() -> dict:
    try:
        with open(_state_path(), "r", encoding="utf-8") as fh:
            return json.load(fh) or {}
    except Exception:
        return {}


def _write_state(patch: dict) -> None:
    try:
        st = _read_state()
        st.update(patch)
        with open(_state_path(), "w", encoding="utf-8") as fh:
            json.dump(st, fh)
    except Exception as exc:  # noqa: BLE001
        LOG.info("Durum dosyasi yazilamadi: %s", exc)


def vouchers_due(auto: bool) -> bool:
    if not auto:
        return True
    last = _read_state().get("last_voucher_post")
    if not last:
        return True
    try:
        age = datetime.now() - datetime.strptime(last, "%Y-%m-%dT%H:%M:%S")
    except Exception:
        return True
    return age >= timedelta(hours=VOUCHER_MIN_INTERVAL_HOURS)


def fetch_sales(conn, cfg: dict, since_override=None) -> list[dict]:
    company = cfg.get("company_code", 1)
    since = resolve_since(cfg, since_override)
    LOG.info("Satis sorgusu: ProcessCode='R', CompanyCode=%s, InvoiceDate >= %s",
             company, since)

    sql = _SALES_SQL.format(color_select=_COLOR_SELECT, color_join=_COLOR_JOIN,
                            line_disc=_LINE_DISC, doc_disc=_DOC_DISC)
    try:
        cur = conn.cursor()
        cur.execute(sql, company, since)
        rows = _rows_to_dicts(cur)
        LOG.info("Satis sorgusu OK (renk join'li): %d satir.", len(rows))
        return rows
    except Exception as exc:
        if not _invalid_object(exc):
            raise
        LOG.warning("Renk join basarisiz (%s). Renksiz sorguya geciliyor.", exc)

    sql = _SALES_SQL.format(color_select="", color_join="",
                            line_disc=_LINE_DISC, doc_disc=_DOC_DISC)
    cur = conn.cursor()
    cur.execute(sql, company, since)
    rows = _rows_to_dicts(cur)
    LOG.info("Satis sorgusu OK (renksiz): %d satir.", len(rows))
    return rows


# ────────────────────────────────────────────────────────────────────────────
# KREDİ ÇEKİ (bsPaymentType kod 7 — GiftCard/CV mekanizması, KESIF11-12 ile
# çözüldü). Hareket = ödeme satırı: EKSİ tutar = çek DÜZENLENDİ (iade/değişim
# store-credit), ARTI tutar = çek KULLANILDI. trPaymentHeader.DocumentNumber
# bu ödemelerde BOŞ olduğundan satış sorgusuna join edilemez; fatura bağı
# (varsa) trGiftCardPaymentHeader.DocumentNumber üzerinden gelir.
# ────────────────────────────────────────────────────────────────────────────

_VOUCHER_TXN_SQL = """
SELECT
    ap.PaymentLineID      AS payment_line_id,
    ap.PaymentNumber      AS payment_no,
    ap.DocumentDate       AS txn_date,
    ap.DocumentTime       AS txn_time,
    ap.StoreCode          AS store_code,
    ap.Loc_Payment        AS amount,
    ap.CurrAccCode        AS customer_code,
    ca.FirstLastName      AS customer_name,
    gl.SerialNumber       AS serial,
    gh.DocumentNumber     AS invoice_ref
FROM AllPayments ap
LEFT JOIN trGiftCardPaymentLine gl
       ON gl.GiftCardPaymentLineID = ap.GiftCardPaymentLineID
LEFT JOIN trGiftCardPaymentHeader gh
       ON gh.GiftCardPaymentHeaderID = gl.GiftCardPaymentHeaderID
LEFT JOIN cdCurrAcc ca
       ON ca.CurrAccCode = ap.CurrAccCode
WHERE ap.PaymentTypeCode = 7
  AND ap.CompanyCode = ?
  AND ap.DocumentDate >= ?
ORDER BY ap.DocumentDate, ap.PaymentNumber
"""

# Çek kartlarının GÜNCEL durumu (kalan bakiye = Amount - UsedAmount).
# Anlık görüntü — her çalışmada tamamı gönderilir (~5k satır, upsert).
_VOUCHER_CARD_SQL = """
SELECT SerialNumber   AS serial,
       Amount         AS amount,
       UsedAmount     AS used_amount,
       FirstValidDate AS first_valid,
       LastValidDate  AS last_valid,
       IsUsed         AS is_used,
       IsBlocked      AS is_blocked,
       CreatedDate    AS nebim_created
FROM cdGiftCard
"""


# Çek DÜZENLEME hareketleri (müşteri/mağaza kaynağı) yıllar öncesine gider —
# açık çeklerin en eskisi 2019. Satış lookback'i burada YETERSİZ kalır; sabit
# eski tarihten çekiyoruz. Hacim düşük (PaymentTypeCode=7), upsert idempotent.
VOUCHER_TXN_SINCE = date(2019, 1, 1)


def fetch_vouchers(conn, cfg: dict, since_override=None):
    """Kredi çeki hareketleri (HER ZAMAN 2019'dan itibaren — since_override
    ve satış lookback'i bilerek yok sayılır) + kart anlık görüntüsü."""
    company = cfg.get("company_code", 1)
    since = VOUCHER_TXN_SINCE
    cur = conn.cursor()
    cur.execute(_VOUCHER_TXN_SQL, company, since)
    txns = _rows_to_dicts(cur)
    cur.execute(_VOUCHER_CARD_SQL)
    cards = _rows_to_dicts(cur)
    LOG.info("Kredi ceki sorgusu OK: %d hareket (>= %s), %d kart.",
             len(txns), since, len(cards))
    return txns, cards


def build_vouchers(txns: list[dict], cards: list[dict], cfg: dict):
    store_map = cfg.get("store_map", {})
    t_out = []
    for r in txns:
        code = "" if r.get("store_code") is None else str(r["store_code"]).strip()
        t_out.append({
            "payment_line_id": str(r.get("payment_line_id")),
            "payment_no": (str(r["payment_no"]).strip() if r.get("payment_no") else None),
            "txn_date": _date_str(r.get("txn_date")),
            "txn_time": (str(r["txn_time"])[:8] if r.get("txn_time") is not None else None),
            "store_code": code or None,
            "store_name": store_map.get(code) or code or None,
            "amount": _num(r.get("amount")),
            "customer_code": (str(r["customer_code"]).strip() if r.get("customer_code") else None),
            "customer_name": (str(r["customer_name"]).strip() if r.get("customer_name") not in (None, "") else None),
            "serial": (str(r["serial"]).strip() if r.get("serial") not in (None, "") else None),
            "invoice_ref": (str(r["invoice_ref"]).strip() if r.get("invoice_ref") not in (None, "") and str(r["invoice_ref"]).strip() else None),
        })
    c_out = []
    for r in cards:
        serial = r.get("serial")
        if serial in (None, ""):
            continue
        c_out.append({
            "serial": str(serial).strip(),
            "amount": _num(r.get("amount")) or 0,
            "used_amount": _num(r.get("used_amount")) or 0,
            "first_valid": _date_str(r.get("first_valid")),
            "last_valid": _date_str(r.get("last_valid")),
            "is_used": bool(r.get("is_used")),
            "is_blocked": bool(r.get("is_blocked")),
            "nebim_created": _dt_str(r.get("nebim_created")),
        })
    return t_out, c_out


def post_vouchers(cfg: dict, txns: list[dict], cards: list[dict]) -> None:
    base = (cfg.get("webapp_url") or "").rstrip("/")
    token = cfg.get("ingest_token") or ""
    if not base or not token:
        raise RuntimeError("config.json'da webapp_url/ingest_token bos.")
    url = f"{base}/api/ingest/vouchers"
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    timeout = int(cfg.get("request_timeout_seconds", 120))
    chunk = int(cfg.get("post_chunk_size", 2000)) or 1
    company = cfg.get("company_code", 1)

    parts = []
    for start in range(0, len(txns), chunk):
        parts.append({"txns": txns[start:start + chunk], "cards": []})
    for start in range(0, len(cards), chunk):
        parts.append({"txns": [], "cards": cards[start:start + chunk]})
    for i, p in enumerate(parts, 1):
        payload = {"company_code": company, **p}
        if i == len(parts):
            payload["final"] = True   # sunucu bu calismada gelmeyen hareket/kartlari siler
            payload["total_txns"] = len(txns)    # eksik parca varsa silme yapmaz
            payload["total_cards"] = len(cards)
        LOG.info("POST %s (parca %d/%d: %d hareket, %d kart)",
                 url, i, len(parts), len(p["txns"]), len(p["cards"]))
        resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
        if not (200 <= resp.status_code < 300):
            raise RuntimeError(
                f"Kredi ceki reddedildi (HTTP {resp.status_code}): {(resp.text or '')[:300]}")
    LOG.info("Kredi ceki gonderimi tamam: %d hareket, %d kart.", len(txns), len(cards))


# ────────────────────────────────────────────────────────────────────────────
# ROW -> JSON
# ────────────────────────────────────────────────────────────────────────────

def _num(v):
    from decimal import Decimal
    if isinstance(v, Decimal):
        return float(v)
    return v


def _date_str(v):
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    return str(v)[:10]


def _dt_str(v):
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.isoformat()
    return str(v)


# Ödeme tipi kodu -> okunur etiket (bsPaymentTypeDesc sözlüğünden birebir,
# KESIF11 ile doğrulandı — 7 "Puan" DEĞİL "Kredi Çeki"!)
_PAYMENT_KOD = {
    "1": "Nakit", "2": "Kredi Kartı", "3": "Hediye Kartı", "4": "Havale/EFT",
    "5": "İade ile Kapama", "6": "Para Üstü", "7": "Kredi Çeki",
    "8": "Personel Borcu", "9": "Erken Ödeme İndirimi", "10": "Alacak Seneti",
    "20": "Alacak Çeki", "40": "Borç Seneti", "50": "Borç Çeki",
    "70": "Diğer Ödeme",
}


def _payment_label(codes) -> str | None:
    """'1' / '2' / '1,2' kod listesini 'Nakit' / 'Kredi Kartı' / 'Nakit + Kredi Kartı' yapar."""
    if codes in (None, ""):
        return None
    seen: list[str] = []
    for c in str(codes).split(","):
        c = c.strip()
        if not c:
            continue
        label = _PAYMENT_KOD.get(c, c)
        if label not in seen:
            seen.append(label)
    return " + ".join(seen) if seen else None


def build_lines(rows: list[dict], cfg: dict) -> list[dict]:
    store_map = cfg.get("store_map", {})
    out = []
    for r in rows:
        code = r.get("store_code")
        code_key = "" if code is None else str(code).strip()
        out.append({
            "invoice_ref": str(r.get("invoice_ref")),
            "sort_order": int(r.get("sort_order") or 0),
            "store_code": code_key or None,
            "store_name": store_map.get(code_key) or code_key or None,
            "invoice_date": _date_str(r.get("invoice_date")),
            "created_date": _dt_str(r.get("created_date")),
            "is_return": bool(r.get("is_return")),
            # Askiya alinan (park edilmis) POS satisi tamamlanmamistir; sunucu
            # bunlari ciroya saymaz, listede ayri gosterir. Kolon gelmezse True.
            "is_completed": (bool(r["is_completed"]) if r.get("is_completed") is not None else True),
            "office": (str(r["office"]).strip() if r.get("office") is not None else None),
            "item_code": r.get("item_code"),
            "item_desc": r.get("item_desc"),
            "color_code": r.get("color_code"),
            "color_desc": r.get("color_desc"),
            "size": (str(r["size"]) if r.get("size") is not None else None),
            "salesperson_code": (str(r["salesperson_code"]) if r.get("salesperson_code") is not None else None),
            "salesperson_name": r.get("salesperson_name"),
            "customer_code": (str(r["customer_code"]).strip() if r.get("customer_code") is not None else None),
            "customer_name": (str(r["customer_name"]).strip() if r.get("customer_name") not in (None, "") else None),
            "invoice_note": (str(r["invoice_note"]).strip() if r.get("invoice_note") not in (None, "") and str(r["invoice_note"]).strip() else None),
            "mgmt_note": (str(r["mgmt_note"]).strip() if r.get("mgmt_note") not in (None, "") and str(r["mgmt_note"]).strip() else None),
            "discount_reason": (str(r["discount_reason"]).strip() if r.get("discount_reason") not in (None, "") else None),
            "campaign": (str(r["campaign"]).strip() if r.get("campaign") not in (None, "") else None),
            "payment_type": _payment_label(r.get("payment_type_codes")),
            "card_type": (str(r["credit_card_types"]).strip() if r.get("credit_card_types") not in (None, "") else None),
            "pay_cash": _num(r.get("pay_cash")),
            "pay_card": _num(r.get("pay_card")),
            "qty": _num(r.get("qty")),
            "price": _num(r.get("price")),
            "vat_rate": _num(r.get("vat_rate")),
            "amount_vi": _num(r.get("amount_vi")),
            "line_disc": _num(r.get("line_disc")),
            "doc_disc": _num(r.get("doc_disc")),
            "tax_base": _num(r.get("tax_base")),
            "vat": _num(r.get("vat")),
            "net_amount": _num(r.get("net_amount")),
            "barcode": (str(r["barcode"]).strip() if r.get("barcode") not in (None, "") else None),
        })
    return out


# ────────────────────────────────────────────────────────────────────────────
# POST
# ────────────────────────────────────────────────────────────────────────────

def post_ingest(cfg: dict, lines: list[dict], since=None, run_id: str = "") -> None:
    """since + run_id: sunucu son parcada, aralikta olup bu calismada
    gelmeyen satirlari SILER (Nebim iptal ettigi belgeyi siler, bayraklamaz —
    KESIF40, 1-R-7-92614). Ikisi de yoksa eski davranis: sadece upsert."""
    base = (cfg.get("webapp_url") or "").rstrip("/")
    token = cfg.get("ingest_token") or ""
    if not base:
        raise RuntimeError("config.json'da webapp_url bos.")
    if not token:
        raise RuntimeError("config.json'da ingest_token bos.")
    url = f"{base}/api/ingest/retail-sales"
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    timeout = int(cfg.get("request_timeout_seconds", 120))
    max_retries = int(cfg.get("max_retries", 3))
    chunk = int(cfg.get("post_chunk_size", 2000)) or len(lines) or 1

    total = len(lines)
    sent = 0
    for start in range(0, total, chunk):
        part = lines[start:start + chunk]
        payload = {
            "company_code": cfg.get("company_code", 1),
            "currency": cfg.get("currency", "TRY"),
            "lines": part,
        }
        if since is not None and run_id:
            payload["run_id"] = run_id
            payload["pull_since"] = since.isoformat()
            payload["final"] = (start + len(part) >= total)
            payload["total_lines"] = total   # sunucu eksik parca varsa silme yapmaz
        last_err = None
        for attempt in range(1, max_retries + 1):
            try:
                LOG.info("POST %s  (%d-%d / %d satir) deneme %d/%d",
                         url, start + 1, start + len(part), total, attempt, max_retries)
                resp = requests.post(url, headers=headers, json=payload, timeout=timeout)
                if 200 <= resp.status_code < 300:
                    LOG.info("Kabul edildi (HTTP %d): %s", resp.status_code, (resp.text or "")[:300])
                    sent += len(part)
                    break
                body = (resp.text or "")[:300]
                if 400 <= resp.status_code < 500:
                    raise RuntimeError(f"Reddedildi (HTTP {resp.status_code}) - token/format kontrol et. {body}")
                last_err = RuntimeError(f"Sunucu hatasi HTTP {resp.status_code}: {body}")
                LOG.warning("Deneme %d/%d basarisiz: %s", attempt, max_retries, last_err)
            except RuntimeError:
                raise
            except Exception as exc:
                last_err = exc
                LOG.warning("Deneme %d/%d POST hatasi: %s", attempt, max_retries, exc)
            if attempt < max_retries:
                wait = 2 ** attempt
                LOG.info("%d sn sonra tekrar...", wait)
                time.sleep(wait)
        else:
            raise RuntimeError(f"Tum denemeler basarisiz. Son hata: {last_err}")
    LOG.info("Gonderim tamam: %d/%d satir.", sent, total)


# ────────────────────────────────────────────────────────────────────────────
# CANLI MOD (--live) — canli satis ekrani icin dakikalik calisma
# ────────────────────────────────────────────────────────────────────────────
# Saatlik calisma son 3 gunu yeniden gonderir; canli ekran icin bu cok seyrek.
# --live yalniz BUGUNUN fislerini ceker (kucuk sorgu) ve:
#   - bir sey degistiyse (yeni fis, iade, odeme) bugunu tam gonderir;
#   - degismediyse tek satirlik "nabiz" gonderir (ekran koprunun ayakta
#     oldugunu son aktarim saatinden anlar).
# Saatlik calismayla AYNI ANDA calismaz (kilit dosyasi): iki calisma ust uste
# binerse sunucudaki "Nebim'de silinmis" temizligi yeni fisi yanlislikla silebilir.
LOCK_FILE = "kopru_kilit.lock"
LOCK_STALE_MINUTES = 50          # yarim kalmis calismanin kilidi bundan sonra yok sayilir
LIVE_LOG_FILE = "satis_kopru_canli.log"
LIVE_LOG_MAX_BYTES = 2 * 1024 * 1024


def _lock_path() -> str:
    return os.path.join(HERE, LOCK_FILE)


def _lock_is_stale() -> bool:
    try:
        age = time.time() - os.path.getmtime(_lock_path())
        return age > LOCK_STALE_MINUTES * 60
    except OSError:
        return True      # dosya yok ya da okunamiyor: engel sayma


def _acquire_lock(wait_seconds: int = 0) -> bool:
    """Kilidi al. Baska calisma surerken wait_seconds kadar bekler. Hicbir hata
    kopruyu durdurmaz: alinamazsa False doner, cagiran karar verir."""
    deadline = time.time() + max(0, wait_seconds)
    while True:
        try:
            fd = os.open(_lock_path(), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, f"{os.getpid()} {datetime.now():%Y-%m-%d %H:%M:%S}".encode("ascii"))
            finally:
                os.close(fd)
            return True
        except FileExistsError:
            if _lock_is_stale():
                try:
                    os.remove(_lock_path())
                except OSError:
                    return False
                continue
            if time.time() >= deadline:
                return False
            time.sleep(2)
        except Exception:  # noqa: BLE001 - kilit hatasi kopruyu durdurmasin
            return False


def _release_lock(held: bool) -> None:
    if not held:
        return
    try:
        os.remove(_lock_path())
    except OSError:
        pass


def _live_log(msg: str) -> None:
    """Canli modun kendi kisa gunlugu (dakikada bir calisir; ana log'u sisirmesin)."""
    try:
        path = os.path.join(HERE, LIVE_LOG_FILE)
        try:
            if os.path.getsize(path) > LIVE_LOG_MAX_BYTES:
                os.replace(path, path + ".eski")
        except OSError:
            pass
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(f"{datetime.now():%Y-%m-%d %H:%M:%S}  {msg}\n")
    except Exception:  # noqa: BLE001
        pass


def _lines_digest(lines: list[dict]) -> str:
    raw = json.dumps(lines, sort_keys=True, ensure_ascii=True, default=str)
    return hashlib.sha1(raw.encode("ascii")).hexdigest()


def post_heartbeat(cfg: dict, line: dict) -> None:
    """Tek satiri yeniden gonderir (run_id YOK: sunucu yalniz yazar, silme yapmaz)."""
    base = (cfg.get("webapp_url") or "").rstrip("/")
    token = cfg.get("ingest_token") or ""
    if not base or not token:
        raise RuntimeError("config.json'da webapp_url/ingest_token bos.")
    resp = requests.post(
        f"{base}/api/ingest/retail-sales",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"company_code": cfg.get("company_code", 1),
              "currency": cfg.get("currency", "TRY"), "lines": [line]},
        timeout=30)
    if not (200 <= resp.status_code < 300):
        raise RuntimeError(f"Nabiz reddedildi (HTTP {resp.status_code}): {(resp.text or '')[:200]}")


def run_live(cfg: dict) -> int:
    """Dakikalik canli calisma. Cikis kodu: 0 basarili / atlandi, 1 hata."""
    # Ana log'a yalniz uyari ve hata dussun; dakikalik bilgi satirlari degil.
    LOG.setLevel(logging.WARNING)
    held = _acquire_lock(0)
    if not held:
        _live_log("ATLANDI: baska bir kopru calismasi suruyor.")
        return 0
    try:
        today = datetime.now().date()
        conn = connect(cfg)
        try:
            rows = fetch_sales(conn, cfg, today)
        finally:
            try:
                conn.close()
            except Exception:
                pass
        lines = build_lines(rows, cfg)
        digest = _lines_digest(lines)
        st = _read_state()
        unchanged = (st.get("live_day") == today.isoformat() and st.get("live_digest") == digest)
        if lines and not unchanged:
            live_cfg = dict(cfg)
            live_cfg["request_timeout_seconds"] = min(int(cfg.get("request_timeout_seconds", 120)), 45)
            live_cfg["max_retries"] = 1
            post_ingest(live_cfg, lines, today, uuid.uuid4().hex)
            _write_state({"live_day": today.isoformat(), "live_digest": digest,
                          "live_last_post": datetime.now().strftime("%Y-%m-%dT%H:%M:%S")})
            fis = len({l["invoice_ref"] for l in lines})
            _live_log(f"GONDERILDI: {fis} fis, {len(lines)} satir.")
        elif lines:
            post_heartbeat(cfg, lines[-1])
        # Bugun hic fis yoksa gonderecek bir sey yok; sessizce cik.
        return 0
    except Exception as exc:  # noqa: BLE001
        _live_log(f"HATA: {exc}")
        LOG.error("CANLI calisma basarisiz: %s", exc)
        return 1
    finally:
        _release_lock(held)


# ────────────────────────────────────────────────────────────────────────────
# DRY-RUN / PROBE helpers
# ────────────────────────────────────────────────────────────────────────────

def _discount_meta_preview(lines: list[dict]) -> None:
    """Yeni alanlarin (not/neden/kampanya) gerçekten geldigini dogrula."""
    n_note = sum(1 for l in lines if l.get("invoice_note"))
    n_mgmt = sum(1 for l in lines if l.get("mgmt_note"))
    n_reason = sum(1 for l in lines if l.get("discount_reason"))
    n_camp = sum(1 for l in lines if l.get("campaign"))
    n_pending = sum(1 for l in lines if l.get("is_completed") is False)
    print(f"  ASKIDA (IsCompleted=0) satir  : {n_pending}")
    print("\n=== INDIRIM META (yeni alanlar) ===")
    print(f"  fis notu (invoice_note) dolu : {n_note}")
    print(f"  YONETIM aciklamasi dolu      : {n_mgmt}")
    print(f"  iskonto nedeni dolu          : {n_reason}")
    print(f"  kampanya dolu                : {n_camp}")
    if n_note == 0 and n_camp == 0 and n_reason == 0 and n_mgmt == 0:
        print("  !!! UYARI: hicbiri gelmedi -> ESKI satis_kopru.py calisiyor olabilir.")
        return
    print("  --- YONETIM aciklamali ornekler (ilk 8) ---")
    shown = 0
    for l in lines:
        if shown >= 8:
            break
        if not l.get("mgmt_note"):
            continue
        mgmt = (l.get("mgmt_note") or "").replace("\n", " ").replace("\r", " ")[:50]
        print(f"  {l.get('invoice_ref')}: YONETIM='{mgmt}'"
              f" neden='{l.get('discount_reason') or ''}'")
        shown += 1
    if shown == 0:
        print("  (bu aralikta yonetim aciklamali fatura yok; gecmiste var)")


def _store_summary(lines: list[dict], cfg: dict) -> None:
    from collections import Counter
    by_code = Counter(l.get("store_code") or "(bos)" for l in lines)
    store_map = cfg.get("store_map", {})
    print("\n=== NEBIM magaza kodlari (store_map dogrulamasi) ===")
    print(f"{'Kod':<10}{'Satir':>8}  Eslesen ad (store_map)")
    print("-" * 50)
    for code, n in by_code.most_common():
        name = store_map.get(code, "")
        flag = "" if name else "  <-- store_map'te YOK"
        print(f"{code:<10}{n:>8}  {name}{flag}")
    print()


# ────────────────────────────────────────────────────────────────────────────
# MAIN
# ────────────────────────────────────────────────────────────────────────────

def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Derimod NEBIM -> muhasebe perakende satis koprusu.")
    p.add_argument("--config", default=None)
    p.add_argument("--since", default=None,
                   help="YYYY-MM-DD; bu tarihten itibaren cek (lookback yerine).")
    p.add_argument("--days", type=int, default=None,
                   help="Son N gunu cek (lookback yerine).")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--dry-run", action="store_true", help="Sadece cek + ozet; GONDERME.")
    g.add_argument("--probe-stores", action="store_true", help="Sadece magaza kodlarini yaz.")
    p.add_argument("--auto", action="store_true",
                   help="Zamanlanmis (saatlik) calisma: kredi cekleri en fazla 4 saatte bir gider.")
    p.add_argument("--live", action="store_true",
                   help="Canli ekran icin dakikalik calisma: yalniz bugunun fisleri.")
    args = p.parse_args(argv)

    cfg = load_config(args.config)
    log_path = cfg.get("log_file", "satis_kopru.log")
    if not os.path.isabs(log_path):
        log_path = os.path.join(HERE, log_path)
    setup_logging(log_path)

    if args.live:
        return run_live(cfg)

    LOG.info("=" * 60)
    mode = "probe-stores" if args.probe_stores else ("dry-run" if args.dry_run else "normal")
    LOG.info("Satis koprusu basliyor (mod=%s, config=%s)", mode, cfg.get("_config_path"))

    since_override = None
    if args.since:
        since_override = datetime.strptime(args.since, "%Y-%m-%d").date()
    elif args.days is not None:
        since_override = (datetime.now() - timedelta(days=args.days)).date()
    elif not (args.probe_stores or args.dry_run):
        since_override = auto_since_for_gap(cfg)

    send_vouchers = vouchers_due(args.auto)
    if not send_vouchers:
        LOG.info("Kredi cekleri bu calismada atlandi (son gonderim %d saatten yeni).",
                 VOUCHER_MIN_INTERVAL_HOURS)

    # Canli (dakikalik) calisma suruyorsa bitmesini bekle; alinamasa da devam et.
    lock_held = False
    if not (args.probe_stores or args.dry_run):
        lock_held = _acquire_lock(90)
        if not lock_held:
            LOG.warning("Kilit alinamadi (baska calisma suruyor olabilir) - yine de devam.")

    try:
        conn = connect(cfg)
        v_txns_raw: list[dict] = []
        v_cards_raw: list[dict] = []
        try:
            rows = fetch_sales(conn, cfg, since_override)
            # Kredi çeki (kod 7) — satış aktarımını asla bozmasın.
            try:
                if send_vouchers:
                    v_txns_raw, v_cards_raw = fetch_vouchers(conn, cfg, since_override)
            except Exception as vexc:
                LOG.warning("Kredi ceki sorgusu basarisiz (satislar etkilenmez): %s", vexc)
        finally:
            try:
                conn.close()
            except Exception:
                pass

        lines = build_lines(rows, cfg)
        v_txns, v_cards = build_vouchers(v_txns_raw, v_cards_raw, cfg)

        if args.probe_stores or args.dry_run:
            _store_summary(lines, cfg)
            if args.dry_run:
                _discount_meta_preview(lines)
            net = sum((l["net_amount"] or 0) for l in lines)
            print(f"Toplam {len(lines)} satir, net toplam ~ {net:,.2f}")
            print(f"KREDI CEKI: {len(v_txns)} hareket, {len(v_cards)} kart "
                  f"(acik bakiye ~ {sum((c['amount'] - c['used_amount']) for c in v_cards):,.2f})")
            if args.dry_run:
                print("(--dry-run: hicbir sey GONDERILMEDI)")
            return 0

        post_ingest(cfg, lines, resolve_since(cfg, since_override), uuid.uuid4().hex)
        if v_txns or v_cards:
            try:
                post_vouchers(cfg, v_txns, v_cards)
                _write_state({"last_voucher_post": datetime.now().strftime("%Y-%m-%dT%H:%M:%S")})
            except Exception as vexc:
                LOG.warning("Kredi ceki gonderimi basarisiz (satislar gonderildi): %s", vexc)
        _write_state({"last_success": datetime.now().strftime("%Y-%m-%dT%H:%M:%S")})
        LOG.info("Kopru calismasi tamamlandi.")
        return 0
    except Exception as exc:
        LOG.exception("KOPRU BASARISIZ: %s", exc)
        print(f"KOPRU BASARISIZ: {exc}", file=sys.stderr)
        return 1
    finally:
        _release_lock(lock_held)


if __name__ == "__main__":
    sys.exit(main())
