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

  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));
  const pays = await prisma.cashAdvance.findMany({
    where: {
      payroll_employee_id: employeeId,
      worked_days: { not: null },
      daily_record: { date: { gte: from, lt: to } },
    },
    select: { worked_days: true },
  });
  const days = Math.round(pays.reduce((s, p) => s + Number(p.worked_days ?? 0), 0) * 100) / 100;
  const e = line.employee;
  const base = Number(e.base_salary);

  if (days > 0) {
    const amount = dayPaidBase(base, days);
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
  await prisma.payrollLine.update({
    where: { id: line.id },
    data: {
      worked_days: partial,
      base_salary: e.paid_by_day ? 0 : partial != null ? dayPaidBase(base, partial) : base,
      note: mergeDayPayNote(line.note, null),
    },
  });
  return { state: "reverted" };
}
