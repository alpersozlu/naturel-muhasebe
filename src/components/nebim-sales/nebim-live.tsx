"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Maximize2, Minimize2, Volume2, VolumeX } from "lucide-react";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@/server/trpc/routers/_app";
import { trpc } from "@/lib/trpc";
import { SOUND_TOGGLE_ATTR, useSaleSound } from "./sale-sound";

type Snapshot = inferRouterOutputs<AppRouter>["nebimSales"]["live"];
type StoreCode = Snapshot["stores"][number]["code"];

/**
 * CANLI SATIŞ EKRANI (sahibi, 26.12.2026). Üç Derimod mağazasının bugünkü
 * satışı; köprü dakikada bir gönderdikçe yenilenir. Televizyona verilmek üzere
 * koyu, tek parça bir paneldir; "Tam ekran" ile ekranı kaplar.
 *
 * Tutarlar KDV dahildir (kasadan geçen para) ve her zaman kuruşuyla yazılır.
 */

const POLL_MS = 20_000;
/** Kasa saat dilimi — satış saatleri de bu saatle gösterilir. */
const TZ = "Asia/Famagusta";

// SARI bu ekranda "yeni satış" demektir; o yüzden Mağusa'nın listedeki sarısı
// burada mor (aynı renk iki anlam taşımasın).
const STORE_STYLE: Record<StoreCode, { dot: string; fill: string; lon: number; lat: number; label: "up" | "left" | "right" }> = {
  S01: { dot: "bg-sky-400", fill: "#38bdf8", lon: 33.36, lat: 35.18, label: "left" },
  S03: { dot: "bg-emerald-400", fill: "#34d399", lon: 33.32, lat: 35.34, label: "up" },
  S02: { dot: "bg-violet-400", fill: "#a78bfa", lon: 33.94, lat: 35.12, label: "right" },
};
const STORE_CODES: StoreCode[] = ["S01", "S03", "S02"];
/** Yeni satış rengi (amber-400). */
const NEW_RGB = "251,191,36";
/** Bu kadar dakika içindeki satış "yeni" sayılır ve sarı kalır. */
const NEW_MINUTES = 10;

const money = (n: number) => n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// ── Kıbrıs haritası ─────────────────────────────────────────────────────────
// Kıyı çizgisi (boylam, enlem), Akamas burnundan saat yönünde. Süs amaçlıdır;
// mağazaların adadaki yerini göstermeye yeter, ölçüm için kullanılmaz.
const COAST: [number, number][] = [
  [32.27, 35.1], [32.31, 34.96], [32.36, 34.85], [32.4, 34.75], [32.6, 34.68], [32.71, 34.64], [32.87, 34.66],
  [32.94, 34.57], [33.04, 34.56], [33.06, 34.67], [33.2, 34.71], [33.34, 34.72], [33.49, 34.78], [33.61, 34.81],
  [33.64, 34.92], [33.72, 34.98], [33.9, 34.94], [34.0, 34.98], [34.09, 34.96], [34.07, 35.02], [33.95, 35.12],
  [33.91, 35.19], [33.95, 35.29], [34.1, 35.36], [34.25, 35.45], [34.4, 35.55], [34.59, 35.69], [34.45, 35.64],
  [34.19, 35.55], [34.05, 35.48], [33.8, 35.41], [33.58, 35.36], [33.32, 35.34], [33.15, 35.35], [32.92, 35.4],
  [32.94, 35.28], [32.92, 35.17], [32.83, 35.14], [32.68, 35.18], [32.55, 35.17], [32.43, 35.04], [32.39, 35.04],
];
const MAP_W = 400;
const MAP_H = 250;
const K = 190;
const project = (lon: number, lat: number): [number, number] => [
  (lon - 32.2) * Math.cos((35.1 * Math.PI) / 180) * K + 10,
  (35.75 - lat) * K + 8,
];
const COAST_XY = COAST.map(([lon, lat]) => project(lon, lat));
function insideIsland(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = COAST_XY.length - 1; i < COAST_XY.length; j = i++) {
    const [xi, yi] = COAST_XY[i]!;
    const [xj, yj] = COAST_XY[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ── Küçük yardımcılar ───────────────────────────────────────────────────────

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Rakam yeni değere doğru kısa sürede "sayar". */
function useCountUp(target: number, reduced: boolean, ms = 900): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reduced || from.current === target) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      setShown(a + (target - a) * eased);
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      from.current = target;
    };
  }, [target, reduced, ms]);
  return shown;
}

function useNow(everyMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), everyMs);
    return () => window.clearInterval(id);
  }, [everyMs]);
  return now;
}

const kasaTime = (d: Date) => d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
/** Önceki gün açılıp bugün tamamlanan fişin saat yerine yazılan etiketi: "dün" ya da "20.12". */
const openedLabel = (openedOn: string, today: string) => {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${openedOn}T00:00:00Z`)) / 86_400_000);
  return days === 1 ? "dün" : `${openedOn.slice(8, 10)}.${openedOn.slice(5, 7)}`;
};
const kasaHour = (d: Date) => Number(d.toLocaleString("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ }));
const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00.000Z`).toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: "UTC" });
const weekdayOf = (iso: string) =>
  new Date(`${iso}T12:00:00.000Z`).toLocaleDateString("tr-TR", { weekday: "long", timeZone: "UTC" }).toLocaleLowerCase("tr");

type Link = { tone: "live" | "hourly" | "closed" | "down"; text: string };

/** Köprünün durumu: son aktarımın yaşına ve mağaza saatine göre. */
function linkStatus(lastIngest: string | null, now: Date): Link {
  if (!lastIngest) return { tone: "down", text: "Nebim aktarımı yok" };
  const last = new Date(lastIngest);
  const ageMin = (now.getTime() - last.getTime()) / 60_000;
  const at = kasaTime(last);
  const h = kasaHour(now);
  if (ageMin < 4) return { tone: "live", text: "Canlı" };
  if (h < 9 || h >= 22) return { tone: "closed", text: `Mağazalar kapalı · son aktarım ${at}` };
  if (ageMin < 75) return { tone: "hourly", text: `Son aktarım ${at}` };
  return { tone: "down", text: `Aktarım gelmiyor · son ${at}` };
}

const LINK_TONE: Record<Link["tone"], { dot: string; text: string; pulse: boolean }> = {
  live: { dot: "bg-emerald-400", text: "text-emerald-300", pulse: true },
  hourly: { dot: "bg-amber-400", text: "text-amber-200", pulse: false },
  closed: { dot: "bg-slate-500", text: "text-slate-400", pulse: false },
  down: { dot: "bg-rose-400", text: "text-rose-300", pulse: false },
};

// ── Parçalar ────────────────────────────────────────────────────────────────

/** Kart zemini: arkadaki canlı görsel hafifçe sezilir, yazı okunaklı kalır. */
const CARD = "rounded-xl border border-white/10 bg-[#0e1728]/80 backdrop-blur-[3px]";

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className={`${CARD} px-[clamp(0.75rem,1.2cqw,1.5rem)] py-[clamp(0.6rem,0.9cqw,1.1rem)]`}>
      <div className="text-[clamp(0.75rem,0.85cqw,1rem)] text-slate-400">{label}</div>
      <div className="mt-0.5 text-[clamp(1.05rem,1.7cqw,2.1rem)] font-semibold tabular-nums text-slate-50">{value}</div>
      {hint ? <div className="text-[clamp(0.75rem,0.75cqw,0.9rem)] text-slate-500">{hint}</div> : null}
    </div>
  );
}

/**
 * CANLI ARKA PLAN: panelin tamamına yayılan nokta ızgarası. Kıbrıs'ın içine
 * düşen noktalar parlak, deniz soluk; üç mağazadan sürekli halka halka dalga
 * yayılır. Yeni satışta o mağazadan SARI bir halka çıkar. Süs + durum
 * göstergesidir; rakamların hepsi yanındaki listelerde yazıyla durur.
 */
function LiveBackdrop({
  stores,
  bursts,
  reduced,
  anchorRef,
}: {
  stores: Snapshot["stores"];
  /** Yeni satış gelen mağazalar (halka bu değiştiğinde başlar). */
  bursts: Set<StoreCode>;
  reduced: boolean;
  /** Adanın oturacağı boşluk. */
  anchorRef: React.RefObject<HTMLDivElement>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const storesRef = useRef(stores);
  storesRef.current = stores;
  const burstAt = useRef<Partial<Record<StoreCode, number>>>({});
  useEffect(() => {
    const t = performance.now();
    bursts.forEach((c) => (burstAt.current[c] = t));
  }, [bursts]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const anchor = anchorRef.current;
    if (!canvas || !anchor) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    type Grid = { n: number; x: Float32Array; y: Float32Array; land: Uint8Array; d: Float32Array[]; size: number; landSize: number; k: number; cx: number; cy: number; w: number; h: number };
    let grid: Grid | null = null;

    const layout = () => {
      const box = canvas.getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      if (box.width < 10 || box.height < 10) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Ada, ayrılan boşluğa sığacak en büyük ölçekte ve biraz taşarak çizilir.
      const k = Math.min(a.width / MAP_W, a.height / MAP_H) * 1.22;
      const cx = a.left - box.left + a.width / 2;
      const cy = a.top - box.top + a.height / 2;
      const sxy = STORE_CODES.map((c) => project(STORE_STYLE[c].lon, STORE_STYLE[c].lat));
      // Deniz: tüm panele yayılan seyrek ızgara. Ada: kendi içinde sık ızgara
      // (şekli okunsun diye) — ikisi aynı dizilerde tutulur.
      const step = Math.max(10, box.width / 110);
      const cols = Math.ceil(box.width / step) + 1;
      const rows = Math.ceil(box.height / step) + 1;
      const pts: { x: number; y: number; mx: number; my: number; land: 0 | 1 }[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = c * step + (r % 2 ? step / 2 : 0);
          const y = r * step;
          const mx = (x - cx) / k + MAP_W / 2;
          const my = (y - cy) / k + MAP_H / 2;
          if (!insideIsland(mx, my)) pts.push({ x, y, mx, my, land: 0 });
        }
      }
      const ms = 4.4;
      for (let r = 0, my = 0; my <= MAP_H; r++, my = r * ms) {
        for (let mx = r % 2 ? ms / 2 : 0; mx <= MAP_W; mx += ms) {
          if (insideIsland(mx, my)) pts.push({ x: cx + (mx - MAP_W / 2) * k, y: cy + (my - MAP_H / 2) * k, mx, my, land: 1 });
        }
      }
      const n = pts.length;
      const g: Grid = { n, x: new Float32Array(n), y: new Float32Array(n), land: new Uint8Array(n), d: STORE_CODES.map(() => new Float32Array(n)), size: Math.max(1.4, step * 0.16), landSize: Math.max(1.9, k * 1.55), k, cx, cy, w: box.width, h: box.height };
      pts.forEach((q, i) => {
        g.x[i] = q.x;
        g.y[i] = q.y;
        g.land[i] = q.land;
        for (let j = 0; j < sxy.length; j++) g.d[j]![i] = Math.hypot(q.mx - sxy[j]![0], q.my - sxy[j]![1]);
      });
      grid = g;
    };

    const draw = (ms: number) => {
      const g = grid;
      if (!g) return;
      const t = ms / 1000;
      ctx.clearRect(0, 0, g.w, g.h);
      // Adanın arkasında yumuşak ışık.
      const glow = ctx.createRadialGradient(g.cx, g.cy, 0, g.cx, g.cy, MAP_W * g.k * 0.6);
      glow.addColorStop(0, "rgba(56,189,248,0.16)");
      glow.addColorStop(1, "rgba(56,189,248,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, g.w, g.h);

      // Kıyı çizgisi: köşe orta noktalarından geçen yumuşak eğri.
      const at = (i: number): [number, number] => {
        const [mx, my] = COAST_XY[(i + COAST_XY.length) % COAST_XY.length]!;
        return [g.cx + (mx - MAP_W / 2) * g.k, g.cy + (my - MAP_H / 2) * g.k];
      };
      ctx.beginPath();
      for (let i = 0; i <= COAST_XY.length; i++) {
        const [x0, y0] = at(i);
        const [x1, y1] = at(i + 1);
        if (i === 0) ctx.moveTo((x0 + x1) / 2, (y0 + y1) / 2);
        else ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(56,189,248,0.06)";
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = "rgba(186,230,253,0.30)";
      ctx.stroke();

      const st = storesRef.current;
      const max = Math.max(1, ...st.map((s) => s.net));
      const amp = STORE_CODES.map((c) => 0.45 + 0.55 * Math.sqrt(Math.max(0, st.find((s) => s.code === c)?.net ?? 0) / max));
      const burst = STORE_CODES.map((c) => {
        const at = burstAt.current[c];
        const age = at == null ? -1 : (ms - at) / 1000;
        return age >= 0 && age < 5 ? age : -1;
      });

      for (let i = 0; i < g.n; i++) {
        const land = g.land[i] === 1;
        let a = land ? 0.42 : 0.06;
        let hot = 0;
        for (let j = 0; j < STORE_CODES.length; j++) {
          const d = g.d[j]![i]!;
          const wave = Math.sin(d * 0.085 - t * 1.5);
          if (wave > 0) a += wave * wave * amp[j]! * (land ? 0.42 : 0.2) / (1 + (d / 85) * (d / 85));
          const age = burst[j]!;
          if (age >= 0) {
            const off = Math.abs(d - age * 62);
            if (off < 13) hot = Math.max(hot, (1 - off / 13) * (1 - age / 5));
          }
        }
        if (hot > 0) ctx.fillStyle = `rgba(${NEW_RGB},${Math.min(1, a + hot * 0.9).toFixed(3)})`;
        else ctx.fillStyle = land ? `rgba(186,230,253,${Math.min(0.95, a).toFixed(3)})` : `rgba(148,163,184,${Math.min(0.6, a).toFixed(3)})`;
        const sz = land ? g.landSize : g.size;
        ctx.fillRect(g.x[i]! - sz / 2, g.y[i]! - sz / 2, sz, sz);
      }

      // Mağaza işaretleri ve adları.
      ctx.font = `600 ${Math.max(12, 12.5 * g.k)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = "middle";
      STORE_CODES.forEach((c, j) => {
        const sty = STORE_STYLE[c];
        const [mx, my] = project(sty.lon, sty.lat);
        const x = g.cx + (mx - MAP_W / 2) * g.k;
        const y = g.cy + (my - MAP_H / 2) * g.k;
        const s = st.find((q) => q.code === c);
        const r = (4.5 + 4.5 * Math.sqrt(Math.max(0, s?.net ?? 0) / max)) * Math.max(1, g.k * 0.8);
        const age = burst[j]!;
        if (age >= 0) {
          ctx.beginPath();
          ctx.arc(x, y, r + age * 14 * Math.max(1, g.k * 0.8), 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${NEW_RGB},${(1 - age / 5).toFixed(3)})`;
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = age >= 0 && age < 2.5 ? `rgb(${NEW_RGB})` : sty.fill;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#0b1220";
        ctx.stroke();
        const gap = r + 7;
        ctx.textAlign = sty.label === "left" ? "right" : sty.label === "right" ? "left" : "center";
        const tx = sty.label === "left" ? x - gap : sty.label === "right" ? x + gap : x;
        const ty = sty.label === "up" ? y - gap - 4 : y;
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(11,18,32,0.85)";
        ctx.strokeText(s?.name ?? "", tx, ty);
        ctx.fillStyle = "#f1f5f9";
        ctx.fillText(s?.name ?? "", tx, ty);
      });
    };

    layout();
    const ro = new ResizeObserver(() => {
      layout();
      if (reduced) draw(0);
    });
    ro.observe(canvas);
    ro.observe(anchor);

    if (reduced) {
      draw(0);
      return () => ro.disconnect();
    }
    let raf = 0;
    let last = 0;
    const loop = (ms: number) => {
      // ~30 kare/sn yeter; televizyon tarayıcısını yormasın.
      if (ms - last >= 32) {
        last = ms;
        draw(ms);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [reduced, anchorRef]);

  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}

function TrendTooltip({ active, payload, label, compareDay }: { active?: boolean; payload?: { dataKey?: string; value?: number | null }[]; label?: number; compareDay: string }) {
  if (!active || !payload?.length || label == null) return null;
  const today = payload.find((p) => p.dataKey === "today")?.value;
  const prev = payload.find((p) => p.dataKey === "last_week")?.value;
  return (
    <div className="rounded-lg border border-white/15 bg-slate-900/95 px-3 py-2 text-xs text-slate-200 shadow-lg">
      <div className="mb-1 font-medium text-slate-50">Saat {hhmm(label)} itibarıyla</div>
      {today != null ? (
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 rounded bg-cyan-300" />Bugün</span>
          <span className="tabular-nums">{money(today)} ₺</span>
        </div>
      ) : null}
      {prev != null ? (
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 rounded bg-slate-400" />Geçen {compareDay}</span>
          <span className="tabular-nums">{money(prev)} ₺</span>
        </div>
      ) : null}
    </div>
  );
}

// ── Ekran ───────────────────────────────────────────────────────────────────

export function NebimLive() {
  const q = trpc.nebimSales.live.useQuery(undefined, { refetchInterval: POLL_MS, refetchOnWindowFocus: true });
  const data = q.data;
  const reduced = usePrefersReducedMotion();
  const now = useNow(15_000);
  const rootRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);

  // Yeni satışta kasa sesi: varsayılan açık, düğmeyle kapatılır (sahibi, 29.12.2026).
  const sound = useSaleSound();
  const playSound = useRef(sound.play);
  playSound.current = sound.play;
  const soundOn = sound.enabled && sound.ready;

  // Yeni gelen fişler: bir önceki yenilemede olmayan numaralar.
  const seen = useRef<Set<string> | null>(null);
  const lastTotal = useRef<number | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [pulsing, setPulsing] = useState<Set<StoreCode>>(new Set());
  const [bump, setBump] = useState<number | null>(null);
  useEffect(() => {
    if (!data) return;
    const refs = new Set(data.recent.map((r) => r.ref));
    const first = seen.current === null || lastTotal.current === null;
    if (!first) {
      const added = data.recent.filter((r) => !seen.current!.has(r.ref));
      const diff = Math.round((data.total_net - lastTotal.current!) * 100) / 100;
      if (added.length > 0) {
        // Kasa sesi yalnız gerçek satışta çalar; iade ve düzeltmede susar.
        if (added.some((r) => !r.is_return && r.net > 0)) playSound.current();
        setFresh(new Set(added.map((r) => r.ref)));
        setPulsing(new Set(added.map((r) => r.store_code).filter((c): c is StoreCode => c != null)));
      }
      if (diff !== 0) setBump(diff);
      if (added.length > 0 || diff !== 0) {
        const id = window.setTimeout(() => {
          setFresh(new Set());
          setPulsing(new Set());
          setBump(null);
        }, 9000);
        seen.current = refs;
        lastTotal.current = data.total_net;
        return () => window.clearTimeout(id);
      }
    }
    seen.current = refs;
    lastTotal.current = data.total_net;
  }, [data]);

  // Tam ekran + ekranın uyumaması (televizyon / tablet).
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useEffect(() => {
    if (!full) return;
    type Sentinel = { release: () => Promise<void> };
    let lock: Sentinel | null = null;
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Sentinel> } }).wakeLock;
    wl?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    return () => void lock?.release().catch(() => undefined);
  }, [full]);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  const total = useCountUp(data?.total_net ?? 0, reduced);
  const link = useMemo(() => linkStatus(data?.last_ingest_at ?? null, now), [data?.last_ingest_at, now]);
  const tone = LINK_TONE[link.tone];
  const compareDay = data ? weekdayOf(data.compare.date) : "";
  const storeMax = Math.max(1, ...(data?.stores.map((s) => s.net) ?? [1]));

  return (
    <div
      ref={rootRef}
      style={{ containerType: "inline-size" }}
      className={`relative isolate flex flex-col overflow-hidden bg-[#0b1220] text-slate-100 ${
        full ? "h-screen w-screen p-[2cqw]" : "rounded-2xl p-4 sm:p-6 xl:h-[calc(100vh-11rem)] xl:min-h-[620px]"
      }`}
    >
      {data ? <LiveBackdrop stores={data.stores} bursts={pulsing} reduced={reduced} anchorRef={mapRef} /> : null}
      {/* Başlık */}
      <div className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-[clamp(0.75rem,1.2cqw,1.6rem)]">
          {/* Logo siyah yazıdır; koyu zeminde beyaza çevrilir. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brands/derimod.png"
            alt="Derimod"
            className="h-[clamp(1.9rem,3.4cqw,4.2rem)] w-auto [filter:brightness(0)_invert(1)]"
          />
          <span className="h-[clamp(1.4rem,2.2cqw,2.8rem)] w-px bg-white/20" aria-hidden />
          <div>
            <h2 className="text-[clamp(1rem,1.5cqw,1.9rem)] font-semibold leading-tight tracking-tight text-slate-50">Canlı Satış</h2>
            <p className="text-[clamp(0.75rem,0.9cqw,1.05rem)] text-slate-400">
              {data ? longDate(data.date) : "—"} · {kasaTime(now)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className={`inline-flex items-center gap-2 text-[clamp(0.75rem,0.9cqw,1.05rem)] ${tone.text}`} role="status">
            <span className="relative flex h-2.5 w-2.5">
              {tone.pulse && !reduced ? <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${tone.dot}`} /> : null}
              <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${tone.dot}`} />
            </span>
            {link.text}
          </span>
          <button
            type="button"
            onClick={() => void sound.toggle()}
            {...{ [SOUND_TOGGLE_ATTR]: "" }}
            aria-pressed={soundOn}
            title={soundOn ? "Yeni satışta kasa sesi çalar — kapatmak için basın" : sound.enabled ? "Tarayıcı sesi henüz başlatmadı — bir kez basın" : "Ses kapalı — açmak için basın"}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 ${
              soundOn ? "border-amber-400/60 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20" : "border-white/15 text-slate-200 hover:bg-white/10"
            }`}
          >
            {soundOn ? <Volume2 className="h-4 w-4" aria-hidden /> : <VolumeX className="h-4 w-4" aria-hidden />}
            {soundOn ? "Ses açık" : sound.enabled ? "Ses için dokunun" : "Ses kapalı"}
          </button>
          <button
            type="button"
            onClick={toggleFull}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/15 px-3 text-sm text-slate-200 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"
          >
            {full ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />}
            {full ? "Tam ekrandan çık" : "Tam ekran"}
          </button>
        </div>
      </div>

      {q.isError && !data ? (
        <p className="relative mt-10 text-sm text-rose-300">Satışlar okunamadı. Sayfayı yenileyin; sürerse Nebim aktarımını kontrol edin.</p>
      ) : !data ? (
        <p className="relative mt-10 text-sm text-slate-400">Bugünün satışları okunuyor…</p>
      ) : (
        <div className="relative mt-[clamp(1rem,1.6cqw,2.2rem)] grid min-h-0 flex-1 gap-[clamp(1rem,1.6cqw,2.2rem)] xl:grid-cols-[1.3fr_1.05fr_1.1fr]">
          {/* 1) Bugünün toplamı + gün içi seyir */}
          <section className="flex min-h-0 min-w-0 flex-col">
            <div className="text-[clamp(0.75rem,0.95cqw,1.15rem)] text-slate-400">Bugünkü satış · KDV dahil</div>
            <div className="text-[clamp(2.1rem,5.2cqw,6.5rem)] font-semibold leading-none tracking-tight tabular-nums text-white" aria-live="polite">
              {money(total)} <span className="text-[0.55em] font-medium text-slate-300">₺</span>
            </div>
            {/* Satır yüksekliği sabit: yeni satış rozeti gelip giderken alttakiler oynamaz. */}
            <p className="mt-2 flex min-h-[2em] flex-wrap items-center gap-x-2 text-[clamp(0.75rem,0.95cqw,1.15rem)] text-slate-300">
              {data.last_receipt ? (
                <span>
                  Son satış {data.last_receipt.time ?? "—"} · {data.last_receipt.store_name} ·{" "}
                  <span className="tabular-nums text-slate-50">{money(data.last_receipt.net)} ₺</span>
                </span>
              ) : (
                <span>Bugün henüz satış yok.</span>
              )}
              {bump != null ? (
                <span className={`rounded-full px-2.5 py-0.5 font-semibold tabular-nums ${bump > 0 ? "bg-amber-400 text-slate-950" : "bg-rose-400/15 text-rose-300"}`}>
                  {bump > 0 ? "+" : "−"}
                  {money(Math.abs(bump))} ₺
                </span>
              ) : null}
            </p>

            <div className="mt-[clamp(0.9rem,1.3cqw,1.8rem)] grid grid-cols-2 gap-3">
              <Tile label="Fiş" value={String(data.receipt_count)} hint={data.return_count > 0 ? `${data.return_count} iade · −${money(Math.abs(data.return_total))} ₺` : undefined} />
              <Tile label="Ortalama sepet" value={`${money(data.avg_basket)} ₺`} hint={data.open_count > 0 ? `Kasada açık ${data.open_count} fiş (toplama girmez)` : undefined} />
            </div>

            <div className={`mt-[clamp(0.9rem,1.3cqw,1.8rem)] flex min-h-[220px] flex-1 flex-col overflow-hidden ${CARD} p-[clamp(0.75rem,1.1cqw,1.4rem)]`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[clamp(0.75rem,0.95cqw,1.15rem)] font-medium text-slate-200">Gün içi toplam</div>
                <div className="flex items-center gap-4 text-[clamp(0.75rem,0.8cqw,0.95rem)] text-slate-400">
                  <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-cyan-300" />Bugün</span>
                  <span className="inline-flex items-center gap-1.5"><span className="h-0 w-4 border-t-2 border-dashed border-slate-400" />Geçen {compareDay}</span>
                </div>
              </div>
              <div className="mt-2 min-h-[130px] flex-1">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.series} margin={{ top: 8, right: 18, bottom: 0, left: 18 }}>
                    <defs>
                      <linearGradient id="liveToday" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#67e8f9" stopOpacity={0.28} />
                        <stop offset="100%" stopColor="#67e8f9" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" vertical={false} />
                    <XAxis
                      dataKey="m"
                      type="number"
                      domain={[540, 1260]}
                      ticks={[540, 720, 900, 1080, 1260]}
                      interval={0}
                      tickFormatter={(m: number) => hhmm(m)}
                      tick={{ fill: "#94a3b8", fontSize: 12 }}
                      axisLine={{ stroke: "rgba(148,163,184,0.25)" }}
                      tickLine={false}
                    />
                    <YAxis hide domain={[0, "auto"]} />
                    <Tooltip content={<TrendTooltip compareDay={compareDay} />} cursor={{ stroke: "rgba(226,232,240,0.35)", strokeWidth: 1 }} />
                    <Line dataKey="last_week" stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 5" dot={false} isAnimationActive={false} />
                    <Area dataKey="today" stroke="#67e8f9" strokeWidth={2} fill="url(#liveToday)" dot={false} activeDot={{ r: 4, stroke: "#0b1220", strokeWidth: 2 }} isAnimationActive={false} connectNulls={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[clamp(0.75rem,0.9cqw,1.05rem)] text-slate-300">
                Geçen {compareDay} bu saatte <span className="tabular-nums text-slate-50">{money(data.compare.same_time)} ₺</span>
                {data.compare.pct != null ? (
                  <span className={`inline-flex items-center gap-0.5 font-medium ${data.compare.pct >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                    {data.compare.pct >= 0 ? <ArrowUpRight className="h-4 w-4" aria-hidden /> : <ArrowDownRight className="h-4 w-4" aria-hidden />}
                    %{Math.abs(data.compare.pct).toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}{" "}
                    {data.compare.pct >= 0 ? "önde" : "geride"}
                  </span>
                ) : null}
              </p>
            </div>
          </section>

          {/* 2) Mağazalar — ada, arkadaki canlı görselde çizilir; üstteki boşluk onun yeridir. */}
          <section className="flex min-h-0 min-w-0 flex-col">
            <div ref={mapRef} className="min-h-[230px] flex-1" role="img" aria-label="Kıbrıs haritasında üç mağaza" />
            <ul className={`${CARD} space-y-[clamp(0.6rem,0.9cqw,1.2rem)] p-[clamp(0.75rem,1.1cqw,1.4rem)]`}>
              {data.stores.map((s) => (
                <li key={s.code}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="inline-flex items-center gap-2 text-[clamp(0.85rem,1.1cqw,1.35rem)] font-medium text-slate-100">
                      <span className={`h-2.5 w-2.5 rounded-full ${STORE_STYLE[s.code].dot}`} aria-hidden />
                      {s.name}
                    </span>
                    <span className="text-[clamp(0.9rem,1.25cqw,1.55rem)] font-semibold tabular-nums text-slate-50">{money(s.net)} ₺</span>
                  </div>
                  <div className="mt-1 h-1 rounded-full bg-white/10">
                    <div className={`h-1 rounded-full ${STORE_STYLE[s.code].dot}`} style={{ width: `${Math.max(0, Math.min(100, (s.net / storeMax) * 100))}%` }} />
                  </div>
                  <div className="mt-1 text-[clamp(0.75rem,0.8cqw,0.95rem)] text-slate-400">
                    {s.receipts} fiş{s.last_time ? ` · son satış ${s.last_time}` : " · bugün satış yok"}
                    {s.open_receipts > 0 ? ` · ${s.open_receipts} açık fiş` : ""}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {/* 3) Son satışlar — en son satış SARI; son dakikalarda gelenler sarı çerçeveli */}
          <section className={`flex min-h-0 min-w-0 flex-col ${CARD} p-[clamp(0.75rem,1.1cqw,1.4rem)]`}>
            <div className="flex items-center justify-between gap-2">
              <div className="text-[clamp(0.75rem,0.95cqw,1.15rem)] font-medium text-slate-200">Son satışlar</div>
              {data.last_receipt ? (
                <div className="inline-flex items-center gap-1.5 text-[clamp(0.75rem,0.8cqw,0.95rem)] text-slate-400">
                  <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" aria-hidden />
                  en son satış
                </div>
              ) : null}
            </div>
            {data.recent.length === 0 ? (
              <p className="mt-4 text-[clamp(0.75rem,0.95cqw,1.15rem)] text-slate-400">Bugün henüz fiş kesilmedi.</p>
            ) : (
              <ul className="mt-2 min-h-0 flex-1 space-y-1 xl:overflow-hidden">
                {data.recent.map((r) => {
                  const latest = r.ref === data.last_receipt?.ref;
                  const age = r.minutes == null ? null : data.now_minutes - r.minutes;
                  const recent = !r.is_return && !latest && (fresh.has(r.ref) || (age != null && age >= 0 && age <= NEW_MINUTES));
                  const row = latest ? "bg-amber-400 text-slate-950" : recent ? "bg-amber-400/10 ring-1 ring-inset ring-amber-400/50" : "";
                  const sub = latest ? "text-slate-800" : "text-slate-400";
                  return (
                    <li key={r.ref} className={`flex items-center gap-3 rounded-lg px-2.5 py-[clamp(0.4rem,0.6cqw,0.8rem)] transition-colors duration-700 ${row}`}>
                      <span className={`w-[3.2em] shrink-0 text-[clamp(0.75rem,0.9cqw,1.05rem)] tabular-nums ${sub}`}>{r.time ?? (r.opened_on ? openedLabel(r.opened_on, data.date) : "—")}</span>
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${r.store_code ? STORE_STYLE[r.store_code].dot : "bg-slate-500"} ${latest ? "ring-2 ring-slate-950" : ""}`}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        {latest ? (
                          // En son satışta ürünlerin hepsi yazılır.
                          <span className="block text-[clamp(0.8rem,1cqw,1.2rem)] font-semibold leading-snug">
                            {r.items.length > 0 ? r.items.join(" · ") : "Ürün"}
                            {r.item_count > r.items.length ? ` +${r.item_count - r.items.length}` : ""}
                          </span>
                        ) : (
                          <span className="block truncate text-[clamp(0.78rem,0.95cqw,1.15rem)] text-slate-100">
                            {r.first_item ?? "Ürün"}
                            {r.item_count > 1 ? <span className="text-slate-400"> +{r.item_count - 1}</span> : null}
                          </span>
                        )}
                        <span className={`block truncate text-[clamp(0.75rem,0.78cqw,0.92rem)] ${sub}`}>
                          {r.store_name}
                          {r.salesperson ? ` · ${r.salesperson}` : ""}
                          {latest ? " · en son satış" : recent ? " · yeni" : ""}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 text-right text-[clamp(0.8rem,1cqw,1.25rem)] tabular-nums ${
                          latest ? "font-bold text-slate-950" : r.is_return ? "font-medium text-rose-300" : recent ? "font-semibold text-amber-200" : "font-medium text-slate-50"
                        }`}
                      >
                        {r.is_return ? <span className="mr-1 text-[0.8em] font-normal">İade</span> : null}
                        {r.net < 0 ? "−" : ""}
                        {money(Math.abs(r.net))} ₺
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
