import type { Page, BrowserContext } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, newContext, DSF, type Size } from "./browser.ts";
import { Hand, now, sleep, type Box, type Point } from "./hand.ts";
import { blocks, describe, locate, targetOf, type Scene, type Step } from "./scene.ts";

export type StepLog = {
  scene: number;
  text: string;
  start: number;
  acted: number; // action finished
  settled: number; // page finished reacting
  end: number; // hold finished
  realtime: boolean;
  zoom: boolean;
  box?: Box; // element to zoom on, measured after the page settled
};

export type Footage = {
  size: Size;
  dsf: number;
  shots: { t: number; file: string }[];
  trail: Point[];
  clicks: Point[];
  scenes: { title?: string; start: number; end: number }[];
  steps: StepLog[];
  end: number;
};

export type Options = { scene: Scene; base?: string; size: Size; login?: string; zoomLast?: boolean };

const resolveUrl = (url: string, base?: string) => {
  try { return new URL(url).href; } catch {}
  if (!base) throw new Error(`"${url}" is relative; pass --url or set "url" in .demo-proof/config.json`);
  return new URL(url, base).href;
};

// Tracks in-flight requests and DOM mutations so a step waits for the page to finish reacting.
const watch = async (ctx: BrowserContext) => {
  await ctx.addInitScript(() => {
    const w = window as unknown as { __dpMut: number };
    w.__dpMut = performance.now();
    new MutationObserver(() => (w.__dpMut = performance.now())).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const inflight = new Set<unknown>();
  const kinds = new Set(["document", "fetch", "xhr"]);
  ctx.on("request", r => kinds.has(r.resourceType()) && inflight.add(r));
  ctx.on("requestfinished", r => inflight.delete(r));
  ctx.on("requestfailed", r => inflight.delete(r));
  return async (page: Page, capMs = 8000) => {
    const t0 = performance.now();
    while (performance.now() - t0 < capMs) {
      const quiet = await page.evaluate(() => performance.now() - (window as unknown as { __dpMut: number }).__dpMut).catch(() => 0);
      if (inflight.size === 0 && quiet > 300) return;
      await sleep(50);
    }
  };
};

const act = async (page: Page, hand: Hand, step: Step, base?: string): Promise<Box | undefined> => {
  if ("visit" in step) { await page.goto(resolveUrl(step.visit, base)); return; }
  if ("click" in step) return hand.click(await locate(page, step.click), step.double);
  if ("type" in step) return hand.type(await locate(page, step.type), step.text, step.clear);
  if ("select" in step) return hand.select(await locate(page, step.select), step.option);
  if ("press" in step) return void (await hand.key(step.press));
  if ("hover" in step) return hand.point(await locate(page, step.hover));
  if ("drag" in step) return hand.drag(await locate(page, step.drag), await locate(page, step.to));
  if ("scroll" in step) {
    if ("by" in step.scroll) return void (await hand.wheel(step.scroll.by));
    return hand.reveal(await locate(page, step.scroll));
  }
  if (typeof step.wait === "number") return void (await sleep(step.wait * 1000));
  if ("text" in step.wait) return void (await page.getByText(step.wait.text).first().waitFor({ timeout: 20_000 }));
  await page.getByText(step.wait.gone).first().waitFor({ state: "hidden", timeout: 20_000 });
};

export class StepError extends Error {
  constructor(public index: number, public text: string, public screenshot: string, cause: unknown) {
    super(`step ${index + 1} failed (${text}): ${cause instanceof Error ? cause.message.split("\n")[0] : cause}\nscreenshot: ${screenshot}`);
  }
}

// mode "rehearse": fast, no recording, one still per step. mode "shoot": real pace, frames + pointer log.
export async function perform(o: Options & { mode: "rehearse" | "shoot"; dir: string }): Promise<{ footage?: Footage; stills: string[] }> {
  const record = o.mode === "shoot";
  const shotsDir = join(o.dir, "shots");
  mkdirSync(record ? shotsDir : o.dir, { recursive: true });
  const browser = await launch();
  const ctx = await newContext(browser, o.size, o.login);
  const settle = await watch(ctx);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);

  const shots: Footage["shots"] = [];
  const save = (data: string, t: number) => {
    const file = `${String(shots.length).padStart(5, "0")}.jpg`;
    shots.push({ t, file });
    writeFileSync(join(shotsDir, file), Buffer.from(data, "base64"));
  };
  // Forced capture after every state change: the live screencast stalls under load, these never do.
  const snap = async () => {
    if (!record) return;
    const t = now();
    const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 92 });
    save(data, t);
  };
  if (record) {
    cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
      cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      save(data, now());
    });
  }

  const hand = new Hand(page, o.size, snap, !record);
  const all = blocks(o.scene);
  const flat = all.flatMap((b, bi) => b.steps.map(s => ({ s, bi })));
  const lastTargeted = o.zoomLast ? flat.findLastIndex(({ s }) => targetOf(s)) : -1;
  const scenes: Footage["scenes"] = [];
  const steps: StepLog[] = [];
  const stills: string[] = [];
  let i = 0;

  try {
    for (const [bi, block] of all.entries()) {
      const url = block.url ?? (bi === 0 ? o.scene.url : undefined);
      if (url) { await page.goto(resolveUrl(url, o.base)); await settle(page); }
      if (record && bi === 0) await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: o.size.width * DSF, maxHeight: o.size.height * DSF });
      await snap();
      const start = now();
      if (record) await sleep(bi === 0 ? 700 : 400);
      for (const s of block.steps) {
        const zoom = !!s.zoom || i === lastTargeted;
        const t0 = now();
        let box: Box | undefined;
        let acted = t0;
        try {
          box = await act(page, hand, s, o.base);
          acted = now();
          await settle(page);
        } catch (e) {
          const shot = join(o.dir, "failed.png");
          await page.screenshot({ path: shot }).catch(() => {});
          throw new StepError(i, describe(s), shot, e);
        }
        const settled = now();
        await snap();
        // Zoom on the element as it looks now; fall back to where it was before the action.
        const zt = typeof s.zoom === "object" ? s.zoom : targetOf(s);
        if (zt) {
          const loc = await locate(page, zt).catch(() => undefined);
          box = (await loc?.boundingBox({ timeout: 500 }).catch(() => null)) ?? box;
        }
        const last = i === flat.length - 1;
        const hold = Math.max(s.hold ?? (last ? 1.5 : 0.6), zoom ? 2.2 : 0);
        if (record) await sleep(hold * 1000);
        else {
          const still = join(o.dir, `${String(i + 1).padStart(2, "0")}.png`);
          await page.screenshot({ path: still });
          stills.push(still);
        }
        await snap();
        steps.push({ scene: bi, text: describe(s), start: t0, acted, settled, end: now(), realtime: !!s.realtime || ("wait" in s && typeof s.wait === "number"), zoom: zoom && !!box, box });
        i++;
      }
      scenes.push({ title: block.title, start, end: now() });
    }
    if (record) await cdp.send("Page.stopScreencast");
  } finally {
    await browser.close();
  }
  if (!record) return { stills };
  const footage: Footage = { size: o.size, dsf: DSF, shots: shots.sort((a, b) => a.t - b.t), trail: hand.trail, clicks: hand.clicks, scenes, steps, end: scenes.at(-1)!.end };
  writeFileSync(join(o.dir, "footage.json"), JSON.stringify(footage));
  return { footage, stills };
}
