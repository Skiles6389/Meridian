import { mkdirSync, writeFileSync } from "node:fs";

/** Keeps what a test measured (coverage, sizes, timings) under test-results/qa for the write-up. */
export function saveReport(name: string, data: unknown) {
  mkdirSync("test-results/qa", { recursive: true });
  writeFileSync(`test-results/qa/${name.replace(/[^\w.-]+/g, "_")}.json`, JSON.stringify(data, null, 1));
}
