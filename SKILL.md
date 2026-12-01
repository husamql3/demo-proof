---
name: demo-proof
description: Record an animated demo video of a web app change (Screen Studio-style spring zoom on clicks and typing, macOS cursor, click ripples) as PR evidence, plus a paste-ready demo.md. Use for /demo-proof, or when asked for a demo video, video evidence, or a walkthrough clip of a PR or feature.
argument-hint: '[pr [#n] | "feature" | explore <url> | recut] [--url <base>] [--captions] [--ripple ring|echo|none] [--zoom] [--size WxH] [--login <file>] [--out <dir>]'
---

# demo-proof

Make one silent MP4 that shows a change working in the real app, with a cursor that glides and clicks like a person, and a `demo.md` that explains it. The video is evidence: it shows only what the app really does.

## Engine

Run the engine as `bun <this skill's dir>/scripts/demo.ts <command>`, called `demo` below. On first use run `bun install` in this skill's directory. It needs `ffmpeg` and a Chrome (it finds Playwright's or the system's; otherwise `bunx playwright-core install chromium`). Runs go to `./.demo-proof/` in the project, which the engine adds to `.gitignore`. `DEMO_PROOF_DIR` or `--out` override it. Defaults for every flag can live in `.demo-proof/config.json` (`url`, `size`, `login`, `ripple`, `zoom`, `captions`).

The engine draws the cursor, ripples, zoom and captions onto the video afterwards. Never inject anything into the app to make the video.

## Modes

Parse the arguments, then follow the matching workflow. No argument means `pr`.

- `pr [#n]`: evidence for a PR (the current branch's PR when no number is given). Full workflow.
- `"<feature text>"`: demo the described feature in the current checkout. Full workflow, skipping step 1's PR checks.
- `explore <url>`: steps 3–4 only. Show the resulting `scene.json` and stop without recording.
- `recut [run-dir]`: `demo cut [run-dir] <flags>`, then step 6's check. Use it to change ripple, zoom, auto zoom (`--no-autozoom` turns off zooming on clicks) or captions without recording again.

Pass the user's flags through to `demo`.

## Full workflow

1. **Get the right code running.** For `pr`, resolve the PR's head branch (`gh pr view`).
   - If the current checkout is on that branch, use it, and reuse a dev server that is already running (`--url`, config, or the usual dev ports). If none is running, start the repo's own dev script in the background.
   - If not, create a worktree at `.demo-proof/worktrees/<pr>`, copy the main checkout's `.env*` files into it, install with the repo's package manager, and start its dev script on a free port.
   - If the PR's diff adds database migrations (Prisma, Drizzle, SQL), stop and ask before running anything: the worktree shares the main checkout's local database.
   - Never point at staging or production unless the user passed that `--url`.
2. **Plan the flow.** From the diff and the task, write the flow as a short numbered list, one line per step, ending on the result that proves the change. Show it and continue without waiting. If the change has no visible UI flow, say so and ask what to show. Several flows become scenes in one video.
3. **Explore.** `demo explore <url>` opens a background browser and prints the page's accessibility tree and a screenshot path. Look at the screenshot. Try each planned step with `demo act '<step json>'` (same format as `scene.json`); it prints the new state. `demo look` shows the page again. Name elements the way the tree shows them.
   - Log in as a fixture or seed user, never a real account. To reuse that session, `demo save-login .demo-proof/login.json`, then pass `--login .demo-proof/login.json`.
   - Before recording, confirm everything on screen is fixture data. If you cannot confirm it, or you see real people's names, patients, customers, emails or credentials, stop and say so. No video.
   - `demo end` closes the browser when done.
4. **Write `.demo-proof/scene.json`** from the steps that worked (format below). Give it a `title` and a one-or-two-sentence `summary` of what changed. Mark the step that shows the result with `"zoom": true` when the result is small on screen.
5. **Rehearse.** `demo rehearse` runs the scene quickly and saves one still per step. Open every still and confirm it shows what that step should. If a step fails, the error names it and saves `failed.png`: look at it, fix `scene.json`, and rehearse again. After 2 failed fixes, stop and report the step, the reason, and the screenshot. No video.
6. **Shoot and check.** `demo shoot` records and renders `video.mp4` and `demo.md` into a new run folder. Then `demo check`: it verifies length and size and saves a frame just after every click, the final frame, and an overview sheet. Open them all. Each click frame shows the cursor on the right element. The final frame shows the result clearly. No frame shows private data. Fix anything wrong (recut for look problems, reshoot for content) and check again. Never hand over a video that failed its check.
7. **Clean up.** Stop any dev server you started. Remove the worktree if everything succeeded; if not, keep it and say where it is. Revert any recording-only config changes.
8. **Reply** with the embedded video, the `demo.md` path, one line on what the video proves, and any shortened waits it lists.

## scene.json

```json
{
  "title": "Status filter on projects",
  "summary": "Projects can now be filtered by status.",
  "url": "/projects",
  "steps": [
    { "type": { "role": "textbox", "name": "Search projects" }, "text": "card" },
    { "click": { "role": "button", "name": "Status" } },
    { "click": { "role": "menuitem", "name": "Active" }, "zoom": true, "caption": "Only active projects remain" }
  ]
}
```

- `url` is absolute or relative to `--url`. For several flows, replace `steps` with `"scenes": [{ "title": "...", "url": "...", "steps": [...] }]`.
- Actions, one per step: `visit` (url), `click` (target, `double`), `type` (target, `text`, `clear`), `select` (target, `option`), `press` (key such as `"Enter"`), `hover` (target), `scroll` (target, or `{ "by": 600 }`), `drag` (target, `to`), `wait` (seconds, `{ "text": "..." }`, or `{ "gone": "..." }`).
- Targets: `{ "role", "name" }` (preferred), `{ "text" }`, `{ "label" }`, `{ "placeholder" }`, `{ "testId" }`, `{ "css" }`. Add `"nth"` only when several elements match; an ambiguous target fails on purpose.
- Optional on any step: `caption` (shown with `--captions`, and the step's line in `demo.md`), `zoom` (`true`, or another target), `hold` (seconds the result stays on screen, default 0.6, last step 1.5), `realtime` (keep a slow wait at real speed when the wait itself is the point, such as a loading-state fix).
- Each step waits for the page to settle. Waits over 1.5s are shortened to 1s with a "⏩ 3.2s" badge and listed in `demo.md`, unless the step is `realtime`.
