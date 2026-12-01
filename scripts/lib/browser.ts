import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { existsSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

export type Size = { width: number; height: number };
export const DSF = 2; // capture at 2x so zoom stays sharp

const cacheDirs = () =>
  [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")].filter(
    (d): d is string => !!d && existsSync(d),
  );

const inside = [
  "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
  "chrome-linux64/chrome",
  "chrome-linux/chrome",
];

// Any Chrome will do: env override, Playwright's pinned build, any cached Playwright build, then system Chrome.
export const chromePath = (): string => {
  const env = process.env.DEMO_PROOF_CHROME;
  if (env) return env;
  const pinned = chromium.executablePath();
  if (existsSync(pinned)) return pinned;
  for (const dir of cacheDirs()) {
    const builds = readdirSync(dir).filter(d => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const b of builds) for (const p of inside) if (existsSync(join(dir, b, p))) return join(dir, b, p);
  }
  const system =
    platform() === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
  if (system && existsSync(system)) return system;
  throw new Error("No Chrome found. Run `bunx playwright-core install chromium` or set DEMO_PROOF_CHROME.");
};

export const launch = (): Promise<Browser> => chromium.launch({ executablePath: chromePath(), headless: true });

export const newContext = (browser: Browser, size: Size, login?: string): Promise<BrowserContext> =>
  browser.newContext({ viewport: size, deviceScaleFactor: DSF, storageState: login, ignoreHTTPSErrors: true, reducedMotion: "no-preference" });
