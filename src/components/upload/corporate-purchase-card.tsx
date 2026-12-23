"use client";

import { useRef, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useForm, Controller, useWatch, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  Building2,
  Loader2,
  Trash2,
  Check,
  Clock,
  Upload,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { tr } from "date-fns/locale";
import { trpc } from "@/lib/trpc";
import {
  corporatePurchaseTypeLabel,
  corporatePurchaseFormSchema,
  type CorporatePurchaseFormInput,
} from "@/lib/zod-schemas/corporate-purchase";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SUPPORTED_CURRENCIES } from "@/lib/constants";

const TRY_FORMATTER = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

type ReceiptMime = "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif" | "application/pdf";

/**
 * The receipt's MIME type, or null when the file is not accepted. iPhone
 * photos are HEIC; Chrome often hands them over with an EMPTY `type`, so
 * the extension decides for those (the server converts HEIC itself).
 */
function receiptMime(f: File): ReceiptMime | null {
  const t = f.type as ReceiptMime | "";
  if (t === "image/jpeg" || t === "image/png" || t === "image/webp" || t === "application/pdf") return t;
  if (t === "image/heic" || t === "image/heif") return t;
  if (/\.heic$/i.test(f.name)) return "image/heic";
  if (/\.heif$/i.test(f.name)) return "image/heif";
  return null;
}

export function CorporatePurchaseCard({
  storeId,
  date,
  requireReceipt = false,
}: {
  storeId: string;
  date: string;
  /** Mavi mağazaları: bilgi fişi zorunlu, tutar fişten doğrulanır. */
  requireReceipt?: boolean;
}) {
  const confirmDialog = useConfirm();
  const disabled = !storeId || !date;
  const utils = trpc.useUtils();

  const { data: rows } = trpc.corporatePurchase.listForStoreDate.useQuery(
    { store_id: storeId, date },
    { enabled: !disabled }
  );

  const invalidate = () => {
    utils.corporatePurchase.listForStoreDate.invalidate({ store_id: storeId, date });
    utils.dailyRecord.entriesForStoreDate.invalidate({ store_id: storeId, date });
  };

  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragCounter = useRef(0);
  const receiptInputRef = useRef<HTMLInputElement>(null);

  const takeFile = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    if (!receiptMime(f)) {
      toast.error("Yalnız JPG, PNG, WEBP, HEIC veya PDF yükleyebilirsin");
      return;
    }
    setReceiptFile(f);
  };
  const openReceiptPicker = () => {
    if (!disabled) receiptInputRef.current?.click();
  };
  const onDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    dragCounter.current += 1;
    if (e.dataTransfer.items?.length) setDragActive(true);
  };
  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      setDragActive(false);
      dragCounter.current = 0;
    }
  };
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) e.dataTransfer.dropEffect = "copy";
  };
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current = 0;
    setDragActive(false);
    if (!disabled) takeFile(e.dataTransfer.files);
  };

  const create = trpc.corporatePurchase.create.useMutation({
    onSuccess: () => {
      toast.success("Alışveriş kaydedildi");
      setReceiptFile(null);
      invalidate();
      reset({
        type: "management",
        company_name: "",
        person_name: "",
        gift_recipient_name: "",
        amount: 0,
        currency: "TRY",
        is_paid: false,
        note: "",
      });
    },
    onError: (e) => toast.error(e.message),
  });

  const del = trpc.corporatePurchase.delete.useMutation({
    onSuccess: () => {
      toast.success("Silindi");
      invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors, isSubmitting },
  } = useForm<CorporatePurchaseFormInput>({
    resolver: zodResolver(
      corporatePurchaseFormSchema
    ) as Resolver<CorporatePurchaseFormInput>,
    defaultValues: {
      type: "management",
      company_name: "",
      person_name: "",
      gift_recipient_name: "",
      amount: 0,
      currency: "TRY",
      is_paid: false,
      note: "",
    },
  });

  const type = useWatch({ control, name: "type" });
  const isCorporate = type === "corporate";
  const isStaffPremium = type === "staff_premium";
  // Personel primi (kıyafetle ödenen prim) kararı yönetimindir — mağaza görmez.
  const { data: me } = trpc.user.me.useQuery();
  const isAdminUser = me?.role === "admin";

  // store_id ve date form alanı değil — prop olarak gelir, submit anında eklenir.
  // Bu sayede prop değişimine bağlı stale form state sorunu yaşanmaz.
  const fileToBase64 = (f: File) =>
    new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
      r.onerror = () => reject(new Error("Dosya okunamadı"));
      r.readAsDataURL(f);
    });

  const onSubmit = async (vals: CorporatePurchaseFormInput) => {
    if (!storeId || !date) {
      toast.error("Mağaza ve tarih seçilmedi");
      return;
    }
    if (requireReceipt && !receiptFile) {
      toast.error("Alışveriş fişini yükle — tutar fişten doğrulanacak");
      return;
    }
    const receipt = receiptFile
      ? {
          receipt_base64: await fileToBase64(receiptFile),
          receipt_mime_type: receiptMime(receiptFile)!,
          receipt_filename: receiptFile.name,
        }
      : {};
    return create.mutateAsync({ ...vals, ...receipt, store_id: storeId, date });
  };

  // Validation sessiz fail'i önle — ilk hatayı toast olarak göster
  const onInvalid = (errs: Record<string, { message?: string }>) => {
    const first = Object.values(errs)[0];
    toast.error(first?.message ?? "Lütfen zorunlu alanları doldur");
  };

  return (
    <Card className={disabled ? "opacity-50" : ""}>
      <CardContent className="p-5">
        <div className="h-12 w-12 rounded-xl flex items-center justify-center bg-indigo-50 text-indigo-600 mb-3">
          <Building2 className="h-6 w-6" />
        </div>
        <div className="font-medium mb-1">Kurumsal & Yönetim Alışverişi</div>
        <div className="text-xs text-muted-foreground mb-3">
          {disabled
            ? "Önce mağaza ve tarih seç"
            : "Ödemesiz satış — kasa toplamına eklenir"}
        </div>

        <form onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-3">
          {/* Tip: Kurumsal / Yönetim */}
          <div>
            <Label className="text-xs">Tür</Label>
            <Controller
              control={control}
              name="type"
              render={({ field }) => (
                <div className={`grid gap-2 mt-1 ${isAdminUser ? "grid-cols-3" : "grid-cols-2"}`}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => field.onChange("management")}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      field.value === "management"
                        ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                        : "border-border text-muted-foreground hover:bg-accent/50"
                    }`}
                  >
                    Yönetim
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => field.onChange("corporate")}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      field.value === "corporate"
                        ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                        : "border-border text-muted-foreground hover:bg-accent/50"
                    }`}
                  >
                    Kurumsal
                  </button>
                  {isAdminUser ? (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => field.onChange("staff_premium")}
                      className={`rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                        field.value === "staff_premium"
                          ? "border-amber-500 bg-amber-50 text-amber-800"
                          : "border-border text-muted-foreground hover:bg-accent/50"
                      }`}
                    >
                      Personel primi
                    </button>
                  ) : null}
                </div>
              )}
            />
          </div>

          {/* Kurumsal ise şirket adı (opsiyonel) */}
          {isCorporate ? (
            <div>
              <Label htmlFor="company_name" className="text-xs">
                Şirket Adı (opsiyonel)
              </Label>
              <Input
                id="company_name"
                placeholder="örn. Kaner, Tip-İş, Orhan Şevketler"
                disabled={disabled}
                {...register("company_name")}
              />
            </div>
          ) : null}

          {/* İsim soyisim — her zaman zorunlu */}
          <div>
            <Label htmlFor="person_name" className="text-xs">
              İsim Soyisim <span className="text-rose-500">*</span>
            </Label>
            <Input
              id="person_name"
              placeholder="örn. Mert Ersözlü"
              disabled={disabled}
              {...register("person_name")}
            />
            {errors.person_name ? (
              <p className="text-xs text-destructive mt-1">
                {errors.person_name.message}
              </p>
            ) : null}
          </div>

          {/* Hediye edilen kişi — yalnız Derimod (Nebim fişi bu adla eşleşir) */}
          {!requireReceipt ? (
            <div>
              <Label htmlFor="gift_recipient_name" className="text-xs">
                Hediye Edilen Kişi (opsiyonel)
              </Label>
              <Input
                id="gift_recipient_name"
                placeholder="Hediye değilse boş bırak"
                disabled={disabled}
                {...register("gift_recipient_name")}
              />
              <p className="text-xs text-muted-foreground mt-1 leading-snug">
                Nebim&apos;de satış bu kişinin adına girildiyse yaz — fiş bu adla eşleşir.
              </p>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="amount" className="text-xs">
                Tutar <span className="text-rose-500">*</span>
              </Label>
              <Controller
                control={control}
                name="amount"
                render={({ field }) => (
                  <MoneyInput
                    id="amount"
                    placeholder="örn. 1.500,00"
                    disabled={disabled}
                    // amount şemada z.coerce.number() — INPUT tipi unknown.
                    value={
                      typeof field.value === "number" ? field.value : undefined
                    }
                    onChange={field.onChange}
                  />
                )}
              />
              {errors.amount ? (
                <p className="text-xs text-destructive mt-1">{errors.amount.message}</p>
              ) : null}
            </div>
            <div>
              <Label className="text-xs">Para Birimi</Label>
              <Controller
                control={control}
                name="currency"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={disabled}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          </div>

          {/* Ödeme durumu giriş anında sorulmaz — bu karta mağazada ödeme
              yapmayanlar (borçlular) girilir. Borç kapatınca Kurumsal & Yönetim
              analiz sayfasından 'ödendi' işaretlenir. */}
          {isStaffPremium ? (
            <p className="text-[11px] text-amber-800 bg-amber-50 rounded-md px-2.5 py-1.5">
              İlk ayında çalışana prim kıyafet olarak verilir. Borç yazılmaz; Kurumsal & Yönetim
              sayfasında &quot;Personel Primi&quot; altında görünür.
            </p>
          ) : (
          <p className="text-[11px] text-muted-foreground bg-muted/40 rounded-md px-2.5 py-1.5">
            Kayıt <span className="font-medium text-rose-600">borç</span> olarak
            eklenir. Ödendiğinde Kurumsal & Yönetim sayfasından işaretle.
          </p>
          )}

          <div>
            <Label htmlFor="note" className="text-xs">
              Not (opsiyonel)
            </Label>
            <Input
              id="note"
              placeholder="Detay..."
              disabled={disabled}
              {...register("note")}
            />
          </div>

          {/* Bilgi fişi — Mavi'de zorunlu; tutar fişten doğrulanır */}
          {requireReceipt ? (
            <div>
              <Label htmlFor="cp-receipt" className="text-xs">
                Alışveriş Fişi <span className="text-rose-500">*</span>
              </Label>
              <div
                role="button"
                tabIndex={disabled ? -1 : 0}
                onClick={openReceiptPicker}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openReceiptPicker();
                  }
                }}
                onDragEnter={onDragEnter}
                onDragLeave={onDragLeave}
                onDragOver={onDragOver}
                onDrop={onDrop}
                className={`mt-1 rounded-xl border-2 border-dashed p-4 text-center transition-all outline-none ${
                  disabled
                    ? "border-border bg-muted/20 cursor-not-allowed"
                    : dragActive
                      ? "border-primary bg-primary/5 cursor-copy"
                      : receiptFile
                        ? "border-emerald-300 bg-emerald-50/40 cursor-pointer"
                        : "border-border hover:border-primary/50 cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/40"
                }`}
              >
                <input
                  ref={receiptInputRef}
                  id="cp-receipt"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf"
                  className="hidden"
                  onChange={(e) => takeFile(e.target.files)}
                />
                {receiptFile ? (
                  <div className="flex items-center justify-center gap-2 text-sm text-emerald-700">
                    <Check className="h-4 w-4 shrink-0" />
                    <span className="truncate">{receiptFile.name}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setReceiptFile(null);
                      }}
                      className="text-muted-foreground hover:text-destructive shrink-0"
                      aria-label="Fişi kaldır"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                    <Upload className="h-4 w-4" />
                    {dragActive
                      ? "Bırak — fiş eklenecek"
                      : "Sürükle bırak veya seçmek için tıkla"}
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1 leading-snug">
                Fişteki &quot;Ödenecek Tutar&quot; girdiğin tutarla aynı olmalı —
                tutmazsa kayıt oluşmaz. Kişi bir kısmını kendi kartıyla ödediyse
                yalnız fişteki <span className="font-medium">nakit</span> tutarını gir.
              </p>
            </div>
          ) : null}

          <Button type="submit" disabled={disabled || isSubmitting} className="w-full">
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Kaydet"}
          </Button>
        </form>

        {rows && rows.length > 0 ? (
          <div className="mt-4 pt-3 border-t space-y-2">
            {rows.map((r) => (
              <div
                key={r.id}
                className="flex items-center gap-2 text-xs bg-indigo-50/40 rounded px-2 py-1.5"
              >
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">
                    {TRY_FORMATTER.format(Number(r.amount))} {r.currency}
                    {" · "}
                    {corporatePurchaseTypeLabel(r.type)}
                  </div>
                  <div className="text-muted-foreground truncate">
                    {r.company_name ? `${r.company_name} — ` : ""}
                    {r.person_name}
                    {r.gift_recipient_name ? ` → hediye: ${r.gift_recipient_name}` : ""} ·{" "}
                    {formatDistanceToNow(r.created_at, { addSuffix: true, locale: tr })}
                  </div>
                </div>
                {/* Borç/Ödendi durumu — gösterim; işaretleme analiz sayfasında */}
                <span
                  className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                    r.is_paid
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : "bg-rose-50 text-rose-700 border-rose-200"
                  }`}
                >
                  {r.is_paid ? <Check className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
                  {r.is_paid ? "Ödendi" : "Borç"}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-destructive hover:text-destructive shrink-0"
                  onClick={async () => {
                    if (
                      await confirmDialog({
                        title: "Alışveriş silinsin mi?",
                        description: "Bu kurumsal alışveriş kaydı kaldırılır.",
                        confirmLabel: "Sil",
                        destructive: true,
                      })
                    ) {
                      del.mutate({ id: r.id });
                    }
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
