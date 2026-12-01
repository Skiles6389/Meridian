import { describe, expect, it } from "vitest";
import { ENEMY_ARMOR_CAP, enemyPlan, performEndTurn, performPlayCard, startEncounter } from "../src/game/combat";
import { freshMeta } from "../src/game/meta";
import { createRun } from "../src/game/run";
import { planTurn } from "../tools/sim/bots";

/* One test per bug the QA pass turned up in the rules. */

describe("the Phantom battery elite", () => {
  function phantom() {
    const run = createRun("kite", 3, freshMeta());
    run.relics = [];
    run.maxHp = run.hp = 9999;
    startEncounter(run, "a2-hoch");
    return { run, foe: run.combat!.enemies[0] };
  }

  it("stops welding on Armor at the cap, so a Gun Burst always still bites", () => {
    const { run, foe } = phantom();
    for (let turn = 0; turn < 60; turn++) performEndTurn(run);
    expect(foe.status.armor).toBe(ENEMY_ARMOR_CAP);
    const hp = foe.hp;
    run.combat!.hand = [{ uid: 900, id: "gunBurst" }];
    run.combat!.energy = 1;
    performPlayCard(run, 0, foe.uid);
    expect(foe.hp).toBeLessThan(hp);
  });

  it("only promises Armor it will really add", () => {
    const { run, foe } = phantom();
    foe.movePtr = 1;
    expect(enemyPlan(run, foe).tags).toContain("Armor +1");
    foe.status.armor = ENEMY_ARMOR_CAP;
    expect(enemyPlan(run, foe).tags).toEqual([]);
  });

  it("no longer traps an evasive jet in a fight neither side can end", () => {
    // A stealth deck that dodges everything the Phantom throws but only carries light guns. Before the
    // cap this fight ran forever: the Phantom past 400 Armor, the player past 200 Evasion.
    const meta = freshMeta();
    const run = createRun("moth", 1052309, meta);
    run.relics = ["mothDust", "beaconLamp"];
    run.deck = ["gunBurst", "gunBurst", "gunBurst", "flarePop", "flarePop", "flarePop", "flarePop", "fade", "silentPing", "holdFire", "shroud", "patience", "sidewinder"].map((id, index) => ({ uid: index + 1, id }));
    run.uid = 20;
    run.maxHp = run.hp = 86;
    startEncounter(run, "a2-hoch");
    let guard = 0;
    while (run.combat!.outcome === "fight" && run.combat!.turn < 400 && guard++ < 20000) {
      const next = planTurn(run, { hp: 1.6, enemyHp: 1, kill: 10 }, 4)[0];
      if (next) performPlayCard(run, next.index, next.target);
      else performEndTurn(run);
    }
    expect(run.combat!.outcome).toBe("won");
    expect(run.combat!.turn).toBeLessThan(120);
  });
});
