"use client";

import { Link2, Smartphone, Unlink2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Dict } from "./i18n";
import type { WaDemoState } from "./use-wa-demo";

/** Pairs the sandbox with a real WhatsApp number. Rendered only where that can work (see canLink). */
export function WhatsAppBar({ demo, t }: { demo: WaDemoState; t: Dict }) {
  const linked = demo.snapshot?.whatsapp;
  if (!demo.canLink && !linked) return null;
  const w = t.whatsapp;
  const busy = demo.busy !== null;

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-brand-soft px-3 py-2 text-sm sm:px-4" aria-live="polite">
      {linked ? (
        <>
          <span className="mr-auto inline-flex items-center gap-2 font-semibold text-brand-deep">
            <Smartphone className="h-4 w-4" aria-hidden />
            {w.linked(linked.label)}
          </span>
          <Button variant="outline" onClick={() => void demo.unlink()} disabled={busy}>
            <Unlink2 className="h-4 w-4" aria-hidden />
            {w.disconnect}
          </Button>
        </>
      ) : demo.link ? (
        <>
          <span className="mr-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span>{w.steps}</span>
            <strong className="select-all rounded bg-white px-2 py-1 font-mono text-[15px] tracking-wide">{demo.link.code}</strong>
            <span className="text-xs text-muted">{w.validFor}</span>
          </span>
          {demo.link.url ? (
            <a
              href={demo.link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded font-semibold text-brand underline underline-offset-4 hover:text-brand-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {w.open}
            </a>
          ) : null}
          <a href="/privacy" target="_blank" className="rounded text-muted underline underline-offset-4 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
            {w.privacy}
          </a>
          <Button variant="outline" onClick={demo.closeLink}>
            {w.cancel}
          </Button>
        </>
      ) : (
        <Button variant="outline" onClick={() => void demo.createLink()} disabled={busy || !demo.snapshot}>
          <Link2 className="h-4 w-4" aria-hidden />
          {w.connect}
        </Button>
      )}
    </div>
  );
}
