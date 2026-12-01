import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromePath, type Size } from "./browser.ts";
import { Hand, sleep } from "./hand.ts";
import { describe, locate, type Step } from "./scene.ts";

// One background Chrome per project, driven over CDP so pages survive between commands.
type Session = { pid: number; port: number; profile: string };

const freePort = () =>
  new Promise<number>((ok, fail) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
    s.on("error", fail);
  });

const file = (root: string) => join(root, "session.json");

export async function start(root: string, url: string, size: Size, login?: string) {
  if (existsSync(file(root))) await end(root);
  mkdirSync(root, { recursive: true });
  const port = await freePort();
  const profile = join(root, "profile");
  const chrome = spawn(chromePath(), ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", `--window-size=${size.width},${size.height}`, "about:blank"], { detached: true, stdio: "ignore" });
  chrome.unref();
  if (!chrome.pid) throw new Error("could not start Chrome");
  writeFileSync(file(root), JSON.stringify({ pid: chrome.pid, port, profile } satisfies Session));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.ok, () => false)) break;
    await sleep(100);
  }
  const { browser, page } = await connect(root);
  await page.setViewportSize(size);
  if (login) {
    const state = JSON.parse(readFileSync(login, "utf8")) as Awaited<ReturnType<BrowserContext["storageState"]>>;
    await page.context().addCookies(state.cookies);
    for (const o of state.origins) {
      await page.goto(o.origin);
      await page.evaluate(items => items.forEach(i => localStorage.setItem(i.name, i.value)), o.localStorage);
    }
  }
  await page.goto(url);
  await browser.close(); // disconnects only; Chrome keeps running
}

const connect = async (root: string): Promise<{ browser: Browser; page: Page }> => {
  if (!existsSync(file(root))) throw new Error("No explore session. Start one with `explore <url>`.");
  const { port } = JSON.parse(readFileSync(file(root), "utf8")) as Session;
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const ctx = browser.contexts()[0];
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  return { browser, page };
};

// What the agent sees: URL, accessibility tree (names to put in scene.json), and a screenshot.
export async function look(root: string) {
  const { browser, page } = await connect(root);
  try {
    const dir = join(root, "explore");
    mkdirSync(dir, { recursive: true });
    const shot = join(dir, `look-${Date.now()}.png`);
    await page.screenshot({ path: shot });
    const tree = await page.locator("body").ariaSnapshot();
    return `url: ${page.url()}\ntitle: ${await page.title()}\nscreenshot: ${shot}\n\n${tree}`;
  } finally {
    await browser.close();
  }
}

// Runs one scene.json step for real, logs it, and shows the result. Steps that work can be copied into scene.json.
export async function act(root: string, step: Step) {
  const { browser, page } = await connect(root);
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  try {
    const hand = new Hand(page, size, async () => {}, true);
    if ("visit" in step) await page.goto(new URL(step.visit, page.url()).href);
    else if ("click" in step) await hand.click(await locate(page, step.click), step.double);
    else if ("type" in step) await hand.type(await locate(page, step.type), step.text, step.clear);
    else if ("select" in step) await hand.select(await locate(page, step.select), step.option);
    else if ("press" in step) await hand.key(step.press);
    else if ("hover" in step) await hand.point(await locate(page, step.hover));
    else if ("drag" in step) await hand.drag(await locate(page, step.drag), await locate(page, step.to));
    else if ("scroll" in step) "by" in step.scroll ? await hand.wheel(step.scroll.by) : await hand.reveal(await locate(page, step.scroll));
    else if (typeof step.wait === "number") await sleep(step.wait * 1000);
    else if ("text" in step.wait) await page.getByText(step.wait.text).first().waitFor({ timeout: 20_000 });
    else await page.getByText(step.wait.gone).first().waitFor({ state: "hidden", timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");
    await sleep(400);
    appendFileSync(join(root, "explore", "log.jsonl"), JSON.stringify({ ok: true, url: page.url(), step }) + "\n");
  } catch (e) {
    mkdirSync(join(root, "explore"), { recursive: true });
    appendFileSync(join(root, "explore", "log.jsonl"), JSON.stringify({ ok: false, step, error: String(e) }) + "\n");
    throw new Error(`${describe(step)} failed: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  } finally {
    await browser.close();
  }
  return look(root);
}

export async function saveLogin(root: string, path: string) {
  const { browser, page } = await connect(root);
  await page.context().storageState({ path });
  await browser.close();
}

export async function end(root: string) {
  if (!existsSync(file(root))) return;
  const s = JSON.parse(readFileSync(file(root), "utf8")) as Session;
  try { process.kill(s.pid); } catch {}
  await sleep(300);
  rmSync(s.profile, { recursive: true, force: true });
  rmSync(file(root), { force: true });
}
