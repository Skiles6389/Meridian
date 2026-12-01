/*
 * The pictures behind the game, with the graphics card left on: the home page comes up whole, and
 * the ground and sky behind a fight really move, by reading back what the moving backdrop drew.
 * With reduced motion asked for it slows to a crawl and the home page's fly-by is put away.
 */

import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { META_KEY, PORTRAIT, RUN_KEY, screenUse } from "./pilot";
import { table } from "./table";

interface Flown {
  /** Each frame of the moving backdrop: when, how far along the ground it had come, and a few of its pixels. */
  frames: { t: number; x: number; y: number; look: string }[];
}

async function record(page: Page) {
  await page.addInitScript(() => {
    const flown: Flown = { frames: [] };
    (window as unknown as { __flown: Flown }).__flown = flown;
    const G = WebGLRenderingContext.prototype;
    let travel = [0, 0];
    const uniform = G.uniform2f;
    G.uniform2f = function (this: WebGLRenderingContext, where: WebGLUniformLocation | null, x: number, y: number) {
      // The drawing size is whole pixels; the distance flown is not.
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.classList.contains("sc-flight") && !(x === this.canvas.width && y === this.canvas.height)) travel = [x, y];
      return uniform.call(this, where, x, y);
    };
    const draw = G.drawArrays;
    G.drawArrays = function (this: WebGLRenderingContext, mode: number, first: number, count: number) {
      draw.call(this, mode, first, count);
      if (!(this.canvas instanceof HTMLCanvasElement) || !this.canvas.classList.contains("sc-flight")) return;
      // A strip of the ground, a little under the horizon, read back as it was just drawn.
      const [w, h] = [this.canvas.width, this.canvas.height];
      const strip = new Uint8Array(4 * 24);
      this.readPixels(Math.round(w * 0.3), Math.round(h * 0.3), 24, 1, this.RGBA, this.UNSIGNED_BYTE, strip);
      flown.frames.push({ t: performance.now(), x: travel[0], y: travel[1], look: Array.from(strip).join(",") });
    };
  });
}

const flown = (page: Page) => page.evaluate(() => (window as unknown as { __flown: Flown }).__flown.frames);

async function openFight(page: Page, info: TestInfo) {
  const url = info.project.metadata.url as string;
  const { run, meta } = table(["gunBurst", "flarePop", "snapTurn"]);
  await page.addInitScript(
    (items) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    },
    { [META_KEY]: JSON.stringify(meta), [RUN_KEY]: JSON.stringify(run) },
  );
  await page.goto(url);
  await page.locator('[data-act="continue"]').tap();
  await page.waitForSelector(".battle .ally");
}

/** How far along the ground the backdrop came in each second, over the frames given. */
function speed(frames: Flown["frames"]) {
  let far = 0;
  for (let i = 1; i < frames.length; i++) far += (frames[i].y - frames[i - 1].y + 4096) % 4096;
  return far / ((frames.at(-1)!.t - frames[0].t) / 1000);
}

async function fly(browser: Browser, info: TestInfo, still: boolean) {
  const context = await browser.newContext({ ...screenUse(PORTRAIT, 1), reducedMotion: still ? "reduce" : "no-preference" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await record(page);
  await openFight(page, info);
  await expect(page.locator("canvas.sc-flight.on"), "the moving backdrop is showing").toBeVisible({ timeout: 30_000 });
  // Give it time to settle to its cruising pace before it is measured.
  await page.waitForTimeout(still ? 9000 : 2500);
  const from = (await flown(page)).length;
  await page.waitForTimeout(3000);
  const frames = (await flown(page)).slice(from);
  const box = await page.locator("canvas.sc-flight").boundingBox();
  await context.close();
  expect(errors).toEqual([]);
  return { frames, box };
}

test("the ground and sky behind a fight move, and slow to a crawl when less motion is asked for", async ({ browser }, info) => {
  test.setTimeout(240_000);
  const moving = await fly(browser, info, false);
  expect(moving.box!.width, "the backdrop fills the screen").toBeGreaterThanOrEqual(PORTRAIT.width);
  expect(moving.box!.height).toBeGreaterThanOrEqual(PORTRAIT.height);
  expect(moving.frames.length, "frames of backdrop drawn in three seconds").toBeGreaterThan(5);
  expect(new Set(moving.frames.map((frame) => frame.look)).size, "different pictures of the ground among them").toBeGreaterThan(3);
  expect(speed(moving.frames)).toBeGreaterThan(0);

  const still = await fly(browser, info, true);
  expect(still.frames.length, "the backdrop is still drawn").toBeGreaterThan(0);
  expect(still.frames.length, "at no more than a few frames a second").toBeLessThanOrEqual(28);
  expect(speed(still.frames), "and all but stands still").toBeLessThan(speed(moving.frames) * 0.2);
  info.annotations.push({ type: "backdrop", description: `moving ${moving.frames.length} frames at ${speed(moving.frames).toFixed(2)}/s, reduced ${still.frames.length} frames at ${speed(still.frames).toFixed(3)}/s` });
});

for (const still of [false, true]) {
  test.describe(still ? "with reduced motion asked for" : "as it comes", () => {
    test.use({ ...screenUse(PORTRAIT, 1), reducedMotion: still ? "reduce" : "no-preference" });

    test("the home page comes up whole", async ({ page }, info) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.goto(info.project.metadata.url as string);
      await expect(page.locator(".logo-word")).toHaveText("DOGFIGHT");
      await expect(page.locator('.title-menu [data-act="hangar"]')).toBeVisible();
      await expect(page.locator('.title-menu [data-act="records"]')).toBeVisible();
      await expect(page.locator('.title-menu [data-act="how"]')).toBeVisible();
      await expect(page.locator('.title-menu [data-act="continue"]'), "no sortie to continue on a first visit").toHaveCount(0);
      await expect(page.locator("#scene .sc-layer.sc-title")).toBeVisible();
      // Every picture on the page arrived: the sky, the clouds, the jets of the fly-by.
      await page.waitForFunction(() => [...document.images].every((img) => img.complete));
      const pictures = await page.evaluate(() => {
        const broken = [...document.images].filter((img) => !img.naturalWidth).map((img) => img.parentElement?.className ?? img.className);
        // The key painting for this shape of screen is the one on show, and it covers the screen.
        const key = [...document.querySelectorAll<HTMLElement>("#scene .sc-title .key")].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.getBoundingClientRect());
        return { count: document.images.length, broken, key: key.map((box) => [Math.round(box.width), Math.round(box.height)]) };
      });
      expect(pictures.count).toBeGreaterThan(3);
      expect(pictures.broken).toEqual([]);
      expect(pictures.key.length, "one key painting is on show").toBe(1);
      expect(pictures.key[0][0]).toBeGreaterThanOrEqual(PORTRAIT.width);
      expect(pictures.key[0][1]).toBeGreaterThanOrEqual(PORTRAIT.height * 0.6);

      const drift = async () => {
        const at = () => page.evaluate(() => [...document.querySelectorAll(".t-clouds.far .t-cloud")].map((cloud) => cloud.getBoundingClientRect().left));
        const before = await at();
        await page.waitForTimeout(1500);
        const after = await at();
        return Math.max(0, ...before.map((x, index) => Math.abs(after[index] - x)));
      };
      const flyBy = page.locator(".t-flyby").first();
      if (still) {
        expect(await drift(), "the clouds hold still").toBeLessThan(0.5);
        await expect(flyBy).toBeHidden();
      } else {
        expect(await drift(), "the clouds drift").toBeGreaterThan(0.5);
        await expect(flyBy).toBeAttached();
      }
      mkdirSync("test-results/layout", { recursive: true });
      await page.screenshot({ path: `test-results/layout/${info.project.name}-home${still ? "-still" : ""}.png` });
      expect(errors).toEqual([]);
    });
  });
}
