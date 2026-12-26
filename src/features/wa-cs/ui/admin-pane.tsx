"use client";

import { Bot, CheckCircle2, ChevronDown, CircleCheck, CircleX, Database, Hand, Lock, LockOpen, ScanEye, SendHorizontal } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/core/cn";
import type { Business } from "../businesses";
import { formatDate, formatMoney, formatTime } from "../dates";
import { MAX_ADMIN_REPLY_CHARS, type Delivery, type Lang, type Resource, type ToolName, type TurnView } from "../schema";
import type { Dict } from "./i18n";
import { clockTime, StatusPill } from "./shared";
import type { WaDemoState } from "./use-wa-demo";

type Tab = "inbox" | "bookings" | "trace";
type Props = { demo: WaDemoState; business: Business; t: Dict; lang: Lang };

export function AdminPane({ demo, business, t, lang }: Props) {
  const [tab, setTab] = useState<Tab>("inbox");
  const count = demo.bookings.bookings.length;
  const needsAdmin = demo.snapshot?.conversation.status === "handoff_requested";
  return (
    <section aria-label={t.panes.admin} className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 overflow-x-auto border-b border-line bg-white px-2 [scrollbar-width:none] sm:px-4">
          <TabsList className="h-12 items-end lg:h-16">
            <TabsTrigger value="inbox">
              {t.tabs.inbox}
              {needsAdmin ? <span className="h-2 w-2 rounded-full bg-amber-500" aria-label={t.status.handoff_requested} /> : null}
            </TabsTrigger>
            <TabsTrigger value="bookings">
              {t.tabs.bookings}
              {count > 0 ? (
                <span key={count} className="grid h-5 min-w-5 animate-pop place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold tabular-nums text-white">
                  {count}
                </span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="trace">{t.tabs.trace}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="inbox" className="min-h-0 flex-1 data-[state=active]:flex">
          <Inbox demo={demo} business={business} t={t} lang={lang} onSeeSchedule={() => setTab("bookings")} />
        </TabsContent>
        <TabsContent value="bookings" className="min-h-0 flex-1 overflow-y-auto">
          <BookingsTab demo={demo} business={business} t={t} lang={lang} />
        </TabsContent>
        <TabsContent value="trace" className="min-h-0 flex-1 overflow-y-auto">
          <TraceTab demo={demo} business={business} t={t} lang={lang} />
        </TabsContent>
      </Tabs>
    </section>
  );
}

// --- Inbox -------------------------------------------------------------------------

function Inbox({ demo, business, t, lang, onSeeSchedule }: Props & { onSeeSchedule: () => void }) {
  const [reply, setReply] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const conv = demo.snapshot?.conversation;
  const messages = demo.snapshot?.messages ?? [];
  const lastId = messages.at(-1)?.id ?? 0;
  const status = conv?.status ?? "ai_active";
  const human = status === "human_active";
  const started = messages.length > 0;
  const latest = demo.bookings.bookings[0];

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [lastId]);

  async function onReply(e?: FormEvent) {
    e?.preventDefault();
    const text = reply.trim();
    if (!text || !human || demo.busy) return;
    if (await demo.adminReply(text)) setReply("");
  }

  const lead = conv?.lead;
  const fields: [string, string | null | undefined][] = [
    [t.inbox.name, lead?.name],
    [t.inbox.interest, lead?.interest],
    [t.inbox.urgency, lead?.urgency ? t.inbox.urgencies[lead.urgency] : null],
    [t.inbox.preferred, lead?.preferredTime],
    ...(business.visit ? ([[t.inbox.address, lead?.address], [t.inbox.phone, lead?.phone]] as [string, string | null | undefined][]) : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden">
      <div className="order-2 flex min-h-[420px] min-w-0 flex-1 flex-col bg-white xl:order-1 xl:min-h-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-3 border-b border-line px-4 py-3 sm:px-5">
          <div className="mr-auto flex min-w-0 items-center gap-2.5">
            <h2 className="truncate text-base font-semibold">{lead?.name ?? t.inbox.visitor}</h2>
            <StatusPill status={status} label={t.status[status]} />
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {human ? (
              <Button onClick={() => void demo.handoff("release")} disabled={demo.busy !== null} className="flex-1 sm:flex-none">
                <Bot className="h-4 w-4" aria-hidden />
                {t.inbox.release}
              </Button>
            ) : (
              <Button onClick={() => void demo.handoff("takeover")} disabled={!started || demo.busy !== null} className="flex-1 sm:flex-none">
                <Hand className="h-4 w-4" aria-hidden />
                {t.inbox.takeover}
              </Button>
            )}
            <Button variant="outline" onClick={() => void demo.handoff("resolve")} disabled={!started || status === "resolved" || demo.busy !== null} className="flex-1 sm:flex-none">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {t.inbox.resolve}
            </Button>
          </div>
        </div>

        {latest ? (
          <div key={latest.code} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 text-sm [animation:var(--animate-flash)] sm:px-5">
            <span className="font-semibold text-brand-deep">{t.inbox.newBooking(latest.code)}</span>
            <span className="text-muted">
              {latest.customerName}, {lang === "id" ? latest.serviceNameId : latest.serviceNameEn}, {formatDate(latest.date, lang, "short")} {formatTime(latest.time, lang, business.clock)}
            </span>
            <button type="button" onClick={onSeeSchedule} className="ml-auto rounded text-sm font-semibold text-brand underline underline-offset-4 hover:text-brand-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
              {t.inbox.seeSchedule}
            </button>
          </div>
        ) : null}

        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          {!started ? <p className="mx-auto mt-10 max-w-xs text-center text-sm leading-relaxed text-muted">{t.inbox.noMessages}</p> : null}
          <ol className="space-y-3">
            {messages.map((m) =>
              m.role === "system" ? (
                <li key={m.id} className="flex items-center gap-3 text-xs font-medium text-muted">
                  <span className="h-px flex-1 bg-line" />
                  <span className="max-w-[75%] text-center">{m.event ? t.events[m.event] : m.body}</span>
                  <span className="h-px flex-1 bg-line" />
                </li>
              ) : (
                <li key={m.id} className="grid grid-cols-[1fr_auto] gap-x-3 text-sm leading-relaxed">
                  <p className={cn("text-xs font-semibold", m.role === "customer" ? "text-ink" : m.role === "admin" ? "text-sky-800" : "text-brand")}>
                    {m.role === "customer" ? (lead?.name ?? t.inbox.visitor) : m.role === "admin" ? t.chat.adminName : t.chat.aiName}
                  </p>
                  <time className="text-xs tabular-nums text-muted" dateTime={m.createdAt}>
                    {clockTime(m.createdAt, business)}
                  </time>
                  <p className="col-span-2 max-w-prose whitespace-pre-wrap text-[#2b3936] [overflow-wrap:anywhere]">{m.body}</p>
                  {m.delivery ? <DeliveryNote delivery={m.delivery} t={t} /> : null}
                </li>
              ),
            )}
          </ol>
        </div>

        <form onSubmit={(e) => void onReply(e)} className="shrink-0 border-t border-line p-3 sm:px-5">
          {human ? <p className="mb-2 text-xs font-medium text-sky-900">{t.inbox.aiPaused}</p> : null}
          <div className="flex items-end gap-2">
            <label htmlFor="admin-reply" className="sr-only">
              {t.inbox.replyPlaceholder}
            </label>
            <textarea
              id="admin-reply"
              rows={1}
              value={reply}
              disabled={!human}
              maxLength={MAX_ADMIN_REPLY_CHARS}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void onReply();
                }
              }}
              placeholder={human ? t.inbox.replyPlaceholder : t.inbox.replyLocked}
              className="block max-h-28 min-h-11 flex-1 resize-none rounded-md border border-line bg-white px-3 py-2.5 text-base leading-6 [field-sizing:content] placeholder:text-[#6f7d79] focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25 disabled:bg-canvas sm:text-sm sm:leading-6"
            />
            <Button type="submit" disabled={!human || reply.trim() === "" || demo.busy !== null} className="h-11">
              <SendHorizontal className="h-4 w-4" aria-hidden />
              {t.inbox.replySend}
            </Button>
          </div>
        </form>
      </div>

      <aside aria-label={t.inbox.lead} className="order-1 shrink-0 border-b border-line p-4 sm:p-5 xl:order-2 xl:w-72 xl:overflow-y-auto xl:border-b-0 xl:border-l">
        <h3 className="text-sm font-semibold">{t.inbox.lead}</h3>
        <div className="mt-3">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-muted">{t.inbox.score}</span>
            <span className="text-2xl font-bold tabular-nums tracking-tight">
              {lead?.score ?? 0}
              <span className="text-sm font-medium text-muted">/100</span>
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="meter" aria-label={t.inbox.score} aria-valuemin={0} aria-valuemax={100} aria-valuenow={lead?.score ?? 0}>
            <div className="h-full origin-left rounded-full bg-brand transition-transform duration-500" style={{ transform: `scaleX(${(lead?.score ?? 0) / 100})` }} />
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 xl:grid-cols-1">
          {fields.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className={cn("mt-0.5 text-sm [overflow-wrap:anywhere]", v ? "font-semibold" : "text-muted")}>{v ?? t.inbox.unknown}</dd>
            </div>
          ))}
        </dl>
        {conv?.handoffReason ? (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <p className="text-xs font-semibold text-amber-950">{t.inbox.reason}</p>
            <p className="mt-1 text-sm leading-snug text-amber-950 [overflow-wrap:anywhere]">{conv.handoffReason}</p>
          </div>
        ) : null}
      </aside>
    </div>
  );
}

/** Meta's error codes, turned into something an admin can act on. */
const FAILURE: Record<number, keyof Dict["whatsapp"]["failure"]> = { 131030: "not_allowed", 131047: "window", 190: "token" };

function DeliveryNote({ delivery: d, t }: { delivery: Delivery; t: Dict }) {
  const failed = d.status === "failed";
  return (
    <p className={cn("col-span-2 text-xs", failed ? "font-semibold text-red-700" : "text-muted")}>
      {t.whatsapp.delivery[d.status]}
      {failed ? `: ${t.whatsapp.failure[FAILURE[d.errorCode ?? 0] ?? "other"]}` : null}
    </p>
  );
}

// --- Bookings ------------------------------------------------------------------------

function BookingsTab({ demo, business, t, lang }: Props) {
  const { bookings, slots } = demo.bookings;
  const [chosen, setChosen] = useState<Resource | null>(null);
  const resource = chosen ?? bookings[0]?.resource ?? business.resources[0];
  const dates = [...new Set(slots.map((s) => s.date))];
  const b = t.bookings;

  return (
    <div className="space-y-6 p-4 sm:p-5">
      <section aria-labelledby="bk-title">
        <h2 id="bk-title" className="text-base font-semibold">
          {b.title}
        </h2>
        {bookings.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-[#c9d2ce] bg-white p-5 text-sm leading-relaxed text-muted">{b.empty}</p>
        ) : (
          <>
          {/* A phone is too narrow for the table: it would hide the time of the booking. */}
          <ul className="mt-3 space-y-2 md:hidden">
            {bookings.map((x) => (
              <li key={x.code} className="animate-flash rounded-lg border border-line bg-white p-4 text-sm leading-relaxed">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[13px] font-semibold">{x.code}</span>
                  <Badge variant="success">{b.confirmed}</Badge>
                </div>
                <p className="mt-2 font-semibold">
                  {formatDate(x.date, lang, "short")}, {formatTime(x.time, lang, business.clock)}
                </p>
                <p>
                  {lang === "id" ? x.serviceNameId : x.serviceNameEn}, {formatMoney(x.price, lang, business.currency)}
                </p>
                <p className="text-muted [overflow-wrap:anywhere]">{[x.customerName, x.address].filter(Boolean).join(", ")}</p>
                {x.phone ? <p className="whitespace-nowrap text-muted">{x.phone}</p> : null}
              </li>
            ))}
          </ul>
          <div className="mt-3 hidden overflow-x-auto rounded-lg border border-line bg-white md:block">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-muted">
                  {[b.code, b.customer, b.service, b.when, ...(business.visit ? [b.where] : []), b.price, b.state].map((h) => (
                    <th key={h} scope="col" className={cn("px-4 py-2.5 font-medium", h === b.price && "text-right")}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {bookings.map((x) => (
                  <tr key={x.code} className="animate-flash">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-[13px] font-semibold">{x.code}</td>
                    <td className="px-4 py-3">{x.customerName}</td>
                    <td className="px-4 py-3">{lang === "id" ? x.serviceNameId : x.serviceNameEn}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      {formatDate(x.date, lang, "short")}, {formatTime(x.time, lang, business.clock)}
                    </td>
                    {business.visit ? (
                      <td className="px-4 py-3">
                        {x.address}
                        <span className="block whitespace-nowrap text-muted">{x.phone}</span>
                      </td>
                    ) : null}
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{formatMoney(x.price, lang, business.currency)}</td>
                    <td className="px-4 py-3">
                      <Badge variant="success">{b.confirmed}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      <section aria-labelledby="slot-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="slot-title" className="text-base font-semibold">
            {b.slots}
          </h2>
          <Segmented
            label={b.slots}
            value={resource}
            onChange={setChosen}
            className="max-w-full overflow-x-auto"
            options={business.resources.map((r) => ({ value: r, label: b.resources[r] ?? r }))}
          />
        </div>
        <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white p-2 sm:p-3">
          <table className="w-full table-fixed border-separate border-spacing-1 text-center text-xs">
            <thead>
              <tr>
                <th className={business.clock === 12 ? "w-[62px]" : "w-10 sm:w-14"} />
                {dates.map((d) => (
                  <th key={d} scope="col" className="pb-1.5 font-semibold">
                    {formatDate(d, lang, "short")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {business.slotTimes.map((time) => (
                <tr key={time}>
                  <th scope="row" className="whitespace-nowrap pr-1 text-right font-medium tabular-nums text-muted">
                    {formatTime(time, lang, business.clock)}
                  </th>
                  {dates.map((date) => {
                    const slot = slots.find((s) => s.resource === resource && s.date === date && s.time === time);
                    const mine = bookings.find((x) => x.date === date && x.time === time && x.resource === resource);
                    return (
                      <td
                        key={date}
                        className={cn(
                          "h-9 rounded-md font-medium",
                          mine ? "animate-pop bg-brand font-semibold text-white" : slot?.available ? "bg-brand-soft text-brand-deep" : "bg-[#eceeec] text-[#66736f]",
                        )}
                        title={mine ? mine.code : undefined}
                      >
                        {mine ? mine.customerName.split(" ")[0] : slot ? (slot.available ? b.free : b.full) : ""}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// --- Trace ---------------------------------------------------------------------------

function TraceTab({ demo, business, t, lang }: Props) {
  const turns = demo.snapshot?.turns ?? [];
  const last = turns[0];
  const locked = demo.snapshot?.conversation.status === "human_active";
  const tr = t.trace;
  const providerName = (x: TurnView) => (x.provider === "gemini" ? (x.fallbackReason ? "Gemini fallback" : "Gemini") : x.provider === "groq" ? "Groq fallback" : x.mode === "llm" ? x.provider : null);

  const seconds = (ms: number) => `${ms < 100 ? "< " : ""}${(Math.max(ms, 100) / 1000).toLocaleString(lang === "id" ? "id-ID" : "en-AU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${lang === "id" ? "detik" : "s"}`;

  const stats: [string, string][] = [
    [tr.provider, last ? (providerName(last) ?? tr.modes[last.mode]) : tr.none],
    [tr.latency, last ? seconds(last.latencyMs) : tr.none],
    [tr.tokens, last?.mode === "llm" ? `${last.tokensIn} / ${last.tokensOut}` : "0 / 0"],
    [tr.rate, demo.rateLimit ? `${demo.rateLimit.remaining}/${demo.rateLimit.limit}` : tr.none],
  ];

  return (
    <div className="space-y-6 p-4 sm:p-5">
      <section aria-labelledby="g-title">
        <h2 id="g-title" className="text-base font-semibold">
          {tr.guards}
        </h2>
        <ul className="mt-3 flex flex-wrap gap-2 text-[13px]">
          <li className={cn("inline-flex min-h-9 items-center gap-2 rounded-md border px-3 py-1 font-medium", locked ? "border-sky-300 bg-sky-50 text-sky-950" : "border-line bg-white")} data-testid="ai-lock">
            {locked ? <Lock className="h-4 w-4" aria-hidden /> : <LockOpen className="h-4 w-4 text-muted" aria-hidden />}
            {tr.aiLock}: {locked ? tr.yes : tr.no}
          </li>
          <li className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-white px-3 py-1 font-medium">
            <ScanEye className="h-4 w-4 text-muted" aria-hidden />
            {tr.scope}
            <code className="font-mono text-xs font-normal text-muted">guest_session_id {demo.snapshot ? `${demo.snapshot.sessionLabel}…` : ""}</code>
          </li>
          <li className="inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-white px-3 py-1 font-medium">
            <Database className="h-4 w-4 text-muted" aria-hidden />
            {tr.antiDouble}
            <code className="font-mono text-xs font-normal text-muted">SQL UNIQUE</code>
          </li>
        </ul>
      </section>

      <section aria-labelledby="l-title">
        <h2 id="l-title" className="text-base font-semibold">
          {tr.lastTurn}
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">
          {stats.map(([k, v]) => (
            <div key={k} className="bg-white px-4 py-3">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="r-title">
        <h2 id="r-title" className="text-base font-semibold">
          {tr.recent}
        </h2>
        {turns.length === 0 ? <p className="mt-3 rounded-lg border border-dashed border-[#c9d2ce] bg-white p-5 text-sm text-muted">{tr.empty}</p> : null}
        <ol className="mt-3 space-y-3">
          {turns.map((x) => (
            <li key={x.id} className="rounded-lg border border-line bg-white">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-sm">
                <time className="tabular-nums text-muted" dateTime={x.createdAt}>
                  {clockTime(x.createdAt, business)}
                </time>
                <span className="font-semibold">{x.mode === "llm" ? `${providerName(x)} (${x.model})` : tr.modes[x.mode]}</span>
                {x.guard !== "none" ? <Badge variant={x.guard === "injection_blocked" ? "danger" : "info"}>{tr.guardLabels[x.guard]}</Badge> : null}
                {x.fallbackReason ? <Badge variant="warning">{(x.mode === "rules" ? tr.aiDown : tr.fallback)(x.fallbackReason)}</Badge> : null}
                <span className="ml-auto tabular-nums text-muted">{seconds(x.latencyMs)}</span>
              </div>
              {x.tools.length === 0 ? (
                <p className="border-t border-line px-4 py-2.5 text-sm text-muted">{tr.noTools}</p>
              ) : (
                <ul className="divide-y divide-line border-t border-line">
                  {x.tools.map((tool, i) => (
                    <li key={i}>
                      <details className="group">
                        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-4 py-2 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand [&::-webkit-details-marker]:hidden">
                          {tool.ok ? <CircleCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-label="ok" /> : <CircleX className="h-4 w-4 shrink-0 text-rose-700" aria-label="failed" />}
                          <span className="min-w-0 text-sm font-medium">
                            {tool.tool in tr.tools ? tr.tools[tool.tool as ToolName] : tool.tool} <code className="font-mono text-xs font-normal text-muted [overflow-wrap:anywhere]">{tool.tool}</code>
                          </span>
                          <span className="ml-auto whitespace-nowrap text-xs tabular-nums text-muted">{tool.durationMs} ms</span>
                          <ChevronDown className="h-4 w-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
                        </summary>
                        <div className="grid gap-3 px-4 pb-3.5 pt-1 lg:grid-cols-2">
                          <Json label={tr.args} value={tool.args} />
                          <Json label={tr.result} value={tool.result} />
                        </div>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs text-muted">{label}</p>
      <pre className="max-h-64 overflow-auto rounded-md bg-[#14211f] p-3 font-mono text-xs leading-relaxed text-[#cfe9df]">{JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}
