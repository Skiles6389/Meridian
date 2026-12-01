/*
 * Saves written by earlier releases of the game must still load and play on. The fixtures were made
 * by playing the rules as they stood at four points in the game's history (the first release as
 * Meridian, the real-aircraft reskin, the balance pass, and the release before this one) and keeping
 * exactly what each wrote to the browser at a fight, a reward, the chart, a depot, a mystery and a gamble.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { META_KEY, RUN_KEY, freshMeta, loadMeta, loadRun, playable, saveMeta, saveRun } from "../src/game/meta";
import { RNG } from "../src/game/rng";
import { createRun } from "../src/game/run";
import type { RunState } from "../src/game/types";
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

describe("a save that names something this build does not have", () => {
  const good = () => JSON.parse(Object.values(OLD).find((entry) => (JSON.parse(entry.run) as RunState).screen === "combat")!.run) as RunState;
  const shop = () => JSON.parse(Object.values(OLD).find((entry) => (JSON.parse(entry.run) as RunState).screen === "shop")!.run) as RunState;
  const reward = () => JSON.parse(Object.values(OLD).find((entry) => (JSON.parse(entry.run) as RunState).reward?.cards?.length)!.run) as RunState;

  it("is playable as it stands", () => {
    for (const run of [good(), shop(), reward()]) expect(playable(run)).toBe(true);
  });

  const spoiled: Record<string, () => RunState> = {
    "a card in the deck": () => {
      const run = good();
      run.deck[0].id = "railgun9000";
      return run;
    },
    "a card in the hand": () => {
      const run = good();
      run.combat!.hand[0].id = "railgun9000";
      return run;
    },
    "a card in the draw pile": () => {
      const run = good();
      run.combat!.draw.push({ uid: 99999, id: "railgun9000" });
      return run;
    },
    "a system left running": () => {
      const run = good();
      run.combat!.powers.push("railgun9000");
      return run;
    },
    "a relic": () => {
      const run = good();
      run.relics.push("luckyAnvil");
      return run;
    },
    "a jet": () => {
      const run = good();
      (run as { jet: string }).jet = "zeppelin";
      return run;
    },
    "an enemy in the fight": () => {
      const run = good();
      run.combat!.enemies[0].defId = "ufo";
      return run;
    },
    "an encounter still ahead on the chart": () => {
      const run = good();
      run.map.nodes.find((node) => node.encounterId)!.encounterId = "a9-void";
      return run;
    },
    "a card on the depot's table": () => {
      const run = shop();
      run.shop!.cards[0].id = "railgun9000";
      return run;
    },
    "a card on offer as a reward": () => {
      const run = reward();
      run.reward!.cards![0] = "railgun9000";
      return run;
    },
    "a deck that is not a list": () => {
      const run = good();
      (run as unknown as { deck: unknown }).deck = { 0: "gunBurst" };
      return run;
    },
  };

  for (const [what, make] of Object.entries(spoiled)) {
    it(`${what}: the sortie is not offered, the pilot record is kept, and nothing is thrown`, () => {
      localStorage.setItem(META_KEY, Object.values(OLD).at(-1)!.meta);
      const record = loadMeta();
      localStorage.setItem(RUN_KEY, JSON.stringify(make()));
      expect(loadRun()).toBeNull();
      expect(loadMeta()).toEqual(record);
    });
  }
});
