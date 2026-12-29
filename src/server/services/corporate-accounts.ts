import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { matchAccount } from "@/lib/corporate/accounts";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Hesapsız kurumsal / yönetim alışverişlerini eşleşme sözcüklerine göre firma
 * hesaplarına bağlar. `onlyAccountId` verilirse yalnız o hesaba düşenler
 * bağlanır (hesap açılınca / sözcükleri değişince). Personel primi hiçbir
 * zaman hesaba bağlanmaz. Bağlanan kayıt sayısını döner.
 */
export async function linkMatchingPurchases(db: Db, onlyAccountId?: string): Promise<number> {
  const accounts = await db.corporateAccount.findMany({ select: { id: true, aliases: true } });
  if (accounts.length === 0) return 0;
  const open = await db.corporatePurchase.findMany({
    where: { account_id: null, type: { not: "staff_premium" } },
    select: { id: true, company_name: true, person_name: true },
  });
  const byAccount = new Map<string, string[]>();
  for (const p of open) {
    const id = matchAccount([p.company_name, p.person_name], accounts);
    if (!id || (onlyAccountId && id !== onlyAccountId)) continue;
    (byAccount.get(id) ?? byAccount.set(id, []).get(id)!).push(p.id);
  }
  let linked = 0;
  for (const [account_id, ids] of Array.from(byAccount)) {
    const r = await db.corporatePurchase.updateMany({ where: { id: { in: ids }, account_id: null }, data: { account_id } });
    linked += r.count;
  }
  return linked;
}

/** Yeni alışveriş için hesabı bulur (yoksa null — yönetim ya da henüz hesabı açılmamış firma). */
export async function findAccountFor(db: Db, company_name: string | null, person_name: string): Promise<string | null> {
  const accounts = await db.corporateAccount.findMany({ select: { id: true, aliases: true } });
  return matchAccount([company_name, person_name], accounts);
}
