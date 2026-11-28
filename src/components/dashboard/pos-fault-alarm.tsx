"use client";

import { useState } from "react";
import { toast } from "sonner";
import { CreditCard, Loader2, CheckCircle2, ChevronRight } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { posFaultIssueLabel } from "@/lib/pos-fault";

function fmtDay(d: string | Date): string {
  return new Date(d).toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
}

function fmtStamp(d: string | Date): string {
  return new Date(d).toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  });
}

/**
 * Yönetici ana panosu: mağazaların bildirdiği açık POS arızaları.
 * Yalnız açık bildirim varsa görünür; satıra tıklayınca ayrıntı açılır,
 * "Çözüldü" deyince alarm kalkar.
 */
export function PosFaultAlarm() {
  const utils = trpc.useUtils();
  const { data } = trpc.posFault.listOpen.useQuery(undefined, { refetchInterval: 60_000 });
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const resolve = trpc.posFault.resolve.useMutation({
    onSuccess: () => {
      toast.success("Arıza çözüldü olarak işaretlendi");
      setOpenId(null);
      setNote("");
      utils.posFault.listOpen.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const rows = data ?? [];
  if (rows.length === 0) return null;
  const sel = rows.find((r) => r.id === openId) ?? null;
  const storeCount = new Set(rows.map((r) => r.store_id)).size;

  return (
    <div className="mb-6 rounded-2xl border-2 border-rose-300 bg-rose-50/70 p-4 shadow-sm animate-fade-in">
      <div className="flex items-start gap-3">
        <CreditCard className="h-6 w-6 shrink-0 text-rose-600" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-rose-900">
            POS arızası · {rows.length} bildirim{storeCount > 1 ? ` · ${storeCount} mağaza` : ""}
          </div>
          <div className="mt-0.5 text-xs text-foreground/70">
            Mağaza bir bankanın POS cihazının bozuk olduğunu bildirdi. Ayrıntı için tıklayın.
          </div>
          <ul className="mt-3 divide-y divide-rose-200/70 overflow-hidden rounded-xl border border-rose-200 bg-white">
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(r.id)}
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-rose-50/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">{r.store.brand.name} · {r.store.name}</span>
                    <span className="text-muted-foreground"> · {fmtDay(r.date)}</span>
                    <span className="block truncate text-xs text-rose-800">
                      {r.bank_name} POS · {posFaultIssueLabel(r.issue_type)}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <Dialog open={!!sel} onOpenChange={(o) => (o ? null : setOpenId(null))}>
        <DialogContent className="sm:max-w-md">
          {sel ? (
            <>
              <DialogHeader>
                <DialogTitle>{sel.bank_name} POS arızası</DialogTitle>
                <DialogDescription>
                  {sel.store.brand.name} · {sel.store.name} · {fmtDay(sel.date)}
                </DialogDescription>
              </DialogHeader>
              <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Banka</dt>
                <dd className="font-medium">{sel.bank_name}</dd>
                <dt className="text-muted-foreground">Arıza</dt>
                <dd className="font-medium">{posFaultIssueLabel(sel.issue_type)}</dd>
                <dt className="text-muted-foreground">Bildiren</dt>
                <dd>
                  {sel.reported_by_name ?? "—"}
                  <span className="text-muted-foreground"> · {fmtStamp(sel.created_at)}</span>
                </dd>
              </dl>
              <div className="rounded-lg bg-muted/60 px-3 py-2.5 text-sm whitespace-pre-wrap">{sel.description}</div>
              <div>
                <label htmlFor="pos-fault-note" className="text-xs text-muted-foreground">
                  Çözüm notu (isteğe bağlı)
                </label>
                <Input
                  id="pos-fault-note"
                  className="mt-1"
                  placeholder="Örn. banka teknisyeni cihazı değiştirdi"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpenId(null)}>
                  Kapat
                </Button>
                <Button
                  onClick={() => resolve.mutate({ id: sel.id, note: note.trim() || undefined })}
                  disabled={resolve.isPending}
                >
                  {resolve.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                  )}
                  Çözüldü
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
