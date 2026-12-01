import { expect, test } from "bun:test";
import { parseScene, parseStep } from "../scripts/lib/scene.ts";

test("a step must have exactly one action", () => {
  expect(() => parseStep({ click: { text: "Save" }, hover: { text: "Save" } })).toThrow();
  expect(parseStep({ click: { role: "button", name: "Save" }, zoom: true })).toBeTruthy();
});

test("a scene has steps or scenes, not both", () => {
  const steps = [{ press: "Enter" }];
  expect(() => parseScene({ title: "x", url: "/", steps, scenes: [{ steps }] })).toThrow(/exactly one/);
  expect(parseScene({ title: "x", url: "/", scenes: [{ title: "a", steps }] }).scenes).toHaveLength(1);
});

test("unknown fields are rejected so typos surface", () => {
  expect(() => parseStep({ click: { role: "button", nmae: "Save" } })).toThrow();
});
