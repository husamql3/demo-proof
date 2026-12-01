import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import { chromePath } from "./browser.ts";
import { blocks, describe, type Scene } from "./scene.ts";
import type { Footage } from "./shoot.ts";
import { camTarget, duration, FADE, fit, outputAt, sourceAt, spring, timeline, zooms, type Cam } from "./timeline.ts";

export type Ripple = "ring" | "echo" | "none";
export type CutOptions = { ripple: Ripple; captions: boolean; autozoom: boolean };

export const FPS = 30;
// macOS arrow, tip at (0,0). Drawn inside the camera, so it grows with the zoom like Screen Studio's.
export const CURSOR_PATH = "M0 0L0 16.6L3.9 12.9L6.6 19.3L9.4 18.1L6.8 11.9L12 11.9Z";
const CURSOR_PX = 1.6; // css px per path unit: about 31px tall unzoomed
const CAM_OMEGA = 5; // camera spring, settles in about 1s
const CURSOR_OMEGA = 14; // cursor smoothing, settles in about 0.35s

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const out3 = (p: number) => 1 - (1 - p) ** 3;
const back = (p: number) => 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2;

const compositor = (W: number, H: number, captions: boolean) => `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#fff;font:500 22px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  #view{position:absolute;inset:0 0 auto 0;width:${W}px;height:${H}px;overflow:hidden}
  #cam{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-origin:0 0}
  #view img{position:absolute;left:0;top:0;width:${W}px;height:${H}px}
  #prev{z-index:1}
  .cur,.echo{position:absolute;left:0;top:0;width:${16 * CURSOR_PX}px;height:${23 * CURSOR_PX}px;z-index:3;overflow:visible;transform-origin:${2 * CURSOR_PX}px ${2 * CURSOR_PX}px}
  .cur{filter:drop-shadow(0 1.5px 2.5px #0006)}
  .cur path{fill:#000;stroke:#fff;stroke-width:2.6;paint-order:stroke;stroke-linejoin:round}
  .echo path{fill:#0000000f;stroke:#000;stroke-width:1.2;stroke-linejoin:round}
  .ring{position:absolute;z-index:2;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:1.5px solid #0a0a0a99;background:#0a0a0a14}
  #badge{position:absolute;z-index:4;top:14px;right:14px;padding:5px 12px;border-radius:99px;background:#0a0a0acc;color:#fff;font-size:15px;display:none}
  #cap{position:absolute;z-index:5;left:50%;bottom:32px;transform:translateX(-50%);max-width:${Math.round(W * 0.8)}px;width:max-content;padding:10px 20px;border-radius:14px;background:#0a0a0ad9;color:#fff;font-size:21px;text-align:center;box-shadow:0 6px 24px #0004}
  #cap:empty{display:none}
</style>
<div id="view"><div id="cam"><img id="shot"><div id="fx"></div>
<svg class="cur" id="cur" viewBox="-2 -2 16 23"><path d="${CURSOR_PATH}"/></svg></div><img id="prev"><div id="badge"></div></div>
${captions ? '<div id="cap"></div>' : ""}`;

type Frame = {
  src: string;
  prev?: { src: string; alpha: number };
  cam: Cam;
  cur: { x: number; y: number; scale: number }; // page coordinates, like fx
  fx: { kind: "ring" | "echo"; x: number; y: number; p: number }[];
  badge?: string;
  caption?: string;
};

// Draws one video frame from the recorded app frame plus cursor, ripple, camera, badge and caption.
const draw = async ({ f, W, H, path, px }: { f: Frame; W: number; H: number; path: string; px: number }) => {
  const $ = (id: string) => document.getElementById(id)!;
  const load = async (img: HTMLImageElement, src: string) => {
    if (img.getAttribute("src") !== src) { img.src = src; await img.decode(); }
  };
  await load($("shot") as HTMLImageElement, f.src);
  const prev = $("prev") as HTMLImageElement;
  if (f.prev) { await load(prev, f.prev.src); prev.style.opacity = String(f.prev.alpha); prev.style.display = "block"; }
  else prev.style.display = "none";
  $("cam").style.transform = `translate(${W / 2 - f.cam.fx * f.cam.z}px,${H / 2 - f.cam.fy * f.cam.z}px) scale(${f.cam.z})`;
  $("cur").style.transform = `translate(${f.cur.x - 2 * px}px,${f.cur.y - 2 * px}px) scale(${f.cur.scale})`;
  const o = (p: number) => 1 - (1 - p) ** 3;
  $("fx").innerHTML = f.fx
    .map(r => r.kind === "ring"
      ? `<div class="ring" style="left:${r.x}px;top:${r.y}px;transform:scale(${1 + 2.6 * o(r.p)});opacity:${1 - r.p}"></div>`
      : `<svg class="echo" viewBox="-2 -2 16 23" style="transform:translate(${r.x - 2 * px}px,${r.y - 2 * px}px) scale(${1 + 1.4 * o(r.p)});opacity:${0.7 * (1 - o(r.p))}"><path d="${path}"/></svg>`)
    .join("");
  const badge = $("badge");
  badge.style.display = f.badge ? "block" : "none";
  badge.textContent = f.badge ?? "";
  const cap = document.getElementById("cap");
  if (cap) cap.textContent = f.caption ?? "";
};

export async function cut(dir: string, footage: Footage, scene: Scene, o: CutOptions) {
  const { width: W, height: H } = footage.size;
  const segs = timeline(footage);
  const total = Math.round(duration(segs) * FPS);
  const { shots, trail, clicks, steps } = footage;
  const plan = zooms(steps, clicks, footage.size, o.autozoom);

  const shotAt = (t: number) => { let s = shots[0]; for (const x of shots) { if (x.t > t) break; s = x; } return `shots/${s.file}`; };
  const pointerAt = (t: number) => {
    const i = trail.findIndex(p => p.t > t);
    if (i === -1) return trail.at(-1)!;
    if (i === 0) return trail[0];
    const a = trail[i - 1], b = trail[i], k = (t - a.t) / (b.t - a.t);
    return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
  };
  const captionAt = (t: number) => {
    const s = steps.findLast(s => s.start <= t) ?? steps[0];
    return s?.text;
  };

  const work = join(dir, "frames");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(dir, "compositor.html"), compositor(W, H, o.captions));

  const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })).newPage();
    await page.goto(`file://${join(dir, "compositor.html")}`);
    // Camera and cursor ride springs frame by frame, so every move eases in and out like Screen Studio's.
    const p0 = pointerAt(sourceAt(segs, 0).t);
    let cam: Cam = { z: 1, fx: W / 2, fy: H / 2 }, vz = 0, vx = 0, vy = 0;
    let ptr = { x: p0.x, y: p0.y }, pvx = 0, pvy = 0;
    for (let n = 0; n < total; n++) {
      const { t, seg } = sourceAt(segs, n / FPS);
      const raw = pointerAt(t), tick = 1 / FPS;
      [ptr.x, pvx] = spring(ptr.x, pvx, raw.x, CURSOR_OMEGA, tick);
      [ptr.y, pvy] = spring(ptr.y, pvy, raw.y, CURSOR_OMEGA, tick);
      const goal = camTarget(plan, footage.size, t);
      let z: number, cx: number, cy: number;
      [z, vz] = spring(cam.z, vz, goal.z, CAM_OMEGA, tick);
      [cx, vx] = spring(cam.fx, vx, goal.fx, CAM_OMEGA, tick);
      [cy, vy] = spring(cam.fy, vy, goal.fy, CAM_OMEGA, tick);
      cam = fit({ z, fx: cx, fy: cy }, footage.size);
      let scale = 1;
      const fx: Frame["fx"] = [];
      for (const c of clicks) {
        const dt = t - c.t;
        if (dt >= 0 && dt < 0.08) scale = lerp(1, 0.84, out3(dt / 0.08));
        else if (dt >= 0.08 && dt < 0.26) scale = lerp(0.84, 1, back((dt - 0.08) / 0.18));
        const life = o.ripple === "ring" ? 0.55 : 0.6;
        if (o.ripple !== "none" && dt >= 0 && dt < life) fx.push({ kind: o.ripple, x: c.x, y: c.y, p: dt / life });
      }
      const into = n / FPS - seg.o0;
      const f: Frame = {
        src: shotAt(t),
        prev: seg.fadeFrom !== undefined && into < FADE ? { src: shotAt(seg.fadeFrom), alpha: 1 - into / FADE } : undefined,
        cam,
        cur: { ...ptr, scale },
        fx,
        badge: seg.badge,
        caption: o.captions ? captionAt(t) : undefined,
      };
      await page.evaluate(draw, { f, W, H, path: CURSOR_PATH, px: CURSOR_PX });
      await page.screenshot({ path: join(work, `${String(n).padStart(5, "0")}.jpg`), type: "jpeg", quality: 95 });
    }
  } finally {
    await browser.close();
  }

  const video = join(dir, "video.mp4");
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", join(work, "%05d.jpg"),
    "-c:v", "libx264", "-crf", "18", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("ffmpeg failed to encode the video (is ffmpeg installed?)");
  rmSync(work, { recursive: true, force: true });
  rmSync(join(dir, "compositor.html"));

  const info = {
    duration: duration(segs),
    size: { width: W, height: H },
    clicks: clicks.map(c => outputAt(segs, c.t)),
    shortened: segs.filter(s => s.badge).map(s => ({ step: steps.findIndex(x => x.acted === s.s0) + 1, from: s.s1 - s.s0, to: s.o1 - s.o0 })),
  };
  writeFileSync(join(dir, "cut.json"), JSON.stringify(info, null, 2));
  writeFileSync(join(dir, "demo.md"), demoMd(scene, footage, info));
  return { video, ...info };
}

const demoMd = (scene: Scene, f: Footage, info: { duration: number; size: { width: number; height: number }; shortened: { step: number; from: number; to: number }[] }) => {
  const all = blocks(scene);
  let n = 0;
  const body = all
    .map(b => {
      const list = b.steps.map(s => `${++n}. ${describe(s)}`).join("\n");
      return all.length > 1 && b.title ? `## ${b.title}\n\n${list}` : list;
    })
    .join("\n\n");
  const waits = info.shortened.map(w => `step ${w.step} (${w.from.toFixed(1)}s shown as ${w.to.toFixed(0)}s)`).join(", ");
  return [
    `# ${scene.title}`,
    scene.summary,
    body,
    "---",
    `Video: \`video.mp4\` · ${info.duration.toFixed(1)}s · ${info.size.width}×${info.size.height}${waits ? `\n\nShortened waits: ${waits}` : ""}`,
  ].filter(Boolean).join("\n\n") + "\n";
};
