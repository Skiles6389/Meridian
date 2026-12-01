import { describe, expect, it } from "vitest";
import { spaced } from "../src/ui/render";

describe("plots on the chart", () => {
  it("moves plots in neighbouring columns apart until both can be pressed", () => {
    // A phone chart is about 374px across: neighbouring columns are 44px apart before the jitter.
    const out = spaced([170, 197, 300], 58, 34, 340);
    expect(out[1] - out[0]).toBeGreaterThanOrEqual(58);
    expect(out[2] - out[1]).toBeGreaterThanOrEqual(58);
    expect(out[2]).toBe(300);
  });

  it("leaves plots alone when they already have room", () => {
    expect(spaced([60, 180, 300], 58, 34, 340)).toEqual([60, 180, 300]);
  });

  it("keeps every plot on the paper, whatever order they come in", () => {
    const out = spaced([338, 20, 330, 30], 58, 34, 340);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(34);
    expect(Math.max(...out)).toBeLessThanOrEqual(340);
    const sorted = [...out].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(58 - 1e-9);
    // Each keeps its side of its neighbours.
    expect(out[1]).toBeLessThan(out[3]);
    expect(out[2]).toBeLessThan(out[0]);
  });

  it("shares out what room there is when the row cannot fit", () => {
    const out = spaced([100, 100, 100, 100], 58, 34, 150).sort((a, b) => a - b);
    expect(out[0]).toBeGreaterThanOrEqual(34);
    expect(out[3]).toBeLessThanOrEqual(150);
    for (let i = 1; i < out.length; i++) expect(out[i] - out[i - 1]).toBeCloseTo((150 - 34) / 3, 6);
  });
});
