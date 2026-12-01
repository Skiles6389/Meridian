/*
 * A new pilot's whole career, from an empty browser: one jet to start with, the other four locked with
 * the reason shown, each earned by flying (beat the first boss, reach act 3, win, visit five mysteries),
 * each announced when it is earned and then flown. Along the way the sortie is stepped out of and
 * scrapped from the hangar, and the Threat levels stay shut until a win on Normal opens them.
 */

import { expect, test } from "@playwright/test";
import { highestUnlocked } from "../src/game/difficulty";
import { JET_ORDER } from "../src/game/jets";
import { nodeById } from "../src/game/map";
import { RNG } from "../src/game/rng";
import { abortRun, createRun } from "../src/game/run";
import type { JetId, RunState } from "../src/game/types";
import { choose } from "../tools/qa/fuzz";
import { legalSteps, type Step } from "../tools/qa/steps";
import { PLAIN_BROWSER, PORTRAIT, Pilot, screenUse } from "./pilot";
import { saveReport } from "./report";

test.use(PLAIN_BROWSER);
test.use(screenUse(PORTRAIT, 1));

test("a new pilot starts with one jet and earns and flies the other four", async ({ page }, info) => {
  test.setTimeout(3_000_000);
  const pilot = new Pilot(page, info, { warp: 30, touch: true, webgl: false, plain: true });
  await pilot.open();
  await expect(page.locator('[data-act="continue"]'), "nothing to continue yet").toHaveCount(0);
  await pilot.press('[data-act="hangar"]');

  // Four jets are locked, each says how it is earned, and none of them can be launched.
  for (const jet of JET_ORDER.filter((id) => id !== "kite")) {
    await pilot.press(`.roster-tile[data-arg="${jet}"]`);
    await expect(page.locator(`.roster-tile.locked[data-arg="${jet}"]`)).toBeVisible();
    await expect(page.locator(".lock-note")).toBeVisible();
    expect((await page.locator(".lock-note").innerText()).trim().length).toBeGreaterThan(10);
    await expect(page.locator('[data-act="launch"]')).toBeDisabled();
    await expect(page.locator(".diff-picker")).toHaveCount(0);
  }
  await pilot.press('.roster-tile[data-arg="kite"]');
  await expect(page.locator('[data-act="launch"]')).toBeEnabled();
  const threat = page.locator(".diff-mode").nth(2);
  await expect(threat, "Threat levels are shut until a win on Normal").toBeDisabled();

  const notices: string[] = [];
  const flown = new Set<JetId>();
  const log: { sortie: number; jet: JetId; difficulty: number; moves: number; ended: string; unlocked: string[] }[] = [];
  /** Flies like an ace, but never passes up a mystery: five of them open the fourth jet. */
  const fly = async (seed: number, until?: (run: RunState) => boolean) => {
    const rng = new RNG(seed);
    let moves = 0;
    while (pilot.run && !pilot.run.closed && !(until && until(pilot.run))) {
      const run = pilot.run;
      const legal = legalSteps(run);
      expect(legal.length, "something the player can do").toBeGreaterThan(0);
      const mystery = run.screen === "map" ? legal.find((step) => step.t === "node" && nodeById(run.map, step.id)?.type === "mystery") : undefined;
      const step: Step = mystery ?? choose(run, legal, rng, "ace");
      if (step.t === "notice") notices.push((await page.locator("button.notice").innerText()).trim());
      await pilot.step(step);
      moves += 1;
    }
    return moves;
  };
  const open = () => JET_ORDER.filter((jet) => pilot.meta.unlocked[jet]);

  // Whole sorties, in the newest jet each time, until everything is earned.
  let sortie = 0;
  while (open().length < JET_ORDER.length && sortie < 9) {
    sortie += 1;
    const jet = [...open()].reverse().find((id) => !flown.has(id)) ?? "kite";
    // The second sortie is flown on Normal: winning it is what opens the Threat levels.
    const difficulty = sortie === 2 ? 0 : -1;
    await pilot.launch(jet, 6100 + sortie * 13, difficulty);
    flown.add(jet);
    const moves = await fly(500 + sortie);
    const ended = pilot.run!.screen;
    // Whatever was earned by the ending itself is listed on the last page.
    const last = (await page.locator("p.notice.static").allInnerTexts()).map((text) => text.trim());
    expect(last, "the ending lists what it earned").toEqual(pilot.run!.notices);
    notices.push(...last);
    await pilot.finish();
    log.push({ sortie, jet, difficulty, moves, ended, unlocked: open() });
  }
  expect(open(), "every jet earned").toEqual([...JET_ORDER]);
  expect(notices.join("\n"), "each unlock was announced").toMatch(/F-15E/);
  for (const code of ["F-22A", "EA-18G", "A-10C"]) expect(notices.join("\n")).toContain(code);

  // Each jet not flown yet is taken through its first fight, then stepped out of and scrapped for the next.
  for (const jet of JET_ORDER.filter((id) => !flown.has(id))) {
    sortie += 1;
    const seed = 6100 + sortie * 13;
    if (pilot.run && !pilot.run.closed) {
      await pilot.press('.hud-btn[data-act="settings"]');
      await pilot.press('[data-act="save-quit"]');
      await pilot.press('[data-act="quit-confirm"]');
      await page.waitForSelector('.shell[data-screen="title"]');
      await expect(page.locator('[data-act="continue"]'), "the sortie left behind can be continued").toBeVisible();
      await pilot.press('[data-act="hangar"]');
      await pilot.press(`.roster-tile[data-arg="${jet}"]`);
      await expect(page.locator(`.roster-tile.locked[data-arg="${jet}"]`)).toHaveCount(0);
      await page.locator('input[data-act="seed"]').fill(String(seed));
      await pilot.press('[data-act="launch"]');
      await expect(page.locator(".modal-card.confirm")).toBeVisible();
      await pilot.press('[data-act="launch-confirm"]');
      await page.waitForSelector('.shell[data-screen="map"]');
      // Scrapping the old sortie counts as a loss on the record.
      abortRun(pilot.run, pilot.meta);
      pilot.run = createRun(jet, seed, pilot.meta, pilot.meta.difficulty);
      await pilot.compare("after scrapping a sortie for a new one");
    } else {
      await pilot.launch(jet, seed, -1);
    }
    flown.add(jet);
    let fought = false;
    const moves = await fly(500 + sortie, (run) => {
      fought ||= run.screen === "combat";
      return fought && run.screen === "map";
    });
    log.push({ sortie, jet, difficulty: pilot.meta.difficulty, moves, ended: pilot.run!.screen, unlocked: open() });
  }
  expect([...flown].sort(), "every jet flown").toEqual([...JET_ORDER].sort());

  // Back in the hangar nothing is locked, and Threat is open exactly when a win on Normal says so.
  if (pilot.run && !pilot.run.closed) {
    await pilot.press('.hud-btn[data-act="settings"]');
    await pilot.press('[data-act="save-quit"]');
    await pilot.press('[data-act="quit-confirm"]');
    await page.waitForSelector('.shell[data-screen="title"]');
  }
  if (!(await page.locator(".hangar-screen").count())) await pilot.press('[data-act="hangar"]');
  await expect(page.locator(".roster-tile.locked")).toHaveCount(0);
  await pilot.press('.roster-tile[data-arg="kite"]');
  const threatOpen = highestUnlocked(pilot.meta) >= 1;
  if (threatOpen) await expect(threat).toBeEnabled();
  else await expect(threat).toBeDisabled();
  saveReport(`unlocks-${info.project.name}`, { log, notices, threatOpen, stats: pilot.meta.stats, problems: pilot.problems, errors: pilot.errors, notes: pilot.notes });
  info.annotations.push({ type: "career", description: log.map((row) => `${row.sortie}: ${row.jet} ${row.ended} in ${row.moves} moves`).join("; ") });
  expect(pilot.problems).toEqual([]);
  expect(pilot.errors).toEqual([]);
});
