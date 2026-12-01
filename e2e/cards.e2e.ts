/*
 * Every card in the game, played on the real page with real input: by tap, by the phone's read-then-play
 * preview, by click, by key and by drag, aimed at one jet or the other where the card takes a target.
 * After each one the page must have saved exactly what the rules say that card does, and be showing it.
 * (What each card's text promises is checked against the rules in tests/cards.test.ts.)
 */

import { expect, test } from "@playwright/test";
import { CARDS, getCard } from "../src/game/cards";
import { checkRun } from "../tools/qa/invariants";
import { legalSteps } from "../tools/qa/steps";
import { DESKTOP, PLAIN_BROWSER, PORTRAIT, Pilot, screenUse } from "./pilot";
import { saveReport } from "./report";
import { table } from "./table";

const WARP = Number(process.env.QA_WARP ?? 30);
const BATCH = 5;

test.use(PLAIN_BROWSER);

test("the table the cards are played on is a sound fight", () => {
  expect(checkRun(table(["gunBurst"]).run)).toEqual([]);
});

for (const screen of [PORTRAIT, DESKTOP]) {
  test.describe(screen.name, () => {
    test.use(screenUse(screen, 1));

    test("every card can be played, and does on the page exactly what the rules say", async ({ page }, info) => {
      test.setTimeout(30 * 60_000);
      const pilot = new Pilot(page, info, { warp: WARP, hands: 31 + screen.width, touch: screen.touch, webgl: false, plain: true });
      const played = new Set<string>();
      const skipped = new Map<string, string>();
      // Cards wait their turn in hands of five; one that another card discards or burns goes to the back of the queue.
      const queue = CARDS.map((card) => card.id);
      let hands = 0;
      let aim = 0;
      while (queue.length && hands < 60) {
        const batch = queue.splice(0, BATCH);
        hands += 1;
        await pilot.open(table(batch));
        await pilot.resume();
        for (const id of batch) {
          const combat = pilot.run!.combat;
          if (!combat || pilot.run!.screen !== "combat") {
            queue.push(id);
            continue;
          }
          const index = combat.hand.findIndex((inst) => inst.id === id && inst.uid >= 900 && inst.uid < 950);
          if (index < 0) {
            queue.push(id);
            continue;
          }
          const options = legalSteps(pilot.run!).filter((step) => step.t === "play" && step.index === index);
          if (!options.length) {
            skipped.set(id, `${getCard(id).type}, costs ${getCard(id).cost}`);
            continue;
          }
          // Aimed cards go at the lead and the wingman in turn.
          await pilot.step(options[aim++ % options.length]);
          played.add(id);
        }
        if (pilot.run!.screen === "combat") await pilot.step({ t: "end" });
      }
      saveReport(`${info.project.name}-cards-${screen.touch ? "touch" : "mouse"}`, { played: [...played].sort(), skipped: Object.fromEntries(skipped), hands, ...pilot.report() });
      expect(pilot.problems).toEqual([]);
      expect(pilot.errors).toEqual([]);
      // Burdens that cannot be played are the only cards allowed to sit a hand out.
      for (const [id, why] of skipped) expect(getCard(id).type, `${id} could not be played (${why})`).toBe("burden");
      expect([...played, ...skipped.keys()].sort()).toEqual(CARDS.map((card) => card.id).sort());
      const ways = pilot.report().gestures;
      for (const way of screen.touch ? ["touch:card-card", "touch:card-preview", "touch:card-foe", "touch:foe-card-card", "touch:foe-card-preview"] : ["mouse:click", "mouse:key", "mouse:drag", "mouse:click-foe", "mouse:key-foe", "mouse:foe-key", "mouse:drag-foe"]) {
        expect(ways, `cards were played by ${way}`).toContain(way);
      }
    });
  });
}
