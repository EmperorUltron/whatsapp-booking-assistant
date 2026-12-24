"use client";

import { Banknote, CalendarCheck, Check, CheckCheck, Headset, SendHorizontal, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { cn } from "@/lib/core/cn";
import type { Business } from "../businesses";
import { MAX_MESSAGE_CHARS, type ChatMessage, type Lang } from "../schema";
import type { Dict, QuickPrompt } from "./i18n";
import { BusinessMark, clockTime } from "./shared";
import { Turnstile } from "./turnstile";
import type { WaDemoState } from "./use-wa-demo";

const PROMPT_ICON: Record<QuickPrompt["id"], typeof Banknote> = { price: Banknote, booking: CalendarCheck, human: Headset, attack: ShieldAlert };

export function ChatPane({ demo, business, t, lang, turnstileSiteKey }: { demo: WaDemoState; business: Business; t: Dict; lang: Lang; turnstileSiteKey?: string }) {
  const { snapshot, pending } = demo;
  const [input, setInput] = useState("");
  const [token, setToken] = useState<string | undefined>();
  const [turnstileReset, setTurnstileReset] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  const messages = snapshot?.messages ?? [];
  const status = snapshot?.conversation.status ?? "ai_active";
  const stored = pending !== null && messages.some((m) => m.role === "customer" && m.id > pending.afterId);
  const aiTyping = pending !== null && status !== "human_active";
  const lastId = messages.at(-1)?.id ?? 0;
  const lastOtherId = messages.findLast((m) => m.role === "ai" || m.role === "admin")?.id ?? 0;
  const linked = Boolean(snapshot?.whatsapp);
  const canSend = snapshot !== null && !linked && pending === null && (!turnstileSiteKey || Boolean(token));

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [lastId, pending]);

  async function submit(text: string, fromComposer: boolean) {
    const clean = text.trim();
    if (!clean || !canSend) return;
    if (fromComposer) setInput("");
    const ok = await demo.send(clean, lang, token);
    if (!ok && fromComposer) setInput((v) => v || clean);
    if (turnstileSiteKey) {
      setToken(undefined);
      setTurnstileReset((n) => n + 1);
    }
  }

  const presence = aiTyping
    ? t.chat.typing
    : { ai_active: t.chat.online, resolved: t.chat.online, handoff_requested: t.chat.waiting, human_active: t.chat.withAdmin }[status];

  return (
    <section aria-label={t.panes.chat} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line bg-wa-bar px-4">
        <BusinessMark business={business.id} className="h-10 w-10 shrink-0" />
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-semibold leading-tight">{business.name}</h2>
          <p className={cn("truncate text-xs", aiTyping || status === "human_active" ? "font-medium text-wa" : "text-muted")} aria-live="polite">
            {presence}
          </p>
        </div>
      </header>

      <div ref={scroller} className="wa-wall min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-4" role="log" aria-label={t.panes.chat}>
        <p className="mx-auto mb-4 w-fit max-w-[90%] rounded-lg bg-[#fdf3d0] px-3 py-1.5 text-center text-xs text-[#594b1e] shadow-[0_1px_1px_rgb(60_45_20/0.12)]">
          {t.chat.fictional}
        </p>

        {snapshot && messages.length === 0 && !pending ? (
          <div className="mx-auto max-w-sm rounded-xl bg-white p-4 shadow-[0_1px_2px_rgb(60_45_20/0.18)]">
            <h3 className="text-base font-semibold">{t.chat.intro}</h3>
            <p className="mt-1 text-sm leading-relaxed text-muted">{t.chat.introBody}</p>
            <ul className="mt-3 divide-y divide-line border-t border-line">
              {t.prompts.map((p) => {
                const Icon = PROMPT_ICON[p.id];
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={!canSend}
                      onClick={() => void submit(p.text, false)}
                      className="group flex w-full items-start gap-3 rounded-md py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
                    >
                      <Icon className="mt-0.5 h-[18px] w-[18px] shrink-0 text-wa" aria-hidden />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold group-hover:text-brand">{p.label}</span>
                        <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted">{p.text}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <ol className="space-y-1.5">
          {messages.map((m, i) =>
            m.role === "system" ? (
              <SystemChip key={m.id} text={m.event ? t.events[m.event] : m.body} />
            ) : (
              <Bubble
                key={m.id}
                message={m}
                business={business}
                t={t}
                first={messages[i - 1]?.role !== m.role}
                read={lastOtherId > m.id}
                buttonsActive={m.id === lastId && canSend}
                onButton={(text) => void submit(text, false)}
              />
            ),
          )}
          {pending && !stored ? (
            <li className="flex justify-end">
              <div className="max-w-[82%] rounded-lg rounded-tr-none bg-wa-out px-2.5 pb-1.5 pt-1.5 text-sm shadow-[0_1px_1px_rgb(60_45_20/0.14)]">
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{pending.text}</p>
                <Check className="ml-auto h-3.5 w-3.5 text-[#667781]" aria-hidden />
              </div>
            </li>
          ) : null}
          {aiTyping ? (
            <li className="flex animate-pop pt-1" aria-label={t.chat.typing}>
              <span className="flex h-9 items-center gap-1 rounded-lg rounded-tl-none bg-wa-in px-3.5 shadow-[0_1px_1px_rgb(60_45_20/0.14)]">
                {[0, 1, 2].map((d) => (
                  <span key={d} className="h-1.5 w-1.5 animate-dot rounded-full bg-[#7d8c87]" style={{ animationDelay: `${d * 140}ms` }} />
                ))}
              </span>
            </li>
          ) : null}
        </ol>
      </div>

      <div className="shrink-0 bg-wa-bar">
        {messages.length > 0 ? (
          <div className="flex gap-2 overflow-x-auto px-3 pt-2.5 [scrollbar-width:none]" role="group" aria-label={t.chat.scenarios}>
            {t.prompts.map((p) => {
              const Icon = PROMPT_ICON[p.id];
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.text}
                  disabled={!canSend}
                  onClick={() => void submit(p.text, false)}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-line bg-white px-3 text-[13px] font-medium transition-colors hover:border-wa hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-55"
                >
                  <Icon className="h-3.5 w-3.5 text-wa" aria-hidden />
                  {p.label}
                </button>
              );
            })}
          </div>
        ) : null}
        <form
          className="flex items-end gap-2 px-3 py-2.5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void submit(input, true);
          }}
        >
          <label htmlFor="wa-input" className="sr-only">
            {t.chat.placeholder}
          </label>
          <div className="relative flex-1">
            <textarea
              id="wa-input"
              rows={1}
              value={input}
              disabled={linked}
              maxLength={MAX_MESSAGE_CHARS}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit(input, true);
                }
              }}
              placeholder={linked ? t.whatsapp.composerOff : t.chat.placeholder}
              className="block max-h-28 min-h-11 w-full resize-none rounded-[22px] border border-transparent bg-white px-4 py-2.5 text-base leading-6 [field-sizing:content] placeholder:text-[#6f7d79] focus-visible:border-wa focus-visible:outline-none sm:text-sm sm:leading-6"
            />
            {input.length > MAX_MESSAGE_CHARS - 80 ? (
              <span className="absolute -top-2 right-3 rounded bg-white px-1.5 text-[11px] tabular-nums text-muted shadow-sm">
                {input.length}/{MAX_MESSAGE_CHARS}
              </span>
            ) : null}
          </div>
          <button
            type="submit"
            aria-label={t.chat.send}
            disabled={!canSend || input.trim() === ""}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-wa text-white transition-[background-color,transform] hover:bg-brand-deep active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:bg-[#b9c6c1]"
          >
            <SendHorizontal className="h-5 w-5" aria-hidden />
          </button>
        </form>
        {turnstileSiteKey ? (
          <div className="px-3 pb-2">
            <Turnstile siteKey={turnstileSiteKey} onToken={setToken} resetSignal={turnstileReset} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function SystemChip({ text }: { text: string }) {
  return (
    <li className="flex animate-pop justify-center py-1.5">
      <span className="max-w-[90%] rounded-lg bg-white/95 px-3 py-1.5 text-center text-xs font-medium text-[#46544f] shadow-[0_1px_1px_rgb(60_45_20/0.14)]">{text}</span>
    </li>
  );
}

function Bubble({
  message: m,
  business,
  t,
  first,
  read,
  buttonsActive,
  onButton,
}: {
  message: ChatMessage;
  business: Business;
  t: Dict;
  first: boolean;
  read: boolean;
  buttonsActive: boolean;
  onButton: (text: string) => void;
}) {
  const mine = m.role === "customer";
  return (
    <li className={cn("flex animate-pop flex-col", mine ? "items-end" : "items-start", first && "pt-1.5")}>
      <div
        className={cn(
          "max-w-[82%] rounded-lg px-2.5 py-1.5 text-sm leading-relaxed shadow-[0_1px_1px_rgb(60_45_20/0.14)]",
          mine ? "bg-wa-out" : "bg-wa-in",
          first && (mine ? "rounded-tr-none" : "rounded-tl-none"),
        )}
      >
        {!mine && first ? (
          <p className={cn("text-xs font-semibold", m.role === "admin" ? "text-sky-800" : "text-brand")}>{m.role === "admin" ? t.chat.adminName : t.chat.aiName}</p>
        ) : null}
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</p>
        <p className="-mb-0.5 flex items-center justify-end gap-1 text-[11px] leading-4 text-[#667781]">
          <time dateTime={m.createdAt}>{clockTime(m.createdAt, business)}</time>
          {mine ? <CheckCheck className={cn("h-3.5 w-3.5", read && "text-wa-tick")} aria-hidden /> : null}
        </p>
      </div>
      {m.buttons.length > 0 && buttonsActive ? (
        <div className="mt-1 flex w-full max-w-[82%] gap-1">
          {m.buttons.map((b) => (
            <button
              key={b.label}
              type="button"
              onClick={() => onButton(b.text)}
              className="h-11 flex-1 rounded-lg bg-white text-sm font-semibold text-wa shadow-[0_1px_1px_rgb(60_45_20/0.14)] transition-colors hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {b.label}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}
