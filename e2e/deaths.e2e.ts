/*
 * Jets going down, watched on the real page at real speed: an enemy that is shot down breaks up
 * and its wreckage is drawn, the player's own crash is shown before the defeat screen, the fight
 * moves on afterwards, nothing is left drawing once it is over, and none of it reads pixels back
 * from the wreckage (which stalled the game on every kill).
 */

import { expect, test, type Page } from "@playwright/test";
import { applyStep } from "../tools/qa/steps";
import { PLAIN_BROWSER, PORTRAIT, Pilot, screenUse } from "./pilot";
import { table } from "./table";

test.use(PLAIN_BROWSER);

interface Watch {
  /** Wreckage and fire drawn from the effects' own sprites: when, and on which canvas. */
  draws: { t: number; on: string }[];
  /** Pixels read back from any canvas. */
  reads: { t: number; area: number }[];
  /** When each jet began to go down, and when an ending or reward came up. */
  marks: { t: number; what: string }[];
}

/** `luck` settles which death a jet gets: low rolls break it up where it is, high ones send it down to crash. */
async function watch(page: Page, luck: "low" | "high" | null = null) {
  await page.addInitScript((rolls) => {
    if (rolls) {
      let n = 0;
      Math.random = () => (rolls === "low" ? 0 : 0.95) + (n++ % 50) / 1000;
    }
    const seen: Watch = { draws: [], reads: [], marks: [] };
    (window as unknown as { __watch: Watch }).__watch = seen;
    const P = CanvasRenderingContext2D.prototype;
    const draw = P.drawImage;
    P.drawImage = function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      const on = ["fx-canvas", "sc-world"].find((name) =>
        this.canvas?.classList?.contains(name),
      );
      if (on && args[0] instanceof HTMLCanvasElement)
        seen.draws.push({ t: performance.now(), on });
      return (draw as (...rest: unknown[]) => void).apply(this, args);
    } as typeof draw;
    const read = P.getImageData;
    P.getImageData = function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      seen.reads.push({
        t: performance.now(),
        area: Math.abs(Number(args[2]) * Number(args[3])),
      });
      return (read as (...rest: unknown[]) => ImageData).apply(this, args);
    } as typeof read;
    const mark = (what: string) => {
      if (!seen.marks.some((entry) => entry.what === what))
        seen.marks.push({ t: performance.now(), what });
    };
    new MutationObserver(() => {
      for (const unit of document.querySelectorAll<HTMLElement>(
        "[data-who].crashing, [data-who].down",
      ))
        mark(`down ${unit.dataset.who}`);
      const screen =
        document.querySelector<HTMLElement>(".shell")?.dataset.screen;
      if (screen && screen !== "combat") mark(screen);
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "data-screen"],
    });
  }, luck);
}

const watched = (page: Page) =>
  page.evaluate(() => (window as unknown as { __watch: Watch }).__watch);
const clear = (page: Page) =>
  page.evaluate(() => {
    const seen = (window as unknown as { __watch: Watch }).__watch;
    seen.draws.length = seen.reads.length = 0;
  });

const span = (times: number[]) =>
  times.length ? Math.max(...times) - Math.min(...times) : 0;

test.describe("on a phone, held upright", () => {
  test.use(screenUse(PORTRAIT, 1));

  for (const [luck, death] of [
    ["low", "breaks up in the air"],
    ["high", "falls and crashes"],
  ] as const) {
    test(`an enemy shot down ${death}, and the fight carries on to its reward`, async ({
      page,
    }, info) => {
      await watch(page, luck);
      const pilot = new Pilot(page, info, {
        warp: 1,
        touch: true,
        webgl: false,
      });
      await pilot.open(
        table(["gunBurst", "gunBurst", "snapTurn"], { foeHp: 5 }),
      );
      await pilot.resume();
      const [first, second] = pilot.run!.combat!.enemies.map(
        (enemy) => enemy.uid,
      );

      await pilot.step({ t: "play", index: 0, target: first });
      await expect(page.locator(`.foe[data-who="${first}"]`)).toHaveClass(
        /crashing|down/,
      );
      // The wingman is still there to be shot at while the first one falls.
      await expect(page.locator(`.foe[data-who="${second}"]`)).not.toHaveClass(
        /crashing|down/,
      );
      await page.waitForTimeout(2500);
      let seen = await watched(page);
      expect(seen.marks.map((mark) => mark.what)).toContain(`down ${first}`);
      expect(seen.draws.length, "wreckage and fire were drawn").toBeGreaterThan(
        30,
      );
      expect(
        span(seen.draws.map((draw) => draw.t)),
        "the break-up lasted long enough to be seen",
      ).toBeGreaterThan(600);

      await pilot.step({ t: "play", index: 0, target: second });
      await page.waitForSelector('.shell[data-screen="reward"]', {
        timeout: 30_000,
      });
      expect(pilot.run!.screen).toBe("reward");
      seen = await watched(page);
      const down = seen.marks.find((mark) => mark.what === `down ${second}`)!;
      const reward = seen.marks.find((mark) => mark.what === "reward")!;
      expect(
        reward.t - down.t,
        "the last jet was seen going down before the reward came up",
      ).toBeGreaterThan(500);
      // A kill never reads its wreckage back piece by piece: at most one small look at each painting of each jet.
      console.log(
        "READS",
        seen.reads.length,
        seen.reads.reduce((sum, entry) => sum + entry.area, 0),
      );
      expect(
        seen.reads.length,
        "times pixels were read back from a canvas during two kills",
      ).toBeLessThanOrEqual(4);
      expect(
        Math.max(0, ...seen.reads.map((entry) => entry.area)),
        "the most pixels read back at once",
      ).toBeLessThan(4000);

      // Once the reward is up nothing is still being drawn.
      await page.waitForTimeout(6000);
      await clear(page);
      await page.waitForTimeout(1500);
      expect(
        (await watched(page)).draws.length,
        "effects still drawing on the reward screen",
      ).toBe(0);
      expect(pilot.problems).toEqual([]);
      expect(pilot.errors).toEqual([]);
    });
  }

  test("the player's jet is seen going down before the defeat screen", async ({
    page,
  }, info) => {
    // A fight the next enemy turn ends: find one by playing it through the rules first.
    const fatal = ["a2-zwilling", "a1-pair", "a2-pair", "a3-pair", "a1-rabe"]
      .map((encounter) => table(["flarePop"], { hp: 1, encounter, energy: 0 }))
      .find((made) => {
        const copy = structuredClone(made);
        applyStep(copy.run, copy.meta, { t: "end" });
        return copy.run.screen === "defeat";
      });
    expect(
      fatal,
      "a fight that is lost on the enemy's first turn",
    ).toBeTruthy();
    await watch(page);
    const pilot = new Pilot(page, info, { warp: 1, touch: true, webgl: false });
    await pilot.open(fatal!);
    await pilot.resume();
    await pilot.step({ t: "end" }, async () => {
      await pilot.press(".end-turn");
      await page.waitForSelector('.shell[data-screen="defeat"]', {
        timeout: 40_000,
      });
    });
    await expect(page.locator(".ending-screen.loss")).toBeVisible();
    const seen = await watched(page);
    const down = seen.marks.find((mark) => mark.what === "down -1");
    const defeat = seen.marks.find((mark) => mark.what === "defeat");
    expect(down, "the player's jet was shown going down").toBeTruthy();
    expect(
      defeat!.t - down!.t,
      "the crash was given time before the defeat screen",
    ).toBeGreaterThan(800);
    expect(
      seen.draws.filter((draw) => draw.t >= down!.t).length,
      "wreckage and fire were drawn",
    ).toBeGreaterThan(30);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });
});

test.describe("with reduced motion asked for", () => {
  test.use({ ...screenUse(PORTRAIT, 1), reducedMotion: "reduce" });

  test("a kill ends the fight promptly, with no wreckage thrown about", async ({
    page,
  }, info) => {
    await watch(page);
    const pilot = new Pilot(page, info, { warp: 1, touch: true, webgl: false });
    await pilot.open(table(["gunBurst", "gunBurst", "snapTurn"], { foeHp: 5 }));
    await pilot.resume();
    const [first, second] = pilot.run!.combat!.enemies.map(
      (enemy) => enemy.uid,
    );
    await pilot.step({ t: "play", index: 0, target: first });
    const began = Date.now();
    await pilot.step({ t: "play", index: 0, target: second });
    await page.waitForSelector('.shell[data-screen="reward"]', {
      timeout: 30_000,
    });
    expect(
      Date.now() - began,
      "the fight ended without a long show",
    ).toBeLessThan(6000);
    const seen = await watched(page);
    expect(
      seen.draws.filter((draw) => draw.on === "sc-world").length,
      "no wreckage on the ground",
    ).toBe(0);
    // Nothing on the page is left looping.
    const looping = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (animation) =>
              animation.playState === "running" &&
              animation.effect?.getComputedTiming().iterations === Infinity,
          ).length,
    );
    expect(looping).toBe(0);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });
});
