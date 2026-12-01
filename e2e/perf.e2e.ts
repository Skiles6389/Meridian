/*
 * Does the game wear out? A fight thirty turns long must cost no more per turn at the end than at
 * the start, and a string of fights must leave nothing behind: no extra page elements, listeners,
 * sounds still playing, animation loops still turning or effects still being drawn once the chart
 * is back up. In Chromium the browser's own counters are read as well (elements, listeners, memory).
 *
 * This does not measure frame rate: the test machine draws in software, so a phone's frame rate
 * cannot be read from it.
 */

import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { META_KEY, PLAIN_BROWSER, PORTRAIT, Pilot, RUN_KEY, here, screenUse, veteranMeta } from "./pilot";
import { saveReport } from "./report";
import { table } from "./table";

test.use(PLAIN_BROWSER);

interface Tally {
  /** Strokes, fills and sprites put on the effects canvases. */
  draws: number;
  /** Animation frames asked for. */
  frames: number;
  /** Sounds started and not yet finished. */
  sounding: number;
}

async function tally(page: Page) {
  await page.addInitScript(() => {
    const seen: Tally = { draws: 0, frames: 0, sounding: 0 };
    (window as unknown as { __tally: Tally }).__tally = seen;
    const P = CanvasRenderingContext2D.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of ["drawImage", "fill", "stroke", "fillRect", "strokeRect", "fillText"]) {
      const real = P[name];
      P[name] = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
        if (this.canvas?.classList?.contains("fx-canvas") || this.canvas?.classList?.contains("sc-world")) seen.draws += 1;
        return real.apply(this, args);
      };
    }
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      seen.frames += 1;
      return raf(callback);
    };
    const Source = window.AudioScheduledSourceNode?.prototype as unknown as { start: (...args: unknown[]) => void } | undefined;
    if (Source) {
      const start = Source.start;
      Source.start = function (this: AudioScheduledSourceNode, ...args: unknown[]) {
        seen.sounding += 1;
        this.addEventListener("ended", () => (seen.sounding -= 1), { once: true });
        return start.apply(this, args);
      };
    }
  });
}

interface Sample {
  elements: number;
  canvases: number;
  effects: number;
  animations: number;
  sounding: number;
  /** Over one second with nothing happening. */
  draws: number;
  frames: number;
  save: number;
  /** Chromium's own counts, where it will give them. */
  listeners?: number;
  heapMb?: number;
}

async function sample(page: Page, cdp: CDPSession | null): Promise<Sample> {
  await page.evaluate(() => {
    const seen = (window as unknown as { __tally: Tally }).__tally;
    seen.draws = seen.frames = 0;
  });
  await page.waitForTimeout(1000);
  const seen = await page.evaluate(() => ({
    elements: document.getElementsByTagName("*").length,
    canvases: document.querySelectorAll("canvas").length,
    effects: document.querySelectorAll("#fx *").length,
    animations: document.getAnimations().length,
    sounding: (window as unknown as { __tally: Tally }).__tally.sounding,
    draws: (window as unknown as { __tally: Tally }).__tally.draws,
    frames: (window as unknown as { __tally: Tally }).__tally.frames,
    save: (localStorage.getItem("meridian.run.v1") ?? "").length,
  }));
  if (!cdp) return seen;
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const read = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
  return { ...seen, listeners: read("JSEventListeners"), heapMb: Math.round((read("JSHeapUsedSize") / 1048576) * 10) / 10 };
}

async function counters(page: Page, browserName: string): Promise<CDPSession | null> {
  if (browserName !== "chromium") return null;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("HeapProfiler.enable");
  return cdp;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test.describe("on a phone, held upright", () => {
  test.use(screenUse(PORTRAIT, 1));

  test("a fight thirty turns long costs no more per turn at the end than at the start", async ({ page, browserName }, info) => {
    test.setTimeout(600_000);
    await tally(page);
    const pilot = new Pilot(page, info, { warp: 30, touch: true, webgl: false, plain: true });
    // Two jets that will not go down and an airframe that will not either, so the fight simply goes on.
    const made = table(["gunBurst", "flarePop", "snapTurn", "gunBurst", "immelmann"], { foeHp: 9000, energy: 3, draw: ["gunBurst", "flarePop", "snapTurn", "sidewinder", "immelmann", "armorCheck", "gunBurst", "flarePop", "probeLock", "cannonRake"] });
    made.run.maxHp = made.run.hp = 9000;
    await pilot.open(made);
    await pilot.resume();
    const cdp = await counters(page, browserName);
    const cost = async () => {
      if (!cdp) return 0;
      const { metrics } = await cdp.send("Performance.getMetrics");
      return ["ScriptDuration", "LayoutDuration", "RecalcStyleDuration"].reduce((sum, name) => sum + (metrics.find((metric) => metric.name === name)?.value ?? 0), 0);
    };
    const turns: { turn: number; moves: number; ms: number; work: number; elements: number; save: number }[] = [];
    while (pilot.run!.screen === "combat" && pilot.run!.combat!.turn <= 30) {
      const turn = pilot.run!.combat!.turn;
      const [began, before] = [Date.now(), await cost()];
      const moves = await pilot.fly("ace", 7 + turn, 40, (run) => run.screen !== "combat" || run.combat!.turn !== turn);
      const after = await cost();
      const seen = await page.evaluate(() => ({ elements: document.getElementsByTagName("*").length, save: (localStorage.getItem("meridian.run.v1") ?? "").length }));
      turns.push({ turn, moves, ms: Date.now() - began, work: Math.round((after - before) * 1000), ...seen });
    }
    expect(pilot.run!.screen, "the fight is still going after thirty turns").toBe("combat");
    expect(turns.length).toBe(30);
    const [early, late] = [turns.slice(2, 10), turns.slice(-8)];
    // The last smoke of the turn drifts off first.
    await page.waitForTimeout(2500);
    const rest = await sample(page, cdp);
    saveReport(`perf-${info.project.name}-long-fight`, { turns, rest });
    const per = (rows: typeof turns, key: "work" | "ms") => median(rows.map((row) => row[key] / Math.max(1, row.moves)));
    info.annotations.push({ type: "long fight", description: `per move: turns 3-10 ${per(early, "work")} ms of script and layout (${per(early, "ms")} ms on the clock), turns 23-30 ${per(late, "work")} ms (${per(late, "ms")} ms)` });
    if (cdp) expect(per(late, "work"), "script and layout time for each move, late in the fight against early").toBeLessThan(per(early, "work") * 1.5 + 5);
    expect(median(late.map((row) => row.elements)), "elements on the page").toBeLessThan(median(early.map((row) => row.elements)) * 1.2 + 20);
    expect(median(late.map((row) => row.save)), "size of the saved sortie").toBeLessThan(median(early.map((row) => row.save)) * 1.25);
    expect(rest.draws, "effects drawn while the fight stands idle").toBe(0);
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("fight after fight leaves nothing behind", async ({ page, browserName }, info) => {
    test.setTimeout(900_000);
    await tally(page);
    const pilot = new Pilot(page, info, { warp: 30, touch: true, webgl: false, plain: true });
    await pilot.open({ meta: veteranMeta(-1) });
    const cdp = await counters(page, browserName);
    const samples: (Sample & { fights: number; at: string })[] = [];
    let fights = 0;
    // Sorties are flown one after another until twelve fights are behind us.
    for (let sortie = 0; fights < 12 && sortie < 6; sortie++) {
      await pilot.launch(sortie % 2 ? "hog" : "kite", 9100 + sortie, -1);
      while (!pilot.run!.closed && fights < 12) {
        let fought = false;
        await pilot.fly("ace", 31 + sortie, 400, (run) => {
          fought ||= run.screen === "combat";
          return fought && run.screen === "map";
        });
        if (pilot.run!.closed || pilot.run!.screen !== "map") break;
        fights += 1;
        await pilot.idle("the chart after a fight");
        // Let the last of the fight clear: at this speed, a minute and a half of game time.
        await page.waitForTimeout(3000);
        samples.push({ fights, at: `sortie ${sortie + 1}, act ${pilot.run!.act}`, ...(await sample(page, cdp)) });
      }
      if (pilot.run && !pilot.run.closed) break;
      if (pilot.run) await pilot.finish();
    }
    saveReport(`perf-${info.project.name}-fights`, samples);
    expect(fights, "fights flown").toBeGreaterThanOrEqual(12);
    const [first, last] = [samples[1], samples.at(-1)!];
    info.annotations.push({ type: "fights", description: `after fight ${first.fights}: ${JSON.stringify(first)}; after fight ${last.fights}: ${JSON.stringify(last)}` });
    for (const seen of samples.slice(1)) {
      const when = `on the chart after fight ${seen.fights}`;
      expect(seen.draws, `effects still being drawn ${when}`).toBe(0);
      expect(seen.effects, `effect elements left ${when}`).toBeLessThanOrEqual(first.effects + 2);
      expect(seen.canvases, `canvases ${when}`).toBeLessThanOrEqual(first.canvases + 1);
      // The music keeps a couple of dozen notes scheduled ahead; a fight's hundreds of sounds must all have ended.
      expect(seen.sounding, `sounds still playing ${when}`).toBeLessThanOrEqual(48);
      expect(seen.frames, `animation frames asked for in a second ${when}`).toBeLessThanOrEqual(first.frames * 1.5 + 30);
      expect(seen.elements, `elements ${when}`).toBeLessThanOrEqual(first.elements * 1.3 + 40);
      // Each sound still playing carries one listener of this test's own.
      if (seen.listeners !== undefined) expect(seen.listeners - seen.sounding, `listeners ${when}`).toBeLessThanOrEqual(first.listeners! - first.sounding + 6);
      if (seen.heapMb !== undefined) expect(seen.heapMb, `memory in use ${when}`).toBeLessThanOrEqual(first.heapMb! + 12);
    }
    expect(pilot.problems).toEqual([]);
    expect(pilot.errors).toEqual([]);
  });

  test("thirty turns of cards and enemy attacks leave no page nodes held in memory", async ({ page, browserName }, info) => {
    // Chromium counts every node it is keeping, on the page or off it. The page is driven by bare taps at
    // screen positions here, because a test's own grip on an element would keep the old page alive and be counted.
    test.skip(browserName !== "chromium", "only Chromium reports how many nodes it holds");
    test.setTimeout(300_000);
    const made = table(["gunBurst", "flarePop", "snapTurn", "gunBurst", "immelmann"], { foeHp: 9000, energy: 3 });
    made.run.maxHp = made.run.hp = 9000;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.addInitScript("window.__WARP = 30;");
    await page.addInitScript({ path: here("./warp.js") });
    await page.addInitScript(
      (items) => {
        if (sessionStorage.getItem("seeded")) return;
        sessionStorage.setItem("seeded", "1");
        for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
      },
      { [META_KEY]: JSON.stringify(made.meta), [RUN_KEY]: JSON.stringify(made.run) },
    );
    await page.goto(info.project.metadata.url as string);
    const cdp = (await counters(page, browserName))!;
    const held = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      const read = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
      return { nodes: read("Nodes"), listeners: read("JSEventListeners"), heapMb: Math.round((read("JSHeapUsedSize") / 1048576) * 10) / 10 };
    };
    const has = (selector: string) => page.evaluate((query) => !!document.querySelector(query), selector);
    const tapOn = async (selector: string) => {
      const at = await page.evaluate((query) => {
        const box = document.querySelector(query)!.getBoundingClientRect();
        return [box.left + box.width / 2, box.top + Math.min(box.height / 2, 30)];
      }, selector);
      await page.touchscreen.tap(at[0], at[1]);
      await page.waitForTimeout(150);
    };
    const idle = () => page.waitForFunction(() => !document.documentElement.hasAttribute("data-busy"), undefined, { polling: 50 });
    const turnNow = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).combat.turn as number, RUN_KEY);
    await page.waitForFunction(() => !!document.querySelector('[data-act="continue"]'));
    await tapOn('[data-act="continue"]');
    await page.waitForFunction(() => !!document.querySelector(".battle .ally"));
    await page.waitForTimeout(1500);
    const start = await held();
    const seen = [start];
    let played = 0;
    for (let turn = 1; turn <= 30; turn++) {
      for (let n = 0; n < 3 && (await has(".hand .slot .card.playable")); n++) {
        const before = await page.locator(".hand .slot").count();
        // The first tap lifts the card to be read; the next plays it, on the jet if it needs a target.
        await tapOn(".hand .slot .card.playable");
        if (await has(".battle.aiming")) await tapOn(".foe:not(.down):not(.crashing) .unit-art");
        else if (await has('[data-act="preview-play"]')) await tapOn('[data-act="preview-play"]');
        await page.waitForTimeout(150);
        await idle();
        if ((await page.locator(".hand .slot").count()) !== before) played += 1;
      }
      await tapOn(".end-turn");
      await page.waitForFunction((was) => JSON.parse(localStorage.getItem("meridian.run.v1")!).combat.turn > was, turn, { polling: 50 });
      await idle();
      if (turn % 5 === 0) seen.push(await held());
    }
    expect(await turnNow()).toBe(31);
    expect(played, "cards played along the way").toBeGreaterThan(30);
    await page.waitForTimeout(2500);
    const end = await held();
    saveReport(`perf-${info.project.name}-nodes`, { played, seen, end });
    info.annotations.push({ type: "nodes", description: `start ${JSON.stringify(start)}, after 30 turns and ${played} cards ${JSON.stringify(end)}` });
    // Measured against the fifth turn: by then the sound is on and every kind of effect has been made once.
    const settled = seen[1];
    expect(end.nodes, "nodes held after thirty turns").toBeLessThan(settled.nodes + 100);
    expect(end.listeners, "listeners after thirty turns").toBeLessThanOrEqual(settled.listeners + 6);
    expect(end.heapMb, "memory in use after thirty turns").toBeLessThan(settled.heapMb + 6);
    expect(errors).toEqual([]);
  });
});
