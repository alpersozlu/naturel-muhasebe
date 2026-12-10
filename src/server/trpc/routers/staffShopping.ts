import { z } from "zod";
import { router, adminProcedure } from "../trpc";
import { buildStaffShopping, type StaffInvoiceView } from "@/server/services/staff-shopping/check";

/**
 * Derimod Personel Alışveriş — personelin kendi alışverişleri ve %44 personel
 * indiriminin denetimi (services/staff-shopping/check.ts). Yalnız okur.
 */
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const exportInput = z.object({
  /** boş = listedeki herkes */
  person_key: z.string().max(80).optional(),
  store_code: z.string().max(8).optional(),
  date_from: dateOnly.optional(),
  date_to: dateOnly.optional(),
  tip: z.enum(["all", "discounted", "plain", "issues"]).default("all"),
});

export const TIP_FILTER: Record<z.infer<typeof exportInput>["tip"], (i: StaffInvoiceView) => boolean> = {
  all: () => true,
  discounted: (i) => i.kind !== "none",
  plain: (i) => i.kind === "none",
  issues: (i) => ["over", "outlet", "unregistered", "double"].includes(i.status),
};

export const staffShoppingRouter = router({
  check: adminProcedure.query(async ({ ctx }) => buildStaffShopping(ctx.prisma)),

  exportExcel: adminProcedure.input(exportInput).mutation(async ({ ctx, input }) => {
    const data = await buildStaffShopping(ctx.prisma);
    const keep = (i: StaffInvoiceView) =>
      (!input.store_code || i.store_code === input.store_code) &&
      (!input.date_from || i.date >= input.date_from) &&
      (!input.date_to || i.date <= input.date_to) &&
      TIP_FILTER[input.tip](i);
    const people = data.people
      .filter((p) => !input.person_key || p.key === input.person_key)
      .map((p) => ({ ...p, invoices: p.invoices.filter(keep) }))
      .filter((p) => p.invoices.length > 0);
    if (people.length === 0) throw new Error("Bu seçimde fiş yok");
    const dmy = (s?: string) => (s ? s.split("-").reverse().join(".") : "");
    const period = input.date_from || input.date_to ? `${dmy(input.date_from)} → ${dmy(input.date_to)}` : "Tüm dönem";
    const store = data.stores.find((s) => s.code === input.store_code)?.name;
    const { buildStaffShoppingExcel } = await import("@/server/services/exports/excel/staff-shopping");
    return buildStaffShoppingExcel({ people, period, scope: store ? `Derimod ${store}` : "Derimod — üç mağaza" });
  }),
});
