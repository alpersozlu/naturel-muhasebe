/**
 * HEDİYE ÇEKİ KAMPANYASI — Mavi'de kazanılır, Derimod'da harcanır.
 *
 * Kademeler (sahibi, 16.11.2026, elle yazdığı tablo):
 *    5.000 –  7.000 →   500
 *    7.000 –  9.000 →   750
 *    9.000 – 14.000 → 1.000
 *   14.000 – 17.000 → 1.500
 *   17.000 – 20.000 → 1.750
 *   20.000 ve üzeri → 2.000
 *
 * 27.11.2026'DAN İTİBAREN yapılan alışverişlerde (sahibi, 18.12.2026):
 *   12.500 – 14.500 → 1.250   (750 + 500 olarak verilir)
 * Buna göre 9.000 – 12.500 → 1.000 ve 14.500 – 17.000 → 1.500 olur; diğer
 * kademeler aynı. Ölçü ALIŞVERİŞİN (Mavi fişinin) tarihidir, çekin
 * kullanıldığı gün değil.
 *
 * SINIR KURALI: tabloda sınırlar iki satırda da geçiyor (7.000 hem üstte hem
 * altta). Sınırdaki tutar ÜST kademeye sayılır — tam 7.000 ₺ → 750 ₺.
 * Değişirse yalnız bu dosya değişir.
 *
 * BASILI KÜPÜRLER yalnız 500 / 750 / 1.000'dir (EAN-13: 290 + 05/07/10 + sıra).
 * 1.500 ve üstü hak ediş birden çok çekle verilir (1.500 = 1.000 + 500).
 * Bu yüzden kontrol "fiş başına tek çek" değil, "fişe bağlanan çeklerin
 * TOPLAMI hak edişi aşmamalı" diye yapılır.
 */

export type VoucherTier = {
  /** Alt sınır dahil. */
  min: number;
  /** Üst sınır hariç (bir sonraki kademenin min'i); son kademede null. */
  max: number | null;
  /** Hak edilen toplam çek tutarı. */
  voucher: number;
};

export const VOUCHER_TIERS: readonly VoucherTier[] = [
  { min: 5000, max: 7000, voucher: 500 },
  { min: 7000, max: 9000, voucher: 750 },
  { min: 9000, max: 14000, voucher: 1000 },
  { min: 14000, max: 17000, voucher: 1500 },
  { min: 17000, max: 20000, voucher: 1750 },
  { min: 20000, max: null, voucher: 2000 },
];

/** 1.250 kademesinin başladığı alışveriş günü (dahil). */
export const VOUCHER_TIERS_V2_FROM = "2026-11-27";

/** 27.11.2026 ve sonrası alışverişlerin tablosu. */
export const VOUCHER_TIERS_V2: readonly VoucherTier[] = [
  { min: 5000, max: 7000, voucher: 500 },
  { min: 7000, max: 9000, voucher: 750 },
  { min: 9000, max: 12500, voucher: 1000 },
  { min: 12500, max: 14500, voucher: 1250 },
  { min: 14500, max: 17000, voucher: 1500 },
  { min: 17000, max: 20000, voucher: 1750 },
  { min: 20000, max: null, voucher: 2000 },
];

/** Alışveriş gününe göre geçerli tablo; gün bilinmiyorsa eski tablo. */
export function tiersOn(purchaseIso?: string | null): readonly VoucherTier[] {
  return purchaseIso && purchaseIso >= VOUCHER_TIERS_V2_FROM ? VOUCHER_TIERS_V2 : VOUCHER_TIERS;
}

/**
 * KADEME SINIRINA TANINAN PAY (sahibi, 18.12.2026: "sınırın birkaç kuruş
 * altında kalanlar geçsin").
 *
 * Mavi etiketleri ,99 ile biter; "5.000'lik" alışveriş kasadan 4.999,95
 * çıkar. Beş çek bu yüzden kırmızıdaydı: 4.999,95 · 4.999,97 · 6.999,96 ·
 * 8.999,96 · 13.999,92. Fiş, bir kademenin alt sınırına en çok 1,00 ₺ kala
 * bitiyorsa o kademeden sayılır (4.999,00 geçer, 4.998,99 geçmez).
 */
export const VOUCHER_TIER_TOLERANCE = 1;

/** Kademe aramasında kullanılan tutar: fiş + sınır payı (kuruşa yuvarlı). */
function tierAmount(amount: number): number {
  return Math.round((amount + VOUCHER_TIER_TOLERANCE) * 100) / 100;
}

/** Basılan küpürler — hak ediş bunların toplamıyla karşılanır. */
export const VOUCHER_DENOMINATIONS = [1000, 750, 500] as const;

/** Alışveriş tutarının hak ettiği TOPLAM çek tutarı (5.000 altı → 0). */
export function entitlementFor(amount: number, purchaseIso?: string | null): number {
  return tierFor(amount, purchaseIso)?.voucher ?? 0;
}

/** Hangi kademe? (ekranda "7.000 – 9.000" diye göstermek için) */
export function tierFor(amount: number, purchaseIso?: string | null): VoucherTier | null {
  if (!Number.isFinite(amount)) return null;
  const a = tierAmount(amount);
  return tiersOn(purchaseIso).find((t) => a >= t.min && (t.max === null || a < t.max)) ?? null;
}

const fmt = (n: number) =>
  n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function tierLabel(t: VoucherTier): string {
  return t.max === null
    ? `${t.min.toLocaleString("tr-TR")} ₺ ve üzeri`
    : `${t.min.toLocaleString("tr-TR")} – ${t.max.toLocaleString("tr-TR")} ₺`;
}

/**
 * Hak edişi basılı küpürlerle böl: 1.500 → [1000, 500]. Tam bölünemezse
 * (kampanya değişirse) kalan `rest` olarak döner.
 */
export function splitIntoDenominations(total: number): { parts: number[]; rest: number } {
  const target = Math.round(total);
  // Önce TAM karşılayan en az küpürlü bölme aranır: 1.250 → [750, 500]
  // (büyükten küçüğe almak 1.000 + kalan 250 verirdi).
  const exact = (left: number, from: number): number[] | null => {
    if (left === 0) return [];
    let best: number[] | null = null;
    for (let i = from; i < VOUCHER_DENOMINATIONS.length; i++) {
      const d = VOUCHER_DENOMINATIONS[i]!;
      if (d > left) continue;
      const tail = exact(left - d, i);
      if (tail && (!best || tail.length + 1 < best.length)) best = [d, ...tail];
    }
    return best;
  };
  const found = exact(target, 0);
  if (found) return { parts: found, rest: 0 };
  const parts: number[] = [];
  let left = target;
  for (const d of VOUCHER_DENOMINATIONS) {
    while (left >= d) {
      parts.push(d);
      left -= d;
    }
  }
  return { parts, rest: left };
}

/**
 * SÜRE KURALI (sahibi, 16.11.2026):
 * 27.07.2026'dan İTİBAREN yapılan alışverişlerin çeki 1 ay geçerlidir.
 * DAHA ESKİ alışverişlerden kazanılan çekler SÜRESİZDİR — o müşterilere
 * tarih verilmemişti, sonradan süre dayatılmaz.
 */
export const VOUCHER_EXPIRY_RULE_FROM = "2026-07-27";
export const VOUCHER_VALID_MONTHS = 1;

/** Bu alışverişin çekinin süresi var mı? (27.07.2026 öncesi: yok) */
export function hasExpiry(purchaseIso: string): boolean {
  return purchaseIso >= VOUCHER_EXPIRY_RULE_FROM;
}

/**
 * Son kullanma günü: fiş tarihi + 1 ay (ay sonu taşması kırpılır).
 * 27.07.2026 öncesi alışverişlerde süre yoktur → null.
 */
export function voucherDeadline(purchaseIso: string): string | null {
  if (!hasExpiry(purchaseIso)) return null;
  return addOneMonth(purchaseIso);
}

function addOneMonth(purchaseIso: string): string {
  const [y, m, d] = purchaseIso.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + VOUCHER_VALID_MONTHS, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type VoucherCheckInput = {
  /** Mavi fişinin tutarı (SAP'tan; fotoğraftan değil). null = fiş henüz bulunamadı. */
  receipt_amount: number | null;
  /** Fişin tarihi (YYYY-MM-DD). */
  receipt_date: string | null;
  /** Fiş iade mi (SAP'ta "İade" işlem tipi). */
  receipt_refund?: boolean;
  /** Bu fişe bağlı DİĞER çeklerin toplamı (bu çek hariç). */
  other_vouchers_total: number;
  /** Kontrol edilen çekin tutarı. */
  voucher_amount: number;
  /** Çekin Derimod'da kullanıldığı gün (YYYY-MM-DD). */
  used_date: string | null;
  /** Mavi'nin o güne ait SAP dosyası sisteme geldi mi? */
  source_loaded: boolean;
};

/**
 * Okutulan fiş numarası kayıtlarda YOKSA: "böyle bir fiş yok" demeye yetecek
 * veri geldi mi, yoksa o mağazanın dosyası mı bekleniyor?
 *
 * 17.12.2026 — Derimod Lefkoşa: üç çek, Mavi'deki alışverişle AYNI GÜN
 * kullanıldı. Mavi Lefkoşa'nın o günkü bayi dosyası ertesi sabah geldi, ama
 * çekler okutulduğu an "bu numara Mavi kayıtlarında yok" diye kırmızıya
 * düşmüştü: eski ölçü "son üç günde HERHANGİ bir mağazadan fiş geldi mi" idi,
 * başka mağazaların dosyası her gün geldiği için hep "geldi" çıkıyordu.
 *
 * Yeni ölçü: fişin mağazası numaranın başındadır (94xx). O mağazanın
 * kayıtlı en yeni fişi çekin kullanıldığı günden ESKİYSE dosya bekleniyor
 * demektir. Numara Fatura No biçiminde değilse beklenecek dosya yoktur.
 */
export function missingReceiptJudgeable(a: {
  /** Fatura No'nun başındaki mağaza kodu; biçim uymuyorsa null. */
  store_code: string | null;
  /** Çekin Derimod'da kullanıldığı gün (YYYY-MM-DD). */
  used_date: string | null;
  /** O Mavi mağazasının kayıtlı en yeni fiş günü (YYYY-MM-DD); hiç yoksa null. */
  store_latest_receipt_date: string | null;
}): boolean {
  if (!a.store_code) return true;
  if (!a.store_latest_receipt_date) return false;
  if (!a.used_date) return true;
  return a.store_latest_receipt_date >= a.used_date;
}

export type VoucherCheckResult = {
  status: "ok" | "pending" | "fail";
  /** Kullanıcıya gösterilecek kısa sebepler; "ok" iken boş. */
  reasons: string[];
  entitlement: number;
  tier: VoucherTier | null;
  /** Son kullanma günü; 27.07.2026 öncesi alışverişte null (süresiz). */
  deadline: string | null;
  /** Bu çek süresiz mi (eski kampanya)? */
  unlimited: boolean;
};

/**
 * Tek bir çeki denetler. Satışı ENGELLEMEZ — sonradan yapılan kontroldür.
 * "pending": Mavi dosyası henüz gelmediği için karar verilemiyor.
 */
export function checkVoucher(a: VoucherCheckInput): VoucherCheckResult {
  const tier = a.receipt_amount == null ? null : tierFor(a.receipt_amount, a.receipt_date);
  const entitlement = a.receipt_amount == null ? 0 : entitlementFor(a.receipt_amount, a.receipt_date);
  const deadline = a.receipt_date ? voucherDeadline(a.receipt_date) : null;
  const reasons: string[] = [];

  if (a.receipt_amount == null) {
    return a.source_loaded
      ? {
          status: "fail",
          // "Sahte" denmez (18.11.2026): Mağusa'da gerçek bir fiş, kutuda kalan
          // eski rakamların arkasına okutulduğu için bulunamamıştı. Önce
          // numaranın doğru girildiğinden emin olunur; karar yöneticide.
          reasons: [
            "Bu numara Mavi kayıtlarında yok. Kutuyu boşaltıp fişin altındaki barkodu bir kez okutun ya da fişin üstündeki 16 haneli Fatura No'yu elle yazın. Numara doğruysa yönetici kontrol eder.",
          ],
          entitlement: 0,
          tier: null,
          deadline: null,
          unlimited: false,
        }
      : {
          status: "pending",
          reasons: ["Mavi'nin o güne ait bayi dosyası henüz yüklenmedi; dosya gelince kendiliğinden kontrol edilecek."],
          entitlement: 0,
          tier: null,
          deadline: null,
          unlimited: false,
        };
  }

  if (a.receipt_refund) reasons.push("Bu fiş SAP'ta iade olarak görünüyor.");
  if (entitlement === 0) {
    reasons.push(`Fiş ${fmt(a.receipt_amount)} ₺ — 5.000 ₺ altı, çek hak edilmiyor.`);
  } else {
    const used = a.other_vouchers_total + a.voucher_amount;
    if (used > entitlement + 0.005) {
      reasons.push(
        a.other_vouchers_total > 0
          ? `Bu fişe bağlı çekler ${fmt(used)} ₺ oldu; hak ediş ${fmt(entitlement)} ₺ (${fmt(a.other_vouchers_total)} ₺ zaten bağlıydı).`
          : `Çek ${fmt(a.voucher_amount)} ₺ ama bu fişin hak edişi ${fmt(entitlement)} ₺.`
      );
    }
  }
  if (a.used_date && deadline && a.used_date > deadline) {
    reasons.push(`Çek ${a.used_date.split("-").reverse().join(".")}'de kullanılmış; son gün ${deadline.split("-").reverse().join(".")} idi.`);
  }
  if (a.receipt_date && a.used_date && a.used_date < a.receipt_date) {
    reasons.push("Çek, fişin tarihinden ÖNCE kullanılmış.");
  }

  return {
    status: reasons.length ? "fail" : "ok",
    reasons,
    entitlement,
    tier,
    deadline,
    unlimited: a.receipt_date ? !hasExpiry(a.receipt_date) : false,
  };
}

/**
 * ÇEK BARKODU — EAN-13: `290` + küpür(05/07/10) + 7 hane sıra + kontrol hanesi.
 * Örn 500 ₺ #1 = 2900500000013. Nebim'e bu numara SerialNumber olarak yüklendi,
 * yani okutulan barkod çekin kimliğidir.
 */
export const VOUCHER_BARCODE_PREFIX = "290";

const DENOM_BY_CODE: Record<string, number> = { "05": 500, "07": 750, "10": 1000 };

/** EAN-13 kontrol hanesi doğru mu? */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

export type ParsedVoucherBarcode =
  | { ok: true; barcode: string; amount: number; sequence: string }
  | { ok: false; reason: string };

/** Okutulan barkodu çöz: küpür ve sıra numarası. Boşluklar temizlenir. */
export function parseVoucherBarcode(raw: string): ParsedVoucherBarcode {
  let code = (raw ?? "").replace(/\D/g, "");
  // Kutuda eski yazı kalmışken okutulan barkod arkaya eklenir; geçerli bir
  // çek barkoduyla bitiyorsa SON okutulan 13 hane alınır (18.11.2026).
  if (code.length > 13) {
    const tail = code.slice(-13);
    if (tail.startsWith(VOUCHER_BARCODE_PREFIX) && isValidEan13(tail)) code = tail;
  }
  if (code.length !== 13) return { ok: false, reason: "Barkod 13 haneli olmalı (EAN-13)." };
  if (!code.startsWith(VOUCHER_BARCODE_PREFIX)) {
    return { ok: false, reason: "Bu bir Derimod hediye çeki barkodu değil (290 ile başlamalı)." };
  }
  if (!isValidEan13(code)) return { ok: false, reason: "Barkodun kontrol hanesi tutmuyor — yanlış okunmuş olabilir." };
  const amount = DENOM_BY_CODE[code.slice(3, 5)];
  if (!amount) return { ok: false, reason: "Barkoddaki küpür tanınmadı (05 / 07 / 10 bekleniyor)." };
  return { ok: true, barcode: code, amount, sequence: code.slice(5, 12) };
}
