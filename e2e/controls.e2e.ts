/*
 * The controls, one regression at a time: what the game does when the player presses things, or turns
 * the phone, while an animation is holding the screen.
 */

import { expect, test, type Page } from "@playwright/test";
import { DESKTOP, LANDSCAPE, PLAIN_BROWSER, PORTRAIT, Pilot, screenUse } from "./pilot";
import { table } from "./table";

test.use(PLAIN_BROWSER);

const held = (page: Page) => page.evaluate(() => document.documentElement.hasAttribute("data-busy"));

test.describe("on a phone, held upright", () => {
  test.use(screenUse(PORTRAIT, 1));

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
