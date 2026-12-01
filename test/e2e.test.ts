// Records the fixture app end to end. Slow (~1–2 min): real Chrome, real ffmpeg.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { serve } from "../fixtures/serve.ts";

let server: ReturnType<typeof serve>;
let tmp: string;
// Async on purpose: the fixture server lives in this process and must keep answering while the CLI runs.
const cli = async (...args: string[]) => {
  const p = Bun.spawn(["bun", join(import.meta.dir, "../scripts/demo.ts"), ...args, "--url", server.url.href], {
    env: { ...process.env, DEMO_PROOF_DIR: join(tmp, "root") }, stdout: "pipe", stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, status };
};
const probe = (video: string) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", video], { encoding: "utf8" });
  const { width, height } = (JSON.parse(r.stdout) as { streams: { width: number; height: number }[] }).streams[0];
  return `${width},${height}`;
};

beforeAll(() => {
  server = serve();
  tmp = mkdtempSync(join(tmpdir(), "demo-proof-"));
});
afterAll(() => { server.stop(true); rmSync(tmp, { recursive: true, force: true }); });

const scene = (steps: unknown[]) => {
  const f = join(tmp, `scene-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify({ title: "Status filter", url: "/projects", steps }));
  return f;
};

test("shoot, check and recut produce a verified video and demo.md", async () => {
  const f = scene([
    { type: { role: "textbox", name: "Search projects" }, text: "card", caption: "Search narrows the list" },
    { click: { role: "button", name: "Refresh" } },
    { click: { role: "button", name: "Status" } },
    { click: { role: "menuitem", name: "Active" }, zoom: true },
  ]);
  const shot = await cli("shoot", f);
  expect(shot.stderr).toBe("");
  const run = readFileSync(join(tmp, "root", "latest"), "utf8").trim();
  expect(probe(join(run, "video.mp4"))).toBe("1280,800");
  const md = readFileSync(join(run, "demo.md"), "utf8");
  expect(md).toContain("1. Search narrows the list");
  expect(md).toMatch(/Shortened waits: step 2 \(3\.\d+s shown as 1s\)/);

  const check = await cli("check");
  expect(check.status).toBe(0);
  expect(existsSync(join(run, "check", "click-4.png"))).toBe(true);

  const recut = await cli("cut", "--captions", "--ripple", "echo");
  expect(recut.status).toBe(0);
  expect(probe(join(run, "video.mp4"))).toBe("1280,800"); // captions overlay the app, the video keeps its size
}, 300_000);

test("a step that cannot be found fails the rehearsal with a screenshot", async () => {
  const r = await cli("rehearse", scene([{ click: { role: "button", name: "Status" } }, { click: { role: "button", name: "Delete everything" } }]));
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("step 2 failed");
  expect(existsSync(join(tmp, "root", "rehearsal", "failed.png"))).toBe(true);
}, 120_000);
