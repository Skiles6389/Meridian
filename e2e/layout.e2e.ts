/*
 * Every screen of the game at each size it is played at: two upright phones, a phone on its side
 * and a desktop window. Each screen is loaded as a sortie in progress and measured: nothing may hang
 * off the side, sit under something else, be too small to press, or have its words cut off.
 * A screenshot of each is kept under test-results/layout (or QA_SHOTS) for looking at.
 */

import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { DESKTOP, LANDSCAPE, META_KEY, PLAIN_BROWSER, PORTRAIT, RUN_KEY, TALL, screenUse, veteranMeta, type Screen } from "./pilot";
import { saveReport } from "./report";
import { stops } from "./stops";

test.use(PLAIN_BROWSER);

interface Finding {
  kind: "sideways scroll" | "under the notch" | "off the side" | "cut off by the screen" | "small target" | "covered" | "overlap" | "words cut off" | "tiny text";
  what: string;
  detail: string;
}

/** Runs in the page. */
function measure({ touch, safe }: { touch: boolean; safe: number[] }): Finding[] {
  const out: Finding[] = [];
  const [safeT, safeR, safeB, safeL] = safe;
  const notched = safe.some((inset) => inset > 0);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const doc = document.documentElement;
  const name = (el: Element) => {
    const data = (el as HTMLElement).dataset ?? {};
    const classes = (el.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 3).join(".");
    return `${el.tagName.toLowerCase()}${classes ? `.${classes}` : ""}${data.act ? `[${data.act}${data.arg ? ` ${data.arg}` : ""}]` : ""}`;
  };
  const clips = (cs: CSSStyleDeclaration) => [cs.overflowX, cs.overflowY].some((flow) => flow !== "visible");
  const scrolls = (node: Element, cs: CSSStyleDeclaration) =>
    (["auto", "scroll"].includes(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) || (["auto", "scroll"].includes(cs.overflowX) && node.scrollWidth > node.clientWidth + 1);
  const pageScrolls = doc.scrollHeight > vh + 1 && !["hidden", "clip"].includes(getComputedStyle(doc).overflowY) && !["hidden", "clip"].includes(getComputedStyle(document.body).overflowY);
  /** The list an element scrolls inside, if any. */
  const pane = (el: Element) => {
    for (let node = el.parentElement; node && node !== doc && node !== document.body; node = node.parentElement) if (scrolls(node, getComputedStyle(node))) return node;
    return null;
  };
  /** Stays put while the page scrolls under it. */
  const pinned = (el: Element) => {
    for (let node: Element | null = el; node; node = node.parentElement) if (["fixed", "sticky"].includes(getComputedStyle(node).position)) return true;
    return false;
  };
  /** The part of an element that is drawn: inside the window and every box that crops it. */
  const drawn = (el: Element) => {
    const r = el.getBoundingClientRect();
    let [left, top, right, bottom] = [Math.max(r.left, 0), Math.max(r.top, 0), Math.min(r.right, vw), Math.min(r.bottom, vh)];
    for (let node = el.parentElement; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.visibility === "hidden" || cs.display === "none" || Number.parseFloat(cs.opacity) < 0.05) return null;
      if (!clips(cs) || node === doc || node === document.body) continue;
      const box = node.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, box.left), Math.max(top, box.top), Math.min(right, box.right), Math.min(bottom, box.bottom)];
    }
    const own = getComputedStyle(el);
    if (own.visibility === "hidden" || Number.parseFloat(own.opacity) < 0.05) return null;
    return right - left >= 1 && bottom - top >= 1 ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
  };
  const mine = (el: Element, x: number, y: number) => {
    const at = document.elementFromPoint(x, y);
    return !!at && (el === at || el.contains(at));
  };

  if (doc.scrollWidth > vw + 1) out.push({ kind: "sideways scroll", what: "the page", detail: `${doc.scrollWidth}px of content in a ${vw}px window` });

  const modal = document.querySelector(".modal");
  const controls = [...document.querySelectorAll<HTMLElement>("button, [data-act], input, select, a[href]")].filter(
    (el) =>
      el.getBoundingClientRect().width >= 1 &&
      !(el as HTMLButtonElement).disabled &&
      !["stop", "close-modal"].includes(el.dataset.act ?? "") &&
      !el.closest(".card-preview") &&
      !el.closest("[aria-hidden=true]") &&
      (!modal || modal.contains(el)) &&
      getComputedStyle(el).pointerEvents !== "none",
  );

  // Two controls drawn across each other, as the page stands.
  const boxes = controls.map((el) => ({ el, box: drawn(el), hand: !!el.closest(".hand"), pinned: pinned(el) }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      // Cards in the hand are fanned across each other, and lean over their neighbours' corners.
      if (!a.box || !b.box || a.el.contains(b.el) || b.el.contains(a.el) || a.hand || b.hand) continue;
      // A bar that rides over a scrolling page covers whatever is passing under it.
      if (pageScrolls && a.pinned !== b.pinned) continue;
      const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (w > 4 && h > 4 && w * h > 0.2 * Math.min(a.box.width * a.box.height, b.box.width * b.box.height)) out.push({ kind: "overlap", what: `${name(a.el)} and ${name(b.el)}`, detail: `${Math.round(w)}x${Math.round(h)} shared` });
    }
  }

  for (const el of controls) {
    const hand = !!el.closest(".hand");
    const list = pane(el);
    // Bring it to the middle of whatever it scrolls in, as a player would before pressing it.
    if (list || (pageScrolls && !pinned(el))) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior });
    const r = el.getBoundingClientRect();
    if (!list && (r.left < -1 || r.right > vw + 1)) out.push({ kind: "off the side", what: name(el), detail: `${Math.round(r.left)}..${Math.round(r.right)} of ${vw}` });
    // Cards in the hand hang off the bottom edge on purpose.
    if (!list && !hand && (r.top < -1 || r.bottom > vh + 1)) out.push({ kind: "cut off by the screen", what: name(el), detail: `${Math.round(r.top)}..${Math.round(r.bottom)} of ${vh}` });
    const box = drawn(el);
    if (!box) {
      out.push({ kind: "covered", what: name(el), detail: "none of it is drawn" });
      continue;
    }
    if (hand) continue;
    if (notched && (box.left < safeL - 1 || box.right > vw - safeR + 1 || box.top < safeT - 1 || box.bottom > vh - safeB + 1)) {
      out.push({ kind: "under the notch", what: name(el), detail: `${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)}` });
    }
    const spots = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].map(([fx, fy]) => [box.left + box.width * fx, box.top + box.height * fy]);
    const open = spots.filter(([x, y]) => mine(el, x, y));
    if (open.length < 4) {
      const [x, y] = spots.find(([px, py]) => !mine(el, px, py))!;
      const top = document.elementFromPoint(x, y);
      // Something the player opened and can close again is allowed to lie over the rest.
      if (top?.closest(".log-panel, .relic-pop, .card-preview, .toast, .notice")) continue;
      // A card under the pointer rises and shoulders its neighbours aside for as long as it is there.
      if (top?.closest(".hand") && document.querySelector(".hand .slot.hover, .hand .slot.armed")) continue;
      out.push({ kind: "covered", what: name(el), detail: `${5 - open.length} of 5 spots are under ${top ? name(top) : "nothing"}` });
    }
    if (!open.length || el.tagName === "INPUT") continue;
    // How far a finger can stray from the middle and still press it.
    const [cx, cy] = open[0];
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 400 && mine(el, cx + dx * (n + 1), cy + dy * (n + 1))) n++;
      return n;
    };
    const wide = reach(-1, 0) + reach(1, 0) + 1;
    const high = reach(0, -1) + reach(0, 1) + 1;
    if (Math.min(wide, high) < (touch ? 40 : 20)) out.push({ kind: "small target", what: name(el), detail: `${wide}x${high} to press, drawn ${Math.round(r.width)}x${Math.round(r.height)}` });
  }

  const tiny = new Map<string, string>();
  const walker = document.createTreeWalker(modal ?? document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const said = node.textContent?.trim() ?? "";
    if (!el || !said || el.closest("[aria-hidden=true], script, style, .hand") || !drawn(el)) continue;
    const size = Number.parseFloat(getComputedStyle(el).fontSize);
    // Text inside a scaled-down card is as big as it is drawn, not as it is declared.
    // Measured on a box big enough that whole-pixel rounding does not matter.
    let box: HTMLElement | null = el;
    while (box && box.offsetWidth < 40) box = box.parentElement;
    const scale = box ? box.getBoundingClientRect().width / box.offsetWidth : 1;
    const shown = size * (Number.isFinite(scale) && scale > 0 ? scale : 1);
    if (getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) out.push({ kind: "words cut off", what: name(el), detail: `"${said.slice(0, 30)}" ends in dots` });
    if (shown < 8) tiny.set(name(el), `${shown.toFixed(1)}px: "${said.slice(0, 24)}"`);
    const range = document.createRange();
    range.selectNodeContents(node);
    const words = range.getBoundingClientRect();
    if (words.width < 1) continue;
    const list = pane(el);
    const lit = drawn(el)!;
    const [left, right, top, bottom] = [Math.max(words.left, lit.left), Math.min(words.right, lit.right), Math.max(words.top, lit.top), Math.min(words.bottom, lit.bottom)];
    if (notched && right > left && bottom > top && !list && !pageScrolls && (left < safeL - 1 || right > vw - safeR + 1 || top < safeT - 1 || bottom > vh - safeB + 1)) {
      out.push({ kind: "under the notch", what: `words in ${name(el)}`, detail: `"${said.slice(0, 30)}" at ${Math.round(left)},${Math.round(top)}` });
    }
    if (!list && (words.left < -1 || words.right > vw + 1)) out.push({ kind: "off the side", what: `words in ${name(el)}`, detail: `"${said.slice(0, 30)}" at ${Math.round(words.left)}..${Math.round(words.right)}` });
    for (let box: Element | null = el, depth = 0; box && depth < 4; box = box.parentElement, depth++) {
      const flow = getComputedStyle(box);
      if (!clips(flow)) continue;
      // A list crops what has been scrolled out of it; that is not a fault.
      if (scrolls(box, flow) || [flow.overflowX, flow.overflowY].some((value) => value === "auto" || value === "scroll")) break;
      const edge = box.getBoundingClientRect();
      // Letters are drawn inside a line box shorter than the font's own; only a real bite out of them counts.
      const over = Math.max(edge.left - words.left - 2.5, words.right - edge.right - 2.5, edge.top - words.top - size * 0.4, words.bottom - edge.bottom - size * 0.4);
      if (over > 0) out.push({ kind: "words cut off", what: `${name(el)} in ${name(box)}`, detail: `"${said.slice(0, 30)}" runs ${Math.round(over)}px past its box` });
      break;
    }
  }
  for (const [what, detail] of tiny) out.push({ kind: "tiny text", what, detail });
  return out;
}

interface Scene {
  name: string;
  /** A sortie to load, by its name in stops(). */
  stop?: string;
  fresh?: boolean;
  /** What to press, in order, once the page is up. */
  then?: string[];
}

const SCENES: Scene[] = [
  { name: "title, first visit", fresh: true },
  { name: "title, sortie waiting", stop: "map-later", then: [] },
  { name: "hangar", then: ["hangar"] },
  { name: "hangar, first visit", fresh: true, then: ["hangar"] },
  { name: "how to fly", then: ["how"] },
  { name: "how to fly, last page", then: ["how", "how-next", "how-next", "how-next", "how-next", "how-next"] },
  { name: "records", then: ["records"] },
  { name: "chart", stop: "map", then: ["continue"] },
  { name: "chart, plot picked", stop: "map-later", then: ["continue", ".node.reachable"] },
  { name: "fight", stop: "fight", then: ["continue"] },
  { name: "fight, two jets", stop: "fight-pair", then: ["continue"] },
  { name: "fight, boss", stop: "fight-boss", then: ["continue"] },
  { name: "fight, act 3", stop: "fight-late", then: ["continue"] },
  { name: "fight, crowded", stop: "fight-crowded", then: ["continue"] },
  { name: "fight, card lifted", stop: "fight-crowded", then: ["continue", '.hand .slot[data-slot="0"] .card'] },
  { name: "fight, deck open", stop: "fight-late", then: ["continue", "deck"] },
  { name: "fight, settings open", stop: "fight", then: ["continue", "settings"] },
  { name: "fight, relic read", stop: "fight-late", then: ["continue", "relic"] },
  { name: "fight, log open", stop: "fight-late", then: ["continue", "toggle-log"] },
  { name: "reward", stop: "reward", then: ["continue"] },
  { name: "reward, elite", stop: "reward-elite", then: ["continue"] },
  { name: "depot", stop: "shop", then: ["continue"] },
  { name: "depot, removing a card", stop: "remove", then: ["continue"] },
  { name: "mystery", stop: "event", then: ["continue"] },
  { name: "mystery, outcome", stop: "event-done", then: ["continue"] },
  { name: "gamble", stop: "gamble", then: ["continue"] },
  { name: "gamble, outcome", stop: "gamble-done", then: ["continue"] },
  { name: "intermission", stop: "intermission", then: ["continue"] },
  { name: "victory", stop: "victory", then: ["continue"] },
  { name: "defeat", stop: "defeat", then: ["continue"] },
];

/** A notch and home bar, as on an iPhone held this way round: top, right, bottom, left. */
function notch(screen: Screen): number[] {
  return screen.width > screen.height ? [0, 47, 21, 47] : [47, 0, 34, 0];
}

async function show(page: Page, url: string, scene: Scene, touch: boolean, safe: number[]) {
  const css = safe.some((inset) => inset > 0) ? `:root{--safe-t:${safe[0]}px;--safe-r:${safe[1]}px;--safe-b:${safe[2]}px;--safe-l:${safe[3]}px}` : "";
  const stop = scene.stop ? stops()[scene.stop] : null;
  const stored: Record<string, string> = scene.fresh ? {} : { [META_KEY]: JSON.stringify(stop?.meta ?? veteranMeta(0)) };
  // A finished sortie is shown from its last screen, as it is just before the player leaves it.
  if (stop) stored[RUN_KEY] = JSON.stringify({ ...stop.run, closed: false });
  await page.addInitScript((items) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, stored);
  await page.goto(url);
  await page.waitForSelector(".shell");
  if (css) {
    await page.addStyleTag({ content: css });
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await page.waitForTimeout(300);
  }
  for (const press of scene.then ?? []) {
    const target = page.locator(/^[.\[]/.test(press) ? press : `[data-act="${press}"]`).first();
    // A card in the hand rises under the pointer, so it is pressed where it stands.
    const force = press.includes(".hand");
    if (touch) await target.tap({ force });
    else await target.click({ force });
    await page.waitForTimeout(250);
  }
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-busy"));
  // Let entrances finish: cards dealt, plots popping in, the boss banner. A headless browser under load can
  // stop drawing frames for a while, which holds every entrance on its first, see-through frame; so as well
  // as giving them time, wait until each one has really played out (asking is what keeps the frames coming).
  await page.waitForTimeout(1600);
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.effect?.getComputedTiming().iterations === Infinity || animation.playState === "finished" || animation.playState === "idle"), undefined, { timeout: 15_000 });
  await page.waitForTimeout(150);
}

for (const screen of [PORTRAIT, TALL, LANDSCAPE, DESKTOP]) {
  for (const safe of screen.touch ? [[0, 0, 0, 0], notch(screen)] : [[0, 0, 0, 0]]) {
    const notched = safe.some((inset) => inset > 0);
    test.describe(`${screen.name}${notched ? ", notched" : ""}`, () => {
      test.use(screenUse(screen));
      for (const scene of SCENES) {
        test(scene.name, async ({ page }, info) => {
          const url = info.project.metadata.url as string;
          await show(page, url, scene, screen.touch, safe);
          const dir = `${process.env.QA_SHOTS ?? "test-results/layout"}/${info.project.name}/${screen.width}x${screen.height}${notched ? "-notched" : ""}`;
          mkdirSync(dir, { recursive: true });
          // A headless browser only paints when asked: the first picture can catch a one-shot animation (the draw
          // pile's bump) on the frame it started with, so one is taken and thrown away first.
          await page.screenshot();
          await page.screenshot({ path: `${dir}/${scene.name.replace(/[^\w]+/g, "-")}.png` });
          const found = await page.evaluate(measure, { touch: screen.touch, safe });
          saveReport(`layout-${info.project.name}-${screen.width}x${screen.height}${notched ? "n" : ""}-${scene.name}`, found);
          expect(found.map((finding) => `${finding.kind}: ${finding.what} (${finding.detail})`)).toEqual([]);
        });
      }
    });
  }
}
