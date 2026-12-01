# demo-proof

An agent skill that records animated demo videos of web app changes as PR evidence: a cursor that glides and clicks like a person, click ripples, a Screen Studio-style camera that springs in on clicks and typing, and a paste-ready `demo.md`.

## Install

```sh
npx skills add husamql3/demo-proof
```

Then run `bun install` in the installed skill's folder. It needs bun, ffmpeg, and Chrome.

Use it through the skill: `/demo-proof [pr [#n] | "feature" | explore <url> | recut] [flags]`. [SKILL.md](SKILL.md) holds the workflow and the `scene.json` format.

## How it works

1. **Shoot.** Playwright plays `scene.json` in headless Chrome at human pace. It saves app frames (a screencast, plus a forced screenshot after every click and keystroke) and logs the mouse path.
2. **Cut.** A compositor page draws every 30fps frame: the app frame, the cursor, ripple, click dip, camera, wait badges and captions. Nothing is injected into the app.

Recording live with an in-page cursor was tried first and dropped. Chrome's screencast stalls for up to several seconds under load, so ripples and typing went missing.

## Develop

```sh
bun install
bun test          # unit tests + an end-to-end recording of fixtures/app.html (~1 min)
bun run typecheck
bun fixtures/serve.ts 4173   # the fixture app, for trying the engine by hand
```

Needs bun, ffmpeg, and Chrome.
