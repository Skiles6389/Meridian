/*
 * One sortie in progress for every kind of screen the game has, made by playing the rules until each
 * turns up. Layout and save tests load these straight into the page.
 */

import { getRelic, RELICS } from "../src/game/relics";
import { RNG } from "../src/game/rng";
import { createRun } from "../src/game/run";
import type { Meta, RunState } from "../src/game/types";
import { choose } from "../tools/qa/fuzz";
import { applyStep, legalSteps } from "../tools/qa/steps";
import { veteranMeta } from "./pilot";
import { table } from "./table";

export interface Stop {
  run: RunState;
  meta: Meta;
}

let made: Record<string, Stop> | null = null;

/** Every screen of a sortie, keyed by a short name. */
export function stops(): Record<string, Stop> {
  if (made) return made;
  const out: Record<string, Stop> = {};
  const keep = (name: string, run: RunState, meta: Meta) => {
    if (!out[name]) out[name] = { run: structuredClone(run), meta: structuredClone(meta) };
  };
  const wanted = ["map", "map-later", "fight", "fight-pair", "fight-boss", "fight-late", "reward", "reward-elite", "shop", "remove", "event", "event-done", "gamble", "gamble-done", "intermission", "victory", "defeat"];
  for (let seed = 1; seed <= 60 && !wanted.every((name) => out[name]); seed++) {
    const meta = veteranMeta(-1);
    const run = createRun(seed % 2 ? "kite" : "hog", 1000 + seed, meta, -1);
    const rng = new RNG(seed);
    for (let step = 0; step < 5000 && !run.closed; step++) {
      const combat = run.combat;
      if (run.screen === "map") keep(run.nodeId ? "map-later" : "map", run, meta);
      else if (run.screen === "combat" && combat) {
        const boss = combat.enemies.some((enemy) => enemy.boss !== "");
        if (boss) keep("fight-boss", run, meta);
        else if (combat.enemies.length > 1 && combat.enemies.every((enemy) => enemy.hp > 0)) keep("fight-pair", run, meta);
        else if (combat.turn === 1) keep("fight", run, meta);
        if (run.act === 3 && combat.turn >= 3 && combat.hand.length >= 5) keep("fight-late", run, meta);
      } else if (run.screen === "reward" && run.reward) {
        if (run.reward.relic && run.reward.cards && !run.reward.cardTaken && !run.reward.relicTaken) keep("reward-elite", run, meta);
        else if (run.reward.cards && !run.reward.cardTaken) keep("reward", run, meta);
      } else if (run.screen === "event" && run.event) keep(run.event.done ? "event-done" : "event", run, meta);
      else if (run.screen === "gamble" && run.gamble) keep(run.gamble.done ? "gamble-done" : "gamble", run, meta);
      else keep(run.screen, run, meta);
      const legal = legalSteps(run);
      if (!legal.length) break;
      // Fly well, but wander into the depot's back room when it is open.
      const detour = legal.find((option) => option.t === "open-remove");
      applyStep(run, meta, detour && !out.remove ? detour : choose(run, legal, rng, seed % 3 ? "ace" : "survivor"));
    }
    keep(run.screen, run, meta);
  }
  const missing = wanted.filter((name) => !out[name]);
  if (missing.length) throw new Error(`no sortie reached: ${missing.join(", ")}`);

  // The busiest a fight gets: ten cards in hand, every status on everyone, a full rack of relics.
  const crowded = table(["immelmann", "gunBurst", "missilePair", "snapTurn", "sidewinder", "clusterDrop", "countermeasures", "noiseBarrage", "emergencyApu", "spareMagazine"], { energy: 3 });
  const everything = { evasion: 3, thrust: 2, armor: 4, burn: 5, locked: 2, jam: 3, suppress: 1, static: 2, plating: 6 };
  crowded.run.combat!.player.status = { ...everything };
  crowded.run.combat!.player.shield = 18;
  for (const foe of crowded.run.combat!.enemies) {
    foe.status = { ...everything, plating: 0 };
    foe.shield = 12;
  }
  const builtIn = crowded.run.relics;
  crowded.run.relics = [...builtIn, ...RELICS.map((relic) => relic.id).filter((id) => !builtIn.includes(id) && getRelic(id).kind === "buff")].slice(0, 12);
  out["fight-crowded"] = crowded;
  made = out;
  return out;
}
