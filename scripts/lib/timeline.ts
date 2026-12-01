import type { Size } from "./browser.ts";
import type { Footage, StepLog } from "./shoot.ts";
import type { Point } from "./hand.ts";

// A stretch of recorded (source) time placed on the video's (output) clock.
export type Segment = { s0: number; s1: number; o0: number; o1: number; badge?: string; fadeFrom?: number };

export const SLOW_WAIT = 1.5; // waits longer than this get shortened...
export const SHORT_WAIT = 1.0; // ...to this, with a badge
export const FADE = 0.4;

// Drops the gaps between scenes (navigation, loading) and shortens slow waits unless the step is realtime.
export const timeline = (f: Pick<Footage, "scenes" | "steps">): Segment[] => {
  const segs: Segment[] = [];
  let o = 0;
  let fade: number | undefined;
  const push = (s0: number, s1: number, out: number, badge?: string) => {
    if (s1 <= s0) return;
    segs.push({ s0, s1, o0: o, o1: o + out, ...(badge && { badge }), ...(fade !== undefined && { fadeFrom: fade }) });
    o += out;
    fade = undefined;
  };
  f.scenes.forEach((sc, i) => {
    fade = i > 0 ? f.scenes[i - 1].end : undefined;
    let pos = sc.start;
    for (const s of f.steps) {
      if (s.scene !== i || s.realtime || s.settled - s.acted <= SLOW_WAIT) continue;
      push(pos, s.acted, s.acted - pos);
      push(s.acted, s.settled, SHORT_WAIT, `⏩ ${(s.settled - s.acted).toFixed(1)}s`);
      pos = s.settled;
    }
    push(pos, sc.end, sc.end - pos);
  });
  return segs;
};

export const duration = (segs: Segment[]) => segs.at(-1)?.o1 ?? 0;

export const sourceAt = (segs: Segment[], o: number) => {
  const seg = segs.find(s => o < s.o1) ?? segs.at(-1)!;
  const k = Math.min(1, Math.max(0, (o - seg.o0) / (seg.o1 - seg.o0)));
  return { t: seg.s0 + k * (seg.s1 - seg.s0), seg };
};

export const outputAt = (segs: Segment[], t: number) => {
  const seg = segs.find(s => t <= s.s1) ?? segs.at(-1)!;
  if (t < seg.s0) return seg.o0;
  return seg.o0 + ((Math.min(t, seg.s1) - seg.s0) / (seg.s1 - seg.s0)) * (seg.o1 - seg.o0);
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type Cam = { z: number; fx: number; fy: number };
// A stretch of source time the camera is zoomed in, aimed at each point from just before its time.
export type Zoom = { from: number; to: number; z: number; at: Point[] };

export const CLICK_ZOOM = 1.6;
const LEAD = 0.6; // start moving before the click, so the click lands zoomed in
const TAIL = 1.2; // stay in after the click, or after typing ends
const MERGE = 0.9; // clicks closer than this share one zoom and the camera glides between them

// Screen Studio-style plan: each click (and the typing after it) zooms in on the click point; the camera never follows
// the mouse. Explicit zoom steps hold on their element and win over clicks.
export const zooms = (steps: StepLog[], clicks: Point[], size: Size, auto: boolean): Zoom[] => {
  const held = steps.flatMap(s => s.zoom && s.box ? [{
    from: s.settled, to: s.end,
    z: clamp(Math.min((0.6 * size.width) / s.box.width, (0.6 * size.height) / s.box.height), 1.3, CLICK_ZOOM),
    at: [{ t: s.settled, x: s.box.x + s.box.width / 2, y: s.box.y + s.box.height / 2 }],
  }] : []);
  const onClicks: Zoom[] = [];
  if (auto) for (const c of clicks) {
    const step = steps.find(s => c.t >= s.start && c.t <= s.end);
    const to = Math.max(c.t, step?.acted ?? c.t) + TAIL; // a type step acts until its last key
    const last = onClicks.at(-1);
    if (last && c.t - LEAD - last.to < MERGE) { last.to = Math.max(last.to, to); last.at.push(c); }
    else onClicks.push({ from: c.t - LEAD, to, z: CLICK_ZOOM, at: [c] });
  }
  return [...held, ...onClicks];
};

// Where the camera wants to be at source time t; the cut springs toward it.
export const camTarget = (plan: Zoom[], size: Size, t: number): Cam => {
  const zm = plan.find(z => t >= z.from && t <= z.to);
  if (!zm) return { z: 1, fx: size.width / 2, fy: size.height / 2 };
  const p = zm.at.findLast(p => p.t - LEAD <= t) ?? zm.at[0];
  return fit({ z: zm.z, fx: p.x, fy: p.y }, size);
};

// Keeps the view inside the page so no edge ever shows.
export const fit = ({ z, fx, fy }: Cam, { width: W, height: H }: Size): Cam => ({
  z, fx: clamp(fx, W / (2 * z), W - W / (2 * z)), fy: clamp(fy, H / (2 * z), H - H / (2 * z)),
});

// Critically damped spring step: eases x toward target with no overshoot. Higher omega is faster (95% in about 4.7/omega s).
export const spring = (x: number, v: number, target: number, omega: number, dt: number): [number, number] => {
  const d = x - target, k = v + omega * d, e = Math.exp(-omega * dt);
  return [target + (d + k * dt) * e, (v - omega * k * dt) * e];
};
