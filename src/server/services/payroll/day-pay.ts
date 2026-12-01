import "server-only";
import type { PrismaClient } from "@prisma/client";
import { isoDate } from "./period";
import { dayPaidBase, dayRate, workedDaysInPeriod } from "./rules";

/**
 * KASADAN PERSONEL ÖDEMESİ — çalışılan gün (sahibi, 28.11.2026).
 *
 * "Bazen personel alırız, 1 hafta çalışır istifa eder … mağazalar kasadan
 * nakit öder. Yükle ve Analiz'de çalıştığı gün sayısını ve verdiği miktarı
 * girsin, Maaşlar'a otomatik ödendi olarak düşsün."
 *
 * Mağazanın girdiği her ödeme `CashAdvance` (kategori Maaş) olarak kasada
 * nakit çıkışı sayılır ve `worked_days` taşır. Bu dosya o ayın bordro satırını
 * kişinin o ay kasadan ödenen GÜNLERİNİN TOPLAMINA göre yazar:
 *   hak ediş = Σ gün × (aylık baz ÷ 26)   — brüt asgari 70.893 → 2.726,65/gün
 * Ödemenin kendisi `linkCashAdvanceToPayroll` ile satıra "nakit ödendi" düşer;
 * böylece doğru ödendiyse kalan 0, eksik/fazla ödendiyse fark Maaşlar'da görünür.
 *
 * Kapalı döneme dokunulmaz. Günle ödenen (paid_by_day) kişide maaş tabanı 0
 * kalır, gün ücreti Ödeme 2'de hesaplanır — orada yalnız gün yazılır.
 */

const TAG = "Kasadan günlük ödeme:";
const money = (n: number) =>
  n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDays = (n: number) => n.toLocaleString("tr-TR", { maximumFractionDigits: 2 });

/** Satır notundaki eski "Kasadan günlük ödeme" parçasını yenisiyle değiştirir; diğer notlar kalır. */
export function mergeDayPayNote(prev: string | null, next: string | null): string | null {
  const kept = (prev ?? "")
    .split(" · ")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith(TAG));
  if (next) kept.push(next);
  return kept.length ? kept.join(" · ") : null;
}

export function dayPayNote(days: number, monthlyBase: number): string {
  return `${TAG} ${fmtDays(days)} gün × ${money(dayRate(monthlyBase))} (baz ${money(monthlyBase)} ÷ 26) = ${money(
    dayPaidBase(monthlyBase, days)
  )} ₺ (Yükle ve Analiz).`;
}

/**
 * ÖNCEKİ AYIN GÜNLÜK ÜCRETİ SONRAKİ AY ÖDENİRSE (sahibi, 01.12.2026 — Kanem,
 * Derimod Mağusa: 24–30 Kasım çalıştı, parası Aralık'ın ilk günlerinde zarftan
 * ödenecek): ödeme, kasa gününün ayına değil BORCUN OLDUĞU aya yazılır.
 * Hedef = kişinin ödeme ayından ÖNCEKİ açık dönemlerinde, gün üzerinden
 * yazılmış (worked_days dolu) ve maaşı henüz kapanmamış EN ESKİ satırı.
 * Tam ay çalışan kişinin satırına (worked_days boş) asla yönlenmez.
 */
export async function dayPayTargetLine(
  prisma: PrismaClient,
  employeeId: string,
  payDate: Date
): Promise<{ line_id: string; period_id: string; year: number; month: number; remaining: number; days: number } | null> {
  const y = payDate.getUTCFullYear();
  const m = payDate.getUTCMonth() + 1;
  const lines = await prisma.payrollLine.findMany({
    where: {
      employee_id: employeeId,
      worked_days: { not: null },
      base_salary: { gt: 0 },
      period: { status: "open", OR: [{ year: { lt: y } }, { year: y, month: { lt: m } }] },
    },
    include: {
      period: { select: { id: true, year: true, month: true } },
      entries: { where: { voided_at: null, kind: { in: ["payment", "advance"] } }, select: { amount: true } },
    },
  });
  lines.sort((a, b) => a.period.year * 100 + a.period.month - (b.period.year * 100 + b.period.month));
  for (const l of lines) {
    const paid = l.entries.reduce((s, e) => s + Number(e.amount), 0);
    const remaining = Math.round((Number(l.base_salary) - paid) * 100) / 100;
    if (remaining > 0.5) {
      return { line_id: l.id, period_id: l.period.id, year: l.period.year, month: l.period.month, remaining, days: Number(l.worked_days) };
    }
  }
  return null;
}

/**
 * Bir dönemin satırına sayılan kasadan günlük ödemeler: bordro kaydı BU döneme
 * bağlı olanlar + bu ayın tarihini taşıyıp henüz hiçbir döneme bağlanmamışlar.
 */
export async function dayPayDaysForPeriod(
  prisma: PrismaClient,
  employeeId: string,
  period: { id: string; year: number; month: number }
): Promise<number> {
  const pays = await prisma.cashAdvance.findMany({
    where: { payroll_employee_id: employeeId, worked_days: { not: null } },
    select: { id: true, worked_days: true, daily_record: { select: { date: true } } },
  });
  if (pays.length === 0) return 0;
  const links = new Map(
    (
      await prisma.payrollEntry.findMany({
        where: { cash_advance_id: { in: pays.map((p) => p.id) } },
        select: { cash_advance_id: true, period_id: true },
      })
    ).map((e) => [e.cash_advance_id!, e.period_id])
  );
  let days = 0;
  for (const p of pays) {
    const linked = links.get(p.id);
    const d = p.daily_record.date;
    const here = linked ? linked === period.id : d.getUTCFullYear() === period.year && d.getUTCMonth() + 1 === period.month;
    if (here) days += Number(p.worked_days ?? 0);
  }
  return Math.round(days * 100) / 100;
}

export type DayPaySettle =
  | { state: "applied"; days: number; amount: number }
  | { state: "reverted" }
  | { state: "skipped"; reason: "no_period" | "closed" | "no_line" };

/**
 * Kişinin o ayki satırını kasadan ödenen günlerin toplamına göre yeniden yazar.
 * Hiç günlük ödeme kalmadıysa (silindiyse) satır dönemin olağan hesabına döner
 * (giriş/çıkış tarihine göre kısmi ay ya da tam ay — ensureLines ile aynı).
 */
export async function settleDayPayLine(
  prisma: PrismaClient,
  employeeId: string,
  year: number,
  month: number
): Promise<DayPaySettle> {
  const period = await prisma.payrollPeriod.findUnique({ where: { year_month: { year, month } } });
  if (!period) return { state: "skipped", reason: "no_period" };
  if (period.status !== "open") return { state: "skipped", reason: "closed" };
  const line = await prisma.payrollLine.findUnique({
    where: { period_id_employee_id: { period_id: period.id, employee_id: employeeId } },
    include: { employee: true },
  });
  if (!line) return { state: "skipped", reason: "no_line" };

  const days = await dayPayDaysForPeriod(prisma, employeeId, { id: period.id, year, month });
  const e = line.employee;
  const base = Number(e.base_salary);

  if (days > 0) {
    const computed = dayPaidBase(base, days);
    // Satır zaten aynı güne göre yazılmış ve tutar sahibi tarafından yuvarlanmışsa
    // (16.359,90 → 16.360,00) yuvarlama korunur; yoksa ödeme 10 kuruş fazla görünür.
    const keepRounded =
      !e.paid_by_day && line.worked_days != null && Math.abs(Number(line.worked_days) - days) < 0.005 && Math.abs(Number(line.base_salary) - computed) <= 1;
    const amount = keepRounded ? Number(line.base_salary) : computed;
    await prisma.payrollLine.update({
      where: { id: line.id },
      data: {
        worked_days: days,
        ...(e.paid_by_day ? {} : { base_salary: amount }),
        note: mergeDayPayNote(line.note, dayPayNote(days, base)),
      },
    });
    return { state: "applied", days, amount };
  }

  // Günlük ödeme kalmadı: dönemin olağan satırına dön.
  if (!(line.note ?? "").includes(TAG)) return { state: "reverted" };
  const partial = e.paid_by_day
    ? null
    : workedDaysInPeriod(year, month, e.start_date ? isoDate(e.start_date) : null, e.end_date ? isoDate(e.end_date) : null);
  const plain = e.paid_by_day ? 0 : partial != null ? dayPaidBase(base, partial) : base;
  // Sahibinin yuvarladığı tutar (aynı gün, ≤ 1 ₺ fark) geri dönüşte de korunur.
  const keep =
    !e.paid_by_day && partial != null && line.worked_days != null && Math.abs(Number(line.worked_days) - partial) < 0.005 && Math.abs(Number(line.base_salary) - plain) <= 1;
  await prisma.payrollLine.update({
    where: { id: line.id },
    data: {
      worked_days: partial,
      base_salary: keep ? Number(line.base_salary) : plain,
      note: mergeDayPayNote(line.note, null),
    },
  });
  return { state: "reverted" };
}
