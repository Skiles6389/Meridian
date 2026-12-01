/*
 * What must be true of a sortie at every moment, whatever the player did to get there. Returns a
 * list of plain-English problems; an empty list means the state is sound.
 */

import { getCard } from "../../src/game/cards";
import { PLATING_CAP } from "../../src/game/combat";
import { getEncounter } from "../../src/game/enemies";
import { getEvent } from "../../src/game/events";
import { JETS } from "../../src/game/jets";
import { getRelic } from "../../src/game/relics";
import type { CardInst, Meta, RunState, Status } from "../../src/game/types";

const HAND_LIMIT = 10;

function known(what: string, id: string, lookup: (id: string) => unknown, out: string[]) {
  try {
    lookup(id);
  } catch {
    out.push(`${what} "${id}" does not exist`);
  }
}

/** Every number anywhere in the state is a real, finite number, and nothing is undefined. */
function scanNumbers(value: unknown, path: string, out: string[]) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) out.push(`${path} is ${value}`);
    return;
  }
  if (value === undefined) {
    out.push(`${path} is undefined`);
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanNumbers(item, `${path}[${index}]`, out));
    return;
  }
  for (const [key, item] of Object.entries(value)) scanNumbers(item, `${path}.${key}`, out);
}

function whole(value: number, path: string, out: string[], min = 0) {
  if (!Number.isInteger(value)) out.push(`${path} is not a whole number (${value})`);
  else if (value < min) out.push(`${path} is ${value}, below ${min}`);
}

function statusOk(status: Status, path: string, out: string[]) {
  for (const [key, value] of Object.entries(status)) whole(value as number, `${path}.${key}`, out);
}

function uidsOf(cards: CardInst[]): number[] {
  return cards.map((card) => card.uid);
}

export function checkRun(run: RunState): string[] {
  const out: string[] = [];
  scanNumbers(run, "run", out);

  whole(run.hp, "hp", out);
  whole(run.maxHp, "maxHp", out, 1);
  whole(run.gold, "gold", out);
  whole(run.removals, "removals", out);
  if (run.hp > run.maxHp) out.push(`hp ${run.hp} is above maxHp ${run.maxHp}`);
  for (const [key, value] of Object.entries(run.tally)) whole(value, `tally.${key}`, out);
  if (![1, 2, 3].includes(run.act)) out.push(`act is ${run.act}`);

  /* The deck and what is bolted to the jet. */
  if (run.deck.length < 1) out.push("the deck is empty");
  const deckUids = uidsOf(run.deck);
  if (new Set(deckUids).size !== deckUids.length) out.push("two deck cards share a uid");
  for (const card of run.deck) {
    known("card", card.id, getCard, out);
    if (card.uid > run.uid) out.push(`card uid ${card.uid} is ahead of the run's counter ${run.uid}`);
  }
  if (new Set(run.relics).size !== run.relics.length) out.push("a relic is installed twice");
  for (const id of run.relics) known("relic", id, getRelic, out);
  if (!run.relics.includes(JETS[run.jet].relic)) out.push("the jet's built-in relic is missing");

  /* The screen and the state behind it agree. */
  const ended = run.screen === "victory" || run.screen === "defeat";
  if (ended !== run.closed) out.push(`screen is ${run.screen} but closed is ${run.closed}`);
  if (!run.closed && run.hp <= 0) out.push(`the sortie is open at ${run.hp} HP`);
  if (run.screen === "combat" && (!run.combat || run.combat.outcome !== "fight")) out.push(`combat screen with ${run.combat ? `outcome ${run.combat.outcome}` : "no combat"}`);
  if (run.screen !== "combat" && run.screen !== "defeat" && run.combat) out.push(`a fight is still attached on the ${run.screen} screen`);
  if (run.screen === "reward" && !run.reward) out.push("reward screen with no reward");
  if (run.screen === "shop" && !run.shop) out.push("depot screen with no depot");
  if (run.screen === "event" && !run.event) out.push("event screen with no event");
  if (run.screen === "gamble" && !run.gamble) out.push("gamble screen with no gamble");
  if (run.screen === "remove" && !run.remove) out.push("removal screen with no removal");
  if (run.screen === "remove" && run.remove?.next === "shop" && !run.shop) out.push("removal would return to a depot that is gone");
  if (run.screen === "map" && (run.reward || run.shop || run.event || run.gamble || run.remove)) out.push("something is left open behind the chart");

  /* The chart. */
  const ids = new Set(run.map.nodes.map((node) => node.id));
  if (run.map.act !== run.act) out.push(`the chart is for act ${run.map.act} in act ${run.act}`);
  if (run.nodeId !== null && !ids.has(run.nodeId)) out.push(`current plot ${run.nodeId} is not on the chart`);
  if ((run.route.at(-1) ?? null) !== run.nodeId) out.push("the route does not end at the current plot");
  run.route.forEach((id, index) => {
    const node = run.map.nodes.find((candidate) => candidate.id === id);
    if (!node) out.push(`route plot ${id} is not on the chart`);
    else if (index === 0 && node.row !== 0) out.push("the route does not start on the first row");
    else if (index > 0 && !run.map.nodes.find((candidate) => candidate.id === run.route[index - 1])?.edges.includes(id)) out.push(`the route jumps to ${id}`);
  });
  for (const node of run.map.nodes) {
    if (node.type === "battle" || node.type === "elite" || node.type === "boss") known("encounter", node.encounterId, getEncounter, out);
    if (node.type === "mystery") known("event", node.eventId, getEvent, out);
  }
  if (run.event) known("event", run.event.id, getEvent, out);

  /* What is on offer. */
  if (run.reward) {
    for (const id of run.reward.cards ?? []) known("reward card", id, getCard, out);
    if (run.reward.relic) known("reward relic", run.reward.relic, getRelic, out);
    whole(run.reward.heal, "reward.heal", out);
    whole(run.reward.purse, "reward.purse", out);
  }
  if (run.shop) {
    for (const offer of run.shop.cards) {
      known("depot card", offer.id, getCard, out);
      whole(offer.price, "depot card price", out, 1);
    }
    for (const offer of run.shop.relics) {
      known("depot relic", offer.id, getRelic, out);
      whole(offer.price, "depot relic price", out, 1);
    }
    whole(run.shop.healPrice, "depot repair price", out, 1);
    whole(run.shop.healAmount, "depot repair amount", out, 1);
  }
  if (run.remove) whole(run.remove.price, "removal price", out);

  /* The fight. */
  const combat = run.combat;
  if (combat) {
    whole(combat.energy, "energy", out);
    whole(combat.maxEnergy, "maxEnergy", out, 1);
    whole(combat.turn, "turn", out, 1);
    whole(combat.player.shield, "player shield", out);
    statusOk(combat.player.status, "player status", out);
    if (combat.player.status.plating > PLATING_CAP) out.push(`Plating ${combat.player.status.plating} is over its cap`);
    if (combat.hand.length > HAND_LIMIT) out.push(`${combat.hand.length} cards in hand`);
    const zones = [...combat.draw, ...combat.hand, ...combat.played, ...combat.discard, ...combat.exhaustPile];
    const zoneUids = uidsOf(zones).sort((a, b) => a - b);
    if (new Set(zoneUids).size !== zoneUids.length) out.push("a card is in two piles at once");
    const want = [...deckUids].sort((a, b) => a - b);
    if (zoneUids.length !== want.length || zoneUids.some((uid, index) => uid !== want[index])) {
      out.push(`the piles hold ${zoneUids.length} cards but the deck has ${want.length}, or they are different cards`);
    }
    for (const card of zones) {
      const owned = run.deck.find((candidate) => candidate.uid === card.uid);
      if (owned && owned.id !== card.id) out.push(`card ${card.uid} is ${card.id} in the fight but ${owned.id} in the deck`);
    }
    for (const id of combat.powers) known("system", id, getCard, out);
    if (combat.outcome === "fight" && !combat.enemies.some((enemy) => enemy.hp > 0)) out.push("the fight goes on with no enemy alive");
    known("encounter", combat.encounterId, getEncounter, out);
    const seen = new Set<number>();
    for (const enemy of combat.enemies) {
      const name = `${enemy.name} (${enemy.uid})`;
      if (seen.has(enemy.uid)) out.push(`two enemies share uid ${enemy.uid}`);
      seen.add(enemy.uid);
      whole(enemy.hp, `${name} hp`, out);
      whole(enemy.maxHp, `${name} maxHp`, out, 1);
      whole(enemy.shield, `${name} shield`, out);
      if (enemy.hp > enemy.maxHp) out.push(`${name} has ${enemy.hp}/${enemy.maxHp} HP`);
      statusOk(enemy.status, `${name} status`, out);
      const moves = enemy.phases.length ? enemy.phases[Math.min(enemy.phase, enemy.phases.length) - 1] : enemy.moves;
      if (!moves?.length) out.push(`${name} has no moves in phase ${enemy.phase}`);
      else if (!moves[enemy.movePtr % moves.length]) out.push(`${name} points at a move that is not there`);
      for (const move of [...enemy.moves, ...enemy.phases.flat()]) {
        whole(move.damage, `${name} ${move.name} damage`, out);
        whole(move.hits, `${name} ${move.name} hits`, out);
      }
    }
  }
  return out;
}

export function checkMeta(meta: Meta): string[] {
  const out: string[] = [];
  scanNumbers(meta, "meta", out);
  for (const [key, value] of Object.entries(meta.stats)) whole(value, `stats.${key}`, out);
  if (!meta.unlocked.kite) out.push("the starter jet is locked");
  if (meta.stats.wins + meta.stats.losses > meta.stats.runs) out.push("more sorties finished than were launched");
  return out;
}

/** What may never go backwards between two moments of one sortie. */
export function checkProgress(before: RunState, after: RunState): string[] {
  const out: string[] = [];
  for (const key of Object.keys(before.tally) as (keyof RunState["tally"])[]) {
    if (after.tally[key] < before.tally[key]) out.push(`tally.${key} went down`);
  }
  if (after.act < before.act) out.push("the act went backwards");
  if (after.uid < before.uid) out.push("the uid counter went backwards");
  if (before.closed && !after.closed) out.push("a finished sortie reopened");
  if (after.act === before.act && after.route.length < before.route.length) out.push("the route got shorter");
  return out;
}
