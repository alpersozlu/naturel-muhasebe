"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  IdCard,
  ImageOff,
  ListChecks,
  Loader2,
  RotateCcw,
  ScanLine,
  ShieldAlert,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { MeritCardView, MeritInvoiceView, MeritStatus } from "@/server/services/merit/check";
import type { NebimSalesSelection } from "./nebim-filters";

/**
 * Merit %10 Kontrolü (sahibi, 09.10.2026): anlaşmalı otel çalışanına yapılan
 * %10 sepet indirimi gerçekten otel personeline mi yapıldı? Mağaza kartın
 * fotoğrafını çeker; burada fişteki müşteri adı kartla eşleşir. Kartı olmayan
 * fişler kırmızı ve en üstte. Kart fotoğrafları bu kutuya bırakılır.
 */

const TRY = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => TRY.format(n);
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");

const STATUS: Record<MeritStatus, { label: string; cls: string; icon: React.ReactNode }> = {
  missing: { label: "Kart yok", cls: "bg-rose-50 text-rose-800 ring-rose-200", icon: <ShieldAlert className="h-3.5 w-3.5" /> },
  ok_card: { label: "Kart var", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200", icon: <BadgeCheck className="h-3.5 w-3.5" /> },
  ok_list: { label: "Listede", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200", icon: <ListChecks className="h-3.5 w-3.5" /> },
  ok_no_card: { label: "Kartsız kabul", cls: "bg-sky-50 text-sky-800 ring-sky-200", icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  rejected: { label: "Reddedildi", cls: "bg-slate-100 text-slate-700 ring-slate-200", icon: <XCircle className="h-3.5 w-3.5" /> },
  not_required: { label: "Kart aranmaz", cls: "bg-muted text-muted-foreground ring-border", icon: null },
};
const ORDER: Record<MeritStatus, number> = { missing: 0, rejected: 1, ok_no_card: 2, ok_card: 3, ok_list: 3, not_required: 4 };
const APPROVED = (i: MeritInvoiceView) => (i.status === "ok_card" && !!i.card) || i.status === "ok_list";

const pct = (r: number | null) => (r == null ? "—" : `%${(r * 100).toFixed(1).replace(".", ",")}`);

function fileToBase64(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] ?? "");
    r.onerror = () => rej(new Error("dosya okunamadı"));
    r.readAsDataURL(f);
  });
}
const MIME_OK = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export function NebimMerit({ filters }: { filters: NebimSalesSelection }) {
  const utils = trpc.useUtils();
  // Sahibi (19.10.2026): önce "kartı var + fişi var (onaylı)", sonra "kartı var fişi yok",
  // sonra "fişi var kartı yok" — HEPSİ listelensin. Bu yüzden Merit sekmesi varsayılan
  // olarak TÜM DÖNEMİ (Ocak 2026'dan beri) okur; sayfadaki tarih aralığı isteğe bağlı.
  const [useDates, setUseDates] = useState(false);
  const input = { store_id: filters.storeId || undefined, date_from: useDates ? filters.dateFrom || undefined : undefined, date_to: useDates ? filters.dateTo || undefined : undefined };
  const q = trpc.merit.check.useQuery(input, { refetchOnWindowFocus: false });
  const refresh = () => void utils.merit.check.invalidate();
  const confirm = useConfirm();

  const upload = trpc.merit.uploadCards.useMutation();
  const read = trpc.merit.readCard.useMutation();
  const link = trpc.merit.link.useMutation({ onSuccess: () => { toast.success("Fiş karta bağlandı"); refresh(); }, onError: (e) => toast.error(e.message) });
  const decide = trpc.merit.decide.useMutation({ onSuccess: () => { toast.success("Karar kaydedildi"); refresh(); }, onError: (e) => toast.error(e.message) });
  const clear = trpc.merit.clear.useMutation({ onSuccess: () => { toast.success("Karar geri alındı"); refresh(); }, onError: (e) => toast.error(e.message) });
  const del = trpc.merit.deleteCard.useMutation({ onSuccess: () => { toast.success("Kart kaldırıldı"); refresh(); }, onError: (e) => toast.error(e.message) });
  const update = trpc.merit.updateCard.useMutation({ onSuccess: () => { toast.success("Kart güncellendi"); refresh(); }, onError: (e) => toast.error(e.message) });

  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [drag, setDrag] = useState(false);
  const [picker, setPicker] = useState<MeritInvoiceView | null>(null);
  const [decision, setDecision] = useState<{ inv: MeritInvoiceView; kind: "no_card_ok" | "rejected" } | null>(null);
  const [editing, setEditing] = useState<MeritCardView | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const ingest = async (list: FileList | File[]) => {
    const files = Array.from(list).filter((f) => MIME_OK.has(f.type));
    if (files.length === 0) {
      toast.error("Yalnız fotoğraf (JPG/PNG/HEIC) yüklenebilir");
      return;
    }
    setProgress({ done: 0, total: files.length });
    try {
      const payload = await Promise.all(files.map(async (f) => ({ name: f.name, mime_type: f.type as "image/jpeg", base64: await fileToBase64(f) })));
      const r = await upload.mutateAsync({ files: payload });
      if (r.skipped.length) toast.info(`${r.skipped.length} dosya atlandı: ${r.skipped.map((s) => `${s.name} (${s.reason})`).join(", ")}`);
      let done = 0;
      let unreadable = 0;
      for (const id of r.created) {
        const o = await read.mutateAsync({ id });
        if (!o.is_card || o.ocr_status !== "done") unreadable += 1;
        done += 1;
        setProgress({ done, total: r.created.length });
      }
      toast.success(`${r.created.length} kart yüklendi${unreadable ? ` · ${unreadable} tanesi okunamadı, kartlar listesinden düzeltin` : ""}`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Yükleme başarısız");
    } finally {
      setProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const data = q.data;
  const groups = useMemo(() => {
    const empty = { matched: [] as MeritInvoiceView[], cardsNoInvoice: [] as MeritCardView[], invoicesNoCard: [] as MeritInvoiceView[], others: [] as MeritInvoiceView[], badCards: [] as MeritCardView[] };
    if (!data) return empty;
    const byDate = (a: MeritInvoiceView, b: MeritInvoiceView) => b.invoice_date.localeCompare(a.invoice_date);
    const merit = data.invoices; // tüm anlaşmalı kurumlar
    const matched = merit.filter(APPROVED).sort(byDate);
    const noCard = merit.filter((i) => !APPROVED(i)).sort((a, b) => ORDER[a.status] - ORDER[b.status] || byDate(a, b));
    const usable = data.cards.filter((c) => c.is_card && c.ocr_status === "done" && !!c.full_name);
    const cardsNoInvoice = usable.filter((c) => c.linked === 0).sort((a, b) => (b.photo_date ?? b.uploaded_at).localeCompare(a.photo_date ?? a.uploaded_at));
    const badCards = data.cards.filter((c) => !(c.is_card && c.ocr_status === "done" && !!c.full_name));
    const others: MeritInvoiceView[] = [];
    return { matched, cardsNoInvoice, invoicesNoCard: noCard, others, badCards };
  }, [data]);

  if (q.isLoading || !data) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />
          Merit fişleri okunuyor…
        </CardContent>
      </Card>
    );
  }
  const k = data.kpi;
  const busy = !!progress;
  // "satış" = müşterinin ödediği; etiket tutarı (total) indirim öncesidir
  const sum = (list: MeritInvoiceView[]) => list.reduce((s, i) => s + i.paid, 0);
  const missingCount = groups.invoicesNoCard.filter((i) => i.status === "missing").length;
  const rowProps = (inv: MeritInvoiceView) => ({
    inv,
    onPick: () => setPicker(inv),
    onAccept: () => setDecision({ inv, kind: "no_card_ok" as const }),
    onReject: () => setDecision({ inv, kind: "rejected" as const }),
    onClear: async () => {
      if (await confirm({ title: "Karar geri alınsın mı?", description: `${inv.invoice_ref} yeniden otomatik eşleşmeye döner.`, confirmLabel: "Geri al" })) clear.mutate({ invoice_ref: inv.invoice_ref });
    },
  });
  const cardTile = (c: MeritCardView) => (
    <CardTile
      key={c.id}
      c={c}
      onRead={() => read.mutate({ id: c.id }, { onSuccess: refresh })}
      onEdit={() => setEditing(c)}
      onDelete={async () => {
        if (await confirm({ title: "Kart kaldırılsın mı?", description: `${c.full_name ?? c.source_name ?? "Kart"} listeden çıkar; ona bağlı elle kararlar silinir.`, confirmLabel: "Kaldır" })) del.mutate({ id: c.id });
      }}
    />
  );

  return (
    <Card
      className={cn("overflow-hidden", drag && "ring-2 ring-sky-300")}
      onDragEnter={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrag(true); } }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { if (!e.dataTransfer.types.includes("Files")) return; e.preventDefault(); setDrag(false); void ingest(e.dataTransfer.files); }}
    >
      <CardContent className="p-0">
        {/* Başlık + yükleme */}
        <div className="flex flex-wrap items-start gap-4 border-b px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <IdCard className="h-5 w-5 text-muted-foreground" />
              Otel Anlaşması %10 Kontrolü
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              Anlaşmalı kurumlar: Merit, Cratos, Lord&apos;s Palace, Les Ambassadeurs, Acapulco (Tip-İş kart programı dışı, burada yok). Üç kontrol: yönetim notunda kurum adı yazılı mı (sahibi işler) · fişte ek %10 gerçekten
              uygulanmış mı (dip iskonto) · fişteki ad mağazanın çektiği personel kartıyla tutuyor mu. Kart zorunlu: Girne baştan beri · Lefkoşa 08.10.2026&apos;dan itibaren.
            </p>
            <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" className="h-3.5 w-3.5" checked={useDates} onChange={(e) => setUseDates(e.target.checked)} />
              Sayfadaki tarih aralığını uygula {useDates ? "" : "(şu an tüm dönem — Ocak 2026'dan beri)"}
            </label>
          </div>
          <div className="flex items-center gap-2">
            <input ref={fileInput} type="file" accept="image/*,.heic" multiple hidden onChange={(e) => e.target.files && void ingest(e.target.files)} />
            <Button size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              {busy ? `Okunuyor ${progress!.done}/${progress!.total}` : "Kart fotoğrafı yükle"}
            </Button>
          </div>
        </div>

        {/* KPI */}
        <div className="grid grid-cols-2 gap-px border-b bg-border sm:grid-cols-3 lg:grid-cols-6">
          <Kpi label="Anlaşmalı fiş" value={String(k.invoices)} sub={`${money(k.paid_total)} ₺ ödenen · ${Object.entries(k.other_hotels).map(([h, n]) => `${h} ${n}`).join(" · ")}`} />
          <Kpi label="Kart / liste ile onaylı" value={String(groups.matched.length)} tone="text-emerald-700" sub={`${money(sum(groups.matched))} ₺ · kart ${k.with_card} · liste ${k.with_list}`} />
          <Kpi label="Kartı var · fişi yok" value={String(groups.cardsNoInvoice.length)} tone={groups.cardsNoInvoice.length ? "text-amber-700" : "text-emerald-700"} sub="kart yüklü, Merit fişi yok" />
          <Kpi label="Fişi var · kartı yok" value={String(groups.invoicesNoCard.length)} tone={missingCount ? "text-rose-700" : "text-emerald-700"} sub={missingCount ? `${missingCount} tanesi kontrol edilmeli` : "hepsi karara bağlı"} />
          <Kpi
            label="Ek %10 değil"
            value={String(k.extra_mismatch)}
            tone={k.double_discount ? "text-rose-700" : k.extra_mismatch ? "text-amber-700" : "text-emerald-700"}
            sub={[
              k.double_discount ? `${k.double_discount} fişte ÇİFT indirim` : null,
              k.note_incomplete ? `${k.note_incomplete} fişte yönetim notu eksik` : null,
              k.via_campaign ? `${k.via_campaign} fiş Nebim kampanyasıyla` : null,
            ].filter(Boolean).join(" · ") || "dip iskonto ≈ %10"}
          />
          <Kpi label="İndirim toplamı" value={`${money(k.discount_total)} ₺`} sub={`etiket ${money(k.total)} ₺ · satır + dip iskonto`} />
        </div>

        {/* 1) Kartı var + fişi var */}
        <Section
          tone="emerald"
          title="1 · Kartı var ya da listede, fişi var — onaylı"
          count={groups.matched.length}
          sub={`${money(sum(groups.matched))} ₺ satış · fişteki ad karttaki adla ya da kurumun personel listesiyle tutuyor`}
        >
          {groups.matched.length === 0 ? <Empty text="Henüz kartla eşleşmiş Merit fişi yok." /> : <ul className="divide-y">{groups.matched.map((inv) => <InvoiceRow key={inv.invoice_ref} {...rowProps(inv)} />)}</ul>}
        </Section>

        {/* 2) Kartı var, fişi yok */}
        <Section
          tone="amber"
          title="2 · Kartı var, fişi yok"
          count={groups.cardsNoInvoice.length}
          sub="kart yüklenmiş ama bu adla anlaşmalı indirim notlu fiş bulunamadı — kişi almamış ya da ad farklı yazılmış olabilir"
        >
          {groups.cardsNoInvoice.length === 0 && groups.badCards.length === 0 ? (
            <Empty text="Fişsiz kart yok." />
          ) : (
            <div className="grid grid-cols-1 gap-3 px-5 py-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {groups.cardsNoInvoice.map(cardTile)}
              {groups.badCards.map(cardTile)}
            </div>
          )}
        </Section>

        {/* 3) Fişi var, kartı yok */}
        <Section
          tone="rose"
          title="3 · Fişi var, kartı yok"
          count={groups.invoicesNoCard.length}
          sub={`${money(sum(groups.invoicesNoCard))} ₺ satış · ${missingCount} kontrol bekliyor · kartsız kabul / red / kural öncesi olanlar da burada`}
        >
          {groups.invoicesNoCard.length === 0 ? <Empty text="Kartsız Merit fişi yok." /> : <ul className="divide-y">{groups.invoicesNoCard.map((inv) => <InvoiceRow key={inv.invoice_ref} {...rowProps(inv)} />)}</ul>}
        </Section>


        {/* Personel listeleri */}
        <StaffListsPanel lists={data.staff_lists} onChanged={refresh} />

        {/* Eşleşmiş kartlar (küçük) */}
        <div className="border-t px-5 py-3 text-xs text-muted-foreground">
          Yüklü kart: {data.cards.length} · fişle eşleşen: {data.cards.filter((c) => c.linked > 0).length} · {drag ? "Bırakın — kartlar yüklenecek" : "Fotoğrafları bu kutuya sürükleyip bırakabilirsiniz"}
        </div>
      </CardContent>

      {picker ? (
        <CardPicker
          inv={picker}
          cards={data.cards.filter((c) => c.is_card && c.ocr_status === "done")}
          onClose={() => setPicker(null)}
          onPick={(cardId) => { link.mutate({ invoice_ref: picker.invoice_ref, card_id: cardId }); setPicker(null); }}
        />
      ) : null}
      {decision ? (
        <DecisionDialog
          inv={decision.inv}
          kind={decision.kind}
          onClose={() => setDecision(null)}
          onSave={(note) => { decide.mutate({ invoice_ref: decision.inv.invoice_ref, decision: decision.kind, note }); setDecision(null); }}
        />
      ) : null}
      {editing ? (
        <EditCardDialog
          c={editing}
          onClose={() => setEditing(null)}
          onSave={(v) => { update.mutate({ id: editing.id, ...v }); setEditing(null); }}
        />
      ) : null}
    </Card>
  );
}

const SECTION_TONE: Record<string, { bar: string; head: string; badge: string }> = {
  emerald: { bar: "border-l-emerald-500", head: "bg-emerald-50/60", badge: "bg-emerald-600 text-white" },
  amber: { bar: "border-l-amber-500", head: "bg-amber-50/60", badge: "bg-amber-500 text-white" },
  rose: { bar: "border-l-rose-500", head: "bg-rose-50/60", badge: "bg-rose-600 text-white" },
  slate: { bar: "border-l-slate-400", head: "bg-muted/40", badge: "bg-slate-500 text-white" },
};

function Section({ tone, title, count, sub, children }: { tone: keyof typeof SECTION_TONE; title: string; count: number; sub?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const t = SECTION_TONE[tone]!;
  return (
    <div className={cn("border-b border-l-4", t.bar)}>
      <button type="button" onClick={() => setOpen((o) => !o)} className={cn("flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left", t.head)}>
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
        <span className="font-semibold">{title}</span>
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", t.badge)}>{count}</span>
        {sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
      </button>
      {open ? children : null}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-5 py-6 text-center text-sm text-muted-foreground">{text}</div>;
}

const STAFF_HOTELS = ["Lord's Palace", "Les Ambassadeurs", "Cratos", "Merit", "Acapulco"] as const;

function StaffListsPanel({ lists, onChanged }: { lists: Array<{ hotel: string; count: number; uploaded_at: string | null; source_name: string | null }>; onChanged: () => void }) {
  const confirm = useConfirm();
  const [hotel, setHotel] = useState<(typeof STAFF_HOTELS)[number]>("Lord's Palace");
  const input = useRef<HTMLInputElement>(null);
  const upload = trpc.merit.staffUpload.useMutation({ onSuccess: (r) => { toast.success(`${r.hotel}: ${r.count} kişi yüklendi`); onChanged(); }, onError: (e) => toast.error(e.message) });
  const del = trpc.merit.staffDelete.useMutation({ onSuccess: () => { toast.success("Liste kaldırıldı"); onChanged(); }, onError: (e) => toast.error(e.message) });
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) {
      toast.error("Yalnız .xlsx yüklenebilir — eski .xls ise Excel'de 'Farklı kaydet' → .xlsx");
      return;
    }
    upload.mutate({ hotel, file_name: f.name, base64: await fileToBase64(f) });
    if (input.current) input.current.value = "";
  };
  return (
    <div className="border-t px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ListChecks className="h-4 w-4 text-muted-foreground" />
          Personel listeleri
          <span className="text-xs font-normal text-muted-foreground">kart yerine liste: fişteki ad listedeki adla tutarsa &quot;Listede&quot; sayılır</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <select value={hotel} onChange={(e) => setHotel(e.target.value as (typeof STAFF_HOTELS)[number])} className="h-8 rounded-md border bg-background px-2 text-sm">
            {STAFF_HOTELS.map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
          <input ref={input} type="file" accept=".xlsx" hidden onChange={(e) => void pick(e.target.files?.[0])} />
          <Button size="sm" variant="outline" disabled={upload.isPending} onClick={() => input.current?.click()}>
            {upload.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}
            Liste yükle (.xlsx)
          </Button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {lists.length === 0 ? <span className="text-xs text-muted-foreground">Henüz liste yok.</span> : null}
        {lists.map((l) => (
          <span key={l.hotel} className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs">
            <span className="font-medium">{l.hotel}</span>
            <span className="tabular-nums text-muted-foreground">{l.count} kişi{l.uploaded_at ? ` · ${dmy(l.uploaded_at)}` : ""}{l.source_name ? ` · ${l.source_name}` : ""}</span>
            <button
              type="button"
              className="text-muted-foreground hover:text-rose-700"
              title="Listeyi kaldır"
              onClick={async () => {
                if (await confirm({ title: `${l.hotel} listesi kaldırılsın mı?`, description: "Bu kurumun fişleri yeniden kart arar.", confirmLabel: "Kaldır" })) del.mutate({ hotel: l.hotel as (typeof STAFF_HOTELS)[number] });
              }}
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={cn("mt-0.5 text-xl font-semibold tabular-nums tracking-tight", tone)}>{value}</div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function Check({ ok, label, warn }: { ok: boolean; label: string; warn?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1", ok ? "text-emerald-700" : warn ? "text-amber-800" : "text-muted-foreground")} title={label}>
      {ok ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <XCircle className="h-3 w-3 shrink-0" />}
      <span className="truncate">{label}</span>
    </span>
  );
}

function StatusBadge({ s }: { s: MeritStatus }) {
  const m = STATUS[s];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", m.cls)}>
      {m.icon}
      {m.label}
    </span>
  );
}

function Thumb({ url, size = 44, alt }: { url: string | null; size?: number; alt: string }) {
  if (!url)
    return (
      <div className="flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" style={{ width: size, height: size }}>
        <ImageOff className="h-4 w-4" />
      </div>
    );
  return (
    <a href={url} target="_blank" rel="noreferrer" className="shrink-0" title="Kartı büyük aç">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt={alt} className="rounded-md object-cover ring-1 ring-border" style={{ width: size, height: size }} loading="lazy" />
    </a>
  );
}

function InvoiceRow({ inv, onPick, onAccept, onReject, onClear }: { inv: MeritInvoiceView; onPick: () => void; onAccept: () => void; onReject: () => void; onClear: () => void }) {
  const missing = inv.status === "missing";
  const decided = inv.match === "manual" || inv.status === "ok_no_card" || inv.status === "rejected";
  return (
    <li className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm", missing && "border-l-4 border-rose-500 bg-rose-50/40")}>
      <div className="w-24 shrink-0 tabular-nums text-muted-foreground">{dmy(inv.invoice_date)}</div>
      <div className="w-32 shrink-0 truncate text-xs text-muted-foreground" title={inv.invoice_ref}>
        {inv.store_name}
        <div className="truncate">{inv.invoice_ref}</div>
      </div>
      <div className="min-w-[180px] flex-1">
        <div className="flex items-center gap-2 font-medium">
          {inv.customer_name ?? <span className="text-muted-foreground">müşteri adı yok</span>}
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{inv.hotel}</span>
        </div>
        <div className="truncate text-xs text-muted-foreground" title={inv.note ?? ""}>
          {inv.salesperson_name ? `${inv.salesperson_name} · ` : ""}
          {inv.lines} satır · {inv.note ?? "—"}
        </div>
      </div>
      <div className="w-44 shrink-0 text-right tabular-nums">
        <div title="Müşterinin ödediği (KDV dahil)">{money(inv.paid)} ₺</div>
        <div className="text-xs text-muted-foreground" title="Etiket tutarı − indirim (satır + dip)">
          etiket {money(inv.total)} <span className="text-rose-700">−{money(inv.discount)}</span>
        </div>
      </div>
      <div className="flex w-64 shrink-0 items-center gap-2">
        {inv.card ? (
          <>
            <Thumb url={inv.card.url} alt={inv.card.full_name ?? "kart"} />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{inv.card.full_name}</div>
              <div className="text-xs text-muted-foreground">
                {inv.card.id_no ? `Sicil ${inv.card.id_no} · ` : ""}
                {inv.card.company ?? "Merit"}
                {inv.match === "auto" && inv.card.score != null ? ` · otomatik %${Math.round(inv.card.score * 100)}` : inv.match === "manual" ? " · elle bağlandı" : ""}
              </div>
            </div>
          </>
        ) : inv.list_match ? (
          <>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200">
              <ListChecks className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{inv.list_match.full_name}</div>
              <div className="text-xs text-muted-foreground">{inv.hotel} personel listesinde · %{Math.round(inv.list_match.score * 100)}</div>
            </div>
          </>
        ) : (
          <div className="text-xs text-muted-foreground">
            {inv.status === "ok_no_card" || inv.status === "rejected"
              ? (inv.review_note ?? "—")
              : inv.suggestions.length
                ? `Benzer kart: ${inv.suggestions[0]!.full_name} (%${Math.round(inv.suggestions[0]!.score * 100)})`
                : missing
                  ? "Kart fotoğrafı yok"
                  : "Kural öncesi — kart aranmaz"}
          </div>
        )}
      </div>
      <div className="flex w-44 shrink-0 flex-col gap-0.5 text-[11px]">
        <Check
          ok={inv.note_ok}
          label={inv.via_campaign ? "Kasada Merit kampanyası" : inv.note_ok ? "Yönetim notu: Merit" : inv.mgmt_note ? `Not: "${inv.mgmt_note.slice(0, 22)}"` : "Yönetim notu yok"}
        />
        <Check
          ok={inv.extra_ok}
          label={
            inv.double_discount
              ? `ÇİFT İNDİRİM: kampanya + elle ${pct(inv.extra_rate)}`
              : inv.via_campaign
                ? "Ek %10: Nebim hesapladı"
                : `Ek indirim ${pct(inv.extra_rate)}${inv.outlet_excluded ? " (outlet hariç)" : ""}${inv.extra_ok ? "" : " — %10 değil"}`
          }
          warn={!inv.extra_ok}
        />
        <StatusBadge s={inv.status} />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {decided ? (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onClear} title="Kararı geri al">
            <RotateCcw className="mr-1 h-3 w-3" />
            Geri al
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onPick}>
              <IdCard className="mr-1 h-3 w-3" />
              {inv.card ? "Değiştir" : "Kart seç"}
            </Button>
            {inv.status !== "ok_card" && inv.status !== "ok_list" ? (
              <>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onAccept}>
                  Kartsız kabul
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-rose-700" onClick={onReject}>
                  Reddet
                </Button>
              </>
            ) : null}
          </>
        )}
      </div>
    </li>
  );
}

function CardTile({ c, onRead, onEdit, onDelete }: { c: MeritCardView; onRead: () => void; onEdit: () => void; onDelete: () => void }) {
  const bad = c.ocr_status !== "done" || !c.is_card;
  return (
    <div className={cn("rounded-lg border bg-card p-2 text-xs", bad && "border-amber-300 bg-amber-50/40")}>
      <div className="flex items-start gap-2">
        <Thumb url={c.url} size={56} alt={c.full_name ?? "kart"} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{c.full_name ?? <span className="text-muted-foreground">{c.ocr_status === "pending" ? "okunmadı" : "ad okunamadı"}</span>}</div>
          <div className="truncate text-muted-foreground">
            {c.id_no ? `Sicil ${c.id_no}` : ""}
            {c.company ? ` · ${c.company}` : ""}
          </div>
          <div className="truncate text-muted-foreground">
            {c.photo_date ? `çekim ${dmy(c.photo_date)}` : (c.source_name ?? "")}
            {c.store_name ? ` · ${c.store_name} yükledi` : ""}
          </div>
          <div className={cn("mt-0.5", c.linked ? "text-emerald-700" : "text-muted-foreground")}>
            {c.linked
              ? `${c.linked} fişle eşleşti`
              : c.duplicate_of
                ? `Mükerrer kart — aynı kişinin ${c.duplicate_of.store_name ? `${c.duplicate_of.store_name} yüklemesi` : "diğer kartı"} fişle eşleşti; bu kopya kaldırılabilir`
              : c.other == null
                ? "eşleşme yok"
                : c.other.count === 0
                  ? "Anlaşmalı fiş yok · bu adla hiç alışveriş yok (Ocak 2026'dan beri)"
                  : c.other.merit_count > 0
                    ? `Anlaşmalı fiş var ama seçili tarih aralığının dışında (${c.other.merit_count} fiş, son ${dmy(c.other.merit_last!)}) — tarihi genişlet`
                    : `Anlaşmalı fiş yok · bu adla ${c.other.count} fiş var, kurum notu yazılmamış (son ${dmy(c.other.last_date!)})`}
          </div>
          {bad ? <div className="mt-0.5 text-amber-800">{c.ocr_error ?? "okuma bekliyor"}</div> : null}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1">
        {bad ? (
          <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={onRead}>
            <ScanLine className="mr-1 h-3 w-3" />
            Oku
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={onEdit}>
          Düzenle
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-[11px] text-muted-foreground" onClick={onDelete} title="Kaldır">
          <Trash2 className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

function CardPicker({ inv, cards, onClose, onPick }: { inv: MeritInvoiceView; cards: MeritCardView[]; onClose: () => void; onPick: (id: string) => void }) {
  const [qs, setQs] = useState("");
  const scoreOf = new Map(inv.suggestions.map((s) => [s.id, s.score]));
  const list = cards
    .filter((c) => !qs || (c.full_name ?? "").toLocaleLowerCase("tr").includes(qs.toLocaleLowerCase("tr")) || (c.id_no ?? "").includes(qs))
    .sort((a, b) => (scoreOf.get(b.id) ?? 0) - (scoreOf.get(a.id) ?? 0) || (a.full_name ?? "").localeCompare(b.full_name ?? "", "tr"));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Kart seç — {inv.customer_name ?? inv.invoice_ref}</DialogTitle>
          <DialogDescription>
            {dmy(inv.invoice_date)} · {inv.store_name} · {money(inv.paid)} ₺. Fişteki ada en çok benzeyen kartlar üstte.
          </DialogDescription>
        </DialogHeader>
        <Input autoFocus placeholder="Ad ya da sicil no ara" value={qs} onChange={(e) => setQs(e.target.value)} />
        <ul className="max-h-[50vh] divide-y overflow-y-auto">
          {list.map((c) => {
            const s = scoreOf.get(c.id);
            return (
              <li key={c.id}>
                <button type="button" onClick={() => onPick(c.id)} className="flex w-full items-center gap-3 px-1 py-2 text-left hover:bg-muted/50">
                  <Thumb url={c.url} size={40} alt={c.full_name ?? "kart"} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{c.full_name}</div>
                    <div className="text-xs text-muted-foreground">
                      {c.id_no ? `Sicil ${c.id_no} · ` : ""}
                      {c.company ?? "Merit"}
                      {c.photo_date ? ` · çekim ${dmy(c.photo_date)}` : ""}
                      {c.linked ? ` · ${c.linked} fişle eşli` : ""}
                    </div>
                  </div>
                  {s != null ? <span className={cn("text-xs tabular-nums", s >= 0.8 ? "text-emerald-700" : "text-muted-foreground")}>%{Math.round(s * 100)} benzer</span> : null}
                </button>
              </li>
            );
          })}
          {list.length === 0 ? <li className="py-6 text-center text-sm text-muted-foreground">Kart bulunamadı — önce fotoğrafı yükleyin.</li> : null}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DecisionDialog({ inv, kind, onClose, onSave }: { inv: MeritInvoiceView; kind: "no_card_ok" | "rejected"; onClose: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = useState("");
  const reject = kind === "rejected";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{reject ? "İndirimi reddet" : "Kartsız kabul et"}</DialogTitle>
          <DialogDescription>
            {inv.customer_name ?? inv.invoice_ref} · {dmy(inv.invoice_date)} · {inv.store_name}.{" "}
            {reject ? "Bu %10 indirim otel personeline yapılmamış sayılır; satıcıdan açıklama istenir." : "Kart fotoğrafı yok ama indirim hak edilmiş (kart sonradan görüldü vb.)."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Not (zorunlu — kim, neden)</Label>
          <Input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={reject ? "Örn. müşteri otel çalışanı değil, Ayşe'ye soruldu" : "Örn. kart WhatsApp'tan geldi, 10.10"} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
          <Button variant={reject ? "destructive" : "default"} disabled={note.trim().length < 3} onClick={() => onSave(note.trim())}>
            {reject ? "Reddet" : "Kabul et"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditCardDialog({ c, onClose, onSave }: { c: MeritCardView; onClose: () => void; onSave: (v: { full_name?: string; id_no?: string | null; company?: string | null; is_card?: boolean }) => void }) {
  const [name, setName] = useState(c.full_name ?? "");
  const [idNo, setIdNo] = useState(c.id_no ?? "");
  const [company, setCompany] = useState(c.company ?? "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Kartı düzenle</DialogTitle>
          <DialogDescription>Okuma hatalıysa karttaki adı aynen yazın; eşleştirme bu ada göre yapılır.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-3">
          <Thumb url={c.url} size={96} alt={c.full_name ?? "kart"} />
          <div className="flex-1 space-y-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Ad Soyad (karttaki gibi)</Label>
              <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Sicil no</Label>
                <Input value={idNo} onChange={(e) => setIdNo(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Kurum</Label>
                <Input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Merit Park" />
              </div>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Vazgeç
          </Button>
          <Button disabled={name.trim().length < 2} onClick={() => onSave({ full_name: name.trim(), id_no: idNo.trim() || null, company: company.trim() || null, is_card: true })}>
            Kaydet
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
