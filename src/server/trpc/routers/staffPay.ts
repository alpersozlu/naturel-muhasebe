import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure } from "../trpc";
import { withAuditProtected } from "../middleware/audit";
import { assertCanAccessStore } from "@/lib/auth/permissions";
import { getOrCreateDailyRecord, assertPriorDaysLocked } from "@/server/services/daily-record";
import { ensureLines, isoDate } from "@/server/services/payroll/period";
import { MIN_WAGE, dayPaidBase, dayRate } from "@/server/services/payroll/rules";
import { linkCashAdvanceToPayroll, staffRoleFromPosition } from "@/server/services/payroll/cash-link";
import { STAFF_PAY_POSITIONS } from "@/lib/staff-pay";

/**
 * KASADAN PERSONEL ÖDEMESİ (sahibi, 28.11.2026): kısa süre çalışıp ayrılan
 * personele mağaza çalıştığı günün ücretini kasadan nakit öder. Yükle ve
 * Analiz'de kişi + çalıştığı gün + verilen tutar girilir; ödeme kasada nakit
 * çıkışı (Faturasız Peşin Ödeme · Maaş) olur ve Maaşlar'a "nakit ödendi"
 * olarak düşer. Hak ediş = gün × (brüt asgari 70.893 ÷ 26) — Naturel İK'daki
 * işe giriş kuralıyla aynı. Ayrıntı: services/payroll/day-pay.ts.
 */

const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const dmy = (s: string) => s.split("-").reverse().join(".");
const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
const money = (n: number) => n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function starterProfile(brandName: string, position: string): "mavi_asistan" | "deri_asistan" | "none" {
  if (!/asistan|danışman/i.test(position)) return "none";
  return /mavi/i.test(brandName) ? "mavi_asistan" : "deri_asistan";
}

export const staffPayRouter = router({
  /**
   * Seçilebilecek kişiler: mağazanın kadrosu + son 62 günde ayrılanlar.
   * En yeni başlayan önce (kısa süreli personel listenin başında olsun).
   */
  options: protectedProcedure
    .input(z.object({ store_id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const since = new Date(Date.now() - 62 * 86_400_000);
      const people = await ctx.prisma.payrollEmployee.findMany({
        where: {
          store_id: input.store_id,
          deleted_at: null,
          OR: [{ status: { in: ["active", "inactive"] } }, { status: "left", end_date: { gte: since } }],
        },
        select: {
          id: true,
          full_name: true,
          position: true,
          start_date: true,
          end_date: true,
          status: true,
          base_salary: true,
          paid_by_day: true,
        },
      });
      // Gün üzerinden yazılmış, maaşı henüz ödenmemiş satırı olanlar (açık dönem):
      // mağaza kimin ne kadar alacağı olduğunu görsün, gün ve tutar dolu gelsin.
      const dueLines = await ctx.prisma.payrollLine.findMany({
        where: {
          employee_id: { in: people.map((p) => p.id) },
          worked_days: { not: null },
          base_salary: { gt: 0 },
          period: { status: "open" },
        },
        select: {
          employee_id: true,
          base_salary: true,
          worked_days: true,
          period: { select: { year: true, month: true } },
          entries: { where: { voided_at: null, kind: { in: ["payment", "advance"] } }, select: { amount: true } },
        },
      });
      dueLines.sort((a, b) => a.period.year * 100 + a.period.month - (b.period.year * 100 + b.period.month));
      const due = new Map<string, { year: number; month: number; days: number; amount: number }>();
      for (const l of dueLines) {
        if (due.has(l.employee_id)) continue;
        const paid = l.entries.reduce((s, e) => s + Number(e.amount), 0);
        const remaining = Math.round((Number(l.base_salary) - paid) * 100) / 100;
        // Yalnız hiç ödenmemiş satır önerilir; kısmen ödenmişte gün sayısı belirsizdir.
        if (remaining > 0.5 && paid < 0.005) {
          due.set(l.employee_id, { year: l.period.year, month: l.period.month, days: Number(l.worked_days), amount: remaining });
        }
      }
      return people
        .map((p) => ({
          id: p.id,
          full_name: p.full_name,
          position: p.position,
          start_date: p.start_date ? isoDate(p.start_date) : null,
          end_date: p.end_date ? isoDate(p.end_date) : null,
          left: p.status === "left",
          day_rate: dayRate(Number(p.base_salary)),
          due: due.get(p.id) ?? null,
        }))
        .sort((a, b) => (b.start_date ?? "").localeCompare(a.start_date ?? "") || a.full_name.localeCompare(b.full_name, "tr"));
    }),

  /** O günün kasadan personel ödemeleri ve bordroya işlenme durumu. */
  listForStoreDate: protectedProcedure
    .input(z.object({ store_id: z.string().uuid(), date: dateIso }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: d(input.date) } },
        select: { id: true, status: true },
      });
      if (!dr) return [];
      const rows = await ctx.prisma.cashAdvance.findMany({
        where: { daily_record_id: dr.id, worked_days: { not: null } },
        orderBy: { created_at: "desc" },
        include: { payroll_employee: { select: { full_name: true } } },
      });
      const linked = new Set(
        (
          await ctx.prisma.payrollEntry.findMany({
            where: { cash_advance_id: { in: rows.map((r) => r.id) }, voided_at: null },
            select: { cash_advance_id: true },
          })
        ).map((e) => e.cash_advance_id)
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.payroll_employee?.full_name ?? r.staff_name ?? "—",
        worked_days: Number(r.worked_days),
        amount: Number(r.amount_try),
        description: r.description,
        payroll_linked: linked.has(r.id),
        day_locked: dr.status === "locked",
      }));
    }),

  create: withAuditProtected("CashAdvance")
    .input(
      z
        .object({
          store_id: z.string().uuid(),
          date: dateIso,
          employee_id: z.string().uuid().optional(),
          new_person: z
            .object({
              full_name: z.string().trim().min(3, "Ad soyad yazın").max(80),
              position: z.enum(STAFF_PAY_POSITIONS),
              start_date: dateIso,
            })
            .optional(),
          worked_days: z.number().positive("Çalıştığı gün sayısını girin").max(31).multipleOf(0.5),
          end_date: dateIso.optional(),
          amount: z.number().positive("Verilen tutarı girin").max(500_000),
          note: z.string().trim().max(300).optional(),
        })
        .refine((v) => !!v.employee_id !== !!v.new_person, { message: "Kişiyi listeden seçin ya da yeni kişi ekleyin" })
    )
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      await assertPriorDaysLocked(ctx.prisma, ctx.user, input.store_id, input.date);
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      if (dr.status === "locked") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Bu gün kilitli, ödeme eklenemez" });
      }
      const userName = ctx.user.full_name ?? ctx.user.email;

      // 1) Kişi: listeden ya da yeni (brüt asgari nakit — Naturel İK işe giriş kuralı)
      let employee = input.employee_id
        ? await ctx.prisma.payrollEmployee.findFirst({ where: { id: input.employee_id, deleted_at: null } })
        : null;
      if (input.employee_id && !employee) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Seçilen kişi bordro listesinde bulunamadı." });
      }
      if (!employee && input.new_person) {
        const np = input.new_person;
        if (np.start_date > input.date) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "İşe giriş tarihi ödeme gününden sonra olamaz." });
        }
        const fullName = np.full_name.replace(/\s+/g, " ");
        // Listede görünen herkes (son 62 günde ayrılanlar dahil) — ikinci kart açılmasın
        const since = new Date(Date.now() - 62 * 86_400_000);
        const same = await ctx.prisma.payrollEmployee.findMany({
          where: {
            store_id: input.store_id,
            deleted_at: null,
            OR: [{ status: { in: ["active", "inactive"] } }, { status: "left", OR: [{ end_date: null }, { end_date: { gte: since } }] }],
          },
          select: { full_name: true },
        });
        if (same.some((s) => normName(s.full_name) === normName(fullName))) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `${fullName} mağazanın listesinde zaten var — yeni kişi eklemek yerine listeden seçin.`,
          });
        }
        // BAŞKA MAĞAZADA aynı kişi (sahibi, 20.12.2026): Güler Tanem Göçmen Derimod
        // Mağusa kadrosundaydı, Aralık maaşı elden ödendi diye işaretliydi; Mavi Mağusa
        // "listede yok" deyip ikinci kart açtı ve kasadan bir daha ödedi. Kişi başka
        // mağazanın kadrosunda (ya da son 62 günde ayrılmış) ise yeni kart açılmaz.
        const elsewhere = await ctx.prisma.payrollEmployee.findMany({
          where: {
            store_id: { not: input.store_id },
            deleted_at: null,
            OR: [{ status: { in: ["active", "inactive"] } }, { status: "left", OR: [{ end_date: null }, { end_date: { gte: since } }] }],
          },
          select: { full_name: true, status: true, end_date: true, store: { select: { name: true } } },
        });
        const other = elsewhere.find((s) => normName(s.full_name) === normName(fullName));
        if (other) {
          const where = other.store?.name ?? "başka bir mağaza";
          const left = other.status === "left" && other.end_date ? ` (ayrıldı ${dmy(isoDate(other.end_date))})` : "";
          throw new TRPCError({
            code: "CONFLICT",
            message: `${fullName} ${where} kadrosunda kayıtlı${left}. Aynı kişiye ikinci kart açılamaz — maaşı orada işleniyor, ödemeden önce yöneticiye sorun.`,
          });
        }
        const store = await ctx.prisma.store.findUniqueOrThrow({
          where: { id: input.store_id },
          select: { brand: { select: { name: true } } },
        });
        employee = await ctx.prisma.payrollEmployee.create({
          data: {
            store_id: input.store_id,
            full_name: fullName,
            position: np.position,
            commission_profile: starterProfile(store.brand.name, np.position),
            base_salary: MIN_WAGE.gross,
            pay_method: "cash",
            is_gross_minimum: true,
            start_date: d(np.start_date),
            status: "active",
            notes: `Yükle ve Analiz'den eklendi (${userName}) — işe giriş ${dmy(np.start_date)}, brüt asgari nakit, kasadan günlük ödeme.`,
          },
        });
      }
      if (!employee) throw new TRPCError({ code: "BAD_REQUEST", message: "Kişi seçilmedi." });

      // 2) Ayrılış
      if (input.end_date) {
        const start = employee.start_date ? isoDate(employee.start_date) : null;
        if (start && input.end_date < start) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Ayrılış tarihi işe giriş tarihinden önce olamaz." });
        }
        employee = await ctx.prisma.payrollEmployee.update({
          where: { id: employee.id },
          data: { end_date: d(input.end_date), status: "left" },
        });
      }

      // 3) Tutar kontrolü — hesaplanandan farklıysa nedeni zorunlu
      const base = Number(employee.base_salary);
      const expected = dayPaidBase(base, input.worked_days);
      const differs = Math.abs(input.amount - expected) > 1;
      if (differs && !input.note) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Hesaplanan ${input.worked_days} gün × ${money(dayRate(base))} = ${money(expected)} ₺. Farklı tutar verdiyseniz nedenini not olarak yazın.`,
        });
      }

      // 4) Kasada nakit çıkışı (Faturasız Peşin Ödeme · Maaş)
      const desc = [
        `${input.worked_days.toLocaleString("tr-TR")} gün çalıştı`,
        input.end_date ? `ayrıldı ${dmy(input.end_date)}` : null,
        differs ? `hesaplanan ${money(expected)} ₺` : null,
        input.note || null,
      ]
        .filter(Boolean)
        .join(" · ");
      const adv = await ctx.prisma.cashAdvance.create({
        data: {
          daily_record_id: dr.id,
          amount: input.amount,
          currency: "TRY",
          amount_try: input.amount,
          category: "salary",
          description: desc,
          staff_name: employee.full_name,
          staff_role: staffRoleFromPosition(employee.position),
          payroll_employee_id: employee.id,
          worked_days: input.worked_days,
        },
      });

      // 5) Maaşlar: açık dönemde satır yoksa aç, ayrılan kişinin sonraki boş satırları kalksın
      const year = Number(input.date.slice(0, 4));
      const month = Number(input.date.slice(5, 7));
      const open = await ctx.prisma.payrollPeriod.findMany({
        where: { status: "open", OR: [{ year: { gt: year } }, { year, month: { gte: month } }] },
        select: { id: true },
      });
      for (const p of open) await ensureLines(ctx.prisma, p.id);
      const payroll = await linkCashAdvanceToPayroll(ctx.prisma, {
        cash_advance_id: adv.id,
        employee_id: employee.id,
        user_id: ctx.user.id,
        user_name: userName,
      });

      return { id: adv.id, employee_id: employee.id, employee_name: employee.full_name, expected, payroll };
    }),
});
