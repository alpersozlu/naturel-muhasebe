import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { ExpenseCategory, PrismaClient } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { buildUploadPath, deleteFromStorage, downloadFromStorage, uploadBufferToStorage } from "@/server/services/storage";
import { reconcileExpenseAmount } from "@/server/services/ocr/expense-amount";
import { parseExpense } from "@/server/services/ocr/parsers/expense";
import { resolveDocumentDate } from "@/server/services/ocr/resolve-doc-date";
import { convertToTRY } from "@/server/services/fx/kktcmb";
import { categorizeExpense } from "@/lib/masraf/categorize";
import { printedRateFromText, tryAtRate } from "@/lib/masraf/printed-rate";
import { matchInvoiceToExpenses, sameInvoice, type ExpenseCandidate, type InvoiceLike } from "./invoice-match";

/**
 * SAHİBİNİN FATURA FOTOĞRAFLARI (Faz 7, 19.10.2026)
 *
 * Akış: yükle (storage + satır, ocr_status=pending) → oku (OCR: satıcı, tarih,
 * belge no, tutar, KDV, kategori) → eşleştir (mağazanın yüklediği Expense ile)
 * → sınıfla: store (mağaza faturası, kasada sayıldı) | company (şirket faturası,
 * ÷7) | duplicate (aynı faturanın ikinci fotoğrafı) | excluded (yönetici çıkardı).
 *
 * Yönetici kararı (decided_by dolu) otomatik yeniden eşleştirmede EZİLMEZ.
 */

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

const AY_PARSE: [RegExp, number][] = [
  [/ocak/i, 1], [/[şs]ubat/i, 2], [/mart/i, 3], [/nisan/i, 4], [/may[ıi]s/i, 5], [/haziran/i, 6],
  [/temmuz/i, 7], [/a[ğg]ustos/i, 8], [/eyl[üu]l/i, 9], [/ekim/i, 10], [/kas[ıi]m/i, 11], [/aral[ıi]k/i, 12],
];
export function monthFromText(text: string | null | undefined): number | null {
  if (!text) return null;
  for (const [re, m] of AY_PARSE) if (re.test(text)) return m;
  return null;
}

export type StoredFile = { name: string; mime_type: string; base64: string };

export const INVOICE_PREFIX = "masraf-invoices/";

/** Fatura fotoğrafının depodaki yeri. */
export function invoicePhotoPath(year: number, month: number, mime: string) {
  return `${INVOICE_PREFIX}${year}-${String(month).padStart(2, "0")}/${randomUUID()}.${EXT[mime] ?? "bin"}`;
}

type RegisterResult = { kind: "created" | "linked"; id: string } | { kind: "skipped"; reason: string };

/**
 * Tek dosyayı MasrafInvoice satırına yazar. Aynı dosya (SHA-256) ikinci kez
 * alınmaz. Mağaza AYNI dosyayı "Yükle ve Analiz Et"te yüklediyse OCR'a gerek
 * yok: doğrudan o masraf kaydına bağlanır (mağaza faturası).
 *
 * `path` doluysa dosya tarayıcıdan DOĞRUDAN depoya yüklenmiştir (Vercel'in
 * ~4,5 MB istek sınırına takılmasın diye, 18.11.2026) — tekrar yüklenmez;
 * mükerrer ya da bozuksa depodan silinir.
 */
async function registerInvoiceBuffer(
  prisma: PrismaClient,
  f: { name: string; mime_type: string; buffer: Buffer; path?: string },
  by: string,
  year: number,
  month: number
): Promise<RegisterResult> {
  const { buffer } = f;
  const dropUploaded = async () => {
    if (f.path) await deleteFromStorage(f.path).catch(() => undefined);
  };
  if (buffer.length < 1000) {
    await dropUploaded();
    return { kind: "skipped", reason: "boş / bozuk dosya" };
  }
  const hash = createHash("sha256").update(buffer).digest("hex");
  const dup = await prisma.masrafInvoice.findUnique({ where: { file_hash: hash } });
  if (dup) {
    await dropUploaded();
    if (dup.deleted_at) {
      await prisma.masrafInvoice.update({ where: { id: dup.id }, data: { deleted_at: null, period_year: year, period_month: month } });
      return { kind: "created", id: dup.id };
    }
    return { kind: "skipped", reason: `zaten yüklü${dup.vendor ? ` (${dup.vendor})` : ""}` };
  }
  let path = f.path;
  if (!path) {
    path = invoicePhotoPath(year, month, f.mime_type);
    await uploadBufferToStorage({ path, buffer, mimeType: f.mime_type });
  }

  // Mağaza aynı dosyayı yüklemiş mi? (birebir aynı fotoğraf — WhatsApp'tan gelen)
  const sameUpload = await prisma.upload.findFirst({
    where: { file_hash: hash, type: "expense", status: { not: "failed" } },
    select: { expense: { select: { id: true, vendor: true, document_no: true, expense_date: true, amount_try: true, amount: true, currency: true, category: true, description: true, vat_rate: true } } },
  });
  const ex = sameUpload?.expense ?? null;
  const row = await prisma.masrafInvoice.create({
    data: {
      period_year: year,
      period_month: month,
      storage_path: path,
      mime_type: f.mime_type,
      file_hash: hash,
      file_size_bytes: buffer.length,
      source_name: f.name,
      uploaded_by: by,
      ...(ex
        ? {
            ocr_status: "done",
            vendor: ex.vendor,
            document_no: ex.document_no,
            expense_date: ex.expense_date,
            amount_original: ex.amount,
            currency: ex.currency,
            amount_try: ex.amount_try,
            vat_rate: ex.vat_rate,
            description: ex.description,
            ocr_category: ex.category,
            category: categorizeExpense({ category: ex.category, vendor: ex.vendor, description: ex.description }).category,
            auto_category: categorizeExpense({ category: ex.category, vendor: ex.vendor, description: ex.description }).category,
            classification: "store",
            matched_expense_id: ex.id,
            match_method: "file_hash",
            match_score: 1,
          }
        : {}),
    },
  });
  return { kind: ex ? "linked" : "created", id: row.id };
}

async function collect(names: string[], run: (i: number) => Promise<RegisterResult>) {
  const created: string[] = [];
  const linked: string[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (let i = 0; i < names.length; i++) {
    const r = await run(i);
    if (r.kind === "skipped") skipped.push({ name: names[i]!, reason: r.reason });
    else (r.kind === "linked" ? linked : created).push(r.id);
  }
  return { created, linked, skipped };
}

/** base64 ile gelen dosyaları kaydeder (küçük dosyalar; eski yol). */
export async function storeInvoiceFiles(prisma: PrismaClient, files: StoredFile[], by: string, year: number, month: number) {
  return collect(
    files.map((f) => f.name),
    (i) => registerInvoiceBuffer(prisma, { name: files[i]!.name, mime_type: files[i]!.mime_type, buffer: Buffer.from(files[i]!.base64, "base64") }, by, year, month)
  );
}

/** Tarayıcının doğrudan depoya yüklediği dosyayı kaydeder. */
export async function registerUploadedInvoice(
  prisma: PrismaClient,
  f: { name: string; mime_type: string; path: string },
  by: string,
  year: number,
  month: number
) {
  return collect([f.name], async () => {
    const buffer = await downloadFromStorage(f.path);
    return registerInvoiceBuffer(prisma, { ...f, buffer }, by, year, month);
  });
}

/** Eşleştirme adayları: aynı tutar, ±3 gün (tarih yoksa seçilen ay ±1 ay). */
async function loadCandidates(prisma: PrismaClient, inv: { expense_date: Date | null; amount_try: number | null; period_year: number; period_month: number }): Promise<ExpenseCandidate[]> {
  if (inv.amount_try == null) return [];
  const from = inv.expense_date ? new Date(inv.expense_date.getTime() - 3 * DAY) : new Date(Date.UTC(inv.period_year, inv.period_month - 2, 1));
  const to = inv.expense_date ? new Date(inv.expense_date.getTime() + 3 * DAY) : new Date(Date.UTC(inv.period_year, inv.period_month + 1, 1));
  const rows = await prisma.expense.findMany({
    where: { expense_date: { gte: from, lte: to }, amount_try: { gte: inv.amount_try - 0.02, lte: inv.amount_try + 0.02 } },
    select: {
      id: true, vendor: true, document_no: true, expense_date: true, amount_try: true,
      upload: { select: { file_hash: true } },
      daily_record: { select: { store: { select: { name: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    store_name: r.daily_record.store.name,
    file_hash: r.upload?.file_hash ?? null,
    vendor: r.vendor,
    document_no: r.document_no && r.document_no !== "?" ? r.document_no : null,
    expense_date: iso(r.expense_date),
    amount_try: Number(r.amount_try),
  }));
}

type InvRow = NonNullable<Awaited<ReturnType<PrismaClient["masrafInvoice"]["findUnique"]>>>;

function toLike(r: InvRow): InvoiceLike {
  return { file_hash: r.file_hash, vendor: r.vendor, document_no: r.document_no, expense_date: r.expense_date ? iso(r.expense_date) : null, amount_try: r.amount_try == null ? null : Number(r.amount_try) };
}

/**
 * Bir faturayı mağaza kayıtları ve diğer fotoğraflarla eşleştirip sınıflar.
 * Yönetici kararı varsa (decided_by) ve force değilse dokunmaz.
 */
export async function classifyInvoice(prisma: PrismaClient, id: string, opts: { force?: boolean } = {}) {
  const inv = await prisma.masrafInvoice.findUniqueOrThrow({ where: { id } });
  if (inv.ocr_status !== "done" || inv.deleted_at) return inv;
  if (inv.decided_by && !opts.force) return inv;
  const like = toLike(inv);

  // 1) aynı faturanın başka fotoğrafı (önce yüklenen esas)
  const siblings = await prisma.masrafInvoice.findMany({
    where: { id: { not: inv.id }, deleted_at: null, ocr_status: "done", period_year: inv.period_year, classification: { in: ["store", "company"] }, uploaded_at: { lt: inv.uploaded_at } },
  });
  const twin = siblings.find((s) => sameInvoice(like, toLike(s)));
  if (twin) {
    return prisma.masrafInvoice.update({
      where: { id },
      data: { classification: "duplicate", duplicate_of_id: twin.id, matched_expense_id: null, match_method: null, match_score: null, decided_by: null },
    });
  }

  // 2) mağazanın yüklediği masraf kaydı
  const candidates = await loadCandidates(prisma, { expense_date: inv.expense_date, amount_try: like.amount_try, period_year: inv.period_year, period_month: inv.period_month });
  // başka bir fotoğrafa zaten bağlı kayıtlar bu fotoğrafla eşleşemez (ikinci fotoğraf = mükerrer)
  const taken = new Set(
    (await prisma.masrafInvoice.findMany({ where: { id: { not: inv.id }, deleted_at: null, matched_expense_id: { in: candidates.map((c) => c.id) } }, select: { matched_expense_id: true, id: true } })).map((t) => t.matched_expense_id!)
  );
  const free = candidates.filter((c) => !taken.has(c.id));
  const m = matchInvoiceToExpenses(like, free);
  if (m) {
    return prisma.masrafInvoice.update({
      where: { id },
      data: { classification: "store", matched_expense_id: m.expense.id, match_method: m.method, match_score: m.score, duplicate_of_id: null, decided_by: null },
    });
  }
  const takenMatch = matchInvoiceToExpenses(like, candidates.filter((c) => taken.has(c.id)));
  if (takenMatch) {
    const owner = await prisma.masrafInvoice.findFirst({ where: { matched_expense_id: takenMatch.expense.id, deleted_at: null, id: { not: inv.id } }, select: { id: true } });
    return prisma.masrafInvoice.update({
      where: { id },
      data: { classification: "duplicate", duplicate_of_id: owner?.id ?? null, matched_expense_id: null, match_method: null, match_score: null, decided_by: null },
    });
  }
  // 3) hiçbiri → şirket faturası
  return prisma.masrafInvoice.update({
    where: { id },
    data: { classification: "company", matched_expense_id: null, match_method: null, match_score: null, duplicate_of_id: null, decided_by: null },
  });
}

/** OCR + kategori + eşleştirme (istemci fotoğrafları tek tek okutur; Vercel 60 s). */
export async function readInvoice(prisma: PrismaClient, id: string) {
  const inv = await prisma.masrafInvoice.findUniqueOrThrow({ where: { id } });
  try {
    const buf = await downloadFromStorage(inv.storage_path);
    let { raw, parsed } = await parseExpense({ buffer: buf, mimeType: inv.mime_type });
    // Kırpma desenli zemini kâğıt sanabilir (19.11.2026, mermer desenli klasör):
    // reddedilen ya da tutarı okunamayan fotoğraf bir kez karenin tamamıyla okunur.
    if ((!parsed.is_expense || parsed.amount == null) && inv.mime_type !== "application/pdf") {
      const second = await parseExpense({ buffer: buf, mimeType: inv.mime_type, wholeFrame: true });
      if (second.parsed.is_expense && second.parsed.amount != null) ({ raw, parsed } = second);
    }
    if (!parsed.is_expense) {
      return prisma.masrafInvoice.update({ where: { id }, data: { ocr_status: "failed", ocr_error: parsed.rejection_reason ?? "Bu bir fatura/makbuz gibi görünmüyor", ocr_json: raw as object } });
    }
    // Mağaza yüklemesindeki tutar uzlaştırması burada da (27.11.2026): yazıyla
    // tutar, kalem / ara / genel toplam karşılaştırılır; çelişkide gözden geçir.
    const rec = reconcileExpenseAmount(parsed);
    if (rec.amount != null) parsed.amount = rec.amount;
    if (parsed.amount == null) {
      return prisma.masrafInvoice.update({ where: { id }, data: { ocr_status: "failed", ocr_error: "Faturadan tutar okunamadı — fotoğrafı daha yakından, düz çekin", ocr_json: raw as object } });
    }
    const dateIso = resolveDocumentDate({ raw: parsed.expense_date_raw, modelIso: parsed.expense_date, expectedIso: null }).iso;
    const fx = await convertToTRY(parsed.amount, parsed.currency, dateIso ? utc(dateIso) : new Date());
    const cat = categorizeExpense({ category: parsed.category, vendor: parsed.vendor, description: parsed.description });
    const belongs = cat.category === "KIRA" ? monthFromText(parsed.description) ?? monthFromText(parsed.vendor) : null;
    // KİRA: faturanın üstünde yazan kur geçerli (günün kuru yalnız yazı yoksa).
    const printed = cat.category === "KIRA" && fx.converted && fx.rate !== 1 ? printedRateFromText(parsed.description, fx.rate) : null;
    const rate = printed ?? fx.rate;
    const amountTry = printed != null ? tryAtRate(parsed.amount, printed) : Math.round(fx.amountTRY * 100) / 100;
    await prisma.masrafInvoice.update({
      where: { id },
      data: {
        ocr_status: "done",
        ocr_error: !fx.converted ? `${parsed.currency} kuru bulunamadı — TL tutarı elle gir` : rec.needs_review ? rec.note : null,
        ocr_json: raw as object,
        vendor: parsed.vendor,
        document_no: parsed.document_no ?? null,
        expense_date: dateIso ? utc(dateIso) : null,
        amount_original: parsed.amount,
        currency: parsed.currency,
        fx_rate: fx.converted && fx.rate !== 1 ? rate : null,
        amount_try: fx.converted ? amountTry : null,
        vat_rate: parsed.vat_rate,
        description: parsed.description,
        ocr_category: parsed.category,
        category: cat.category,
        auto_category: cat.category,
        needs_review: cat.needsReview || !dateIso || !fx.converted || rec.needs_review,
        belongs_month: belongs,
      },
    });
    return classifyInvoice(prisma, id);
  } catch (e) {
    return prisma.masrafInvoice.update({ where: { id }, data: { ocr_status: "failed", ocr_error: e instanceof Error ? e.message : String(e) } });
  }
}

/** Ayın tüm otomatik kararlı fotoğraflarını yeniden eşleştirir (mağaza sonradan yüklediyse). */
export async function rematchMonth(prisma: PrismaClient, year: number, month: number): Promise<{ checked: number; changed: number }> {
  const rows = await prisma.masrafInvoice.findMany({
    where: { period_year: year, period_month: month, deleted_at: null, ocr_status: "done", decided_by: null },
    select: { id: true, classification: true, matched_expense_id: true },
    orderBy: { uploaded_at: "asc" },
  });
  let changed = 0;
  for (const r of rows) {
    const after = await classifyInvoice(prisma, r.id);
    if (after.classification !== r.classification || after.matched_expense_id !== r.matched_expense_id) changed += 1;
  }
  return { checked: rows.length, changed };
}

/**
 * Mağaza yeni bir masraf fişi yükledi: sahibinin daha önce "şirket faturası"
 * saydığı bir fotoğraf aslında bu fiş olabilir → yeniden eşleştir. process-upload
 * sonundan çağrılır; hata yüklemeyi bozmaz.
 */
export async function relinkInvoicesForExpense(prisma: PrismaClient, expenseId: string): Promise<void> {
  try {
    const ex = await prisma.expense.findUnique({ where: { id: expenseId }, select: { expense_date: true, amount_try: true } });
    if (!ex) return;
    const amt = Number(ex.amount_try);
    const cands = await prisma.masrafInvoice.findMany({
      where: {
        deleted_at: null,
        ocr_status: "done",
        decided_by: null,
        classification: { in: ["company", "pending"] },
        amount_try: { gte: amt - 0.02, lte: amt + 0.02 },
        OR: [
          { expense_date: { gte: new Date(ex.expense_date.getTime() - 3 * DAY), lte: new Date(ex.expense_date.getTime() + 3 * DAY) } },
          { expense_date: null, period_year: ex.expense_date.getUTCFullYear() },
        ],
      },
      select: { id: true },
    });
    for (const c of cands) await classifyInvoice(prisma, c.id);
  } catch (e) {
    console.error("[masraf] relinkInvoicesForExpense failed", e instanceof Error ? e.message : e);
  }
}

/**
 * FATURAYI MAĞAZANIN KASA MASRAFINA YAZ (sahibi, 15.12.2026 — Mavi Güzelyurt
 * 22–26.11.2026: mağaza teknik aksaklıkta günleri yükleyemedi; faturalar
 * sahibinin fotoğrafları arasındaydı ve günlük Excel'inde o günün masrafı olarak
 * yazılıydı). Mağaza faturayı kendisi yüklemiş gibi kayıt açılır: Upload (tür
 * expense, dosya = fotoğrafın JPEG kopyası, "Elle giriş") + Expense; fotoğraf
 * "mağaza faturası" olur ve ÷7'den çıkar; gün doğrulaması yeniden hesaplanır.
 * Kilitli güne yazmaz — önce kilit açılır.
 */
export async function bookInvoiceToStore(
  prisma: PrismaClient,
  opts: { invoiceId: string; storeId: string; date: string; category: ExpenseCategory; userId: string; userName: string }
): Promise<{ id: string; expense_id: string; upload_id: string; daily_record_id: string }> {
  const inv = await prisma.masrafInvoice.findUnique({ where: { id: opts.invoiceId } });
  if (!inv || inv.deleted_at) throw new TRPCError({ code: "NOT_FOUND", message: "Fatura fotoğrafı bulunamadı." });
  if (inv.matched_expense_id) throw new TRPCError({ code: "CONFLICT", message: "Bu fatura zaten bir mağaza masrafına bağlı." });
  if (inv.amount_try == null || Number(inv.amount_try) <= 0) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Faturanın tutarı okunmamış — önce tutarı düzeltin." });
  }
  const { getOrCreateDailyRecord } = await import("@/server/services/daily-record");
  const dr = await getOrCreateDailyRecord(prisma, opts.storeId, opts.date);
  if (dr.status === "locked") throw new TRPCError({ code: "BAD_REQUEST", message: "Gün kilitli — önce kilidi açın." });

  const amountTry = Number(inv.amount_try);
  const expenseDate = inv.expense_date ?? utc(opts.date);
  const same = await prisma.expense.findFirst({
    where: { daily_record: { store_id: opts.storeId }, expense_date: expenseDate, amount_try: inv.amount_try, ...(inv.document_no ? { document_no: inv.document_no } : {}) },
    select: { id: true },
  });
  if (same) throw new TRPCError({ code: "CONFLICT", message: "Bu mağazada aynı tarih ve tutarda bir masraf zaten var — onu bağlayın." });

  // Fotoğrafın kopyası: mağaza ekranı HEIC gösteremez → JPEG. PDF olduğu gibi kalır.
  let buffer = await downloadFromStorage(inv.storage_path);
  let mimeType = inv.mime_type;
  if (mimeType !== "application/pdf") {
    if (mimeType === "image/heic" || mimeType === "image/heif") {
      const { default: convertHeic } = await import("heic-convert");
      buffer = Buffer.from(await convertHeic({ buffer: buffer as unknown as ArrayBufferLike, format: "JPEG", quality: 0.92 }));
    }
    const { default: sharp } = await import("sharp");
    buffer = await sharp(buffer).rotate().resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    mimeType = "image/jpeg";
  }
  const path = buildUploadPath({ storeId: opts.storeId, dailyRecordId: dr.id, type: "expense", mimeType });
  await uploadBufferToStorage({ path, buffer, mimeType });

  const amount = inv.amount_original != null ? Number(inv.amount_original) : amountTry;
  const vat = inv.vat_rate != null ? Number(inv.vat_rate) : null;
  const upload = await prisma.upload.create({
    data: {
      daily_record_id: dr.id,
      type: "expense",
      file_url: path,
      file_hash: createHash("sha256").update(buffer).digest("hex"),
      mime_type: mimeType,
      file_size_bytes: buffer.length,
      uploaded_by: opts.userId,
      status: "confirmed",
      user_meta_json: {
        expense_category: opts.category,
        manual_expense: true,
        masraf_invoice_id: inv.id,
        reason: "Sahibinin fatura fotoğrafından mağazanın masrafına yazıldı (mağaza yükleyemedi)",
        entered_by: opts.userId,
        entered_by_name: opts.userName,
      },
      parsed_data_json: {
        is_expense: true,
        vendor: inv.vendor,
        document_no: inv.document_no,
        expense_date: iso(expenseDate),
        amount,
        currency: inv.currency,
        category: opts.category,
        description: inv.description,
        vat_rate: vat,
        vat_included: true,
        manual: true,
      },
      expense: {
        create: {
          daily_record_id: dr.id,
          category: opts.category,
          vendor: inv.vendor,
          document_no: inv.document_no,
          amount,
          currency: inv.currency,
          amount_try: amountTry,
          fx_rate_used: inv.fx_rate != null ? Number(Number(inv.fx_rate).toFixed(4)) : null,
          expense_date: expenseDate,
          description: inv.description,
          vat_rate: vat,
          user_corrected: true,
        },
      },
    },
    include: { expense: { select: { id: true } } },
  });
  const expenseId = upload.expense!.id;
  await prisma.masrafInvoice.update({
    where: { id: inv.id },
    data: { classification: "store", matched_expense_id: expenseId, match_method: "manual", match_score: 1, duplicate_of_id: null, decided_by: opts.userId, ocr_status: "done", ocr_error: null },
  });
  const { computeDay, persistVerification } = await import("@/server/services/verification/compute");
  await persistVerification(prisma, dr.id, await computeDay(prisma, dr.id));
  return { id: inv.id, expense_id: expenseId, upload_id: upload.id, daily_record_id: dr.id };
}
