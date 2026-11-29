// İK'dan işe alım + çıkış (ik-staffing.ts), gerçek veritabanı yapısı üzerinde,
// GERİ ALINAN TEK İŞLEMDE — hiçbir şey kalıcı yazılmaz (denetim kaydı dahil).
const { prisma } = await import("@/lib/prisma");
const { ikHire, ikExitSettle } = await import("@/server/services/payroll/ik-staffing");
const tl = (v: number | null) => (v == null ? "—" : new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const counts = async () => ({ emps: await prisma.payrollEmployee.count(), lines: await prisma.payrollLine.count(), audit: await prisma.auditLog.count(), entries: await prisma.payrollEntry.count() });
const before = await counts();
const open = await prisma.payrollPeriod.findMany({ where: { status: "open" }, orderBy: [{ year: "asc" }, { month: "asc" }] });
console.log("açık dönemler:", open.map((o) => `${o.year}-${String(o.month).padStart(2, "0")}`).join(", "));
const p = open[0]!;
const mm = `${p.year}-${String(p.month).padStart(2, "0")}`;
const store = await prisma.store.findFirstOrThrow({ where: { deleted_at: null, brand: { name: { contains: "Mavi", mode: "insensitive" } } }, include: { brand: true } });
const ROLLBACK = new Error("ROLLBACK");
try {
  await prisma.$transaction(
    async (tx) => {
      const db: any = new Proxy(tx, { get: (t: any, k) => (k === "$transaction" ? (fn: any) => fn(t) : t[k]) });
      const line = async (id: string) => {
        const l = await tx.payrollLine.findUnique({ where: { period_id_employee_id: { period_id: p.id, employee_id: id } } });
        return l ? `satır: gün=${l.worked_days ?? "tam ay"} baz=${tl(Number(l.base_salary))} not="${l.note ?? ""}"` : "satır YOK";
      };
      // 1) ay ortasında başlayan
      const h = await ikHire(db, { storeId: store.id, fullName: "Deneme Personel", position: "Satış Asistanı", startDate: `${mm}-16`, by: "kuru deneme" });
      if (!h.ok) throw new Error("hire: " + h.error);
      const e = await tx.payrollEmployee.findUniqueOrThrow({ where: { id: h.employee.id } });
      console.log(`\n1) İŞE ALIM ${mm}-16 → ${store.brand.name} ${store.name}`);
      console.log(`   kart: baz=${tl(Number(e.base_salary))} ödeme=${e.pay_method} brüt asgari=${e.is_gross_minimum} profil=${e.commission_profile} durum=${e.status}`);
      console.log(`   bordro: ${JSON.stringify(h.payroll)}`);
      console.log(`   ${await line(e.id)}`);
      // 2) aynı isim ikinci kez
      const dup = await ikHire(db, { storeId: store.id, fullName: "  deneme   PERSONEL ", position: "Kasiyer", startDate: `${mm}-17`, by: null });
      console.log(`\n2) AYNI İSİM İKİNCİ KEZ → ${JSON.stringify(dup)}`);
      // 3) bir hafta sonra ayrıldı
      await tx.payrollEmployee.update({ where: { id: e.id }, data: { status: "left", end_date: new Date(`${mm}-21T00:00:00.000Z`) } });
      const x = await ikExitSettle(db, e.id, `${mm}-21`);
      console.log(`\n3) ÇIKIŞ ${mm}-21`);
      console.log(`   bordro: ${JSON.stringify(x)}`);
      console.log(`   ${await line(e.id)}`);
      // 4) ayın 1'inde başlayan → tam ay
      const f = await ikHire(db, { storeId: store.id, fullName: "Tam Ay Deneme", position: "Depo", startDate: `${mm}-01`, by: null });
      if (!f.ok) throw new Error("hire2");
      console.log(`\n4) AYIN 1'İNDE BAŞLAYAN → bordro: ${JSON.stringify(f.payroll)} · ${await line(f.employee.id)} · profil=${(await tx.payrollEmployee.findUniqueOrThrow({ where: { id: f.employee.id } })).commission_profile}`);
      // 5) kapalı aya giriş
      const g = await ikHire(db, { storeId: store.id, fullName: "Eski Ay Deneme", position: "Kasiyer", startDate: "2026-10-20", by: null });
      if (!g.ok) throw new Error("hire3");
      console.log(`\n5) KAPALI AYDA BAŞLAYAN (20.10) → bordro: ${JSON.stringify(g.payroll)} · açık ay ${await line(g.employee.id)}`);
      throw ROLLBACK;
    },
    { timeout: 120_000, maxWait: 20_000 }
  );
} catch (e) {
  if (e !== ROLLBACK) throw e;
  console.log("\nişlem geri alındı");
}
const after = await counts();
console.log("veritabanı değişmedi:", JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));
await prisma.$disconnect();
