/*
 * A bot that plays the real page the way a player does, with taps, clicks, drags and keys, while
 * keeping its own copy of the sortie. Every move is made twice: once in the browser, and once in the
 * bot's copy through the same game rules. After each move the save the page wrote must match the
 * copy exactly, and what is on screen (HP, gold, Energy, hand, piles, health bars, which buttons are
 * enabled) must match too. Anything else is a bug in the interface, and the bot says which.
 */

import type { Page, TestInfo } from "@playwright/test";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { getCard } from "../src/game/cards";
import { cardCost, forecastLoss, livingEnemies } from "../src/game/combat";
import { getEvent } from "../src/game/events";
import { freshMeta, loadMeta, loadRun, migrateRun } from "../src/game/meta";
import { nodeById } from "../src/game/map";
import { RNG } from "../src/game/rng";
import { choiceAvailable, createRun, reachable, removalCost } from "../src/game/run";
import type { JetId, Meta, RunState } from "../src/game/types";
import { choose, newCoverage, note, type Coverage, type Style } from "../tools/qa/fuzz";
import { checkMeta, checkProgress, checkRun } from "../tools/qa/invariants";
import { applyStep, describeStep, legalSteps, type Step } from "../tools/qa/steps";

export const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export const RUN_KEY = "meridian.run.v1";
export const META_KEY = "meridian.meta.v1";

export interface Screen {
  name: string;
  width: number;
  height: number;
  dpr: number;
  touch: boolean;
}

export const PORTRAIT: Screen = { name: "phone portrait 390x844 @3x", width: 390, height: 844, dpr: 3, touch: true };
export const TALL: Screen = { name: "phone portrait 430x932 @3x", width: 430, height: 932, dpr: 3, touch: true };
export const LANDSCAPE: Screen = { name: "phone landscape 844x390 @3x", width: 844, height: 390, dpr: 3, touch: true };
export const DESKTOP: Screen = { name: "desktop 1280x800", width: 1280, height: 800, dpr: 1, touch: false };
export const SCREENS = [PORTRAIT, TALL, LANDSCAPE, DESKTOP];

export function screenUse(screen: Screen, dpr = screen.dpr) {
  return { viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: dpr, isMobile: screen.touch, hasTouch: screen.touch };
}

/**
 * For tests that fly over the painted backdrop: Chromium is launched without the software graphics card the
 * moving backdrop needs, which makes every frame several times quicker to draw. `test.use(...PLAIN_BROWSER)`.
 */
export const PLAIN_BROWSER = { launchOptions: { args: [] as string[] } };

/** A player who has every jet and every Threat Level open. */
export function veteranMeta(difficulty = 0): Meta {
  const meta = freshMeta();
  meta.unlocked = { kite: true, bulwark: true, moth: true, lattice: true, hog: true };
  meta.stats = { ...meta.stats, runs: 12, wins: 3, losses: 9, act1Bosses: 6, mysteries: 9, deepest: 3 };
  meta.cleared = { kite: 9, bulwark: 2 };
  meta.difficulty = difficulty;
  return meta;
}

/** What the game makes of whatever is in the browser's storage: the same loaders the page runs, fed the same text. */
export function readAsGame(stored: Record<string, string | null>): { meta: Meta; run: RunState | null } {
  const shelf = { getItem: (key: string) => stored[key] ?? null, setItem: () => undefined, removeItem: () => undefined };
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: shelf, configurable: true, writable: true });
  try {
    return { meta: loadMeta(), run: loadRun() };
  } finally {
    if (had) Object.defineProperty(globalThis, "localStorage", had);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Seen {
  screen: string | null;
  busy: boolean;
  modal: boolean;
  hp: string | null;
  gold: string | null;
  deck: string | null;
  relics: string[];
  notice: string | null;
  toast: string | null;
  view: { w: number; h: number };
  controls: { act: string; arg: string; disabled: boolean; cls: string; box: Box }[];
  combat: null | {
    energy: string | null;
    hand: { index: number; uid: number; id: string; playable: boolean; cost: string; armed: boolean }[];
    draw: string | null;
    discard: string | null;
    exhaust: string | null;
    foes: { uid: number; down: boolean }[];
    bars: { who: number; text: string; shield: string }[];
    end: string | null;
    endDisabled: boolean;
    frozen: boolean;
    turn: string | null;
  };
  map: null | { reachable: string[]; current: string[] };
}

function look(): Seen {
  const text = (selector: string) => document.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim() ?? null;
  const shell = document.querySelector<HTMLElement>(".shell");
  const battle = document.querySelector<HTMLElement>(".battle");
  const chart = document.querySelector<HTMLElement>("[data-scroll=chart]");
  return {
    screen: shell?.dataset.screen ?? null,
    busy: document.documentElement.hasAttribute("data-busy") || document.body.classList.contains("busy"),
    modal: !!document.querySelector(".modal"),
    hp: text(".hud-hp b"),
    gold: text(".hud-gold b"),
    deck: text('.hud-btn[data-act="deck"] i'),
    relics: [...document.querySelectorAll<HTMLElement>(".hud-relics .relic")].map((el) => el.dataset.arg ?? ""),
    notice: text("button.notice span"),
    toast: text(".toast"),
    view: { w: window.innerWidth, h: window.innerHeight },
    controls: [...document.querySelectorAll<HTMLElement>(".shell [data-act]")]
      .filter((el) => el.dataset.act !== "stop" && el.dataset.act !== "close-modal" && el.getClientRects().length > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { act: el.dataset.act ?? "", arg: el.dataset.arg ?? "", disabled: (el as HTMLButtonElement).disabled === true, cls: el.className, box: { x: r.left, y: r.top, w: r.width, h: r.height } };
      }),
    combat: battle
      ? {
          energy: text(".energy-orb .orb-num"),
          hand: [...battle.querySelectorAll<HTMLElement>(".hand .slot")].map((slot) => {
            const card = slot.querySelector<HTMLElement>(".card")!;
            return {
              index: Number(slot.dataset.slot),
              uid: Number(slot.dataset.uid),
              id: card.dataset.card ?? "",
              playable: card.classList.contains("playable"),
              cost: card.querySelector(".card-cost")?.textContent?.trim() ?? "",
              armed: slot.classList.contains("armed"),
            };
          }),
          draw: text(".pile-draw i"),
          discard: text(".pile-discard i"),
          exhaust: text(".pile-exhaust i"),
          foes: [...battle.querySelectorAll<HTMLElement>(".foe[data-who]")].map((foe) => ({ uid: Number(foe.dataset.who), down: foe.classList.contains("down") })),
          bars: [...battle.querySelectorAll<HTMLElement>("[data-bar]")].map((bar) => ({
            who: Number(bar.dataset.bar),
            text: bar.querySelector(".bar-text")?.textContent?.trim() ?? "",
            shield: bar.querySelector(".bar-shield b")?.textContent?.trim() ?? "",
          })),
          end: text(".end-turn small"),
          endDisabled: document.querySelector<HTMLButtonElement>(".end-turn")?.disabled === true,
          frozen: battle.classList.contains("frozen"),
          turn: text(".contact-tag b"),
        }
      : null,
    map: chart
      ? {
          reachable: [...chart.querySelectorAll<HTMLElement>(".node.reachable")].map((el) => el.dataset.arg ?? ""),
          current: [...chart.querySelectorAll<HTMLElement>(".node.current")].map((el) => el.dataset.arg ?? ""),
        }
      : null,
  };
}

interface Spot {
  x: number;
  y: number;
  /** Size of the part of the control that a press can land on. */
  w: number;
  h: number;
}

/** Finds a point of the control that is on top and inside the screen, once the control has stopped moving. */
async function aim(selector: string): Promise<Spot | string> {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return "it is not on the page";
  if ((el as HTMLButtonElement).disabled) return "it is disabled";
  // One beat is one painted frame: where an animation has put a control is only brought up to date when a frame is drawn.
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  let box = el.getBoundingClientRect();
  // Bring it into view only as a player could: by scrolling a list that scrolls. Cards in the hand hang off the
  // bottom of the screen on purpose, and asking the browser to reveal one would shove the whole fight upwards.
  let pane: HTMLElement | null = null;
  for (let node = el.parentElement; node && !pane; node = node.parentElement) {
    const flow = getComputedStyle(node).overflowY;
    if ((flow === "auto" || flow === "scroll") && node.scrollHeight > node.clientHeight + 1) pane = node;
  }
  const page = document.scrollingElement as HTMLElement | null;
  const locked = [document.documentElement, document.body].some((node) => ["hidden", "clip"].includes(getComputedStyle(node).overflowY));
  if (!pane && page && !locked && page.scrollHeight > page.clientHeight + 1) pane = page;
  if (pane) {
    const view = pane === page ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : pane.getBoundingClientRect();
    const mid = box.top + box.height / 2;
    // Out of sight, or under a bar that rides over the list: either way a player scrolls it into the clear.
    const under = document.elementFromPoint(box.left + box.width / 2, mid);
    if (mid < view.top + 8 || mid > Math.min(view.bottom, window.innerHeight) - 8 || !under || !el.contains(under)) {
      pane.scrollTop += mid - (view.top + Math.min(view.bottom, window.innerHeight)) / 2;
      await frame();
    }
  }
  // Wait out entrance animations (cards dealt from the pile, plots popping in): nothing that ends may still be
  // running on the control or anything it sits in, and it must hold its size and do no more than drift (jets sway).
  const animating = () => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      for (const animation of node.getAnimations()) {
        if (animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity) return true;
      }
    }
    return false;
  };
  for (let tries = 0; animating() && tries < 60; tries++) await frame();
  if (animating()) return "it is still being animated into place";
  box = el.getBoundingClientRect();
  let still = 0;
  for (let tries = 0; still < 1 && tries < 50; tries++) {
    await frame();
    const next = el.getBoundingClientRect();
    const grown = Math.abs(next.width - box.width) + Math.abs(next.height - box.height);
    const moved = Math.abs(next.left - box.left) + Math.abs(next.top - box.top);
    still = grown < 0.5 && moved < 2 ? still + 1 : 0;
    box = next;
  }
  if (still < 1) return "it will not hold still";
  if (!el.isConnected) return "the page was redrawn while aiming";
  if (box.width < 1 || box.height < 1) return "it has no size";
  const N = 12;
  const hits: { x: number; y: number }[] = [];
  let top: Element | null = null;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = box.left + ((i + 0.5) / N) * box.width;
      const y = box.top + ((j + 0.5) / N) * box.height;
      if (x < 1 || y < 1 || x > window.innerWidth - 1 || y > window.innerHeight - 1) continue;
      const at = document.elementFromPoint(x, y);
      if (at && el.contains(at)) hits.push({ x, y });
      else if (at && !top) top = at;
    }
  }
  if (!hits.length) {
    const cover = top ? `${top.tagName.toLowerCase()}.${String((top as HTMLElement).className).split(" ").slice(0, 2).join(".")}` : "the edge of the screen";
    return `nothing of it can be pressed at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}: it is under ${cover}`;
  }
  const cx = hits.reduce((sum, p) => sum + p.x, 0) / hits.length;
  const cy = hits.reduce((sum, p) => sum + p.y, 0) / hits.length;
  hits.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  const xs = hits.map((p) => p.x);
  const ys = hits.map((p) => p.y);
  return { x: hits[0].x, y: hits[0].y, w: Math.max(...xs) - Math.min(...xs) + box.width / N, h: Math.max(...ys) - Math.min(...ys) + box.height / N };
}

/** The first few places two values differ, as "path: page ≠ bot". */
export function differences(page: unknown, bot: unknown, path = "", out: string[] = []): string[] {
  if (out.length >= 6) return out;
  if (isDeepStrictEqual(page, bot)) return out;
  if (page && bot && typeof page === "object" && typeof bot === "object" && Array.isArray(page) === Array.isArray(bot)) {
    const keys = new Set([...Object.keys(page), ...Object.keys(bot)]);
    for (const key of keys) differences((page as Record<string, unknown>)[key], (bot as Record<string, unknown>)[key], path ? `${path}.${key}` : key, out);
    return out;
  }
  out.push(`${path || "value"}: page ${JSON.stringify(page)?.slice(0, 80)} ≠ bot ${JSON.stringify(bot)?.slice(0, 80)}`);
  return out;
}

export interface PilotOptions {
  /** How many times faster than real time the page's clocks run. */
  warp?: number;
  /**
   * False plays without WebGL, on the painted backdrop the game falls back to. The machines these tests run on
   * have no graphics card, and drawing the moving backdrop in software slows every frame of a long sortie.
   */
  webgl?: boolean;
  /**
   * True drops blurs, shadows and colour filters from the page. Painting those without a graphics card takes a
   * few hundred milliseconds a frame; nothing the pilot checks depends on them, and the layout tests look at the real thing.
   */
  plain?: boolean;
  /** Seeds the choice of gesture (tap, preview, drag, key) for each move. */
  hands?: number;
  touch: boolean;
}

export class Pilot {
  /** Console errors, uncaught exceptions and unhandled promise rejections. */
  readonly errors: string[] = [];
  /** Places where the page and the rules disagreed. */
  readonly problems: string[] = [];
  /** Things worth a look that did not stop the sortie. */
  readonly notes: string[] = [];
  readonly cover: Coverage = newCoverage();
  /** The smallest box each kind of control was tapped at, in CSS pixels. */
  readonly targets = new Map<string, { w: number; h: number; screen: string }>();
  readonly gestures = new Set<string>();
  run: RunState | null = null;
  meta: Meta = freshMeta();
  steps = 0;
  private readonly hands: RNG;
  private readonly url: string;
  private readonly warp: number;

  constructor(
    readonly page: Page,
    info: TestInfo,
    readonly options: PilotOptions,
  ) {
    this.url = info.project.metadata.url as string;
    this.hands = new RNG(options.hands ?? 1);
    this.warp = options.warp ?? 1;
    page.on("console", (message) => {
      if (message.type() === "error") this.errors.push(`console error: ${message.text()}`);
    });
    page.on("pageerror", (error) => this.errors.push(`uncaught: ${error.message}`));
  }

  private get shape(): "portrait" | "landscape" | null {
    const view = this.page.viewportSize()!;
    if (view.height <= 560 && view.width > view.height) return "landscape";
    if (view.width <= 720 || view.height <= 560) return "portrait";
    return null;
  }

  /** The last gesture made, to say how a move was attempted when it goes wrong. */
  private way = "";
  readonly timing: Record<string, number> = {};

  private fail(text: string) {
    const where = this.run ? `${this.run.jet} seed ${this.run.seed}, step ${this.steps}, ${this.run.screen}` : "no sortie";
    this.problems.push(`[${where}${this.way ? `, by ${this.way}` : ""}] ${text}`);
  }

  private async timed<T>(name: string, work: () => Promise<T>): Promise<T> {
    const t = Date.now();
    try {
      return await work();
    } finally {
      this.timing[name] = (this.timing[name] ?? 0) + Date.now() - t;
    }
  }

  /** Loads the page, optionally with a save already in the browser. */
  async open(saved?: { meta?: Meta | null; run?: RunState | null; raw?: Record<string, string> }) {
    await this.page.addInitScript(`window.__WARP = ${this.warp};`);
    await this.page.addInitScript({ path: here("./warp.js") });
    if (this.options.webgl === false) {
      await this.page.addInitScript(() => {
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
          return kind.startsWith("webgl") ? null : (real as (...args: unknown[]) => unknown).call(this, kind, ...rest);
        } as typeof real;
      });
    }
    if (this.options.plain) {
      await this.page.addInitScript(() => {
        const add = () => {
          const style = document.createElement("style");
          style.textContent = "*,*::before,*::after{filter:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;box-shadow:none!important;text-shadow:none!important;mix-blend-mode:normal!important}";
          document.head.append(style);
        };
        if (document.head) add();
        else document.addEventListener("DOMContentLoaded", add);
      });
    }
    await this.page.addInitScript(() => {
      // The last few inputs the page received, kept so a move that goes wrong can be explained.
      const trail: string[] = [];
      (window as unknown as { __trail: string[] }).__trail = trail;
      for (const type of ["pointerdown", "pointerup", "pointercancel", "click", "keydown"]) {
        window.addEventListener(
          type,
          (event) => {
            const e = event as PointerEvent & KeyboardEvent;
            const target = e.target as HTMLElement | null;
            const tag = target?.closest?.("[data-act]") as HTMLElement | null;
            trail.push(`${type}${e.key ? ` ${e.key}` : ` ${Math.round(e.clientX)},${Math.round(e.clientY)}`} on ${tag ? `${tag.dataset.act} ${tag.dataset.arg ?? ""}` : String(target?.className ?? "").slice(0, 24)}${document.documentElement.hasAttribute("data-busy") ? " (held)" : ""}`);
            if (trail.length > 14) trail.shift();
          },
          true,
        );
      }
      const watch = () => {
        const app = document.getElementById("app");
        if (!app) return;
        new MutationObserver(() => {
          if (trail.at(-1) !== "(redrawn)") trail.push("(redrawn)");
          if (trail.length > 14) trail.shift();
        }).observe(app, { childList: true });
      };
      if (document.getElementById("app")) watch();
      else document.addEventListener("DOMContentLoaded", watch);
      window.addEventListener("unhandledrejection", (event) => console.error(`unhandled rejection: ${event.reason && event.reason.message ? `${event.reason.message}\n${event.reason.stack ?? ""}` : event.reason}`));
    });
    await this.page.goto(this.url);
    if (saved) {
      const entries: Record<string, string | null> = { ...saved.raw };
      if (saved.meta !== undefined) entries[META_KEY] = saved.meta ? JSON.stringify(saved.meta) : null;
      if (saved.run !== undefined) entries[RUN_KEY] = saved.run ? JSON.stringify(saved.run) : null;
      await this.page.evaluate((items) => {
        localStorage.clear();
        for (const [key, value] of Object.entries(items)) if (value !== null) localStorage.setItem(key, value);
      }, entries);
      await this.page.goto(this.url);
      const read = readAsGame(entries);
      this.meta = read.meta;
      this.run = read.run;
    }
    await this.page.waitForSelector('.shell[data-screen="title"]');
  }

  async saved(): Promise<{ run: RunState | null; meta: Meta | null; keys: string[] }> {
    const raw = await this.page.evaluate(([runKey, metaKey]) => ({ run: localStorage.getItem(runKey), meta: localStorage.getItem(metaKey), keys: Object.keys(localStorage) }), [RUN_KEY, META_KEY]);
    return { run: raw.run ? (JSON.parse(raw.run) as RunState) : null, meta: raw.meta ? (JSON.parse(raw.meta) as Meta) : null, keys: raw.keys.sort() };
  }

  async see(): Promise<Seen> {
    return this.page.evaluate(look);
  }

  /** Waits until no animation holds the screen. A hold that never lets go is a softlock. */
  async idle(what = "the screen") {
    try {
      await this.page.waitForFunction(() => !document.documentElement.hasAttribute("data-busy") && !document.body.classList.contains("busy"), undefined, { timeout: 45_000, polling: 25 });
    } catch {
      this.fail(`softlock: ${what} was still held by an animation after 45 s`);
      throw new Error(this.problems.at(-1));
    }
  }

  /**
   * Presses a control the way this device does. The press lands on a point of the control that is
   * really showing (cards in a fan overlap, plots scroll), found by asking the page what is on top
   * there, and the size of the part that can be hit is noted for the layout report.
   */
  async press(selector: string, label = selector) {
    const kind = label.replace(/\[data-arg="[^"]*"\]/g, "").replace(/\[data-who="[^"]*"\]/g, "");
    let spot: Spot | string = "not tried";
    for (let attempt = 0; attempt < 40; attempt++) {
      spot = await this.timed("aim", () => this.page.evaluate(aim, selector));
      if (typeof spot !== "string") break;
      this.timing.retries = (this.timing.retries ?? 0) + 1;
      await this.page.waitForTimeout(125);
    }
    if (typeof spot === "string") {
      this.fail(`could not press ${label}: ${spot}`);
      throw new Error(this.problems.at(-1));
    }
    const old = this.targets.get(kind);
    if (!old || Math.min(spot.w, spot.h) < Math.min(old.w, old.h)) this.targets.set(kind, { w: Math.round(spot.w), h: Math.round(spot.h), screen: this.run?.screen ?? "menu" });
    if (this.options.touch) {
      await this.page.touchscreen.tap(spot.x, spot.y);
      return;
    }
    await this.hover(selector, label, spot);
    await this.page.mouse.down();
    await this.page.mouse.up();
  }

  /**
   * Puts the cursor on a control and makes sure it is still under it: hovering lifts a card and nudges its
   * neighbours, and the one under the cursor must stay under it. Returns where the cursor ended up.
   */
  private async hover(selector: string, label: string, spot: Spot): Promise<Spot> {
    for (let attempt = 0; ; attempt++) {
      await this.page.mouse.move(spot.x, spot.y, { steps: 2 });
      await this.page.waitForTimeout(40);
      const on = await this.page.evaluate(({ selector, x, y }) => document.querySelector(selector)?.contains(document.elementFromPoint(x, y)) ?? false, { selector, x: spot.x, y: spot.y });
      if (on) return spot;
      const again = attempt < 6 ? await this.page.evaluate(aim, selector) : "it keeps moving away";
      if (typeof again === "string") {
        this.fail(`${label} moved out from under the cursor on hover: ${again}`);
        throw new Error(this.problems.at(-1));
      }
      this.notes.push(`${label} was not under the cursor at ${Math.round(spot.x)},${Math.round(spot.y)} once it got there; found again at ${Math.round(again.x)},${Math.round(again.y)} (step ${this.steps}, ${this.way})`);
      spot = again;
    }
  }

  /** From the title page into the sortie saved in this browser. */
  async resume() {
    await this.press('[data-act="continue"]');
    await this.page.waitForSelector(`.shell[data-screen="${this.run!.screen}"]`);
    await this.idle("resuming the sortie");
    await this.compare("after resuming");
  }

  /** Reloads the page, as closing and reopening the tab would, and carries on. */
  async reload() {
    const before = await this.saved();
    await this.page.goto(this.url);
    await this.page.waitForSelector('.shell[data-screen="title"]');
    const after = await this.saved();
    if (!isDeepStrictEqual(after.run, before.run)) this.fail(`reloading changed the saved sortie: ${differences(after.run, before.run).join("; ")}`);
    if (this.run) this.run = migrateRun(JSON.parse(JSON.stringify(this.run)) as RunState);
    if (this.run && !this.run.closed) await this.resume();
  }

  /** Launches a new sortie through the hangar. */
  async launch(jet: JetId, seed: number, difficulty?: number) {
    const screen = (await this.see()).screen;
    if (screen !== "hangar") await this.press('[data-act="hangar"]');
    await this.press(`.roster-tile[data-act="pick-jet"][data-arg="${jet}"]`);
    if (difficulty !== undefined && difficulty <= 0) await this.press(`.diff-mode[data-act="difficulty"][data-arg="${difficulty}"]`);
    if (difficulty !== undefined) this.meta.difficulty = difficulty;
    await this.page.locator('input[data-act="seed"]').fill(String(seed));
    await this.press('[data-act="launch"]');
    if (this.run && !this.run.closed) await this.press('[data-act="launch-confirm"]');
    await this.page.waitForSelector('.shell[data-screen="map"]');
    const saved = await this.saved();
    // Sound and menu settings are the page's own; everything else must match a new sortie made by the rules.
    this.meta = { ...this.meta, mute: saved.meta?.mute ?? this.meta.mute, musicVol: saved.meta?.musicVol ?? this.meta.musicVol, sfxVol: saved.meta?.sfxVol ?? this.meta.sfxVol };
    this.run = createRun(jet, seed, this.meta, this.meta.difficulty);
    this.steps = 0;
    await this.compare("after launch");
  }

  /** The save the page wrote and what it shows must both match the bot's copy. */
  async compare(when: string) {
    const run = this.run!;
    const want = JSON.stringify(run);
    const wanted = JSON.parse(want) as unknown;
    let last: RunState | null = null;
    let matched = false;
    const t0 = Date.now();
    for (const deadline = Date.now() + 10_000; !matched && Date.now() < deadline; ) {
      const text = await this.page.evaluate((key) => localStorage.getItem(key), RUN_KEY);
      last = text ? (JSON.parse(text) as RunState) : null;
      matched = text === want || isDeepStrictEqual(last, wanted);
      if (!matched) await this.page.waitForTimeout(40);
    }
    this.timing.save = (this.timing.save ?? 0) + Date.now() - t0;
    if (!matched) {
      const trail = await this.page.evaluate(() => (window as unknown as { __trail?: string[] }).__trail ?? []);
      this.fail(`${when}: the saved sortie is not what the rules give. ${differences(last, wanted).join("; ")}. Last inputs: ${trail.join(" > ")}`);
      throw new Error(this.problems.at(-1));
    }
    const saved = await this.saved();
    if (!isDeepStrictEqual(saved.meta, JSON.parse(JSON.stringify(this.meta)))) this.fail(`${when}: the saved pilot record is off. ${differences(saved.meta, this.meta).join("; ")}`);
    const extra = saved.keys.filter((key) => key !== RUN_KEY && key !== META_KEY);
    if (extra.length) this.fail(`${when}: unexpected save keys ${extra.join(", ")}`);
    await this.timed("idle", () => this.idle(when));
    this.inspect(await this.see(), when);
  }

  /** Compares what is on screen with the bot's copy of the sortie. */
  inspect(seen: Seen, when: string) {
    const run = this.run!;
    const bad = (text: string) => this.fail(`${when}: ${text}`);
    if (seen.screen !== run.screen) bad(`the page is on "${seen.screen}" but the sortie is on "${run.screen}"`);
    if (run.screen !== "victory" && run.screen !== "defeat") {
      if (seen.hp !== `${run.hp}/${run.maxHp}`) bad(`top bar shows HP ${seen.hp}, sortie has ${run.hp}/${run.maxHp}`);
      if (seen.gold !== String(run.gold)) bad(`top bar shows ${seen.gold} gold, sortie has ${run.gold}`);
      if (seen.deck !== String(run.deck.length)) bad(`top bar shows ${seen.deck} cards, deck has ${run.deck.length}`);
      if (!isDeepStrictEqual(seen.relics, run.relics)) bad(`top bar relics ${seen.relics.join(",")} ≠ ${run.relics.join(",")}`);
      if ((seen.notice ?? null) !== (run.notices[0] ?? null)) bad(`notice shown ${JSON.stringify(seen.notice)}, expected ${JSON.stringify(run.notices[0] ?? null)}`);
    }
    const enabled = (act: string, arg?: string) => seen.controls.some((control) => control.act === act && (arg === undefined || control.arg === arg) && !control.disabled);
    const offered = (act: string) => seen.controls.filter((control) => control.act === act && !control.disabled).map((control) => control.arg);
    const sameSet = (a: string[], b: string[]) => isDeepStrictEqual([...a].sort(), [...b].sort());
    const combat = run.combat;
    if (run.screen === "combat" && combat) {
      const view = seen.combat;
      if (!view) return bad("no battle on screen");
      if (view.frozen) bad("the battle is still showing its frozen end frame");
      if (view.energy !== `${combat.energy}/${Math.max(combat.maxEnergy, 1)}`) bad(`Energy shows ${view.energy}, fight has ${combat.energy}/${combat.maxEnergy}`);
      if (view.turn !== `Turn ${combat.turn}`) bad(`shows ${view.turn}, fight is on turn ${combat.turn}`);
      if (view.draw !== String(combat.draw.length)) bad(`draw pile shows ${view.draw}, has ${combat.draw.length}`);
      if (view.discard !== String(combat.discard.length + combat.played.length)) bad(`discard pile shows ${view.discard}, has ${combat.discard.length + combat.played.length}`);
      if (view.exhaust !== String(combat.exhaustPile.length)) bad(`exhaust pile shows ${view.exhaust}, has ${combat.exhaustPile.length}`);
      const hand = combat.hand.map((inst, index) => ({ index, uid: inst.uid, id: inst.id, playable: cardCost(run, getCard(inst.id)) <= combat.energy, cost: String(cardCost(run, getCard(inst.id))) }));
      const shown = view.hand.map(({ index, uid, id, playable, cost }) => ({ index, uid, id, playable, cost }));
      if (!isDeepStrictEqual(shown, hand)) bad(`hand on screen differs: ${differences(shown, hand).join("; ")}`);
      for (const enemy of combat.enemies) {
        const foe = view.foes.find((candidate) => candidate.uid === enemy.uid);
        if (!foe) bad(`${enemy.name} is not on screen`);
        else if (foe.down !== enemy.hp <= 0) bad(`${enemy.name} is ${foe.down ? "shown down" : "shown flying"} with ${enemy.hp} HP`);
        for (const bar of view.bars.filter((candidate) => candidate.who === enemy.uid)) {
          if (enemy.hp > 0 && (bar.text !== `${enemy.hp}/${enemy.maxHp}` || bar.shield !== String(enemy.shield))) bad(`${enemy.name} bar shows ${bar.text} shield ${bar.shield}, has ${enemy.hp}/${enemy.maxHp} shield ${enemy.shield}`);
        }
      }
      const mine = view.bars.find((bar) => bar.who === -1);
      if (!mine || mine.text !== `${run.hp}/${run.maxHp}` || mine.shield !== String(combat.player.shield)) bad(`player bar shows ${mine?.text} shield ${mine?.shield}, has ${run.hp}/${run.maxHp} shield ${combat.player.shield}`);
      const incoming = forecastLoss(run);
      const end = incoming > 0 ? `Incoming ${incoming}` : "Clean exchange";
      if (view.end !== end) bad(`End turn says "${view.end}", the rules say "${end}"`);
      if (view.endDisabled) bad("End turn is disabled in a live fight");
    } else if (seen.combat && run.screen !== "defeat" && run.screen !== "victory") {
      bad("a battle is still on screen");
    }
    if (run.screen === "map") {
      const want = reachable(run).map((node) => node.id);
      if (!seen.map || !sameSet(seen.map.reachable, want)) bad(`chart offers ${seen.map?.reachable.join(",")}, rules allow ${want.join(",")}`);
      if (run.nodeId && !seen.map?.current.includes(run.nodeId)) bad(`chart does not mark ${run.nodeId} as the current plot`);
    }
    if (run.screen === "reward" && run.reward) {
      const reward = run.reward;
      if (enabled("take-relic") !== (!!reward.relic && !reward.relicTaken)) bad("the relic on offer does not match the reward");
      if (enabled("take-heal") !== (reward.heal > 0 && !reward.healTaken)) bad("the repair on offer does not match the reward");
      if (!sameSet(offered("take-card"), reward.cards && !reward.cardTaken ? reward.cards : [])) bad(`cards on offer ${offered("take-card").join(",")} ≠ ${reward.cards?.join(",")}`);
      if (!enabled("ack-reward")) bad("no way to leave the reward");
    }
    if (run.screen === "shop" && run.shop) {
      const shop = run.shop;
      const cards = shop.cards.flatMap((offer, index) => (!offer.sold && run.gold >= offer.price ? [String(index)] : []));
      const relics = shop.relics.flatMap((offer, index) => (!offer.sold && run.gold >= offer.price ? [String(index)] : []));
      if (!sameSet(offered("buy-card"), cards)) bad(`depot lets you buy cards ${offered("buy-card").join(",")}, you can afford ${cards.join(",")}`);
      if (!sameSet(offered("buy-relic"), relics)) bad(`depot lets you buy relics ${offered("buy-relic").join(",")}, you can afford ${relics.join(",")}`);
      if (enabled("buy-heal") !== (!shop.healSold && run.hp < run.maxHp && run.gold >= shop.healPrice)) bad("the repair button does not match what you can buy");
      if (enabled("open-remove") !== (run.deck.length > 1 && run.gold >= removalCost(run))) bad("the Remove a card button does not match what you can pay for");
      if (!enabled("leave-shop")) bad("no way to leave the depot");
    }
    if (run.screen === "remove" && run.remove) {
      if (!sameSet(offered("remove-card"), run.deck.map((card) => String(card.uid)))) bad("the cards offered for removal are not the deck");
      if (!enabled("cancel-remove")) bad("no way to back out of removal");
    }
    if (run.screen === "event" && run.event) {
      if (run.event.done) {
        if (!enabled("event-continue")) bad("no way to leave the event");
      } else {
        const open = getEvent(run.event.id).choices.filter((choice) => choiceAvailable(run, choice).ok).map((choice) => choice.id);
        if (!sameSet(offered("event"), open)) bad(`event offers ${offered("event").join(",")}, rules allow ${open.join(",")}`);
      }
    }
    if (run.screen === "gamble" && run.gamble && !sameSet([...offered("gamble"), ...offered("leave-gamble").map(() => "leave")], run.gamble.done ? ["leave"] : ["take", "walk"])) bad("the gamble's buttons do not match its state");
    if (run.screen === "intermission" && !sameSet(offered("intermission"), ["heal", "relic", "card"])) bad("the intermission does not offer its three choices");
    if ((run.screen === "victory" || run.screen === "defeat") && !enabled("finish")) bad("no way off the ending screen");
  }

  /**
   * Makes one move on the page with real input, then checks it landed exactly as the rules say.
   * `by` replaces the usual gesture, for tests that make the move in some particular way.
   */
  async step(step: Step, by?: () => Promise<void>) {
    const run = this.run!;
    const before = structuredClone(run);
    note(this.cover, run, step);
    this.way = "";
    await this.timed("gesture", () => (by ? by() : this.gesture(step)));
    const result = applyStep(run, this.meta, step);
    this.steps += 1;
    if (!result.ok) this.fail(`the bot's own move ${describeStep(step)} was refused: ${result.message}`);
    for (const problem of [...checkRun(run), ...checkProgress(before, run), ...checkMeta(this.meta)]) this.fail(`after ${describeStep(step)}: ${problem}`);
    await this.compare(`after ${describeStep(step)}`);
  }

  private async gesture(step: Step) {
    const run = this.run!;
    const touch = this.options.touch;
    const pick = <T>(options: T[]): T => this.hands.pick(options);
    switch (step.t) {
      case "node": {
        await this.press(`.node[data-act="select-node"][data-arg="${step.id}"]`, ".node");
        await this.press(`.brief-slip [data-act="fly"][data-arg="${step.id}"]`, ".brief-slip fly");
        return;
      }
      case "play":
        return this.playCard(step.index, step.target);
      case "end": {
        const way = touch ? "tap" : pick(["click", "click", "key"]);
        this.gestures.add(`end:${way}`);
        this.way = `end ${way}`;
        if (way === "key") await this.page.keyboard.press(pick(["e", "Enter"]));
        else await this.press(".end-turn");
        return;
      }
      case "take-card":
      case "buy-card": {
        const selector = step.t === "take-card" ? `[data-act="take-card"][data-arg="${step.id}"]` : `[data-act="buy-card"][data-arg="${step.index}"]`;
        await this.press(selector, `[data-act="${step.t}"]`);
        // On a phone the first tap reads the card and the second takes it.
        if (touch && this.shape) await this.press(selector, `[data-act="${step.t}"]`);
        return;
      }
      case "take-relic":
        return this.press('[data-act="take-relic"]');
      case "take-heal":
        return this.press('[data-act="take-heal"]');
      case "ack":
        return this.press('[data-act="ack-reward"]');
      case "buy-relic":
        return this.press(`[data-act="buy-relic"][data-arg="${step.index}"]`, '[data-act="buy-relic"]');
      case "buy-heal":
        return this.press('[data-act="buy-heal"]');
      case "open-remove":
        return this.press('[data-act="open-remove"]');
      case "remove":
        return this.press(`[data-act="remove-card"][data-arg="${step.uid}"]`, '[data-act="remove-card"]');
      case "cancel-remove":
        return this.press('[data-act="cancel-remove"]');
      case "leave-shop":
        return this.press('[data-act="leave-shop"]');
      case "event":
        return this.press(`.choice[data-act="event"][data-arg="${step.id}"]`, ".choice");
      case "event-continue":
        return this.press('[data-act="event-continue"]');
      case "gamble":
        return this.press(`[data-act="gamble"][data-arg="${step.take ? "take" : "walk"}"]`, '[data-act="gamble"]');
      case "leave-gamble":
        return this.press('[data-act="leave-gamble"]');
      case "intermission":
        return this.press(`[data-act="intermission"][data-arg="${step.choice}"]`, '[data-act="intermission"]');
      case "notice":
        return this.press('button.notice[data-act="notice"]');
    }
    void run;
  }

  private async playCard(index: number, target: number | null) {
    const run = this.run!;
    const def = getCard(run.combat!.hand[index].id);
    const aimed = def.target === "enemy" && livingEnemies(run).length > 1;
    const card = `.hand .slot[data-slot="${index}"] .card`;
    const foe = `.foe[data-who="${target}"]`;
    const armed = async () => {
      try {
        await this.page.waitForSelector(`.hand .slot[data-slot="${index}"].armed`, { timeout: 5_000 });
      } catch {
        const trail = await this.page.evaluate(() => (window as unknown as { __trail?: string[] }).__trail ?? []);
        this.fail(`card ${index} (${def.id}) did not arm when pressed. Last inputs: ${trail.join(" > ")}`);
        throw new Error(this.problems.at(-1));
      }
    };
    if (this.options.touch) {
      const ways = aimed ? ["card-foe", "foe-card-card", "foe-card-preview"] : ["card-card", "card-preview"];
      const way = this.hands.pick(this.shape ? ways : ways.filter((name) => !name.endsWith("preview")));
      this.gestures.add(`touch:${way}`);
      this.way = `touch ${way}`;
      if (way.startsWith("foe")) await this.press(foe, ".foe");
      await this.press(card, ".hand .card");
      await armed();
      if (way === "card-foe") await this.press(foe, ".foe");
      else if (way.endsWith("preview")) await this.press('.card-preview [data-act="preview-play"]');
      else await this.press(card, ".hand .card");
      return;
    }
    const way = this.hands.pick(aimed ? ["click-foe", "click-foe", "key-foe", "foe-key", "drag-foe"] : ["click", "click", "key", "drag"]);
    this.gestures.add(`mouse:${way}`);
    this.way = `mouse ${way}`;
    const key = String(index + 1);
    if ((way === "key" || way === "key-foe" || way === "foe-key") && index >= 9) return this.playCard9(card, foe, aimed);
    if (way === "click") return this.press(card, ".hand .card");
    if (way === "key") return this.page.keyboard.press(key);
    if (way === "click-foe") {
      await this.press(card, ".hand .card");
      await armed();
      return this.press(foe, ".foe");
    }
    if (way === "key-foe") {
      // With a target already marked the key fires straight away; otherwise it arms the card.
      const marked = await this.page.locator(".foe.selected:not(.down)").count();
      if (marked) await this.press(foe, ".foe");
      await this.page.keyboard.press(key);
      if (!marked) {
        await armed();
        await this.press(foe, ".foe");
      }
      return;
    }
    if (way === "foe-key") {
      await this.press(foe, ".foe");
      return this.page.keyboard.press(key);
    }
    // Drag: straight up out of the tray for an untargeted card, onto the jet for a targeted one.
    const from = await this.page.evaluate(aim, card);
    if (typeof from === "string") {
      this.fail(`nothing to drag for card ${index}: ${from}`);
      throw new Error(this.problems.at(-1));
    }
    const tray = await this.page.locator(".tray").boundingBox();
    const grip = await this.hover(card, ".hand .card", from);
    from.x = grip.x;
    from.y = grip.y;
    await this.page.mouse.down();
    await this.page.mouse.move(from.x, from.y - 30, { steps: 3 });
    if (!aimed) {
      await this.page.mouse.move(from.x, (tray?.y ?? 300) - 120, { steps: 6 });
    } else {
      // Jets fly in and sway, so chase the target and let go only once the cursor is on it.
      for (let tries = 0; tries < 12; tries++) {
        const to = await this.page.evaluate(aim, `${foe} .unit-art`);
        if (typeof to === "string") {
          await this.page.mouse.up();
          this.fail(`cannot drag card ${index} onto the jet: ${to}`);
          throw new Error(this.problems.at(-1));
        }
        await this.page.mouse.move(to.x, to.y, { steps: 4 });
        const on = await this.page.evaluate(({ x, y, uid }) => (document.elementFromPoint(x, y)?.closest(".foe") as HTMLElement | null)?.dataset.who === String(uid), { x: to.x, y: to.y, uid: target });
        if (on) break;
      }
    }
    await this.page.mouse.up();
  }

  private async playCard9(card: string, foe: string, aimed: boolean) {
    await this.press(card, ".hand .card");
    if (aimed) await this.press(foe, ".foe");
  }

  /** Flies the sortie to its end (or for `limit` moves) in the given style. */
  async fly(style: Style, seed: number, limit = Infinity, until?: (run: RunState) => boolean) {
    const rng = new RNG((seed * 2654435761) >>> 0 || 5);
    let moved = 0;
    while (this.run && !this.run.closed && moved < limit && !(until && until(this.run))) {
      const legal = legalSteps(this.run);
      if (!legal.length) {
        this.fail("softlock: nothing the player can do");
        break;
      }
      await this.step(choose(this.run, legal, rng, style));
      moved += 1;
    }
    return moved;
  }

  /** Leaves the ending screen. */
  async finish() {
    const won = this.run!.screen === "victory";
    await this.press('[data-act="finish"]');
    await this.page.waitForSelector(`.shell[data-screen="${won ? "hangar" : "title"}"]`);
    const saved = await this.saved();
    if (saved.run !== null) this.fail("the finished sortie was left in the save");
    if (!isDeepStrictEqual(saved.meta, JSON.parse(JSON.stringify(this.meta)))) this.fail(`after the ending, the pilot record is off: ${differences(saved.meta, this.meta).join("; ")}`);
    this.run = null;
  }

  /** Where the sortie's plot type came from, for coverage reports. */
  nodeType(id: string) {
    return this.run ? nodeById(this.run.map, id)?.type : undefined;
  }

  report() {
    return {
      steps: this.steps,
      timing: this.timing,
      problems: this.problems,
      errors: this.errors,
      notes: this.notes,
      gestures: [...this.gestures].sort(),
      targets: Object.fromEntries(this.targets),
      cards: [...this.cover.cards].sort(),
      nodes: [...this.cover.nodes].sort(),
      events: [...this.cover.events].sort(),
      stepKinds: [...this.cover.steps].sort(),
      screens: [...this.cover.screens].sort(),
    };
  }
}
