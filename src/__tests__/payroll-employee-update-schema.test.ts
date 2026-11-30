import { describe, expect, it } from "vitest";
import { employeeCreateSchema, employeeUpdateSchema } from "@/lib/zod-schemas/payroll";

describe("personel kısmi güncelleme (30.11.2026)", () => {
  it("gönderilmeyen alan varsayılana çekilmez — yalnız gönderilen değişir", () => {
    const out = employeeUpdateSchema.parse({ id: "98b7f45e-bba2-4129-a1f5-f304033e5d4f", status: "inactive" });
    expect(out).toEqual({ id: "98b7f45e-bba2-4129-a1f5-f304033e5d4f", status: "inactive" });
  });
  it("gönderilen bayrak ve takma adlar geçer", () => {
    const out = employeeUpdateSchema.parse({ id: "98b7f45e-bba2-4129-a1f5-f304033e5d4f", is_gross_minimum: true, aliases: ["Neçirvan Şık"] });
    expect(out.is_gross_minimum).toBe(true);
    expect(out.aliases).toEqual(["Neçirvan Şık"]);
    expect("paid_by_day" in out).toBe(false);
  });
  it("yeni kayıtta varsayılanlar yine uygulanır", () => {
    const c = employeeCreateSchema.parse({ store_id: "98b7f45e-bba2-4129-a1f5-f304033e5d4f", full_name: "Deneme Kişi", position: "Kasiyer", commission_profile: "none", base_salary: 61677, pay_method: "cash" });
    expect(c.is_registered).toBe(true);
    expect(c.aliases).toEqual([]);
    expect(c.status).toBe("active");
  });
});
