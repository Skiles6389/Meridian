/*
 * Plays whole sorties straight through the game rules, picking among the legal steps, and checks
 * the state after every one. No browser: thousands of sorties run in seconds, so this is where rule
 * bugs, softlocks and broken saves are hunted. The browser bot covers the interface on top.
 */

import { getCard } from "../../src/game/cards";
import { cardCost, enemyPlan, forecastLoss, livingEnemies } from "../../src/game/combat";
import { freshMeta, migrateRun } from "../../src/game/meta";
import { nodeById } from "../../src/game/map";
import { createRun, removalCost } from "../../src/game/run";
import { RNG } from "../../src/game/rng";
import type { JetId, Meta, RunState } from "../../src/game/types";
import { planTurn } from "../sim/bots";
import { checkMeta, checkProgress, checkRun } from "./invariants";
import { applyStep, describeStep, legalSteps, type Step } from "./steps";

export type Style = "chaos" | "survivor" | "ace";

export interface FuzzOptions {
  jet: JetId;
  seed: number;
  difficulty: number;
  /** chaos: every choice at random. survivor: fights are planned, everything else is random. ace: planned fights and no self-harm. */
  style: Style;
  /** Chance per step of saving and loading the sortie, as a page reload would. */
  reload?: number;
  maxSteps?: number;
}

export interface Coverage {
  cards: Set<string>;
  nodes: Set<string>;
  events: Set<string>;
  relics: Set<string>;
  encounters: Set<string>;
  screens: Set<string>;
  steps: Set<string>;
}

export interface FuzzResult {
  steps: number;
  end: "victory" | "defeat" | "stuck" | "guard";
  act: number;
  problems: string[];
}

export function newCoverage(): Coverage {
  return { cards: new Set(), nodes: new Set(), events: new Set(), relics: new Set(), encounters: new Set(), screens: new Set(), steps: new Set() };
}

const WEIGHTS = { hp: 1.6, enemyHp: 1, kill: 10 };

/** A step the interface lets the player attempt but the game must refuse, leaving everything as it was. */
function refusedStep(run: RunState, rng: RNG): Step | null {
  if (run.screen === "combat" && run.combat) {
    const combat = run.combat;
    const broke = combat.hand.findIndex((inst) => cardCost(run, getCard(inst.id)) > combat.energy);
    if (broke >= 0 && rng.chance(0.5)) return { t: "play", index: broke, target: livingEnemies(run)[0]?.uid ?? null };
    const aimed = combat.hand.findIndex((inst) => getCard(inst.id).target === "enemy" && cardCost(run, getCard(inst.id)) <= combat.energy);
    const dead = combat.enemies.find((enemy) => enemy.hp <= 0);
    if (aimed >= 0 && livingEnemies(run).length > 1) return { t: "play", index: aimed, target: dead?.uid ?? null };
    return { t: "play", index: combat.hand.length + 2, target: null };
  }
  if (run.screen === "shop" && run.shop && run.gold < removalCost(run) && rng.chance(0.5)) return { t: "open-remove" };
  if (run.screen === "map") {
    const open = new Set(legalSteps(run).flatMap((step) => (step.t === "node" ? [step.id] : [])));
    const shut = run.map.nodes.find((node) => !open.has(node.id));
    return shut ? { t: "node", id: shut.id } : null;
  }
  if (run.screen === "shop" && run.shop) {
    const index = run.shop.cards.findIndex((offer) => offer.sold || offer.price > run.gold);
    if (index >= 0) return { t: "buy-card", index };
  }
  return null;
}

/** Picks the next step for a play style. */
export function choose(run: RunState, legal: Step[], rng: RNG, style: Style): Step {
  if (style !== "chaos" && run.screen === "combat" && run.combat) {
    const plan = planTurn(run, WEIGHTS, 4);
    const next = plan[0];
    return next ? { t: "play", index: next.index, target: next.target } : { t: "end" };
  }
  let pool = legal;
  if (style === "ace") {
    // Keep the airframe together so the sortie reaches the last boss: skip the yard toss and leave rewards on the table less often.
    const safe = legal.filter((step) => !(step.t === "gamble" && step.take));
    if (safe.length) pool = safe;
    const take = pool.find((step) => step.t === "take-relic" || step.t === "take-heal" || step.t === "buy-heal");
    if (take && rng.chance(0.8)) return take;
  }
  // Ending the turn is always on offer; weigh it down so chaos runs still play their hands.
  const plays = pool.filter((step) => step.t === "play");
  if (plays.length && rng.chance(0.85)) return rng.pick(plays);
  return rng.pick(pool);
}

export function note(cover: Coverage, run: RunState, step: Step) {
  cover.screens.add(run.screen);
  cover.steps.add(step.t);
  if (step.t === "play" && run.combat) cover.cards.add(run.combat.hand[step.index].id);
  if (step.t === "node") cover.nodes.add(nodeById(run.map, step.id)?.type ?? "?");
  if (step.t === "event" && run.event) cover.events.add(`${run.event.id}:${step.id}`);
}

function describeFight(run: RunState): string {
  const combat = run.combat;
  if (!combat) return `on ${run.screen}`;
  const foes = combat.enemies.map((enemy) => `${enemy.name} ${enemy.hp}/${enemy.maxHp} shield ${enemy.shield} ${JSON.stringify(enemy.status)}`).join("; ");
  return `turn ${combat.turn} of ${combat.encounterId}, ${run.hp}/${run.maxHp} HP, shield ${combat.player.shield}, ${JSON.stringify(combat.player.status)}, systems [${combat.powers.join(", ")}], relics [${run.relics.join(", ")}], deck [${run.deck.map((card) => card.id).join(", ")}], against ${foes}`;
}

export function fuzzRun(options: FuzzOptions, cover: Coverage = newCoverage()): FuzzResult {
  const rng = new RNG((options.seed * 2246822519) >>> 0 || 3);
  // A new player's record, so the jets a sortie unlocks are announced along the way.
  let meta: Meta = freshMeta();
  let run = createRun(options.jet, options.seed, meta, options.difficulty);
  const problems: string[] = [];
  const maxSteps = options.maxSteps ?? 6000;
  const fail = (index: number, step: Step | null, text: string) => {
    problems.push(`${options.jet} seed ${options.seed} ${options.style} step ${index}${step ? ` (${describeStep(step)})` : ""} on ${run.screen}: ${text}`);
  };
  for (const problem of checkRun(run)) fail(0, null, problem);

  let steps = 0;
  while (!run.closed && steps < maxSteps && problems.length < 5) {
    const legal = legalSteps(run);
    if (!legal.length) {
      fail(steps, null, "nothing the player can do");
      return { steps, end: "stuck", act: run.act, problems };
    }

    if (run.screen === "combat" && run.combat) {
      // Drawing the screen asks for forecasts; they must not change anything.
      const frozen = JSON.stringify(run);
      forecastLoss(run);
      for (const enemy of run.combat.enemies) enemyPlan(run, enemy);
      if (JSON.stringify(run) !== frozen) fail(steps, null, "forecasting the enemy turn changed the fight");
      cover.encounters.add(run.combat.encounterId);
    }

    if (rng.chance(0.04)) {
      const bad = refusedStep(run, rng);
      if (bad && !legal.some((step) => describeStep(step) === describeStep(bad))) {
        const frozenRun = JSON.stringify(run);
        const frozenMeta = JSON.stringify(meta);
        const result = applyStep(run, meta, bad);
        if (result.ok) fail(steps, bad, "the game accepted a move the screen does not offer");
        if (JSON.stringify(run) !== frozenRun || JSON.stringify(meta) !== frozenMeta) fail(steps, bad, "a refused move still changed the sortie");
      }
    }

    const step = choose(run, legal, rng, options.style);
    note(cover, run, step);
    const before = structuredClone(run);
    const forecast = step.t === "end" ? forecastLoss(run) : null;
    const result = applyStep(run, meta, step);
    steps += 1;
    if (!result.ok) fail(steps, step, `the screen offered it but the game refused: ${result.message ?? "no reason"}`);
    if (forecast !== null && (run.screen === "combat" || run.screen === "defeat")) {
      const lost = Math.max(0, before.hp - run.hp);
      if (lost !== forecast) fail(steps, step, `End turn promised ${forecast} incoming but ${lost} HP was lost`);
    }
    for (const id of run.relics) cover.relics.add(id);
    for (const problem of checkRun(run)) fail(steps, step, problem);
    for (const problem of checkProgress(before, run)) fail(steps, step, problem);
    for (const problem of checkMeta(meta)) fail(steps, step, problem);

    if (options.reload && rng.chance(options.reload)) {
      const saved = JSON.stringify(run);
      const loaded = migrateRun(JSON.parse(saved) as RunState);
      if (JSON.stringify(loaded) !== saved) fail(steps, step, "saving and loading changed the sortie");
      run = loaded;
      meta = JSON.parse(JSON.stringify(meta)) as Meta;
    }
  }
  cover.screens.add(run.screen);
  const end = run.screen === "victory" ? "victory" : run.screen === "defeat" ? "defeat" : "guard";
  if (end === "guard" && !problems.length) fail(steps, null, `still going after ${maxSteps} steps: ${describeFight(run)}`);
  return { steps, end, act: run.act, problems };
}
