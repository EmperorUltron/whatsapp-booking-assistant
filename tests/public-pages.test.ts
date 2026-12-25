import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Everything a visitor's browser can receive from the pages: routes, interface and shared constants. */
const ROOTS = ["src/app", "src/components", "src/features/wa-cs/ui", "src/lib/core/author.ts"];

const files = ROOTS.flatMap((root) =>
  root.endsWith(".ts") ? [root] : readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(root, f)),
);

describe("public pages", () => {
  it("show no email address, contact link or repository link", () => {
    expect(files.length).toBeGreaterThan(10);
    const found = files.filter((f) => /[\w.+-]+@[\w-]+\.[a-z]{2,}|mailto:|tel:|github\.com|linkedin\.com/i.test(readFileSync(f, "utf8")));
    expect(found).toEqual([]);
  });
});
