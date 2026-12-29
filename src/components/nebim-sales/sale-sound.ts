"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * YAZAR KASA SESİ ("ka-çing") — canlı satış ekranında yeni satış düşünce çalar
 * (sahibi, 26.12.2026). Ses dosyası yoktur; tarayıcıda üretilir: kısa bir
 * çekmece tıkırtısı, ardından zil, ardından birkaç bozuk para çınlaması.
 *
 * SES VARSAYILAN OLARAK AÇIKTIR (sahibi, 29.12.2026): ekran açık olduğu sürece
 * her satışta çalar; düğmeyle elle kapatılır ve bu tercih cihazda saklanır
 * (kapatan cihazda kapalı kalır, yeniden açana kadar).
 *
 * Tarayıcı sınırı: siteyle hiç etkileşim olmamış bir sekmede tarayıcı sesi
 * kendiliğinden başlatmayabilir. O durumda sayfaya ilk dokunuşta ses hazır
 * olur; düğme o ana kadar "Ses için dokunun" yazar.
 */

const outputs = new WeakMap<BaseAudioContext, GainNode>();

/** Tek çıkış zinciri (ses düzeyi + taşmaya karşı sıkıştırıcı), bağlam başına bir kez. */
function outputOf(ctx: BaseAudioContext): GainNode {
  let out = outputs.get(ctx);
  if (!out) {
    out = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 6;
    comp.attack.value = 0.002;
    comp.release.value = 0.2;
    out.connect(comp);
    comp.connect(ctx.destination);
    outputs.set(ctx, out);
  }
  return out;
}

/** Zil / para çınlaması: hızlı vuruş, üstel sönüm. */
function ping(ctx: BaseAudioContext, out: AudioNode, t: number, freq: number, peak: number, decay: number, type: OscillatorType = "sine") {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(g);
  g.connect(out);
  osc.start(t);
  osc.stop(t + decay + 0.02);
}

/** Zilin kısmi sesleri: [temel frekansın katı, tepe düzeyi, sönüm süresi sn]. */
const BELL: [number, number, number][] = [
  [1, 0.42, 1.1],
  [2.01, 0.26, 0.8],
  [2.76, 0.18, 0.55],
  [4.1, 0.09, 0.35],
  [5.43, 0.05, 0.25],
];
/** Bozuk paralar: [zilden sonra sn, frekans Hz, tepe düzeyi, sönüm sn]. */
const COINS: [number, number, number, number][] = [
  [0.1, 4186, 0.2, 0.16],
  [0.17, 5274, 0.17, 0.13],
  [0.23, 3520, 0.18, 0.17],
  [0.31, 6272, 0.13, 0.12],
  [0.38, 4699, 0.15, 0.15],
  [0.47, 5588, 0.1, 0.14],
];

/** Kasa sesini `at` anına kurar (yaklaşık 1,3 sn sürer). */
export function scheduleKaChing(ctx: BaseAudioContext, volume = 0.5, at: number = ctx.currentTime + 0.03): void {
  const out = outputOf(ctx);
  out.gain.setValueAtTime(volume, at);

  // "ka": çekmecenin mekanik tıkırtısı — kısa gürültü + alçak bir vuruş.
  const len = Math.floor(ctx.sampleRate * 0.07);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
  const noise = ctx.createBufferSource();
  noise.buffer = buf;
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 1800;
  band.Q.value = 0.8;
  const ng = ctx.createGain();
  ng.gain.value = 0.85;
  noise.connect(band);
  band.connect(ng);
  ng.connect(out);
  noise.start(at);

  const thump = ctx.createOscillator();
  const tg = ctx.createGain();
  thump.type = "triangle";
  thump.frequency.setValueAtTime(190, at);
  thump.frequency.exponentialRampToValueAtTime(90, at + 0.08);
  tg.gain.setValueAtTime(0.35, at);
  tg.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);
  thump.connect(tg);
  tg.connect(out);
  thump.start(at);
  thump.stop(at + 0.11);

  // "çing": zil.
  const bellAt = at + 0.11;
  for (const [mult, peak, decay] of BELL) ping(ctx, out, bellAt, 1975 * mult, peak, decay);
  // Çekmeceye düşen bozuk paralar.
  for (const [dt, freq, peak, decay] of COINS) ping(ctx, out, bellAt + dt, freq, peak, decay, "triangle");
}

const PREF_KEY = "nebim-live-sound";
/** Ses düğmesine konur; "ilk dokunuşta sesi hazırla" dinleyicisi bu düğmeyi atlar. */
export const SOUND_TOGGLE_ATTR = "data-sound-toggle";

type AudioCtor = typeof AudioContext;

/** Saklı tercih: yalnız elle kapatılmışsa ("0") kapalıdır; hiç dokunulmamışsa açıktır. */
export function soundPrefOn(stored: string | null): boolean {
  return stored !== "0";
}

/**
 * Sesin açık / kapalı durumu ve çalma işlevi.
 * - `enabled`: ses açık mı (varsayılan açık; elle kapatılınca cihazda saklanır).
 * - `ready`: tarayıcı şu an çalmaya izin veriyor mu.
 */
export function useSaleSound() {
  const [enabled, setEnabled] = useState(true);
  const [ready, setReady] = useState(false);
  const ctxRef = useRef<AudioContext | null>(null);
  const enabledRef = useRef(true);
  enabledRef.current = enabled;

  /** Ses bağlamını (yoksa) kurar; durumu değiştikçe `ready` güncellenir. */
  const ensure = useCallback((): AudioContext | null => {
    if (ctxRef.current) return ctxRef.current;
    const Ctor: AudioCtor | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    ctx.onstatechange = () => setReady(ctx.state === "running");
    ctxRef.current = ctx;
    return ctx;
  }, []);

  /** Kullanıcı hareketi içinde çağrılır: bağlamı başlatır ve başladığını bekler. */
  const unlock = useCallback(async (): Promise<AudioContext | null> => {
    const ctx = ensure();
    if (!ctx) return null;
    if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
    setReady(ctx.state === "running");
    return ctx.state === "running" ? ctx : null;
  }, [ensure]);

  /**
   * Dokunuş beklemeden dener. Tarayıcı izin veriyorsa ses hemen hazırdır;
   * vermiyorsa bağlam askıda kalır (resume() o zaman sonuçlanmayabilir, bu
   * yüzden BEKLENMEZ) ve ilk dokunuşta açılır.
   */
  const tryStart = useCallback(() => {
    const ctx = ensure();
    if (!ctx) return;
    if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
    setReady(ctx.state === "running");
  }, [ensure]);

  // Açılışta: elle kapatılmadıysa sesi kendiliğinden başlat.
  useEffect(() => {
    let on = true;
    try {
      on = soundPrefOn(window.localStorage.getItem(PREF_KEY));
    } catch {
      on = true;
    }
    setEnabled(on);
    if (!on) return;
    tryStart();
    // Tarayıcı izin vermediyse ilk dokunuş açar. Ses düğmesinin kendisine
    // basılıyorsa karışma: onu düğme yönetir (yoksa aynı dokunuş önce açar,
    // düğme de "açıktı" sanıp kapatır).
    const first = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(`[${SOUND_TOGGLE_ATTR}]`)) return;
      window.removeEventListener("pointerdown", first);
      window.removeEventListener("keydown", first);
      void unlock();
    };
    // Uzun süre açık kalan ekranda tarayıcı sesi askıya alırsa geri getir.
    const visible = () => {
      if (document.visibilityState === "visible" && enabledRef.current) tryStart();
    };
    window.addEventListener("pointerdown", first);
    window.addEventListener("keydown", first);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("pointerdown", first);
      window.removeEventListener("keydown", first);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [tryStart, unlock]);

  useEffect(
    () => () => {
      void ctxRef.current?.close().catch(() => undefined);
      ctxRef.current = null;
    },
    [],
  );

  /**
   * Düğme: açıkken basılırsa kapatır; kapalıyken ya da tarayıcı henüz izin
   * vermemişken basılırsa açar ve bir kez örnek çalar (düzeyi duysun diye).
   */
  const toggle = useCallback(async () => {
    const next = !(enabledRef.current && ctxRef.current?.state === "running");
    setEnabled(next);
    try {
      window.localStorage.setItem(PREF_KEY, next ? "1" : "0");
    } catch {
      // Saklanamazsa yalnız bu oturumda geçerli olur.
    }
    if (next) {
      const ctx = await unlock();
      if (ctx) scheduleKaChing(ctx);
    }
  }, [unlock]);

  /** Yeni satışta çağrılır; ses kapalıysa ya da tarayıcı izin vermiyorsa sessizce geçer. */
  const play = useCallback(() => {
    const ctx = ctxRef.current;
    if (!enabledRef.current || !ctx || ctx.state !== "running") return;
    scheduleKaChing(ctx);
  }, []);

  return { enabled, ready, toggle, play };
}
