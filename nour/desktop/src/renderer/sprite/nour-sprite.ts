/**
 * <nour-sprite> — Nour's animation engine (v2): frame-by-frame sprite sheets with designed transitions.
 *
 * Assets (assets/sprites/nx/): small sprite sheets (≤16 frames each) for every state loop and its
 * transition clips, mouth visemes, and atlas.json (frame size, per-frame cells, exit points, mouth anchors).
 *
 * How it stays smooth:
 *  - every state has an in-clip (it grows out of a shared NEUTRAL pose) and out-clips from several
 *    exit points (it settles back into NEUTRAL while still moving), so A → B always plays
 *    A.out → B.in with no pose jump; low-motion states (idle) blend directly
 *  - frames are drawn at display rate (60 Hz) with additive cross-dissolve between neighbouring
 *    frames ("lighter" compositing keeps full opacity), and between clips when blending
 *  - one-shot actions (greeting, success, celebrating, waking) are never interrupted halfway
 *  - sheets load lazily and are evicted when unused; nothing renders while hidden
 *
 * Lip sync is driven by the speech itself: word boundary events from the voice + the letters of
 * each word → timed visemes (closed for m/b/p, round for o/u, teeth for f/v...). With a real audio
 * stream, `level` (loudness) can drive the mouth instead.
 *
 *   const nour = document.querySelector("nour-sprite");
 *   await nour.load("assets/sprites/nx/");      // or load(atlasObject, { "idle.webp": "data:..." })
 *   nour.state = "thinking";                    // any of nour.states
 *   await nour.say("Salut ! Ready?", voice);    // NourVoice: speaks + lip-sync + expressions
 */

export interface Clip { state: string; kind: "loop" | "in" | "out"; frames: number; fps: number; cols: number; cells: [string, number][]; exit?: number; mouthAnchors?: [number, number, number][] }
export interface StateInfo { frames: number; fps: number; loop: boolean; oneShot: boolean; next: string | null; exits: number[] | "any" | string; variantOf: string | null; inFrames: number }
export interface Atlas { version: number; frame: { w: number; h: number }; states: Record<string, StateInfo>; clips: Record<string, Clip>;
  mouth: { sheet: string; w: number; h: number; scale: number; cx: number; cy: number; visemes: string[] } }
export interface WordInfo { word: string; charIndex: number; phrase: string }
export interface Speaker {
  speak(text: string, hooks: { onStart?: () => void; onPhrase?: (phrase: string, estMs: number) => void; onWord?: (w?: WordInfo) => void; onEnd?: () => void }): Promise<void>;
  stop(): void; msPerChar?: number;
}

const CORE = ["idle", "listening", "thinking", "speaking", "speaking_q"];
const BLEND_MS = 240;          // direct blends out of idle (eased); variant switches are frame-synced
const EVICT_MS = 45000;
const REDUCED_SWAP: Record<string, string> = { running: "walking", dancing: "waving", celebrating: "success" };

type Playing = { id: string; t: number; offset: number };   // t: seconds into the clip; offset: first frame (loops after an in-clip)

// ---------------------------------------------------------------- text → visemes
function visemesFor(word: string): { v: string; w: number }[] {
  const s = word.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const out: { v: string; w: number }[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i], two = s.slice(i, i + 2), three = s.slice(i, i + 3);
    let v = "", w = 1;
    if (three === "eau") { v = "oh"; w = 1.6; i += 2; }
    else if (two === "ou" || two === "oo" || two === "ew") { v = "oo"; w = 1.6; i++; }
    else if (two === "au" || two === "aw") { v = "oh"; w = 1.6; i++; }
    else if (two === "th" || two === "ch" || two === "sh") { v = "small"; i++; }
    else if ("mbp".includes(c)) v = "mbp";
    else if ("fv".includes(c)) v = "fv";
    else if (c === "o") { v = "oh"; w = 1.6; }
    else if ("uwq".includes(c)) { v = "oo"; w = 1.4; }
    else if (c === "a") { v = i === 0 || "hrl".includes(s[i - 1] || "") ? "wide" : "mid"; w = 1.7; }
    else if ("eiy".includes(c)) { v = "ee"; w = 1.4; }
    else if (/[a-z]/.test(c)) v = "small";
    else if (/[0-9]/.test(c)) { v = "mid"; w = 2; }
    if (v && !(out.length && out[out.length - 1].v === v)) out.push({ v, w });
    else if (v && out.length) out[out.length - 1].w += w * 0.5;
  }
  return out;
}

export class NourSprite extends HTMLElement {
  static get observedAttributes() { return ["src", "state"]; }
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private atlas: Atlas | null = null;
  private urls: Record<string, string> | string = "";
  private sheets = new Map<string, { img?: ImageBitmap | HTMLImageElement; loading?: Promise<void>; used: number }>();
  private warmQueue: (() => void)[] = [];   // GPU warm-ups, at most one per displayed frame
  private cur: Playing | null = null;
  private from: Playing | null = null;        // clip being blended out
  private queued: { p: Playing; at: number } | null = null;   // next clip; takes over after frame `at` has been shown
  private blend = 1;
  private target = "idle";                    // the state we want to be in
  private shown = "idle";                     // the state whose clips are playing
  private pendingExit = false;
  private raf = 0;
  private last = 0;
  private running = false;
  private visible = true;
  private reduced = false;
  private interpolate = true;
  private avgDt = 1 / 60;          // smoothed frame time, for graceful degradation
  private lastSig = "";
  private idleSince = performance.now();
  // mouth
  private timeline: { at: number; v: string }[] = [];
  private loud = { v: 0, at: 0 };
  private talking = false;
  private beforeTalk = "idle";
  private gotWord = false;
  /** Fall asleep after this many ms of idling (0 = never). */
  sleepAfter = 90000;

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>:host{display:inline-block;width:300px;aspect-ratio:348/423;line-height:0;contain:layout paint}canvas{width:100%;height:100%;display:block}</style><canvas part="canvas" role="img" aria-label="Nour, the Nx monkey"></canvas>`;
    this.canvas = root.querySelector("canvas")!;
    this.ctx = this.canvas.getContext("2d", { alpha: true })!;
    const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    this.reduced = !!mq?.matches; this.interpolate = !this.reduced;
    mq?.addEventListener?.("change", e => { this.reduced = e.matches; this.interpolate = !e.matches; });
  }

  // ================================================================ public API
  get state(): string { return this.target; }
  set state(name: string) { this.request(name); }
  get states(): string[] { return this.atlas ? Object.keys(this.atlas.states).filter(s => !this.atlas!.states[s].variantOf) : []; }
  /** What is on screen right now (state + clip kind), for debugging and tests. */
  get playing(): string { return this.cur ? this.cur.id : ""; }
  /** Exact playback position of the clip on screen, as a fraction of the clip (0..1). Used to move the
   *  window in step with the animation (e.g. only while the feet are off the ground during a hop). */
  get progress(): { id: string; t: number } {
    if (!this.cur || !this.atlas) return { id: "", t: 0 };
    const c = this.atlas.clips[this.cur.id], st = this.atlas.states[c.state], f = this.cur.t * c.fps;
    const loops = c.kind === "loop" && !st.oneShot;
    return { id: this.cur.id, t: loops ? (f % c.frames) / c.frames : Math.min(1, f / c.frames) };
  }
  /** Current mouth shape, whether the render loop is running, and which sheets are in memory (diagnostics). */
  get viseme(): string { return this.viseme_(performance.now()); }
  get active(): boolean { return this.running; }
  get loadedSheets(): string[] { return [...this.sheets].filter(([, e]) => e.img).map(([k]) => k); }

  /** Live loudness 0..1 from a real audio stream (overrides text-timed visemes while it is fed). */
  set loudness(v: number) { this.loud = { v: Math.max(0, Math.min(1, v || 0)), at: performance.now() }; }
  /** Alias of `loudness` (v1 API). */
  set level(v: number) { this.loudness = v; }

  async load(src: string | Atlas, urls?: Record<string, string> | string) {
    const atlas: Atlas = typeof src === "string" ? await (await fetch(src.replace(/\/?$/, "/") + "atlas.json")).json() : src;
    this.urls = urls ?? (typeof src === "string" ? src.replace(/\/?$/, "/") : "");
    this.atlas = atlas;
    this.canvas.width = atlas.frame.w; this.canvas.height = atlas.frame.h;
    this.style.aspectRatio = `${atlas.frame.w} / ${atlas.frame.h}`;
    await Promise.all([this.ensure(atlas.mouth.sheet), ...CORE.flatMap(s => this.sheetsOf(s)).map(sh => this.ensure(sh))]);
    const want = this.getAttribute("state");
    this.target = this.shown = want && atlas.states[want] ? want : "idle";
    this.cur = { id: `${this.shown}.loop`, t: 0, offset: 0 };
    this.dispatchEvent(new CustomEvent("ready"));
    this.start();
  }

  /** Ask for a state. The engine finishes one-shots, exits at the next exit point and transitions. */
  request(name: string) {
    if (!this.atlas) { this.setAttribute("state", name); return; }
    if (this.reduced && REDUCED_SWAP[name]) name = REDUCED_SWAP[name];
    if (!this.atlas.states[name]) return;
    if (name !== "sleeping") this.idleSince = performance.now();
    this.sheetsOf(name).forEach(sh => this.ensure(sh));
    const prev = this.target; this.target = name;
    if (this.getAttribute("state") !== name) this.setAttribute("state", name);
    if (prev !== name) this.dispatchEvent(new CustomEvent("statechange", { detail: { state: name, from: prev } }));
  }

  /** Play a state again even if it is already playing ("Nour jump!" twice in a row): a one-shot repeats once it ends. */
  again(name: string) {
    if (this.atlas && this.target === name && this.atlas.states[name]?.oneShot) { this.repeatOnce = true; this.idleSince = performance.now(); }   // playing or about to play
    else this.request(name);
  }
  private repeatOnce = false;

  /** Any activity resets the sleep timer and wakes Nour up. */
  wake() { this.idleSince = performance.now(); if (this.target === "sleeping") this.request("idle"); }

  /** Speak with a voice and lip-sync; returns to the previous state afterwards. */
  async say(text: string, voice: Speaker) {
    this.wake();
    // after speaking, go back to what Nour was doing, except transient states (listening/thinking lead to the answer)
    if (!this.talking) this.beforeTalk = /^(speaking|sleeping|listening|thinking|waking)/.test(this.target) ? "idle" : this.target;
    await voice.speak(text, {
      onStart: () => { this.talking = true; },
      onPhrase: (phrase, estMs) => {
        this.request(/\?\s*$/.test(phrase) ? "speaking_q" : "speaking");
        this.gotWord = false;
        const at = performance.now();
        // if this voice sends no word events, time the visemes from the phrase's own text
        setTimeout(() => { if (!this.gotWord && this.talking) this.lipText(phrase, estMs - (performance.now() - at), voice.msPerChar); }, 260);
      },
      onWord: w => { this.gotWord = true; if (w) this.lipWord(w.word, (w.word.length + 1) * (voice.msPerChar || 62)); },
      onEnd: () => { this.talking = false; this.timeline = []; this.request(this.beforeTalk); },
    });
  }

  /** Time the visemes of one spoken word (call at the word's start). */
  lipWord(word: string, durationMs: number) {
    const now = performance.now(), parts = visemesFor(word), total = parts.reduce((a, p) => a + p.w, 0) || 1;
    let t = now; const tl = this.timeline.filter(k => k.at < now);
    for (const p of parts) { tl.push({ at: t, v: p.v }); t += (p.w / total) * durationMs * 0.88; }
    tl.push({ at: t, v: "rest" }); this.timeline = tl.slice(-64);
  }
  /** Time the visemes of a whole phrase spread over its expected duration (voices without word events). */
  lipText(text: string, durationMs: number, msPerChar = 62) {
    const words = text.split(/\s+/).filter(Boolean); let at = 0;
    const per = Math.max(30, Math.min(140, durationMs / Math.max(1, text.length)));
    for (const w of words) { const d = (w.length + 1) * (per || msPerChar); setTimeout(() => this.talking && this.lipWord(w.replace(/[^\p{L}\p{N}']/gu, ""), d), at); at += d; }
  }

  // ================================================================ lifecycle
  connectedCallback() {
    const src = this.getAttribute("src");
    if (src && !this.atlas) this.load(src).catch(e => console.error(e));
    document.addEventListener("visibilitychange", this.onVis);
    if ("IntersectionObserver" in window) new IntersectionObserver(es => { this.visible = es.some(e => e.isIntersecting); this.visible ? this.start() : this.stop(); }).observe(this);
    if (this.atlas) this.start();
  }
  disconnectedCallback() { this.stop(); document.removeEventListener("visibilitychange", this.onVis); }
  attributeChangedCallback(name: string, _o: string | null, v: string | null) {
    if (name === "state" && v && v !== this.target) this.request(v);
    if (name === "src" && v && this.isConnected && !this.atlas) this.load(v).catch(e => console.error(e));
  }
  private onVis = () => (document.hidden ? this.stop() : this.start());
  private start() {
    if (this.running || !this.atlas || document.hidden || !this.visible) return;
    this.running = true; this.last = performance.now(); this.lastSig = "";
    const tick = (now: number) => { if (!this.running) return; this.raf = requestAnimationFrame(tick); this.tick(now); };
    this.raf = requestAnimationFrame(tick);
  }
  private stop() { this.running = false; cancelAnimationFrame(this.raf); }

  // ================================================================ assets
  private sheetsOf(state: string): string[] {
    const A = this.atlas!; const out = new Set<string>();
    for (const c of Object.values(A.clips)) if (c.state === state) for (const [sh] of c.cells) out.add(sh);
    const s = A.states[state]; if (s?.variantOf) this.sheetsOf(s.variantOf).forEach(x => out.add(x));
    if (s?.exits === "via:waking") this.sheetsOf("waking").forEach(x => out.add(x));
    return [...out];
  }
  private ensure(sheet: string): Promise<void> {
    const e = this.sheets.get(sheet);
    if (e?.img) { e.used = performance.now(); return Promise.resolve(); }
    if (e?.loading) return e.loading;
    const url = typeof this.urls === "string" ? this.urls + sheet : this.urls[sheet];
    const entry: { img?: ImageBitmap | HTMLImageElement; loading?: Promise<void>; used: number } = { used: performance.now() };
    entry.loading = (async () => {
      // decode off the main thread: fetch → blob → createImageBitmap (works for http(s) and data: URLs);
      // file:// pages can't fetch, so fall back to <img>.decode(), which is also asynchronous
      let bmp: ImageBitmap | HTMLImageElement | null = null;
      try { const r = await fetch(url); if (r.ok) bmp = await createImageBitmap(await r.blob()); } catch { /* fall back */ }
      if (!bmp) {
        const img = new Image(); img.decoding = "async"; img.src = url;
        try { await img.decode(); } catch { this.sheets.delete(sheet); throw new Error("cannot load " + sheet); }
        try { bmp = await createImageBitmap(img); } catch { bmp = img; }
      }
      const ready = bmp;
      // the first draw uploads the bitmap to the GPU: queue it (at most one per displayed frame) before use
      await new Promise<void>(res => {
        this.warmQueue.push(() => { try { this.warm.drawImage(ready, 0, 0, 2, 2); } catch { /* ignore */ } entry.img = ready; entry.loading = undefined; res(); });
        if (!this.running) this.warmQueue.splice(0).forEach(f => f());
      });
    })();
    this.sheets.set(sheet, entry);
    return entry.loading;
  }
  private warm = (() => { const c = document.createElement("canvas"); c.width = c.height = 2; return c.getContext("2d")!; })();
  private ready(id: string) { const c = this.atlas!.clips[id]; return !!c && c.cells.every(([sh]) => !!this.sheets.get(sh)?.img); }
  private evict(now: number) {
    const keep = new Set([this.atlas!.mouth.sheet, ...CORE.flatMap(s => this.sheetsOf(s)), ...this.sheetsOf(this.shown), ...this.sheetsOf(this.target)]);
    for (const [k, e] of this.sheets) if (!keep.has(k) && e.img && now - e.used > EVICT_MS) { (e.img as ImageBitmap).close?.(); this.sheets.delete(k); }
  }

  // ================================================================ state machine
  private play(id: string, offset = 0, blendFromCurrent = false) {
    if (blendFromCurrent && this.cur) { this.from = this.cur; this.blend = 0; } else { this.from = null; this.blend = 1; }
    this.queued = null;
    this.cur = { id, t: offset / this.atlas!.clips[id].fps, offset };
  }
  /** Seamless hand-over: the current frame keeps interpolating towards the next clip's first frame,
   *  and the next clip takes over at the following frame boundary (no skipped in-between). */
  private queue(id: string, offset = 0) {
    if (this.queued) return;
    this.queued = { p: { id, t: offset / this.atlas!.clips[id].fps, offset }, at: this.frameOf(this.cur!) };
  }
  private enter(state: string, blend: boolean, seamless = false) {
    const s = this.atlas!.states[state];
    const id = s.inFrames && this.ready(`${state}.in`) ? `${state}.in` : `${state}.loop`;
    this.shown = state;
    if (seamless) this.queue(id); else this.play(id, 0, blend);
  }
  private frameOf(p: Playing) { const c = this.atlas!.clips[p.id]; return Math.floor(p.t * c.fps + 1e-6); }

  private advance() {
    const A = this.atlas!, c = A.clips[this.cur!.id], st = A.states[this.shown], f = this.frameOf(this.cur!);
    const wantOther = this.target !== this.shown;
    // frame-synced variant switch (speaking ↔ speaking_q): same body, so no blending is needed
    if (wantOther && c.kind === "loop" && (A.states[this.target]?.variantOf === this.shown || st.variantOf === this.target || (st.variantOf && st.variantOf === A.states[this.target]?.variantOf))) {
      if (this.ready(`${this.target}.loop`)) { this.cur = { id: `${this.target}.loop`, t: this.cur!.t, offset: 0 }; this.shown = this.target; }
      return;
    }
    const base = st.variantOf || this.shown;
    if (this.queued) return;
    if (c.kind === "in") {
      if (f >= c.frames - 1) this.queue(`${this.shown}.loop`, A.states[this.shown].inFrames);
      return;
    }
    if (c.kind === "out") {
      if (f >= c.frames - 1) this.enter(this.target, false, true);
      return;
    }
    // loop / one-shot clip
    if (st.oneShot) {
      if (f >= c.frames - 1) { const next = this.repeatOnce && !wantOther ? this.shown : wantOther ? this.target : st.next || "idle"; this.repeatOnce = false; const done = this.shown; this.target = next; this.enter(next, false, true); this.dispatchEvent(new CustomEvent("done", { detail: { state: done } })); }
      return;
    }
    if (!wantOther) return;
    if (!A.states[this.target] || !this.sheetsOf(this.target).every(sh => this.sheets.get(sh)?.img)) return; // keep looping until loaded
    if (st.exits === "any") { this.enter(this.target, false, true); return; }   // frame-accurate hand-over (idle ≈ neutral)
    if (typeof st.exits === "string" && st.exits.startsWith("via:")) { const via = st.exits.slice(4); if (this.ready(`${via}.loop`)) { this.shown = via; this.play(`${via}.loop`, 0, true); } return; }
    const fi = f % c.frames;
    const exits = (A.states[base].exits as number[]) || [];
    if (exits.includes(fi) && this.ready(`${base}.out${fi}`)) this.queue(`${base}.out${fi}`);
  }

  private tick(now: number) {
    this.warmQueue.shift()?.();                 // at most one GPU warm-up per displayed frame
    const A = this.atlas!; if (!A || !this.cur) { this.last = now; return; }
    // rAF timestamps can be slightly earlier than the performance.now() taken at start/resume: never step back in time
    const dt = Math.max(0, Math.min(0.1, (now - this.last) / 1000)); this.last = Math.max(this.last, now);
    // graceful degradation: stop interpolating only while the machine is persistently slow, and turn it back on
    // when it recovers (a one-off hitch, e.g. a model loading, must not leave the animation choppy for good)
    this.avgDt = this.avgDt * 0.97 + Math.min(dt, 0.1) * 0.03;
    if (this.interpolate && this.avgDt > 0.036) this.interpolate = false;
    else if (!this.interpolate && !this.reduced && this.avgDt < 0.022) this.interpolate = true;
    const before = this.frameOf(this.cur);
    this.cur.t += dt; if (this.from) this.from.t += dt;
    if (this.blend < 1) { this.blend = Math.min(1, this.blend + (dt * 1000) / BLEND_MS); if (this.blend >= 1) this.from = null; }
    if (this.queued && this.frameOf(this.cur) > this.queued.at) {
      const c = this.atlas!.clips[this.cur.id], left = this.cur.t - (this.queued.at + 1) / c.fps;
      const q = this.queued.p; this.queued = null; q.t += Math.max(0, left); this.cur = q;
    }
    if (this.frameOf(this.cur) !== before || this.target !== this.shown) this.advance();
    if (this.shown === "idle" && this.target === "idle" && this.sleepAfter > 0 && now - this.idleSince > this.sleepAfter) this.request("sleeping");
    if ((now | 0) % 5000 < 20) this.evict(now);
    this.draw(now);
  }

  // ================================================================ drawing
  private frameImage(p: Playing): { c: Clip; i: number; j: number; k: number; cj: Clip } {
    const c = this.atlas!.clips[p.id], st = this.atlas!.states[c.state];
    const raw = Math.max(0, p.t * c.fps), abs = Math.floor(raw + 1e-6); let i = abs, k = raw - abs;
    const loops = c.kind === "loop" && !st.oneShot;
    if (loops) i %= c.frames; else i = Math.min(i, c.frames - 1);
    let j = i + 1, cj = c;
    if (p === this.cur && this.queued && abs >= this.queued.at) {        // blend into the next clip's first frame
      cj = this.atlas!.clips[this.queued.p.id]; j = Math.floor(this.queued.p.t * cj.fps + 1e-6) % cj.frames;
      if (abs > this.queued.at) k = 1;
    } else if (j >= c.frames) { if (loops) j = 0; else { j = i; k = 0; } }
    return { c, i, j, k: this.interpolate ? k : 0, cj };
  }
  private blit(c: Clip, i: number, alpha: number) {
    const [sheet, n] = c.cells[i], img = this.sheets.get(sheet)?.img; if (!img || alpha <= 0.002) return;
    const { w, h } = this.atlas!.frame, x = (n % c.cols) * w, y = Math.floor(n / c.cols) * h;
    this.ctx.globalAlpha = alpha; this.ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
  }
  private viseme_(now: number): string {
    if (now - this.loud.at < 250) { const l = this.loud.v; return l < 0.07 ? "rest" : l < 0.25 ? "small" : l < 0.5 ? "mid" : "wide"; }
    let v = "rest"; for (const k of this.timeline) { if (k.at <= now) v = k.v; else break; }
    return v;
  }
  private draw(now: number) {
    const cur = this.frameImage(this.cur!), from = this.from ? this.frameImage(this.from) : null, vis = this.viseme_(now);
    const q = (x: number) => Math.round(x * 12);
    const sig = `${cur.c.cells[cur.i]}|${cur.cj.cells[cur.j]}|${q(cur.k)}|${from ? from.c.cells[from.i] + "|" + q(this.blend) : ""}|${vis}`;
    if (sig === this.lastSig) return;          // nothing changed: skip the redraw
    this.lastSig = sig;
    const ctx = this.ctx, w = this.canvas.width, h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";   // additive cross-dissolve keeps full opacity through blends
    const e = this.blend * this.blend * (3 - 2 * this.blend), wCur = this.from ? e : 1, wFrom = 1 - wCur;   // eased cross-dissolve
    if (from) { this.blit(from.c, from.i, wFrom * (1 - from.k)); this.blit(from.cj, from.j, wFrom * from.k); }
    this.blit(cur.c, cur.i, wCur * (1 - cur.k)); this.blit(cur.cj, cur.j, wCur * cur.k);
    ctx.globalCompositeOperation = "source-over";
    // mouth on top, following the head (anchor interpolated between frames)
    const m = this.atlas!.mouth, mimg = this.sheets.get(m.sheet)?.img, a = cur.c.mouthAnchors?.[cur.i], b = cur.cj.mouthAnchors?.[cur.j];
    const speakingClip = /^speaking/.test(cur.c.state);
    if (mimg && a && b && (this.talking || speakingClip || now - this.loud.at < 250)) {
      const x = a[0] + (b[0] - a[0]) * cur.k, y = a[1] + (b[1] - a[1]) * cur.k, r = a[2] + (b[2] - a[2]) * cur.k;
      const idx = Math.max(0, m.visemes.indexOf(vis));
      ctx.globalAlpha = wCur; ctx.save(); ctx.translate(x, y); ctx.rotate((r * Math.PI) / 180); ctx.scale(m.scale, m.scale);
      ctx.drawImage(mimg, idx * m.w, 0, m.w, m.h, -m.cx, -m.cy, m.w, m.h); ctx.restore();
    }
    ctx.globalAlpha = 1;
  }
}

if (!customElements.get("nour-sprite")) customElements.define("nour-sprite", NourSprite);
