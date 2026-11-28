"use client";

import { useState } from "react";
import { toast } from "sonner";
import { CreditCard, Loader2, CheckCircle2, AlertTriangle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { POS_FAULT_ISSUES, posFaultIssueLabel } from "@/lib/pos-fault";

const OTHER = "__other__";

function fmtDay(d: string | Date): string {
  return new Date(d).toLocaleDateString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
}

function Chip({
  active,
  onClick,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ring-1 transition-colors disabled:opacity-50 ${
        active
          ? "bg-rose-600 text-white ring-rose-600"
          : "bg-card text-foreground/80 ring-border hover:bg-muted"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * POS Arızası — bir bankanın POS cihazı bozulunca mağaza bildirir:
 * 1) banka, 2) arızanın türü, 3) ne olduğunu açıklama → Bildir.
 * Bildirim yöneticinin ana panosuna alarm olarak düşer.
 */
export function PosFaultCard({ storeId, date }: { storeId: string; date: string }) {
  const disabled = !storeId || !date;
  const utils = trpc.useUtils();

  const [bank, setBank] = useState("");
  const [otherBank, setOtherBank] = useState("");
  const [issue, setIssue] = useState("");
  const [desc, setDesc] = useState("");

  const banks = trpc.posFault.bankOptions.useQuery({ store_id: storeId }, { enabled: !!storeId });
  const reports = trpc.posFault.listForStore.useQuery({ store_id: storeId }, { enabled: !!storeId });

  const create = trpc.posFault.create.useMutation({
    onSuccess: () => {
      toast.success("POS arızası bildirildi — yöneticiye alarm gitti");
      setBank("");
      setOtherBank("");
      setIssue("");
      setDesc("");
      utils.posFault.listForStore.invalidate({ store_id: storeId });
      utils.posFault.listOpen.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const bankName = bank === OTHER ? otherBank.trim() : bank;
  const canSubmit = !disabled && bankName.length >= 2 && !!issue && desc.trim().length >= 10 && !create.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    create.mutate({ store_id: storeId, date, bank_name: bankName, issue_type: issue, description: desc.trim() });
  };

  const open = (reports.data ?? []).filter((r) => !r.resolved_at);
  const resolved = (reports.data ?? []).filter((r) => r.resolved_at).slice(0, 3);

  return (
    <Card className={disabled ? "opacity-50" : ""}>
      <CardContent className="p-5">
        <div className="h-12 w-12 rounded-xl flex items-center justify-center bg-rose-50 text-rose-600 mb-3">
          <CreditCard className="h-6 w-6" />
        </div>
        <div className="font-medium mb-1">POS Arızası</div>
        <div className="text-xs text-muted-foreground mb-3">
          {disabled ? "Önce mağaza ve tarih seç" : "Bir bankanın POS cihazı bozulduysa buradan bildir"}
        </div>

        <form onSubmit={submit} className="space-y-3">
          <div>
            <Label className="text-xs">1. Hangi bankanın POS'u?</Label>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {(banks.data ?? []).map((b) => (
                <Chip key={b} active={bank === b} onClick={() => setBank(b)} disabled={disabled}>
                  {b}
                </Chip>
              ))}
              <Chip active={bank === OTHER} onClick={() => setBank(OTHER)} disabled={disabled}>
                Diğer
              </Chip>
            </div>
            {bank === OTHER ? (
              <Input
                className="mt-2"
                placeholder="Banka adı"
                value={otherBank}
                onChange={(e) => setOtherBank(e.target.value)}
                maxLength={60}
              />
            ) : null}
          </div>

          {bankName ? (
            <div>
              <Label className="text-xs">2. Nesi bozuk?</Label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {POS_FAULT_ISSUES.map((i) => (
                  <Chip key={i.key} active={issue === i.key} onClick={() => setIssue(i.key)}>
                    {i.label}
                  </Chip>
                ))}
              </div>
            </div>
          ) : null}

          {bankName && issue ? (
            <div>
              <Label htmlFor="pos-fault-desc" className="text-xs">
                3. Ne oldu? Kısaca açıkla
              </Label>
              <textarea
                id="pos-fault-desc"
                rows={3}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                maxLength={1000}
                placeholder="Örn. sabahtan beri kart takınca 'bağlantı hatası' veriyor, müşteriler diğer POS'tan ödedi"
                className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {desc.trim().length > 0 && desc.trim().length < 10 ? (
                <p className="text-[11px] text-muted-foreground mt-1">Biraz daha açıkla (en az 10 harf).</p>
              ) : null}
            </div>
          ) : null}

          <Button type="submit" className="w-full" disabled={!canSubmit}>
            {create.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
            Arızayı Bildir
          </Button>
        </form>

        {open.length > 0 || resolved.length > 0 ? (
          <div className="mt-3 pt-3 border-t space-y-1.5">
            {open.map((r) => (
              <div key={r.id} className="flex items-start gap-1.5 text-[11px] text-rose-800">
                <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                <span>
                  <span className="font-semibold">{r.bank_name}</span> · {posFaultIssueLabel(r.issue_type)} ·{" "}
                  {fmtDay(r.date)} — yönetici bekleniyor
                </span>
              </div>
            ))}
            {resolved.map((r) => (
              <div key={r.id} className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                <CheckCircle2 className="h-3 w-3 mt-0.5 shrink-0 text-emerald-600" />
                <span>
                  {r.bank_name} · {posFaultIssueLabel(r.issue_type)} · {fmtDay(r.date)} — çözüldü
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
