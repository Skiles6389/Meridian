/*
 * A fight set up by hand for tests that need a particular hand: two tough jets that will not go down,
 * plenty of Energy, and exactly the cards asked for. It is built through the game's own rules, so the
 * page loads it like any other sortie in progress.
 */

import { startEncounter } from "../src/game/combat";
import { nodeById } from "../src/game/map";
import { createRun, enterNode, reachable } from "../src/game/run";
import { freshStatus } from "../src/game/types";
import type { JetId, Meta, RunState } from "../src/game/types";
import { veteranMeta } from "./pilot";

export interface TableOptions {
  jet?: JetId;
  energy?: number;
  hp?: number;
  foeHp?: number;
  /** Cards waiting in the draw pile. */
  draw?: string[];
  encounter?: string;
}

export function table(hand: string[], options: TableOptions = {}): { run: RunState; meta: Meta } {
  const meta = veteranMeta(0);
  const run = createRun(options.jet ?? "kite", 5, meta);
  const first = reachable(run).find((node) => nodeById(run.map, node.id)?.type === "battle") ?? reachable(run)[0];
  enterNode(run, meta, first.id);
  run.notices = [];
  run.maxHp = 100;
  run.hp = options.hp ?? 60;
  startEncounter(run, options.encounter ?? "a2-zwilling");
  const combat = run.combat!;
  for (const foe of combat.enemies) {
    foe.maxHp = foe.hp = options.foeHp ?? 400;
    foe.shield = 0;
    foe.status = freshStatus();
    foe.riposte = 0;
  }
  combat.player = { shield: 0, status: freshStatus() };
  combat.powers = [];
  combat.attacksThisTurn = combat.maneuversThisTurn = combat.cardsThisTurn = combat.attacksThisCombat = 0;
  combat.hand = hand.map((id, index) => ({ uid: 900 + index, id }));
  combat.draw = (options.draw ?? Array.from({ length: 12 }, () => "armorCheck")).map((id, index) => ({ uid: 950 + index, id }));
  combat.discard = [];
  combat.played = [];
  combat.exhaustPile = [];
  combat.energy = options.energy ?? 30;
  // The deck is what is on the table, so nothing appears from nowhere when the fight ends.
  run.deck = [...combat.hand, ...combat.draw].map((card) => ({ ...card }));
  run.uid = 2000;
  return { run, meta };
}
