import { describe, expect, it } from "vitest";
import { CARDS } from "../src/game/cards";
import { MAX_THREAT, NORMAL, ROOKIE } from "../src/game/difficulty";
import { ENCOUNTERS } from "../src/game/enemies";
import { EVENTS } from "../src/game/events";
import { JET_ORDER } from "../src/game/jets";
import { fuzzRun, newCoverage, type Style } from "../tools/qa/fuzz";

/** FUZZ_RUNS=5000 npx vitest run tests/fuzz.test.ts widens the sweep. */
const RUNS = Number(process.env.FUZZ_RUNS ?? 0);

function sweep(style: Style, count: number, difficulty: (i: number) => number, reload = 0.08) {
  const cover = newCoverage();
  const ends = { victory: 0, defeat: 0, stuck: 0, guard: 0 };
  const acts = [0, 0, 0, 0];
  const problems: string[] = [];
  for (let i = 0; i < count; i++) {
    const jet = JET_ORDER[i % JET_ORDER.length];
    const result = fuzzRun({ jet, seed: 7001 + i * 7919, difficulty: difficulty(i), style, reload }, cover);
    ends[result.end] += 1;
    acts[result.act] += 1;
    problems.push(...result.problems);
  }
  return { cover, ends, acts, problems };
}

describe("sorties played at random through the game rules", () => {
  it("never break the state, softlock, or lose a card, whatever is picked", () => {
    const { ends, problems, cover } = sweep("chaos", RUNS || 150, (i) => [ROOKIE, NORMAL, 4, MAX_THREAT][i % 4]);
    expect(problems.slice(0, 12)).toEqual([]);
    expect(ends.stuck + ends.guard).toBe(0);
    expect(cover.steps.size).toBeGreaterThanOrEqual(18);
  });

  it("hold up through all three acts and the bosses when the fights are flown well", () => {
    const { ends, acts, problems, cover } = sweep("survivor", RUNS ? Math.ceil(RUNS / 5) : 40, (i) => (i % 3 === 2 ? NORMAL : ROOKIE));
    expect(problems.slice(0, 12)).toEqual([]);
    expect(ends.stuck + ends.guard).toBe(0);
    expect(acts[3]).toBeGreaterThan(0);
    expect(ends.victory).toBeGreaterThan(0);
    expect(ends.defeat).toBeGreaterThan(0);
    for (const type of ["battle", "elite", "shop", "mystery", "gamble", "boss"]) expect([...cover.nodes]).toContain(type);
    for (const step of ["take-relic", "take-heal", "take-card", "buy-card", "buy-relic", "buy-heal", "open-remove", "remove", "cancel-remove", "event", "gamble", "intermission", "notice"]) {
      expect([...cover.steps]).toContain(step);
    }
  });

  it("between them play every card, meet every enemy formation and open every mystery", () => {
    const cover = newCoverage();
    const problems: string[] = [];
    let i = 0;
    const missing = () => ({
      cards: CARDS.filter((card) => !cover.cards.has(card.id)).map((card) => card.id),
      encounters: ENCOUNTERS.filter((enc) => !cover.encounters.has(enc.id)).map((enc) => enc.id),
      events: EVENTS.filter((event) => ![...cover.events].some((key) => key.startsWith(`${event.id}:`))).map((event) => event.id),
    });
    const left = () => Object.values(missing()).flat().length;
    while (left() > 0 && i < 400) {
      const jet = JET_ORDER[i % JET_ORDER.length];
      problems.push(...fuzzRun({ jet, seed: 31337 + i * 104729, difficulty: ROOKIE, style: i % 4 === 3 ? "chaos" : "ace", reload: 0.05 }, cover).problems);
      i += 1;
    }
    expect(problems.slice(0, 12)).toEqual([]);
    expect(missing()).toEqual({ cards: [], encounters: [], events: [] });
  });
});
