"use client";

import { Building2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { ChartSkeleton } from "@/components/shared/skeleton";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { CorporateDashboardView, type AccountInput, type ItemsLoader, type PaymentInput } from "./corporate-dashboard-view";

const TRY2 = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Alışverişin ürün dökümü yalnız satır açılınca istenir (satış dosyası okunur, ~2-3 sn). */
const PurchaseItems: ItemsLoader = ({ purchaseId, children }) => {
  const q = trpc.corporatePurchase.detail.useQuery({ id: purchaseId }, { staleTime: 10 * 60_000, retry: 1 });
  return <>{children({ loading: q.isLoading, error: q.error?.message ?? null, data: q.data ?? null })}</>;
};

/**
 * KURUMSAL & YÖNETİM sayfası — veri ve işlemler. Görünüm
 * `corporate-dashboard-view.tsx` içindedir.
 */
export function CorporateDashboard({
  brandId,
  storeId,
  year,
  month,
}: {
  brandId: string;
  storeId: string;
  year: number;
  month: number;
}) {
  const { data, isLoading } = trpc.analytics.corporate.useQuery({
    brand_id: brandId || undefined,
    store_id: storeId || undefined,
    year,
    month,
  });
  const utils = trpc.useUtils();
  const confirm = useConfirm();
  const refresh = () => utils.analytics.corporate.invalidate();
  const onError = (e: { message: string }) => {
    toast.error(e.message);
  };

  const addPayment = trpc.corporateAccount.addPayment.useMutation({ onError });
  const voidPayment = trpc.corporateAccount.voidPayment.useMutation({ onError });
  const createAccount = trpc.corporateAccount.create.useMutation({ onError });
  const updateAccount = trpc.corporateAccount.update.useMutation({ onError });
  const assign = trpc.corporateAccount.assignPurchases.useMutation({ onError });
  const busy = addPayment.isPending || voidPayment.isPending || createAccount.isPending || updateAccount.isPending || assign.isPending;

  if (isLoading) return <ChartSkeleton height={300} />;
  if (!data) return null;

  const isEmpty = data.accounts.length === 0 && data.unassigned.length === 0 && data.management.length === 0 && data.staff_premium.length === 0;
  if (isEmpty) {
    return (
      <Card>
        <CardContent className="py-16 text-center text-muted-foreground animate-fade-in">
          <Building2 className="h-12 w-12 mx-auto mb-3 opacity-30" />
          <div className="font-medium text-foreground">{data.period_label} için kurumsal / yönetim alışverişi yok</div>
          <div className="text-sm mt-1">Kayıtlar Yükle ve Analiz Et → Kurumsal & Yönetim Alışverişi kartından girilir.</div>
        </CardContent>
      </Card>
    );
  }

  const onAddPayment = async (input: PaymentInput): Promise<boolean> => {
    try {
      await addPayment.mutateAsync(input);
      toast.success(`Ödeme kaydedildi: ${TRY2.format(input.amount)} ₺`);
      await refresh();
      return true;
    } catch {
      return false;
    }
  };

  const onSaveAccount = async (input: AccountInput): Promise<boolean> => {
    try {
      const r = input.id
        ? await updateAccount.mutateAsync({ id: input.id, name: input.name, aliases: input.aliases })
        : await createAccount.mutateAsync({ name: input.name, aliases: input.aliases, purchase_ids: input.purchase_ids });
      toast.success(r.linked > 0 ? `Hesap kaydedildi · ${r.linked} alışveriş bağlandı` : "Hesap kaydedildi");
      await refresh();
      return true;
    } catch {
      return false;
    }
  };

  return (
    <CorporateDashboardView
      data={data}
      busy={busy}
      ItemsLoader={PurchaseItems}
      onAddPayment={onAddPayment}
      onSaveAccount={onSaveAccount}
      onAssign={(purchase_ids, account_id) =>
        assign.mutate(
          { purchase_ids, account_id },
          {
            onSuccess: () => {
              toast.success(account_id ? "Alışveriş hesaba bağlandı" : "Alışveriş hesaptan çıkarıldı");
              void refresh();
            },
          }
        )
      }
      onVoidPayment={async (p) => {
        const ok = await confirm({
          title: "Ödeme iptal edilsin mi?",
          description: `${p.account_name} · ${p.date.split("-").reverse().join(".")} · ${TRY2.format(p.amount)} ₺\nÖdeme silinmez; dökümde üstü çizili kalır ve borç yeniden ${TRY2.format(p.amount)} ₺ artar.`,
          confirmLabel: "İptal et",
          destructive: true,
        });
        if (!ok) return;
        voidPayment.mutate(
          { id: p.id },
          {
            onSuccess: () => {
              toast.success("Ödeme iptal edildi");
              void refresh();
            },
          }
        );
      }}
    />
  );
}
