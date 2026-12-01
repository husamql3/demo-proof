#!/usr/bin/env bun
// demo-proof engine. The /demo-proof skill drives this; people use the skill, not this CLI.
import { parseArgs } from "node:util";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { z } from "zod";
import { parseScene, parseStep } from "./lib/scene.ts";
import { perform, StepError, type Footage } from "./lib/shoot.ts";
import { cut, type Ripple } from "./lib/cut.ts";
import * as explore from "./lib/explore.ts";

const HELP = `demo-proof <command> [args] [flags]

explore <url>          open a background browser on the app and show it
look                   show the current page (accessibility tree + screenshot)
act '<step json>'      run one scene step in the explore browser, then look
save-login <file>      save the explore browser's session (storageState) to a file
end                    close the explore browser
rehearse [scene.json]  fast test run, one still per step (no recording)
shoot [scene.json]     record and cut a new run: video.mp4 + demo.md
cut [run-dir]          re-render a run with new look flags, no re-recording
check [run-dir]        verify the video and extract frames to inspect

flags: --url <base> --size 1280x800 --login <storageState.json> --out <dir>
       --ripple ring|echo|none --zoom --no-autozoom --captions
--zoom holds on the last targeted step; clicks and typing zoom in unless --no-autozoom.
scene.json defaults to <root>/scene.json; run-dir defaults to the latest run.
root is ./.demo-proof, or $DEMO_PROOF_DIR.`;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string" }, size: { type: "string" }, login: { type: "string" }, out: { type: "string" },
    ripple: { type: "string" }, zoom: { type: "boolean" }, autozoom: { type: "boolean" }, captions: { type: "boolean" }, help: { type: "boolean", short: "h" },
  },
  allowNegative: true,
});
const [cmd, arg] = positionals;

const cwdRoot = join(process.cwd(), ".demo-proof");
const root = process.env.DEMO_PROOF_DIR ? resolve(process.env.DEMO_PROOF_DIR) : cwdRoot;

const Config = z.strictObject({
  url: z.string().optional(), size: z.string().optional(), login: z.string().optional(),
  ripple: z.enum(["ring", "echo", "none"]).optional(), zoom: z.boolean().optional(), autozoom: z.boolean().optional(), captions: z.boolean().optional(),
});
const configFile = join(cwdRoot, "config.json");
const config = existsSync(configFile) ? Config.parse(JSON.parse(readFileSync(configFile, "utf8"))) : {};
const opt = {
  url: flags.url ?? config.url,
  size: flags.size ?? config.size ?? "1280x800",
  login: flags.login ?? config.login,
  ripple: flags.ripple ?? config.ripple ?? "ring",
  zoom: flags.zoom ?? config.zoom ?? false,
  autozoom: flags.autozoom ?? config.autozoom ?? true,
  captions: flags.captions ?? config.captions ?? false,
  out: flags.out,
};

const size = () => {
  const m = /^(\d+)x(\d+)$/.exec(opt.size);
  if (!m) throw new Error(`--size must look like 1280x800, got "${opt.size}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
};
const ripple = (): Ripple => {
  if (!["ring", "echo", "none"].includes(opt.ripple)) throw new Error(`--ripple must be ring, echo or none`);
  return opt.ripple as Ripple;
};

// Keep runs out of git the first time we write into the project.
const ensureIgnored = () => {
  if (process.env.DEMO_PROOF_DIR) return;
  if (spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { stdio: "ignore" }).status !== 0) return;
  if (spawnSync("git", ["check-ignore", "-q", ".demo-proof"], { stdio: "ignore" }).status === 0) return;
  appendFileSync(".gitignore", `${existsSync(".gitignore") && !readFileSync(".gitignore", "utf8").endsWith("\n") ? "\n" : ""}.demo-proof\n`);
  console.error("added .demo-proof to .gitignore");
};

const sceneFile = () => resolve(arg ?? join(root, "scene.json"));
const loadScene = (f: string) => parseScene(JSON.parse(readFileSync(f, "utf8")));
const runDir = () => {
  if (arg) return resolve(arg);
  const latest = join(root, "latest");
  if (!existsSync(latest)) throw new Error("No runs yet. Use `shoot` first.");
  return readFileSync(latest, "utf8").trim();
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "demo";
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");

const ffprobe = (video: string) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=width,height", "-of", "json", video], { encoding: "utf8" });
  const j = JSON.parse(r.stdout) as { format: { duration: string }; streams: { width: number; height: number }[] };
  return { duration: Number(j.format.duration), width: j.streams[0].width, height: j.streams[0].height };
};

const frame = (video: string, at: number, file: string) =>
  spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", at.toFixed(3), "-i", video, "-frames:v", "1", file]).status === 0;

async function main() {
  if (!cmd || flags.help) return console.log(HELP);
  switch (cmd) {
    case "explore": {
      if (!arg) throw new Error("explore needs a URL");
      ensureIgnored();
      await explore.start(root, arg, size(), opt.login);
      return console.log(await explore.look(root));
    }
    case "look": return console.log(await explore.look(root));
    case "act": {
      if (!arg) throw new Error(`act needs a step, e.g. act '{"click":{"role":"button","name":"Save"}}'`);
      return console.log(await explore.act(root, parseStep(JSON.parse(arg))));
    }
    case "save-login": {
      if (!arg) throw new Error("save-login needs a file path");
      await explore.saveLogin(root, resolve(arg));
      return console.log(`saved ${resolve(arg)}`);
    }
    case "end": return explore.end(root);
    case "rehearse": {
      const scene = loadScene(sceneFile());
      const dir = join(root, "rehearsal");
      rmSync(dir, { recursive: true, force: true });
      const { stills } = await perform({ scene, base: opt.url, size: size(), login: opt.login, mode: "rehearse", dir });
      return console.log(`rehearsal passed, ${stills.length} steps. Check each still:\n${stills.join("\n")}`);
    }
    case "shoot": {
      ensureIgnored();
      const file = sceneFile();
      const scene = loadScene(file);
      const dir = resolve(opt.out ?? join(root, "runs", `${stamp()}-${slug(scene.title)}`));
      mkdirSync(dir, { recursive: true });
      cpSync(file, join(dir, "scene.json"));
      const { footage } = await perform({ scene, base: opt.url, size: size(), login: opt.login, zoomLast: opt.zoom, mode: "shoot", dir });
      const r = await cut(dir, footage!, scene, { ripple: ripple(), captions: opt.captions, autozoom: opt.autozoom });
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "latest"), dir);
      return console.log(`video: ${r.video}\ndemo: ${join(dir, "demo.md")}\nlength: ${r.duration.toFixed(1)}s\nnext: run \`check\` and inspect the frames`);
    }
    case "cut": {
      const dir = runDir();
      const scene = loadScene(join(dir, "scene.json"));
      const footage = JSON.parse(readFileSync(join(dir, "footage.json"), "utf8")) as Footage;
      if (opt.zoom) {
        const last = footage.steps.findLastIndex(s => s.box);
        if (last >= 0) footage.steps[last].zoom = true;
      }
      const r = await cut(dir, footage, scene, { ripple: ripple(), captions: opt.captions, autozoom: opt.autozoom });
      return console.log(`video: ${r.video}\nlength: ${r.duration.toFixed(1)}s`);
    }
    case "check": {
      const dir = runDir();
      const video = join(dir, "video.mp4");
      const info = JSON.parse(readFileSync(join(dir, "cut.json"), "utf8")) as { duration: number; size: { width: number; height: number }; clicks: number[] };
      const p = ffprobe(video);
      const problems = [
        Math.abs(p.duration - info.duration) > 0.25 && `length is ${p.duration.toFixed(2)}s, expected ${info.duration.toFixed(2)}s`,
        (p.width !== info.size.width || p.height !== info.size.height) && `size is ${p.width}×${p.height}, expected ${info.size.width}×${info.size.height}`,
      ].filter(Boolean);
      const out = join(dir, "check");
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out);
      const files = info.clicks.map((t, i) => { const f = join(out, `click-${i + 1}.png`); return frame(video, t + 0.12, f) ? f : `${f} (failed)`; });
      const last = join(out, "final.png");
      files.push(frame(video, Math.max(0, p.duration - 0.1), last) ? last : `${last} (failed)`);
      const sheet = join(out, "sheet.png");
      spawnSync("ffmpeg", ["-v", "error", "-y", "-i", video, "-vf", `fps=${Math.min(2, 24 / p.duration).toFixed(3)},scale=480:-1,tile=6x4`, "-frames:v", "1", sheet]);
      console.log(`video: ${video} (${p.duration.toFixed(1)}s, ${p.width}×${p.height})\nframes to inspect:\n${files.join("\n")}\noverview: ${sheet}`);
      if (problems.length) { console.error(`problems:\n${problems.join("\n")}`); process.exitCode = 1; }
      return;
    }
    default:
      throw new Error(`unknown command "${cmd}"\n\n${HELP}`);
  }
}

main().catch(e => {
  console.error(e instanceof StepError ? e.message : `error: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
