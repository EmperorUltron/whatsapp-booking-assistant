import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** All app code and seed data, because constants and catalog texts reach visitors too. */
const files = ["src", "seed"].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(tsx?|json)$/.test(f))
    .map((f) => path.join(root, f)),
);

describe("public pages", () => {
  it("have no email address, contact link or repository link to show", () => {
    expect(files.length).toBeGreaterThan(10);
    const found = files.filter((f) => /[\w.+-]+@[\w-]+\.[a-z]{2,}|mailto:|["'`]tel:|github\.com|linkedin\.com/i.test(readFileSync(f, "utf8")));
    expect(found).toEqual([]);
  });
});
