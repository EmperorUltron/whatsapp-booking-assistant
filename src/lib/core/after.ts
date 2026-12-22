import { after } from "next/server";

/** Runs work after the response is sent, or right away outside a request scope (scripts). */
export function runAfter(fn: () => Promise<void>): void {
  try {
    after(fn);
  } catch {
    void fn();
  }
}
