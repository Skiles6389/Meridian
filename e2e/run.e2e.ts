/*
 * Whole sorties, played on the real page by the pilot bot: every jet, all three acts and their
 * bosses, every kind of plot, wins and losses, on phone and desktop sizes. The page's clocks run
 * fast so a sortie takes a few minutes; set QA_WARP=1 to watch one in real time.
 *
 *   QA_SEEDS=24 npx playwright test run.e2e      the full sweep (the default is one sortie per browser)
 *   QA_ONLY=3,7 QA_SEEDS=24 npx playwright ...   just those sorties
 *   QA_FULL=1 QA_ONLY=6 QA_SEEDS=24 npx ...      with the moving backdrop and every paint effect (slow without a GPU)
 */

import { expect, test } from "@playwright/test";
import { JET_ORDER } from "../src/game/jets";
import type { Style } from "../tools/qa/fuzz";
import { saveReport } from "./report";
import { DESKTOP, LANDSCAPE, PLAIN_BROWSER, PORTRAIT, TALL, Pilot, screenUse, veteranMeta, type Screen } from "./pilot";

const SEEDS = Number(process.env.QA_SEEDS ?? 1);
const WARP = Number(process.env.QA_WARP ?? 30);
/** Moves flown between closing and reopening the page. */
const LEG = Number(process.env.QA_LEG ?? 90);
const ONLY = process.env.QA_ONLY ? new Set(process.env.QA_ONLY.split(",").map(Number)) : null;
/**
 * QA_FULL=1 flies with the whole picture: the moving WebGL backdrop, every blur and shadow, and the phone's real
 * pixel density. Without a graphics card that takes most of a second a frame, so by default sorties fly over the
 * painted backdrop with the costly paint effects off. What the pilot checks is the same either way.
 */
const FULL = !!process.env.QA_FULL;

if (!FULL) test.use(PLAIN_BROWSER);

interface Flight {
  index: number;
  seed: number;
  jet: (typeof JET_ORDER)[number];
  screen: Screen;
  style: Style;
  difficulty: number;
  reduced: boolean;
  full: boolean;
}

const ROTATION = [PORTRAIT, DESKTOP, LANDSCAPE, TALL];

/** Mostly well-flown Rookie sorties that reach the last boss; every fourth is flown at random against the top Threat Level, to lose. */
function flight(index: number): Flight {
  const style: Style = index % 4 === 3 ? "chaos" : index % 4 === 1 ? "survivor" : "ace";
  return {
    index,
    seed: 4242 + index * 7919,
    jet: JET_ORDER[index % JET_ORDER.length],
    screen: ROTATION[index % ROTATION.length],
    style,
    difficulty: style === "chaos" ? (index % 8 === 3 ? 10 : 0) : -1,
    reduced: index % 6 === 5,
    full: FULL,
  };
}

for (let index = 0; index < SEEDS; index++) {
  if (ONLY && !ONLY.has(index)) continue;
  const f = flight(index);
  test.describe(`sortie ${index}`, () => {
    test.use({ ...screenUse(f.screen, f.full ? f.screen.dpr : 1), reducedMotion: f.reduced ? "reduce" : "no-preference" });
    test(`${f.jet} seed ${f.seed}, ${f.style}, difficulty ${f.difficulty}, ${f.screen.name}${f.reduced ? ", reduced motion" : ""}${f.full ? ", full picture" : ""}`, async ({ page }, info) => {
      test.setTimeout(60 * 60_000);
      const pilot = new Pilot(page, info, { warp: WARP, hands: f.seed, touch: f.screen.touch, webgl: f.full, plain: !f.full });
      let end = "crashed";
      let act = 0;
      try {
        await pilot.open({ meta: veteranMeta(f.difficulty), run: null });
        await pilot.launch(f.jet, f.seed);
        // Fly in legs, closing and reopening the page between them.
        while (pilot.run && !pilot.run.closed) {
          await pilot.fly(f.style, f.seed + pilot.steps, LEG);
          if (pilot.run && !pilot.run.closed) await pilot.reload();
        }
        end = pilot.run!.screen;
        act = pilot.run!.act;
        await pilot.finish();
        console.log(`sortie ${index} ${info.project.name}: ${f.jet} ${f.style} ended in ${end} in act ${act} after ${pilot.steps} moves`);
      } finally {
        saveReport(`${info.project.name}-sortie-${index}`, { flight: { ...f, screen: f.screen.name }, end, act, ...pilot.report() });
      }
      expect(pilot.problems, "the page and the rules agree at every move").toEqual([]);
      expect(pilot.errors, "no console errors or unhandled rejections").toEqual([]);
    });
  });
}
