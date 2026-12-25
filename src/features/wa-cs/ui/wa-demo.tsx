"use client";

import { RotateCcw, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/core/cn";
import { CONTACT } from "@/lib/core/contact";
import { BUSINESSES, type BusinessId } from "../businesses";
import type { Lang } from "../schema";
import { AdminPane } from "./admin-pane";
import { ChatPane } from "./chat-pane";
import { dictFor } from "./i18n";
import { BusinessMark, StatusPill } from "./shared";
import { useWaDemo } from "./use-wa-demo";
import { WhatsAppBar } from "./whatsapp-bar";

const FOOTER_LINK =
  "rounded text-brand underline underline-offset-2 hover:text-brand-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

export function WaDemo({ businessId = "klinik", initialLang, turnstileSiteKey }: { businessId?: BusinessId; initialLang?: Lang; turnstileSiteKey?: string }) {
  const business = BUSINESSES[businessId];
  const [lang, setLang] = useState<Lang>(initialLang ?? business.langs[0]);
  const [pane, setPane] = useState<"chat" | "admin">("chat");
  const demo = useWaDemo(businessId);
  const t = dictFor(businessId, lang);
  const status = demo.snapshot?.conversation.status ?? "ai_active";

  return (
    <div lang={lang} data-business={businessId} className="flex h-dvh flex-col overflow-hidden bg-canvas">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-white px-3 py-2.5 sm:px-4">
        <div className="mr-auto flex min-w-0 items-center gap-2.5">
          <BusinessMark business={businessId} className="h-8 w-8 shrink-0" />
          <h1 className="min-w-0 truncate text-[15px] font-bold tracking-tight">
            {business.name} <span className="hidden font-medium text-muted sm:inline">• {t.demoMode}</span>
          </h1>
        </div>
        <StatusPill status={status} label={t.statusPill[status]} />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Segmented
            label={t.panes.chat}
            value={pane}
            onChange={setPane}
            className="flex-1 lg:hidden"
            options={[
              { value: "chat", label: t.panes.chat },
              {
                value: "admin",
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    {t.panes.admin}
                    {status === "handoff_requested" ? <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden /> : null}
                  </span>
                ),
              },
            ]}
          />
          {business.langs.length > 1 ? (
            <Segmented label={t.language} value={lang} onChange={setLang} options={business.langs.map((l) => ({ value: l, label: l.toUpperCase() }))} />
          ) : null}
          <Button variant="outline" onClick={() => void demo.reset()} disabled={demo.busy !== null || !demo.snapshot} aria-label={t.reset} className="h-11 px-3 sm:h-9">
            <RotateCcw className={cn("h-4 w-4", demo.busy === "reset" && "animate-spin")} aria-hidden />
            <span className="hidden md:inline">{demo.busy === "reset" ? t.resetting : t.reset}</span>
          </Button>
        </div>
      </header>

      <WhatsAppBar demo={demo} t={t} />

      {demo.error ? (
        <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950">
          <span className="mr-auto">{t.errors[demo.error]}</span>
          <button type="button" onClick={demo.dismissError} aria-label="OK" className="grid h-8 w-8 place-items-center rounded-md hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      ) : null}

      {demo.loadFailed && !demo.snapshot ? (
        <main className="grid flex-1 place-items-center p-6 text-center">
          <div>
            <p className="font-semibold">{t.errors.loadFailed}</p>
            <Button className="mt-4" onClick={() => void demo.retryLoad()}>
              {t.errors.retry}
            </Button>
          </div>
        </main>
      ) : (
        <main className="flex min-h-0 flex-1">
          <div className={cn("min-h-0 min-w-0 lg:flex lg:w-[min(36%,480px)] lg:min-w-[380px] lg:flex-none lg:border-r lg:border-line", pane === "chat" ? "flex flex-1" : "hidden")}>
            <ChatPane demo={demo} business={business} t={t} lang={lang} turnstileSiteKey={turnstileSiteKey} />
          </div>
          <div className={cn("min-h-0 min-w-0 lg:flex lg:flex-1", pane === "admin" ? "flex flex-1" : "hidden")}>
            <AdminPane demo={demo} business={business} t={t} lang={lang} />
          </div>
        </main>
      )}

      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-0.5 border-t border-line bg-white px-3 py-1.5 text-xs text-muted">
        <span>
          {t.footer.builtBy} {CONTACT.name}
        </span>
        <a href={`mailto:${CONTACT.email}`} className={FOOTER_LINK}>
          {CONTACT.email}
        </a>
        <a href={CONTACT.repo} target="_blank" rel="noopener noreferrer" className={FOOTER_LINK}>
          {t.footer.sourceCode}
        </a>
        <a href={`/privacy#${lang}`} className={FOOTER_LINK}>
          {t.footer.privacy}
        </a>
        <a href={t.footer.otherExample.href} className={FOOTER_LINK}>
          {t.footer.otherExample.label}
        </a>
      </footer>
    </div>
  );
}
