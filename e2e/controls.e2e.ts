/*
 * The controls, one regression at a time: taps that must read a card before they play it, a second tap
 * that must not be swallowed, and what the game does when the player presses things, or turns the
 * phone, while an animation is holding the screen.
 */

import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { DESKTOP, LANDSCAPE, META_KEY, PLAIN_BROWSER, PORTRAIT, Pilot, RUN_KEY, here, screenUse } from "./pilot";
import { table } from "./table";

const OLD = JSON.parse(readFileSync(here("../tests/fixtures/old-saves.json"), "utf8")) as Record<string, { run: string; meta: string }>;

test.use(PLAIN_BROWSER);

const held = (page: Page) => page.evaluate(() => document.documentElement.hasAttribute("data-busy"));
const handSize = (page: Page) => page.locator(".hand .slot").count();

test.describe("on a phone, held upright", () => {
  test.use(screenUse(PORTRAIT, 1));

  test("the first tap on a card reads it and the second plays it", async ({ page }, info) => {
    // Safari reports the click that follows a tap as a mouse click; the game used to play the card on the first tap there.
    const pilot = new Pilot(page, info, { warp: 20, touch: true, webgl: false });
    await pilot.open(table(["flarePop", "gunBurst", "snapTurn", "armorCheck"]));
    await pilot.resume();
    await pilot.press('.hand .slot[data-slot="0"] .card');
    await expect(page.locator('.hand .slot[data-slot="0"].armed')).toBeVisible();
    await expect(page.locator(".card-preview .card")).toBeVisible();
    await expect(page.locator(".preview-hint")).toContainText(/tap/i);
    expect(await handSize(page), "nothing was played by reading the card").toBe(4);
    expect((await pilot.saved()).run).toEqual(JSON.parse(JSON.stringify(pilot.run)));
    // Tapping somewhere else puts it down again.
    await page.touchscreen.tap(195, 120);
    await expect(page.locator(".hand .slot.armed")).toHaveCount(0);
    expect(await handSize(page)).toBe(4);
    // Read it again, then play it from the big copy.
    await pilot.step({ t: "play", index: 0, target: null }, async () => {
      await pilot.press('.hand .slot[data-slot="0"] .card');
      await pilot.press(".card-preview .card");
    });
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("a card on offer is read on the first tap and taken on the second", async ({ page }, info) => {
    const save = Object.entries(OLD).find(([name, entry]) => name.endsWith("/ reward") && (JSON.parse(entry.run) as { reward: { cards: string[] | null } }).reward.cards?.length)![1];
    const pilot = new Pilot(page, info, { warp: 20, touch: true, webgl: false });
    await pilot.open({ raw: { [META_KEY]: save.meta, [RUN_KEY]: save.run } });
    await pilot.resume();
    const id = pilot.run!.reward!.cards![0];
    const offer = `[data-act="take-card"][data-arg="${id}"]`;
    const deck = pilot.run!.deck.length;
    await pilot.press(offer);
    await expect(page.locator(`${offer}.pick-armed`)).toBeVisible();
    expect((await pilot.saved()).run!.deck.length, "one tap takes nothing").toBe(deck);
    await pilot.step({ t: "take-card", id }, () => pilot.press(offer));
    expect(pilot.run!.deck.length).toBe(deck + 1);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("turning the phone while the enemy is attacking lays the fight out again once they are done", async ({ page }, info) => {
    const pilot = new Pilot(page, info, { warp: 1, touch: true, webgl: false });
    await pilot.open(table(["gunBurst", "snapTurn", "armorCheck"]));
    await pilot.resume();
    const layout = () => page.evaluate(() => [document.querySelector<HTMLElement>(".battle")?.getAttribute("style"), ...[...document.querySelectorAll<HTMLElement>(".hand .slot")].map((slot) => slot.getAttribute("style")), document.querySelector(".hand")?.className].join(" | "));
    const upright = await layout();
    await pilot.step({ t: "end" }, async () => {
      await pilot.press(".end-turn");
      await expect.poll(() => held(page)).toBe(true);
      await page.setViewportSize({ width: LANDSCAPE.width, height: LANDSCAPE.height });
      expect(await held(page), "the phone was turned while the enemy turn was still playing").toBe(true);
    });
    await page.waitForTimeout(400);
    const turned = await layout();
    expect(turned, "the fight was laid out again for the new shape").not.toBe(upright);
    // A page opened at this size from the start lays the same fight out the same way.
    await page.reload();
    await page.locator('[data-act="continue"]').tap();
    await page.waitForSelector(".battle");
    expect(await layout()).toBe(turned);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });
});

test.describe("on a phone, held sideways", () => {
  test.use(screenUse(LANDSCAPE, 1));

  test("with a full hand, tapping the lifted card again plays it even where the big copy lies over it", async ({ page }, info) => {
    const pilot = new Pilot(page, info, { warp: 20, touch: true, webgl: false });
    await pilot.open(table(["immelmann", "gunBurst", "gunBurst", "snapTurn", "sidewinder", "clusterDrop", "gunBurst", "snapTurn", "gunBurst"]));
    await pilot.resume();
    await pilot.press('.hand .slot[data-slot="0"] .card');
    await expect(page.locator('.hand .slot[data-slot="0"].armed')).toBeVisible();
    await page.waitForTimeout(300);
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const card = box('.hand .slot[data-slot="0"] .card');
      const panel = box(".card-preview");
      return { card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom }, panel: { left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom } };
    });
    const overlap = boxes.panel.bottom > boxes.card.top + 6 && boxes.panel.right > boxes.card.left + 6;
    expect(overlap, "this hand is wide enough for the big copy to reach the lifted card").toBe(true);
    // Tap the lifted card where the panel (its hint line, not the big card itself) is on top of it.
    const x = (Math.max(boxes.card.left, boxes.panel.left) + Math.min(boxes.card.right, boxes.panel.right)) / 2;
    const y = boxes.panel.bottom - 4;
    await pilot.step({ t: "play", index: 0, target: null }, () => page.touchscreen.tap(x, y));
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });
});

test.describe("with a mouse and keyboard", () => {
  test.use(screenUse(DESKTOP));

  test("Escape during the enemy turn leaves the turn playing", async ({ page }, info) => {
    // It used to redraw the fight under the animation: bars jumped to their end values and shots flew at nothing.
    const pilot = new Pilot(page, info, { warp: 1, touch: false, webgl: false });
    await pilot.open(table(["gunBurst", "snapTurn", "armorCheck"]));
    await pilot.resume();
    await pilot.step({ t: "end" }, async () => {
      await page.keyboard.press("e");
      await expect.poll(() => held(page)).toBe(true);
      await page.evaluate(() => document.querySelector(".battle")!.setAttribute("data-mark", "same"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      expect(await held(page), "Escape was pressed while the enemy turn was still playing").toBe(true);
      expect(await page.locator('.battle[data-mark="same"]').count(), "the fight on screen was not thrown away and redrawn").toBe(1);
    });
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("hammering End turn ends one turn", async ({ page }, info) => {
    const pilot = new Pilot(page, info, { warp: 1, touch: false, webgl: false });
    await pilot.open(table(["gunBurst", "snapTurn", "armorCheck"]));
    await pilot.resume();
    await pilot.step({ t: "end" }, async () => {
      const box = (await page.locator(".end-turn").boundingBox())!;
      for (let i = 0; i < 6; i++) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.press("e");
      await page.keyboard.press("Enter");
      await page.keyboard.press("1");
    });
    expect(pilot.run!.combat!.turn).toBe(2);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("if an effect breaks as the last jet goes down, the result still comes up", async ({ page }, info) => {
    // The fight used to stay on screen for good, finished but frozen, with nothing left to press.
    await page.addInitScript(() => {
      const real = Element.prototype.animate;
      Element.prototype.animate = function (this: Element, ...args: Parameters<typeof real>) {
        if ((window as unknown as { __break?: boolean }).__break) throw new Error("an effect broke");
        return real.apply(this, args);
      };
    });
    const pilot = new Pilot(page, info, { warp: 20, touch: false, webgl: false });
    await pilot.open(table(["clusterDrop", "gunBurst"], { foeHp: 1 }));
    await pilot.resume();
    await pilot.step({ t: "play", index: 0, target: null }, async () => {
      await page.evaluate(() => ((window as unknown as { __break?: boolean }).__break = true));
      await page.keyboard.press("1");
    });
    await page.evaluate(() => ((window as unknown as { __break?: boolean }).__break = false));
    expect(pilot.run!.screen).toBe("reward");
    await expect(page.locator('.shell[data-screen="reward"]')).toBeVisible();
    await expect(page.locator(".battle")).toHaveCount(0);
    await pilot.step({ t: "ack" });
    expect(pilot.problems).toEqual([]);
    // The broken effect itself is reported; nothing else is.
    expect(pilot.errors.filter((text) => !text.includes("an effect broke"))).toEqual([]);
    expect(pilot.errors.length).toBeGreaterThan(0);
  });
});
