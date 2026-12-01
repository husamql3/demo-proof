import { describe, expect, test } from "bun:test";
import { CLICK_ZOOM, camTarget, duration, outputAt, sourceAt, spring, timeline, zooms } from "../scripts/lib/timeline.ts";
import type { StepLog } from "../scripts/lib/shoot.ts";

const step = (p: Partial<StepLog>): StepLog => ({ scene: 0, text: "", start: 0, acted: 0, settled: 0, end: 0, realtime: false, zoom: false, ...p });

describe("timeline", () => {
  test("shortens a slow wait to 1s and badges it", () => {
    const segs = timeline({ scenes: [{ start: 0, end: 10 }], steps: [step({ acted: 2, settled: 6 })] });
    expect(duration(segs)).toBeCloseTo(7); // 10s recorded - 4s wait + 1s
    expect(segs.find(s => s.badge)?.badge).toBe("⏩ 4.0s");
    expect(sourceAt(segs, 2.5).t).toBeCloseTo(4); // halfway through the shortened second = halfway through the wait
    expect(outputAt(segs, 8)).toBeCloseTo(5); // after the wait, the clock is shifted by 3s
  });

  test("keeps short and realtime waits at real speed", () => {
    const segs = timeline({ scenes: [{ start: 0, end: 10 }], steps: [step({ acted: 1, settled: 2 }), step({ acted: 3, settled: 8, realtime: true })] });
    expect(duration(segs)).toBeCloseTo(10);
    expect(segs.some(s => s.badge)).toBe(false);
  });

  test("drops the gap between scenes and fades from the previous scene", () => {
    const segs = timeline({ scenes: [{ start: 0, end: 5 }, { start: 8, end: 10 }], steps: [] });
    expect(duration(segs)).toBeCloseTo(7);
    expect(segs[1].fadeFrom).toBe(5);
    expect(outputAt(segs, 9)).toBeCloseTo(6);
    expect(sourceAt(segs, 5.5).t).toBeCloseTo(8.5);
  });
});

describe("camera", () => {
  const size = { width: 1000, height: 800 };
  const click = (t: number, x = 500, y = 400) => ({ t, x, y });

  test("nearby clicks share one zoom; a long pause zooms back out", () => {
    const plan = zooms([], [click(1), click(2.5), click(10)], size, true);
    expect(plan.length).toBe(2);
    expect(camTarget(plan, size, 1.8).z).toBe(CLICK_ZOOM); // between the first two clicks it stays in
    expect(camTarget(plan, size, 6).z).toBe(1);
  });

  test("aims at each click point, moving to the next just before it, and never past the page edge", () => {
    const plan = zooms([], [click(1, 600, 400), click(2.5, 990, 10)], size, true);
    expect(camTarget(plan, size, 1.5)).toEqual({ z: CLICK_ZOOM, fx: 600, fy: 400 });
    expect(camTarget(plan, size, 2.2)).toEqual({ z: CLICK_ZOOM, fx: 687.5, fy: 250 });
  });

  test("typing keeps the zoom until the last key", () => {
    const plan = zooms([step({ start: 0.5, acted: 6, end: 7 })], [click(1)], size, true);
    expect(camTarget(plan, size, 6.5).z).toBe(CLICK_ZOOM);
    expect(camTarget(plan, size, 7.5).z).toBe(1);
  });

  test("an explicit zoom holds on its element over a click zoom", () => {
    const box = { x: 350, y: 360, width: 200, height: 40 };
    const plan = zooms([step({ zoom: true, box, settled: 1, end: 3 })], [click(1.2, 900, 700)], size, true);
    expect(camTarget(plan, size, 2)).toMatchObject({ fx: 450, fy: 380 });
  });

  test("no auto zoom keeps clicks unzoomed", () => {
    expect(zooms([], [click(1)], size, false)).toEqual([]);
  });

  test("spring eases to its target without overshooting", () => {
    let x = 1, v = 0, max = 0;
    for (let i = 0; i < 60; i++) { [x, v] = spring(x, v, 2, 5, 1 / 30); max = Math.max(max, x); }
    expect(max).toBeLessThanOrEqual(2);
    expect(x).toBeGreaterThan(1.95); // about 1s to settle
  });
});
