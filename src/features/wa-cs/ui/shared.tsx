import { cn } from "@/lib/core/cn";
import type { ConversationStatus } from "../schema";

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" });
export const clockTime = (iso: string) => clock.format(new Date(iso));

export const STATUS_STYLE: Record<ConversationStatus, { pill: string; dot: string }> = {
  ai_active: { pill: "border-emerald-200 bg-emerald-50 text-emerald-900", dot: "bg-emerald-600" },
  handoff_requested: { pill: "border-amber-300 bg-amber-50 text-amber-950", dot: "bg-amber-500" },
  human_active: { pill: "border-sky-300 bg-sky-50 text-sky-950", dot: "bg-sky-600" },
  resolved: { pill: "border-line bg-canvas text-muted", dot: "bg-slate-400" },
};

export function StatusPill({ status, label, className }: { status: ConversationStatus; label: string; className?: string }) {
  const s = STATUS_STYLE[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold", s.pill, className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full", s.dot)} aria-hidden />
      {label}
    </span>
  );
}

/** The clinic's mark: a cross with a leaf cut out of it. */
export function ClinicMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <rect width="40" height="40" rx="11" fill="var(--color-brand)" />
      <path d="M16.5 9h7v7.5H31v7h-7.5V31h-7v-7.5H9v-7h7.5z" fill="#fff" />
      <path d="M24.5 15.5c.6 5-2.400 8.500-8.200 8.700-.5-5.200 2.700-8.500 8.200-8.700z" fill="#79c9a9" />
    </svg>
  );
}
