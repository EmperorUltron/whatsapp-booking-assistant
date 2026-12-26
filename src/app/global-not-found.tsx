import type { Metadata } from "next";
import { Document } from "./document";

export const metadata: Metadata = { title: "Page not found" };

/** With two root layouts there is no shared one for unknown addresses, so this page brings its own shell. */
export default function GlobalNotFound() {
  return (
    <Document lang="en-AU">
      <main className="mx-auto max-w-lg px-6 py-24">
        <h1 className="text-2xl font-semibold">Page not found</h1>
        <p className="mt-3 text-muted">There is nothing at this address. Try one of the demos instead:</p>
        <ul className="mt-4 space-y-2 underline">
          <li>
            <a href="/au">Plumber in Sydney</a>
          </li>
          <li>
            <a href="/en">Clinic in Jakarta</a>
          </li>
        </ul>
      </main>
    </Document>
  );
}
