/*
 * Saves written by earlier releases of the game must still load and play on. The fixtures were made
 * by playing the rules as they stood at four points in the game's history (the first release as
 * Meridian, the real-aircraft reskin, the balance pass, and the release before this one) and keeping
 * exactly what each wrote to the browser at a fight, a reward, the chart, a depot, a mystery and a gamble.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { META_KEY, RUN_KEY, freshMeta, loadMeta, loadRun, saveMeta, saveRun } from "../src/game/meta";
import { RNG } from "../src/game/rng";
import { createRun } from "../src/game/run";
import { choose } from "../tools/qa/fuzz";
import { checkMeta, checkProgress, checkRun } from "../tools/qa/invariants";
import { applyStep, describeStep, legalSteps } from "../tools/qa/steps";
import fixtures from "./fixtures/old-saves.json";

const OLD = fixtures as Record<string, { commit: string; run: string; meta: string }>;

class Shelf implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
}

beforeEach(() => {
  (globalThis as { localStorage?: Storage }).localStorage = new Shelf();
});

describe("the save keys", () => {
  it("are the ones every earlier release wrote to", () => {
    expect(META_KEY).toBe("meridian.meta.v1");
    expect(RUN_KEY).toBe("meridian.run.v1");
  });

  it("are the only things the game writes", () => {
    const meta = freshMeta();
    saveMeta(meta);
    saveRun(createRun("kite", 5, meta));
    expect(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).sort()).toEqual([META_KEY, RUN_KEY]);
    saveRun(null);
    expect(localStorage.getItem(RUN_KEY)).toBeNull();
  });
});

describe("saves from earlier releases", () => {
  it("cover every kind of stop, from each release", () => {
    const names = Object.keys(OLD);
    expect(new Set(names.map((name) => name.split(" / ")[0])).size).toBe(4);
    for (const stop of ["combat", "reward", "map", "shop", "event"]) expect(names.filter((name) => name.endsWith(`/ ${stop}`)).length, stop).toBe(4);
  });

  for (const [name, save] of Object.entries(OLD)) {
    it(`${name}: loads, is sound, and plays on to the end of the sortie`, () => {
      localStorage.setItem(META_KEY, save.meta);
      localStorage.setItem(RUN_KEY, save.run);
      const meta = loadMeta();
      const run = loadRun();
      expect(run, "the sortie loads").not.toBeNull();
      if (!run) return;
      const stop = name.split(" / ")[1];
      expect(run.screen).toBe(stop);
      expect(checkMeta(meta)).toEqual([]);
      expect(checkRun(run)).toEqual([]);
      // Nothing the player had is lost on the way in.
      const before = JSON.parse(save.run) as { hp: number; gold: number; deck: unknown[]; relics: string[]; act: number };
      expect([run.hp, run.gold, run.deck.length, run.relics, run.act]).toEqual([before.hp, before.gold, before.deck.length, before.relics, before.act]);

      const rng = new RNG(4711);
      let steps = 0;
      while (!run.closed && steps < 4000) {
        const legal = legalSteps(run);
        expect(legal.length, `something to do on ${run.screen} after ${steps} steps`).toBeGreaterThan(0);
        const step = choose(run, legal, rng, steps % 2 ? "survivor" : "chaos");
        const was = structuredClone(run);
        const result = applyStep(run, meta, step);
        expect(result.ok, `${describeStep(step)}: ${result.message}`).toBe(true);
        expect([...checkRun(run), ...checkProgress(was, run), ...checkMeta(meta)], `after ${describeStep(step)}`).toEqual([]);
        // Written and read back, as every move is in the browser.
        saveRun(run);
        expect(loadRun()).toEqual(run);
        steps += 1;
      }
      expect(run.closed, "the sortie reaches an ending").toBe(true);
    });
  }
});

describe("a save that cannot be read", () => {
  for (const [what, text] of Object.entries({
    "is not JSON": "{{{",
    "is cut off": '{"version":1,"seed":7,"deck":[{"uid":1,"id":"gun',
    "is an empty object": "{}",
    "is from some other version": '{"version":2,"deck":[],"map":{}}',
    "is null": "null",
    "is a list": "[1,2,3]",
  })) {
    it(`${what}: is ignored, and the game starts clean`, () => {
      localStorage.setItem(META_KEY, text);
      localStorage.setItem(RUN_KEY, text);
      expect(loadRun()).toBeNull();
      expect(loadMeta()).toEqual(freshMeta());
    });
  }
});
