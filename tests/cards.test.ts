import { describe, expect, it } from "vitest";
import { CARDS, getCard } from "../src/game/cards";
import { cardCost, performEndTurn, performPlayCard, startEncounter } from "../src/game/combat";
import { freshMeta } from "../src/game/meta";
import { createRun } from "../src/game/run";
import { freshStatus } from "../src/game/types";
import type { Fighter, RunState } from "../src/game/types";

/*
 * Every card is played on a bare bench and what happened is compared with what its text says.
 * Plain sentences ("Deal 6 damage.", "Gain 4 Shield.") are read straight off the card. Anything
 * with a condition is played out by hand in `conditional` below, both ways round.
 */

interface Bench {
  run: RunState;
  lead: Fighter;
  wing: Fighter;
}

const FILLER = "armorCheck";

function bench(ids: string[], energy = 9): Bench {
  const run = createRun("kite", 5, freshMeta());
  run.relics = [];
  run.maxHp = 100;
  run.hp = 60;
  startEncounter(run, "a2-zwilling");
  const combat = run.combat!;
  for (const foe of combat.enemies) {
    foe.maxHp = foe.hp = 400;
    foe.shield = 0;
    foe.status = freshStatus();
    foe.riposte = 0;
  }
  combat.player = { shield: 0, status: freshStatus() };
  combat.powers = [];
  combat.attacksThisTurn = combat.maneuversThisTurn = combat.cardsThisTurn = combat.attacksThisCombat = 0;
  combat.hand = ids.map((id, index) => ({ uid: 900 + index, id }));
  combat.draw = Array.from({ length: 12 }, (_, index) => ({ uid: 950 + index, id: FILLER }));
  combat.discard = [];
  combat.played = [];
  combat.exhaustPile = [];
  combat.energy = energy;
  return { run, lead: combat.enemies[0], wing: combat.enemies[1] };
}

interface Outcome {
  hit: number;
  splash: number;
  shield: number;
  evasion: number;
  plating: number;
  thrust: number;
  armor: number;
  energy: number;
  drawn: number;
  healed: number;
  lost: number;
  locked: number;
  jam: number;
  burn: number;
  suppress: number;
  wingLocked: number;
  wingJam: number;
  wingBurn: number;
  exhausted: boolean;
}

const NOTHING: Outcome = {
  hit: 0,
  splash: 0,
  shield: 0,
  evasion: 0,
  plating: 0,
  thrust: 0,
  armor: 0,
  energy: 0,
  drawn: 0,
  healed: 0,
  lost: 0,
  locked: 0,
  jam: 0,
  burn: 0,
  suppress: 0,
  wingLocked: 0,
  wingJam: 0,
  wingBurn: 0,
  exhausted: false,
};

/** Plays the first card in hand at the lead enemy and reports everything that changed. */
function play({ run, lead, wing }: Bench): Outcome {
  const combat = run.combat!;
  const inst = combat.hand[0];
  const cost = cardCost(run, getCard(inst.id));
  const before = { hp: run.hp, energy: combat.energy, hand: combat.hand.length, lead: lead.hp, wing: wing.hp, player: { ...combat.player.status }, shield: combat.player.shield };
  const leadStatus = { ...lead.status };
  const wingStatus = { ...wing.status };
  expect(performPlayCard(run, 0, lead.uid)).toEqual({ ok: true });
  expect(combat.hand.some((card) => card.uid === inst.uid)).toBe(false);
  const status = combat.player.status;
  return {
    hit: before.lead - lead.hp,
    splash: before.wing - wing.hp,
    shield: combat.player.shield - before.shield,
    evasion: status.evasion - before.player.evasion,
    plating: status.plating - before.player.plating,
    thrust: status.thrust - before.player.thrust,
    armor: status.armor - before.player.armor,
    energy: combat.energy - (before.energy - cost),
    drawn: combat.hand.length - (before.hand - 1),
    healed: Math.max(0, run.hp - before.hp),
    lost: Math.max(0, before.hp - run.hp),
    locked: lead.status.locked - leadStatus.locked,
    jam: lead.status.jam - leadStatus.jam,
    burn: lead.status.burn - leadStatus.burn,
    suppress: lead.status.suppress - leadStatus.suppress,
    wingLocked: wing.status.locked - wingStatus.locked,
    wingJam: wing.status.jam - wingStatus.jam,
    wingBurn: wing.status.burn - wingStatus.burn,
    exhausted: combat.exhaustPile.some((card) => card.uid === inst.uid),
  };
}

const TIMES: Record<string, number> = { twice: 2, "three times": 3 };
const GAINS: Record<string, keyof Outcome> = { Shield: "shield", Evasion: "evasion", Plating: "plating", Energy: "energy", Thrust: "thrust", Armor: "armor" };

/** Reads a card's text into what it should do, or returns the sentence it could not read. */
function read(text: string): { want: Outcome; unread: string | null } {
  const want = { ...NOTHING };
  for (const sentence of text.split(".").map((part) => part.trim()).filter(Boolean)) {
    let m: RegExpMatchArray | null;
    if ((m = sentence.match(/^Deal (\d+) damage( to ALL enemies)?(?: (twice|three times|(\d+) times))?$/))) {
      const total = Number(m[1]) * (m[4] ? Number(m[4]) : m[3] ? TIMES[m[3]] : 1);
      want.hit += total;
      if (m[2]) want.splash += total;
    } else if ((m = sentence.match(/^Gain (\d+) (Shield|Evasion|Plating|Energy|Thrust|Armor)(?: and (\d+) (Shield|Evasion|Plating|Energy|Thrust|Armor))?$/))) {
      (want[GAINS[m[2]]] as number) += Number(m[1]);
      if (m[3]) (want[GAINS[m[4]]] as number) += Number(m[3]);
    } else if ((m = sentence.match(/^Draw (\d+) cards?$/))) {
      want.drawn += Number(m[1]);
    } else if ((m = sentence.match(/^Heal (\d+)$/))) {
      want.healed += Number(m[1]);
    } else if ((m = sentence.match(/^Lose (\d+) HP$/))) {
      want.lost += Number(m[1]);
    } else if ((m = sentence.match(/^Apply (\d+) (Locked|Jam|Burn)(?: and (\d+) (Locked|Jam|Burn))?( to ALL enemies)?$/))) {
      for (const [n, kind] of [[m[1], m[2]], [m[3], m[4]]]) {
        if (!kind) continue;
        const key = kind.toLowerCase() as "locked" | "jam" | "burn";
        want[key] += Number(n);
        if (m[5]) want[`wing${kind}` as "wingLocked" | "wingJam" | "wingBurn"] += Number(n);
      }
    } else if (sentence === "Apply Suppress") {
      want.suppress += 1;
    } else if (sentence === "Exhaust") {
      want.exhausted = true;
    } else if (sentence === "Ignores Armor" || sentence === "Clog") {
      // Checked on their own below.
    } else {
      return { want, unread: sentence };
    }
  }
  return { want, unread: null };
}

/** Ends the turn with the enemies' guns silenced, so only the player's own systems act. */
function nextTurn({ run, lead, wing }: Bench) {
  lead.status.suppress = 1;
  wing.status.suppress = 1;
  performEndTurn(run);
}

function playing(id: string, setup?: (b: Bench) => void): Outcome {
  const b = bench([id]);
  setup?.(b);
  return play(b);
}

/** Cards whose text has a condition: each is shown doing what it says with the condition unmet and met. */
const conditional: Record<string, () => void> = {
  holdFire: () => {
    expect(playing("holdFire")).toMatchObject({ shield: 7, drawn: 2 });
    expect(playing("holdFire", (b) => (b.run.combat!.attacksThisTurn = 1))).toMatchObject({ shield: 7, drawn: 0 });
  },
  stitchFire: () => {
    expect(playing("stitchFire")).toMatchObject({ hit: 8 });
    expect(playing("stitchFire", (b) => (b.run.combat!.player.status.evasion = 1))).toMatchObject({ hit: 12 });
  },
  leadPursuit: () => {
    expect(playing("leadPursuit")).toMatchObject({ hit: 5 });
    expect(playing("leadPursuit", (b) => (b.run.combat!.cardsThisTurn = 2))).toMatchObject({ hit: 15 });
  },
  merge: () => {
    expect(playing("merge")).toMatchObject({ hit: 16 });
    // Locked adds its own 3 per stack on top of the card's 24.
    expect(playing("merge", (b) => (b.lead.status.locked = 1))).toMatchObject({ hit: 27 });
  },
  overpressure: () => {
    expect(playing("overpressure")).toMatchObject({ hit: 9 });
    expect(playing("overpressure", (b) => (b.run.combat!.player.shield = 1))).toMatchObject({ hit: 18 });
  },
  whisperShot: () => {
    expect(playing("whisperShot")).toMatchObject({ hit: 8, locked: 0 });
    expect(playing("whisperShot", (b) => (b.run.combat!.player.status.evasion = 1))).toMatchObject({ hit: 8, locked: 1 });
  },
  unseenStrike: () => {
    const plain = bench(["unseenStrike"]);
    expect(cardCost(plain.run, getCard("unseenStrike"))).toBe(2);
    expect(play(plain)).toMatchObject({ hit: 16 });
    const hidden = bench(["unseenStrike"]);
    hidden.run.combat!.player.status.evasion = 3;
    expect(cardCost(hidden.run, getCard("unseenStrike"))).toBe(1);
    expect(play(hidden)).toMatchObject({ hit: 16 });
  },
  heatSink: () => {
    expect(playing("heatSink")).toMatchObject({ evasion: 0, exhausted: true });
    const hot = bench(["heatSink"]);
    hot.run.combat!.player.status.burn = 3;
    expect(play(hot)).toMatchObject({ evasion: 3, exhausted: true });
    expect(hot.run.combat!.player.status.burn).toBe(0);
  },
  burnThrough: () => {
    expect(playing("burnThrough")).toMatchObject({ hit: 8 });
    expect(playing("burnThrough", (b) => (b.lead.status.jam = 1))).toMatchObject({ hit: 16 });
  },
  dataSpike: () => {
    expect(playing("dataSpike")).toMatchObject({ hit: 4 });
    expect(playing("dataSpike", (b) => Object.assign(b.lead.status, { burn: 2, jam: 1 }))).toMatchObject({ hit: 12 });
    expect(playing("dataSpike", (b) => (b.lead.status.locked = 2))).toMatchObject({ hit: 8 + 6 });
  },
  maverick: () => {
    expect(playing("maverick", (b) => (b.run.combat!.player.status.plating = 9))).toMatchObject({ hit: 13 });
    expect(playing("maverick", (b) => (b.run.combat!.player.status.plating = 10))).toMatchObject({ hit: 20 });
  },
  bathtubCharge: () => {
    expect(playing("bathtubCharge")).toMatchObject({ hit: 4 });
    expect(playing("bathtubCharge", (b) => (b.run.combat!.player.status.plating = 7))).toMatchObject({ hit: 7 });
  },
  cycleSteal: () => {
    const out = playing("cycleSteal");
    expect(out.drawn).toBe(3);
    expect(out.jam + out.wingJam).toBe(1);
  },
  hotStart: () => {
    const b = bench(["hotStart"]);
    play(b);
    nextTurn(b);
    expect(b.run.combat!.energy).toBe(b.run.combat!.maxEnergy + 1);
  },
  countermeasures: () => {
    const b = bench(["countermeasures", "flarePop", "gunBurst"]);
    play(b);
    expect(play(b)).toMatchObject({ shield: 8 });
    expect(play(b)).toMatchObject({ shield: 0, hit: 6 });
  },
  trimAuthority: () => {
    const b = bench(["trimAuthority"]);
    expect(play(b)).toMatchObject({ evasion: 0 });
    nextTurn(b);
    expect(b.run.combat!.player.status.evasion).toBe(1);
  },
  lowObservable: () => {
    const b = bench(["lowObservable"]);
    play(b);
    nextTurn(b);
    nextTurn(b);
    expect(b.run.combat!.player.status.evasion).toBe(2);
  },
  siegeRadar: () => {
    const b = bench(["siegeRadar", "designator", "gunBurst"]);
    play(b);
    expect(play(b)).toMatchObject({ locked: 2, hit: 6 });
    expect(play(b)).toMatchObject({ hit: 6 + 6 });
  },
  anvilProtocol: () => {
    const b = bench(["anvilProtocol"]);
    play(b);
    nextTurn(b);
    expect(b.run.combat!.player.shield).toBe(5);
  },
  patience: () => {
    const quiet = bench(["patience"]);
    play(quiet);
    nextTurn(quiet);
    expect(quiet.run.combat!.player.status.evasion).toBe(2);
    expect(quiet.run.combat!.log.join("\n")).toContain("Patience: +2 Evasion, +5 Shield.");
    const loud = bench(["patience", "gunBurst"]);
    play(loud);
    play(loud);
    nextTurn(loud);
    expect(loud.run.combat!.player.status.evasion).toBe(0);
  },
  ghostDoctrine: () => {
    const seen = bench(["ghostDoctrine", "gunBurst"]);
    play(seen);
    expect(play(seen)).toMatchObject({ hit: 6 });
    const hidden = bench(["ghostDoctrine", "gunBurst", "gunBurst"]);
    hidden.run.combat!.player.status.evasion = 1;
    play(hidden);
    expect(play(hidden)).toMatchObject({ hit: 12 });
    expect(play(hidden)).toMatchObject({ hit: 6 });
  },
  predictiveTrack: () => {
    const b = bench(["predictiveTrack", "designator", "designator"]);
    play(b);
    expect(play(b)).toMatchObject({ locked: 2, drawn: 1 });
    expect(play(b)).toMatchObject({ locked: 2, drawn: 0 });
  },
  ecmWing: () => {
    const b = bench(["ecmWing"]);
    play(b);
    nextTurn(b);
    expect([b.lead.status.jam, b.wing.status.jam]).toEqual([1, 1]);
  },
  loiter: () => {
    const b = bench(["loiter"], 3);
    play(b);
    expect(b.run.combat!.energy).toBe(2);
    b.lead.status.suppress = b.wing.status.suppress = 1;
    performEndTurn(b.run);
    expect(b.run.combat!.player.status.plating).toBe(6);
  },
  manualReversion: () => {
    const b = bench(["manualReversion"]);
    play(b);
    const hp = b.run.hp;
    performEndTurn(b.run);
    expect(b.run.hp).toBeLessThan(hp);
    expect(b.run.combat!.player.status.plating).toBeGreaterThanOrEqual(3);
    expect(b.run.combat!.player.status.plating % 3).toBe(0);
  },
  closeAirSupport: () => {
    const b = bench(["closeAirSupport", "gunBurst", "flarePop"]);
    play(b);
    expect(play(b)).toMatchObject({ hit: 6, plating: 2 });
    expect(play(b)).toMatchObject({ shield: 6, plating: 0 });
  },
  survivability: () => {
    const b = bench(["survivability"]);
    play(b);
    nextTurn(b);
    expect(b.run.combat!.player.status.plating).toBe(3);
  },
};

describe("every card does what its text says", () => {
  for (const def of CARDS) {
    it(`${def.name}: ${def.text}`, () => {
      const { want, unread } = read(def.text);
      if (conditional[def.id]) {
        conditional[def.id]();
      } else {
        expect(unread, `"${unread}" is not a sentence this test can read: add ${def.id} to the conditional table`).toBeNull();
        expect(playing(def.id)).toEqual({ ...want, exhausted: want.exhausted || def.type === "system" });
      }
      // Whatever else it does, it costs what it shows and leaves the hand for the right pile.
      const b = bench([def.id]);
      const energy = b.run.combat!.energy;
      const out = play(b);
      expect(energy - b.run.combat!.energy + out.energy).toBe(def.cost);
      expect(out.exhausted).toBe(def.text.includes("Exhaust") || def.type === "system");
      expect(b.run.combat!.played.length + b.run.combat!.exhaustPile.length).toBe(1);
    });
  }

  it("has a played-out check for every card with a condition, and no stale ones", () => {
    for (const id of Object.keys(conditional)) expect(CARDS.some((card) => card.id === id), id).toBe(true);
  });

  it("takes Armor off every hit unless the card says it ignores Armor", () => {
    for (const def of CARDS.filter((card) => card.type === "attack" && card.target === "enemy")) {
      const bare = playing(def.id).hit;
      const armored = playing(def.id, (b) => (b.lead.status.armor = 3)).hit;
      if (def.text.includes("Ignores Armor")) expect(armored, def.name).toBe(bare);
      else expect(armored, def.name).toBeLessThan(bare);
    }
  });

  it("lets Shield soak nothing of a card that says Lose HP", () => {
    for (const def of CARDS.filter((card) => /Lose \d+ HP/.test(card.text))) {
      const lost = Number(def.text.match(/Lose (\d+) HP/)![1]);
      expect(playing(def.id, (b) => (b.run.combat!.player.shield = 20)).lost, def.name).toBe(lost);
    }
    expect(CARDS.filter((card) => /Take \d+ damage/.test(card.text)).map((card) => card.name)).toEqual([]);
  });
});

describe("card rules at the edges", () => {
  it("draws the full count when the card played was the tenth in hand", () => {
    const b = bench(["snapTurn", ...Array.from({ length: 9 }, () => FILLER)]);
    expect(b.run.combat!.hand).toHaveLength(10);
    expect(play(b)).toMatchObject({ drawn: 1, evasion: 1 });
    expect(b.run.combat!.hand).toHaveLength(10);

    const many = bench(["spareMagazine", ...Array.from({ length: 8 }, () => FILLER)]);
    expect(play(many).drawn).toBe(2);
    expect(many.run.combat!.hand).toHaveLength(10);
  });

  it("puts nothing on a jet the same card just shot down", () => {
    for (const id of ["warningShot", "logicBomb", "blackoutMine", "bunkerBuster", "wingFlash", "bleedRadar", "coldPass"]) {
      const b = bench([id]);
      b.lead.hp = 1;
      play(b);
      expect(b.lead.hp, id).toBe(0);
      expect(b.lead.status, id).toEqual(freshStatus());
      expect(b.run.combat!.outcome, id).toBe("fight");
    }
  });
});
