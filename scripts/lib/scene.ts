import { z } from "zod";
import type { Locator, Page } from "playwright-core";

// An element, named the way a person sees it. `nth` picks among several matches.
const nth = { nth: z.number().int().min(0).optional() };
export const Target = z.union([
  z.strictObject({ role: z.string(), name: z.string().optional(), exact: z.boolean().optional(), ...nth }),
  z.strictObject({ text: z.string(), exact: z.boolean().optional(), ...nth }),
  z.strictObject({ label: z.string(), ...nth }),
  z.strictObject({ placeholder: z.string(), ...nth }),
  z.strictObject({ testId: z.string(), ...nth }),
  z.strictObject({ css: z.string(), ...nth }),
]);
export type Target = z.infer<typeof Target>;

const base = {
  caption: z.string().optional(),
  // Zoom the camera on this step's element (true) or on another element, while the step holds.
  zoom: z.union([z.boolean(), Target]).optional(),
  // Seconds the result stays on screen after the step settles.
  hold: z.number().min(0).max(10).optional(),
  // Keep a long wait at real speed (the wait itself is what the video shows).
  realtime: z.boolean().optional(),
};

export const Step = z.union([
  z.strictObject({ ...base, visit: z.string() }),
  z.strictObject({ ...base, click: Target, double: z.boolean().optional() }),
  z.strictObject({ ...base, type: Target, text: z.string(), clear: z.boolean().optional() }),
  z.strictObject({ ...base, select: Target, option: z.string() }),
  z.strictObject({ ...base, press: z.string() }),
  z.strictObject({ ...base, hover: Target }),
  z.strictObject({ ...base, scroll: z.union([Target, z.strictObject({ by: z.number() })]) }),
  z.strictObject({ ...base, drag: Target, to: Target }),
  z.strictObject({ ...base, wait: z.union([z.number().min(0).max(30), z.strictObject({ text: z.string() }), z.strictObject({ gone: z.string() })]) }),
]);
export type Step = z.infer<typeof Step>;

const SceneBlock = z.strictObject({ title: z.string().optional(), url: z.string().optional(), steps: z.array(Step).min(1) });

export const Scene = z
  .strictObject({
    title: z.string(),
    summary: z.string().optional(),
    url: z.string(),
    steps: z.array(Step).min(1).optional(),
    scenes: z.array(SceneBlock).min(1).optional(),
  })
  .refine(s => !!s.steps !== !!s.scenes, { message: 'give exactly one of "steps" or "scenes"' });
export type Scene = z.infer<typeof Scene>;
export type Block = z.infer<typeof SceneBlock>;

export const blocks = (s: Scene): Block[] => s.scenes ?? [{ url: s.url, steps: s.steps! }];

export const parseScene = (json: unknown): Scene => {
  const r = Scene.safeParse(json);
  if (!r.success) throw new Error(`scene.json is invalid:\n${z.prettifyError(r.error)}`);
  return r.data;
};

export const parseStep = (json: unknown): Step => {
  const r = Step.safeParse(json);
  if (!r.success) throw new Error(`step is invalid:\n${z.prettifyError(r.error)}`);
  return r.data;
};

export const targetOf = (s: Step): Target | undefined => {
  if ("click" in s) return s.click;
  if ("type" in s) return s.type;
  if ("select" in s) return s.select;
  if ("hover" in s) return s.hover;
  if ("drag" in s) return s.to;
  if ("scroll" in s && !("by" in s.scroll)) return s.scroll;
};

// Resolve a target; ambiguity is an error so the scene gets fixed instead of clicking the wrong thing.
export const locate = async (page: Page, t: Target): Promise<Locator> => {
  const l =
    "role" in t ? page.getByRole(t.role as Parameters<Page["getByRole"]>[0], { name: t.name, exact: t.exact })
    : "text" in t ? page.getByText(t.text, { exact: t.exact })
    : "label" in t ? page.getByLabel(t.label)
    : "placeholder" in t ? page.getByPlaceholder(t.placeholder)
    : "testId" in t ? page.getByTestId(t.testId)
    : page.locator(t.css);
  if (t.nth !== undefined) return l.nth(t.nth);
  const n = await l.count();
  if (n > 1) throw new Error(`${show(t)} matches ${n} elements; add "nth" or name it more precisely`);
  return l;
};

export const show = (t: Target): string =>
  "role" in t ? `${t.role}${t.name ? ` "${t.name}"` : ""}`
  : "text" in t ? `text "${t.text}"`
  : "label" in t ? `field "${t.label}"`
  : "placeholder" in t ? `field "${t.placeholder}"`
  : "testId" in t ? `[data-testid=${t.testId}]`
  : t.css;

const name = (t: Target) => ("role" in t ? t.name ?? t.role : "text" in t ? t.text : "label" in t ? t.label : "placeholder" in t ? t.placeholder : show(t));

// Plain-language line for demo.md when a step has no caption.
export const describe = (s: Step): string =>
  s.caption ??
  ("visit" in s ? `Open ${s.visit}`
  : "click" in s ? `${s.double ? "Double-click" : "Click"} ${name(s.click)}`
  : "type" in s ? `Type "${s.text}" into ${name(s.type)}`
  : "select" in s ? `Choose "${s.option}" in ${name(s.select)}`
  : "press" in s ? `Press ${s.press}`
  : "hover" in s ? `Point at ${name(s.hover)}`
  : "scroll" in s ? ("by" in s.scroll ? `Scroll ${s.scroll.by > 0 ? "down" : "up"}` : `Scroll to ${name(s.scroll)}`)
  : "drag" in s ? `Drag ${name(s.drag)} to ${name(s.to)}`
  : typeof s.wait === "number" ? `Wait ${s.wait}s`
  : "text" in s.wait ? `Wait for "${s.wait.text}"`
  : `Wait for "${s.wait.gone}" to disappear`);
