/*
 * Everything a player can do in a sortie, as plain data. `legalSteps` lists what the screen in front
 * of the player offers; `applyStep` performs one through the same game functions the interface
 * calls. The engine fuzz walks these at random, and the browser bot taps each one on the real page
 * while applying it here too, so the two can be compared after every move.
 */

import { getCard } from "../../src/game/cards";
import { cardCost, livingEnemies } from "../../src/game/combat";
import type { ActionResult } from "../../src/game/combat";
import { getEvent } from "../../src/game/events";
import {
  ackReward,
  buyShopCard,
  buyShopHeal,
  buyShopRelic,
  cancelRemoval,
  choiceAvailable,
  chooseEvent,
  chooseGamble,
  chooseIntermission,
  continueEvent,
  dismissNotice,
  endTurn,
  enterNode,
  leaveGamble,
  leaveShop,
  openRemoval,
  playCard,
  reachable,
  removalCost,
  removeCard,
  takeRewardCard,
  takeRewardHeal,
  takeRewardRelic,
} from "../../src/game/run";
import type { Meta, RunState } from "../../src/game/types";

export type Step =
  | { t: "node"; id: string }
  | { t: "play"; index: number; target: number | null }
  | { t: "end" }
  | { t: "take-relic" }
  | { t: "take-heal" }
  | { t: "take-card"; id: string }
  | { t: "ack" }
  | { t: "buy-card"; index: number }
  | { t: "buy-relic"; index: number }
  | { t: "buy-heal" }
  | { t: "open-remove" }
  | { t: "remove"; uid: number }
  | { t: "cancel-remove" }
  | { t: "leave-shop" }
  | { t: "event"; id: string }
  | { t: "event-continue" }
  | { t: "gamble"; take: boolean }
  | { t: "leave-gamble" }
  | { t: "intermission"; choice: "heal" | "relic" | "card" }
  | { t: "notice" };

const OK: ActionResult = { ok: true };

export function describeStep(step: Step): string {
  return Object.values(step).join(" ");
}

/** The steps the current screen offers as enabled controls. Empty only when the sortie is over. */
export function legalSteps(run: RunState): Step[] {
  const out: Step[] = [];
  if (run.screen === "victory" || run.screen === "defeat") return out;
  if (run.notices.length) out.push({ t: "notice" });
  if (run.screen === "map") {
    for (const node of reachable(run)) out.push({ t: "node", id: node.id });
  } else if (run.screen === "combat" && run.combat) {
    const combat = run.combat;
    const living = livingEnemies(run);
    combat.hand.forEach((inst, index) => {
      const def = getCard(inst.id);
      if (cardCost(run, def) > combat.energy) return;
      if (def.target === "enemy") for (const enemy of living) out.push({ t: "play", index, target: enemy.uid });
      else out.push({ t: "play", index, target: null });
    });
    out.push({ t: "end" });
  } else if (run.screen === "reward" && run.reward) {
    const reward = run.reward;
    if (reward.relic && !reward.relicTaken) out.push({ t: "take-relic" });
    if (reward.heal && !reward.healTaken) out.push({ t: "take-heal" });
    if (reward.cards && !reward.cardTaken) for (const id of reward.cards) out.push({ t: "take-card", id });
    out.push({ t: "ack" });
  } else if (run.screen === "shop" && run.shop) {
    const shop = run.shop;
    shop.cards.forEach((offer, index) => {
      if (!offer.sold && run.gold >= offer.price) out.push({ t: "buy-card", index });
    });
    shop.relics.forEach((offer, index) => {
      if (!offer.sold && run.gold >= offer.price) out.push({ t: "buy-relic", index });
    });
    if (!shop.healSold && run.hp < run.maxHp && run.gold >= shop.healPrice) out.push({ t: "buy-heal" });
    if (run.deck.length > 1 && run.gold >= removalCost(run)) out.push({ t: "open-remove" });
    out.push({ t: "leave-shop" });
  } else if (run.screen === "remove" && run.remove) {
    if (run.deck.length > 1 && run.gold >= run.remove.price) for (const card of run.deck) out.push({ t: "remove", uid: card.uid });
    out.push({ t: "cancel-remove" });
  } else if (run.screen === "event" && run.event) {
    if (run.event.done) out.push({ t: "event-continue" });
    else {
      for (const choice of getEvent(run.event.id).choices) if (choiceAvailable(run, choice).ok) out.push({ t: "event", id: choice.id });
    }
  } else if (run.screen === "gamble" && run.gamble) {
    if (run.gamble.done) out.push({ t: "leave-gamble" });
    else out.push({ t: "gamble", take: true }, { t: "gamble", take: false });
  } else if (run.screen === "intermission") {
    out.push({ t: "intermission", choice: "heal" }, { t: "intermission", choice: "relic" }, { t: "intermission", choice: "card" });
  }
  return out;
}

/** Performs a step exactly as the interface's click handler does. */
export function applyStep(run: RunState, meta: Meta, step: Step): ActionResult {
  switch (step.t) {
    case "node":
      return enterNode(run, meta, step.id);
    case "play":
      return playCard(run, meta, step.index, step.target);
    case "end":
      endTurn(run, meta);
      return OK;
    case "take-relic":
      return takeRewardRelic(run, meta);
    case "take-heal":
      return takeRewardHeal(run);
    case "take-card":
      return takeRewardCard(run, step.id);
    case "ack":
      ackReward(run, meta);
      return OK;
    case "buy-card":
      return buyShopCard(run, step.index);
    case "buy-relic":
      return buyShopRelic(run, meta, step.index);
    case "buy-heal":
      return buyShopHeal(run);
    case "open-remove":
      return openRemoval(run);
    case "remove":
      return removeCard(run, meta, step.uid);
    case "cancel-remove":
      cancelRemoval(run);
      return OK;
    case "leave-shop":
      leaveShop(run);
      return OK;
    case "event":
      return chooseEvent(run, meta, step.id);
    case "event-continue":
      continueEvent(run);
      return OK;
    case "gamble":
      return chooseGamble(run, meta, step.take);
    case "leave-gamble":
      leaveGamble(run);
      return OK;
    case "intermission":
      chooseIntermission(run, meta, step.choice);
      return OK;
    case "notice":
      dismissNotice(run);
      return OK;
  }
}
