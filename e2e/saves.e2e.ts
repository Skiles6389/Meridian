/*
 * Closing the tab and coming back: mid-fight, in the depot, on the chart and at every other kind of
 * stop, the sortie must come back exactly as it was. Saves written by earlier releases must still
 * open and play, a save that cannot be read must not take the game down with it, and the game must
 * keep to its two storage keys.
 */

import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { DESKTOP, META_KEY, PLAIN_BROWSER, PORTRAIT, Pilot, RUN_KEY, here, screenUse, veteranMeta } from "./pilot";

const OLD = JSON.parse(readFileSync(here("../tests/fixtures/old-saves.json"), "utf8")) as Record<string, { commit: string; run: string; meta: string }>;
const WARP = Number(process.env.QA_WARP ?? 30);

test.use(PLAIN_BROWSER);

test.describe("closing the tab and coming back", () => {
  for (const screen of [PORTRAIT, DESKTOP]) {
    test.describe(screen.name, () => {
      test.use(screenUse(screen, 1));

      test("mid-fight, in the depot, on the chart and at every other stop, the sortie comes back as it was", async ({ page }, info) => {
        test.setTimeout(20 * 60_000);
        const pilot = new Pilot(page, info, { warp: WARP, hands: 77, touch: screen.touch, webgl: false, plain: true });
        await pilot.open({ meta: veteranMeta(-1), run: null });
        await pilot.launch("kite", 60606);
        const reloaded = new Set<string>();
        // A fight is only worth reloading once it is under way: a turn in, with cards already played and some still in hand.
        const worth = () => {
          const run = pilot.run!;
          if (run.screen !== "combat") return run.screen === "map" ? run.nodeId !== null : true;
          return run.combat!.turn >= 2 && run.combat!.played.length >= 1 && run.combat!.hand.length >= 2;
        };
        for (let sortie = 0; sortie < 3 && !["combat", "shop", "map", "reward", "event"].every((stop) => reloaded.has(stop)); sortie++) {
          if (!pilot.run || pilot.run.closed) {
            await pilot.finish();
            await pilot.launch("kite", 60606 + sortie * 13);
          }
          while (pilot.run && !pilot.run.closed) {
            const stop = pilot.run.screen;
            if (!reloaded.has(stop) && worth()) {
              reloaded.add(stop);
              await pilot.reload();
            }
            await pilot.fly("survivor", 9 + pilot.steps, 1);
          }
        }
        if (pilot.notes.length) console.log(pilot.notes.join("\n"));
        expect(pilot.problems).toEqual([]);
        expect(pilot.errors).toEqual([]);
        for (const stop of ["combat", "shop", "map", "reward", "event"]) expect([...reloaded], `reloaded at a ${stop}`).toContain(stop);
      });
    });
  }
});

test.describe("saves from earlier releases", () => {
  test.use(screenUse(DESKTOP));

  for (const [name, save] of Object.entries(OLD)) {
    test(`${name}: opens on the right screen and plays on`, async ({ page }, info) => {
      const pilot = new Pilot(page, info, { warp: WARP, hands: 5, touch: false, webgl: false, plain: true });
      await pilot.open({ raw: { [META_KEY]: save.meta, [RUN_KEY]: save.run } });
      expect(pilot.run, "the rules can read the save").not.toBeNull();
      expect(pilot.run!.screen).toBe(name.split(" / ")[1]);
      await pilot.resume();
      await pilot.fly("survivor", 21, 25);
      expect(pilot.problems).toEqual([]);
      expect(pilot.errors).toEqual([]);
    });
  }
});

test.describe("storage that misbehaves", () => {
  test.use(screenUse(PORTRAIT, 1));

  for (const [what, text] of Object.entries({ "is not JSON": "{{{", "is cut off": '{"version":1,"seed":7,"deck":[{"uid":1,"id":"gun', "is from some other version": '{"version":2,"deck":[],"map":{}}', "is null": "null" })) {
    test(`a save that ${what} is ignored, and a new sortie can be flown`, async ({ page }, info) => {
      const pilot = new Pilot(page, info, { warp: WARP, hands: 3, touch: true, webgl: false, plain: true });
      await pilot.open({ raw: { [META_KEY]: text, [RUN_KEY]: text } });
      expect(pilot.run).toBeNull();
      await expect(page.locator('[data-act="continue"]')).toHaveCount(0);
      await pilot.launch("kite", 4);
      await pilot.fly("survivor", 4, 12);
      expect(pilot.problems).toEqual([]);
      expect(pilot.errors).toEqual([]);
    });
  }

  test("a sortie saved with a card this build does not have is set aside, the pilot record is kept, and a new sortie can be flown", async ({ page }, info) => {
    const old = Object.values(OLD).find((entry) => JSON.parse(entry.run).screen === "combat")!;
    const run = JSON.parse(old.run);
    run.combat.hand[0].id = "railgun9000";
    const pilot = new Pilot(page, info, { warp: WARP, hands: 3, touch: true, webgl: false, plain: true });
    await pilot.open({ raw: { [META_KEY]: old.meta, [RUN_KEY]: JSON.stringify(run) } });
    expect(pilot.run).toBeNull();
    await expect(page.locator('[data-act="continue"]')).toHaveCount(0);
    await pilot.press('[data-act="records"]');
    await expect(page.locator(".paper-screen")).toBeVisible();
    await expect(page.locator(".records-panel")).toContainText(String(JSON.parse(old.meta).stats.runs));
    await pilot.press('[data-act="back"]');
    await pilot.launch("kite", 4);
    await pilot.fly("survivor", 4, 12);
    expect((await pilot.saved()).meta!.stats.runs).toBeGreaterThanOrEqual(JSON.parse(old.meta).stats.runs);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("a browser that refuses to store anything can still be played in", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      };
    });
    const url = test.info().project.metadata.url as string;
    await page.goto(url);
    await page.locator('[data-act="hangar"]').tap();
    await page.locator('[data-act="launch"]').tap();
    await page.waitForSelector('.shell[data-screen="map"]');
    await page.locator(".node.reachable").first().tap();
    await page.locator('.brief-slip [data-act="fly"]').tap();
    await page.waitForSelector('.shell[data-screen="combat"], .shell[data-screen="event"], .shell[data-screen="shop"], .shell[data-screen="gamble"]', { timeout: 20_000 });
    expect(errors).toEqual([]);
  });
});
