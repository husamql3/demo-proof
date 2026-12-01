import type { Locator, Page } from "playwright-core";
import type { Size } from "./browser.ts";

export type Point = { t: number; x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

export const now = () => Date.now() / 1000;
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const smoother = (k: number) => k * k * k * (k * (k * 6 - 15) + 10);
const easeInOut = (k: number) => (1 - Math.cos(Math.PI * k)) / 2;

// Moves the real mouse along a human-looking path and logs it; the cut draws the cursor from the log.
export class Hand {
  x: number;
  y: number;
  trail: Point[] = [];
  clicks: Point[] = [];

  constructor(
    private page: Page,
    private size: Size,
    private snap: () => Promise<void>,
    private fast = false, // test runs skip the motion
  ) {
    this.x = size.width * 0.72;
    this.y = size.height * 0.82;
    this.trail.push({ t: now(), x: this.x, y: this.y });
  }

  private async move(x: number, y: number) {
    this.trail.push({ t: now(), x, y });
    await this.page.mouse.move(x, y);
  }

  async glide(tx: number, ty: number, slow = 1) {
    if (this.fast) { await this.move(tx, ty); this.x = tx; this.y = ty; return; }
    const dx = tx - this.x, dy = ty - this.y, dist = Math.hypot(dx, dy);
    const ms = Math.min(900 * slow, (250 + dist * 0.5) * slow) * (0.9 + Math.random() * 0.2);
    const bend = dist > 80 ? Math.min(36, dist * 0.05) : 0, side = dx >= 0 ? 1 : -1;
    const nx = dist ? (-dy / dist) * side : 0, ny = dist ? (dx / dist) * side : 0;
    const x0 = this.x, y0 = this.y, t0 = performance.now();
    for (;;) {
      const k = Math.min(1, (performance.now() - t0) / ms), e = smoother(k), arc = bend * Math.sin(Math.PI * k);
      await this.move(x0 + dx * e + nx * arc, y0 + dy * e + ny * arc);
      if (k === 1) break;
      await sleep(16);
    }
    this.x = tx; this.y = ty;
  }

  async wheel(delta: number) {
    const ticks = this.fast ? 1 : 15;
    let done = 0;
    for (let i = 1; i <= ticks; i++) {
      const next = Math.round(delta * easeInOut(i / ticks));
      await this.page.mouse.wheel(0, next - done);
      done = next;
      if (!this.fast) await sleep(30);
    }
    await sleep(this.fast ? 50 : 250);
    await this.snap();
  }

  // Bring the element into view with a visible scroll, then return its box.
  async reveal(loc: Locator): Promise<Box> {
    await loc.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {
      throw new Error("not visible on the page after 10s");
    });
    let box = await loc.boundingBox();
    if (!box) { await loc.scrollIntoViewIfNeeded(); box = await loc.boundingBox(); }
    if (!box) throw new Error("element has no box on screen");
    const { height } = this.size;
    if (box.y < 0 || box.y + box.height > height) {
      await this.wheel(box.y + box.height / 2 - height / 2);
      box = (await loc.boundingBox()) ?? box;
    }
    return box;
  }

  async point(loc: Locator): Promise<Box> {
    const b = await this.reveal(loc);
    await this.glide(b.x + b.width / 2, b.y + b.height / 2);
    return b;
  }

  private async press() {
    await sleep(this.fast ? 0 : 120);
    this.clicks.push({ t: now(), x: this.x, y: this.y });
  }

  async click(loc: Locator, double = false) {
    const b = await this.point(loc);
    await this.press();
    await this.page.mouse.down(); await sleep(80); await this.page.mouse.up();
    if (double) { await sleep(60); await this.page.mouse.down(); await sleep(60); await this.page.mouse.up(); }
    await this.snap(); await sleep(150); await this.snap();
    return b;
  }

  async type(loc: Locator, text: string, clear = false) {
    const b = await this.click(loc);
    if (clear) {
      await this.page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
      await this.page.keyboard.press("Backspace");
      await this.snap();
    }
    for (const ch of text) {
      const t = performance.now();
      await this.page.keyboard.type(ch);
      await this.snap();
      if (!this.fast) await sleep(Math.max(0, 55 + Math.random() * 60 + (ch === " " ? 40 : 0) - (performance.now() - t)));
    }
    return b;
  }

  // Native <select> popups never reach a screenshot, so show the click and set the value directly.
  async select(loc: Locator, option: string) {
    const b = await this.point(loc);
    await this.press();
    await loc.selectOption(option);
    await this.snap();
    return b;
  }

  async key(key: string) {
    await this.page.keyboard.press(key);
    await this.snap();
  }

  async drag(from: Locator, to: Locator) {
    await this.point(from);
    await this.press();
    await this.page.mouse.down();
    await sleep(this.fast ? 0 : 150);
    const b = await this.reveal(to);
    await this.glide(b.x + b.width / 2, b.y + b.height / 2, 1.5);
    await sleep(this.fast ? 0 : 350);
    await this.move(this.x + 1, this.y);
    await this.page.mouse.up();
    await this.snap();
    return b;
  }
}
