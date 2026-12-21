"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { planMergeExtension } from "@/lib/merge-limits";

/** Bugün (cihazın saatiyle) — YYYY-MM-DD. */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const tr = (iso: string) => iso.split("-").reverse().join(".");

type AddedGroup = {
  id: string;
  added_date: string;
  daily_records: { id: string; date: Date | string; merge_index: number | null }[];
};

/**
 * "+ Gün ekle" — açık bir birleşmenin gün şeridinin sonunda durur (sahibi,
 * 21.12.2026: "günlerin yanına + işaret olsun, birleştirmek istediği günü
 * seçip devam etsin"). Yüklenmiş belgelere dokunmaz. Sınıra gelindiyse
 * (5 gün) hiç görünmez.
 */
export function AddMergeDay({
  groupId,
  days,
  maxDays,
  tone = "violet",
  onAdded,
}: {
  groupId: string;
  /** Grubun şimdiki günleri (YYYY-MM-DD). */
  days: string[];
  maxDays: number;
  tone?: "violet" | "orange";
  onAdded?: (group: AddedGroup) => void;
}) {
  const confirmDialog = useConfirm();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");

  const today = todayIso();
  const dates = [...days].sort();
  const last = dates[dates.length - 1] ?? today;

  const add = trpc.mergeGroup.addDay.useMutation({
    onSuccess: async (g) => {
      toast.success(
        g.summary_removed
          ? `${tr(g.added_date)} birleşmeye eklendi. Mağaza özetini son güne yeniden yükleyin.`
          : `${tr(g.added_date)} birleşmeye eklendi`
      );
      setOpen(false);
      setDate("");
      onAdded?.(g);
      // Gün şeridi, günün kartları ve uzlaşma hep grubun hâline bakar.
      await utils.invalidate();
    },
    onError: async (e, vars) => {
      // Sona gün eklenince eski son gündeki özet eksik kalır: sunucu sorar, mağaza onaylar.
      if (e.data?.code === "PRECONDITION_FAILED" && !vars.replace_summary) {
        const yes = await confirmDialog({
          title: "Mağaza özeti yeniden yüklenecek",
          description: e.message,
          confirmLabel: "Günü ekle",
        });
        if (yes) add.mutate({ ...vars, replace_summary: true });
        return;
      }
      toast.error(e.message);
    },
  });

  if (days.length >= maxDays) return null;

  const plan = date ? planMergeExtension(dates, date, maxDays, today) : null;
  const problem = plan && !plan.ok ? plan.message : null;

  const submit = () => {
    if (!date || !plan || !plan.ok || add.isPending) return;
    add.mutate({ id: groupId, date });
  };

  const chip =
    tone === "orange"
      ? "rounded-lg border-orange-400 bg-white text-orange-800 hover:bg-orange-100"
      : "rounded-full border-violet-400 bg-white text-violet-700 hover:bg-violet-50";
  const solid = tone === "orange" ? "bg-orange-600 hover:bg-orange-700" : "bg-violet-600 hover:bg-violet-700";

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          // Çoğu zaman eklenen gün, son günün ertesidir.
          const guess = nextDay(last);
          setDate(guess <= today ? guess : "");
          setOpen(true);
        }}
        className={`inline-flex items-center gap-1 border border-dashed px-3 py-1.5 text-xs font-semibold transition-colors ${chip}`}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        Gün ekle
      </button>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`add-merge-day-${groupId}`}>
        Birleşmeye eklenecek gün
      </label>
      <input
        id={`add-merge-day-${groupId}`}
        type="date"
        value={date}
        max={today}
        onChange={(e) => setDate(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") setOpen(false);
        }}
        autoFocus
        className="h-8 rounded-lg border border-input bg-white px-2 text-xs text-foreground"
      />
      <button
        type="button"
        onClick={submit}
        disabled={!date || !!problem || add.isPending}
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white disabled:opacity-50 ${solid}`}
      >
        {add.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
        Ekle
      </button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        disabled={add.isPending}
        className="h-8 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        Vazgeç
      </button>
      {problem ? (
        <span role="alert" className="basis-full text-xs text-rose-600">
          {problem}
        </span>
      ) : null}
    </span>
  );
}
