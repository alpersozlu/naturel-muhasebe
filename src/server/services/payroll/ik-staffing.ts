import "server-only";
import type { PrismaClient } from "@prisma/client";
import { ensureLines, isoDate } from "./period";
import { MIN_WAGE, dayPaidBase, dayRate, workedDaysInPeriod } from "./rules";
import { settleDayPayLine } from "./day-pay";

/**
 * NATUREL İK'DAN İŞE ALIM / ÇIKIŞ (sahibi, 29.11.2026).
 *
 * "Habire yeni personel başlatırlar, 1 hafta çalışır sonra istifa eder … birini
 * başlattıkları an kaydını açsınlar, çıktığı tarihi girsinler; sistem brüt
 * 70.893 üzerinden çalıştığı gün kadar hesaplasın, Maaşlar'a diğer personeller
 * gibi yansısın."
 *
 * Müdür / müdür yardımcısı kaydı İK'da açar; kart BURADA oluşur (personelin
 * aslı Muhasebe'dir): brüt asgari 70.893 NAKİT, açık dönemlere satırı eklenir.
 * Ay içinde başlayan / ayrılanın o ayki maaşı = PAZARSIZ çalıştığı gün ×
 * (70.893 ÷ 26 = 2.726,65) — "Yeni başlayan" penceresi ve kısmi ay kuralıyla
 * aynı hesap (rules.ts workedDaysInPeriod / dayPaidBase).
 *
 * Para ödenmiş sayılmaz: satır Maaşlar'da "ödenecek" olarak durur.
 */

const dmy = (s: string) => s.split("-").reverse().join(".");
const money = (n: number) => n.toFixed(2);
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
const periodKey = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
const ym = (p: { year: number; month: number }) => `${p.year}-${String(p.month).padStart(2, "0")}`;

/** Yeni başlayanın prim profili: satış asistanı / danışman → markanın asistan profili; diğerleri primsiz. */
export function starterProfile(brandName: string, position: string): "mavi_asistan" | "deri_asistan" | "none" {
  if (!/asistan|danışman/i.test(position)) return "none";
  return /mavi/i.test(brandName) ? "mavi_asistan" : "deri_asistan";
}

/** Kısmi ay satır notu (bordro fişinde ve satır penceresinde görünür). */
export function partialNote(input: { start: string | null; end: string | null; days: number; base: number; year: number; month: number }): string {
  const key = ym(input);
  const parts: string[] = [];
  if (input.start && input.start.slice(0, 7) === key) parts.push(`işe giriş ${dmy(input.start)}`);
  if (input.end && input.end.slice(0, 7) === key) parts.push(`çıkış ${dmy(input.end)}`);
  const amount = dayPaidBase(input.base, input.days);
  return `Kısmi ay (${parts.join(", ")}): ${input.days} gün × ${money(dayRate(input.base))} (baz ${money(input.base)} ÷ 26) = ${money(amount)}. Naturel İK.`;
}

export type IkPayrollEffect = {
  /** "2026-11" */
  period: string;
  /** Maaşlar'a işlendi mi; kapalı / açılmamış ay ise nedenini taşır */
  state: "applied" | "closed" | "not_open";
  days: number | null;
  dayRate: number;
  amount: number | null;
};

async function periodOf(prisma: PrismaClient, iso: string) {
  return prisma.payrollPeriod.findUnique({ where: { year_month: periodKey(iso) } });
}

/** Tarihin ayındaki satırı kısmi güne göre yeniden yazar (açık dönemse). */
async function settleMonth(prisma: PrismaClient, employeeId: string, iso: string): Promise<IkPayrollEffect> {
  const e = await prisma.payrollEmployee.findUniqueOrThrow({ where: { id: employeeId } });
  const base = Number(e.base_salary);
  const key = periodKey(iso);
  const out: IkPayrollEffect = { period: ym(key), state: "not_open", days: null, dayRate: dayRate(base), amount: null };
  const period = await periodOf(prisma, iso);
  if (!period) return out;
  if (period.status !== "open") return { ...out, state: "closed" };
  const line = await prisma.payrollLine.findUnique({ where: { period_id_employee_id: { period_id: period.id, employee_id: employeeId } } });
  if (!line) return out;
  const start = e.start_date ? isoDate(e.start_date) : null;
  const end = e.end_date ? isoDate(e.end_date) : null;
  // Günle ödenen (hafta sonu çalışan) kişinin maaşı gün girişiyle Ödeme 2'de — dokunulmaz
  if (e.paid_by_day) return { ...out, state: "applied" };
  // Bu ay kasadan günlük ödeme yapıldıysa (Yükle ve Analiz › Personel Ödemesi) satırın
  // gün sayısı mağazanın ÖDEDİĞİ günlerdir; takvimden hesaplanan gün onu ezmesin
  // (sahibi, 29.11.2026). Satır o günlerin toplamına göre yeniden yazılır.
  const monthFrom = new Date(Date.UTC(key.year, key.month - 1, 1));
  const monthTo = new Date(Date.UTC(key.year, key.month, 1));
  const tillPaid = await prisma.cashAdvance.count({
    where: { payroll_employee_id: employeeId, worked_days: { not: null }, daily_record: { date: { gte: monthFrom, lt: monthTo } } },
  });
  if (tillPaid > 0) {
    const r = await settleDayPayLine(prisma, employeeId, key.year, key.month);
    return r.state === "applied" ? { ...out, state: "applied", days: r.days, amount: r.amount } : { ...out, state: "applied" };
  }
  const days = workedDaysInPeriod(key.year, key.month, start, end);
  if (days == null) {
    // Ayın tamamı: tam baz
    await prisma.payrollLine.update({ where: { id: line.id }, data: { worked_days: null, base_salary: base } });
    return { ...out, state: "applied", amount: base };
  }
  const amount = dayPaidBase(base, days);
  await prisma.payrollLine.update({
    where: { id: line.id },
    data: { worked_days: days, base_salary: amount, note: partialNote({ start, end, days, base, year: key.year, month: key.month }) },
  });
  return { ...out, state: "applied", days, amount };
}

export type IkHireInput = { storeId: string; fullName: string; position: string; startDate: string; by: string | null };
export type IkHireResult =
  | { ok: true; employee: { id: string; store_id: string; full_name: string; position: string; start_date: string; status: "active"; sort_order: number }; payroll: IkPayrollEffect }
  | { ok: false; error: "duplicate" | "store_not_found"; employeeId?: string };

export async function ikHire(prisma: PrismaClient, input: IkHireInput): Promise<IkHireResult> {
  const store = await prisma.store.findFirst({ where: { id: input.storeId, deleted_at: null }, select: { id: true, brand: { select: { name: true } } } });
  if (!store) return { ok: false, error: "store_not_found" };
  const fullName = input.fullName.trim().replace(/\s+/g, " ");
  // Aynı mağazada aynı isimle AKTİF kart varsa ikinci kez açılmaz (çift tıklama, iki kişinin aynı anda girmesi)
  const same = await prisma.payrollEmployee.findMany({ where: { store_id: store.id, deleted_at: null, status: { in: ["active", "inactive"] } }, select: { id: true, full_name: true } });
  const dup = same.find((s) => normName(s.full_name) === normName(fullName));
  if (dup) return { ok: false, error: "duplicate", employeeId: dup.id };

  const created = await prisma.payrollEmployee.create({
    data: {
      store_id: store.id,
      full_name: fullName,
      position: input.position,
      commission_profile: starterProfile(store.brand.name, input.position),
      base_salary: MIN_WAGE.gross,
      pay_method: "cash",
      is_gross_minimum: true,
      start_date: d(input.startDate),
      status: "active",
      notes: `Naturel İK'dan eklendi${input.by ? ` (${input.by})` : ""} — işe giriş ${dmy(input.startDate)}, brüt asgari nakit.`,
    },
  });
  const open = await prisma.payrollPeriod.findMany({ where: { status: "open" }, select: { id: true } });
  for (const p of open) await ensureLines(prisma, p.id);
  const payroll = await settleMonth(prisma, created.id, input.startDate);
  await prisma.auditLog.create({
    data: {
      action: "create",
      entity_type: "PayrollEmployee",
      entity_id: created.id,
      after_json: { full_name: fullName, store_id: store.id, position: input.position, start_date: input.startDate, base_salary: MIN_WAGE.gross, source: "naturel-ik", by: input.by, payroll },
    },
  });
  return {
    ok: true,
    employee: { id: created.id, store_id: created.store_id, full_name: created.full_name, position: created.position, start_date: input.startDate, status: "active", sort_order: created.sort_order },
    payroll,
  };
}

/**
 * Çıkış kaydından SONRA: çıkış ayının satırı çalışılan güne iner, sonraki açık
 * dönemlerdeki boş satırı kalkar (ensureLines). Kapalı aya dokunulmaz.
 */
export async function ikExitSettle(prisma: PrismaClient, employeeId: string, endDate: string): Promise<IkPayrollEffect> {
  const payroll = await settleMonth(prisma, employeeId, endDate);
  const open = await prisma.payrollPeriod.findMany({ where: { status: "open" }, select: { id: true } });
  for (const p of open) await ensureLines(prisma, p.id);
  return payroll;
}
