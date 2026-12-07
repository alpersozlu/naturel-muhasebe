import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { buildMaviRoster } from "@/server/services/mavi-iskonto/roster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * İndirim Kontrol (mavi-iskonto-sistemi) ← Maaşlar: Mavi mağaza kadrosu.
 *
 * İndirim Kontrol "Etiket Farkı" kadrosunu buradan günceller (işe giren
 * eklenir, ayrılana çıkış tarihi işlenir). Salt okunur; defolu köprüsüyle
 * aynı Bearer token (INGEST_API_TOKEN). Yalnız ad, mağaza, görev ve
 * giriş/çıkış tarihi döner — bkz. `buildMaviRoster`.
 */
function configuredToken(): string {
  return (process.env.INGEST_API_TOKEN || "").trim();
}

export async function GET(req: Request) {
  const token = configuredToken();
  const auth = (req.headers.get("authorization") || "").trim();
  if (!token || auth !== `Bearer ${token}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const employees = await prisma.payrollEmployee.findMany({
    where: { deleted_at: null, store: { brand: { name: { contains: "mavi", mode: "insensitive" } } } },
    select: {
      id: true,
      full_name: true,
      aliases: true,
      position: true,
      start_date: true,
      end_date: true,
      status: true,
      store: { select: { name: true, brand: { select: { name: true } } } },
    },
  });
  const people = buildMaviRoster(employees);
  return NextResponse.json({ ok: true, generated_at: new Date().toISOString(), count: people.length, people });
}
