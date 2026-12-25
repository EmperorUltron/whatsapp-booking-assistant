"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BusinessId } from "../businesses";
import type { BookingsPayload, Lang, RateLimitView, Snapshot, WhatsAppLink } from "../schema";

export type DemoError = "rateLimited" | "generic" | "offline" | "expired" | "conflict";
type AdminAction = "takeover" | "release" | "resolve";

interface ApiFailure {
  status: number;
}

const POLL_MS = 1800;
/** After this long without a click or key press, polling slows down so an idle tab lets the database sleep. */
const IDLE_AFTER_MS = 2 * 60_000;
const STOP_AFTER_MS = 10 * 60_000;
const IDLE_POLL_MS = 15_000;

async function request<T>(business: BusinessId, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/wa/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-wa-business": business, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) throw { status: res.status } satisfies ApiFailure;
  return (await res.json()) as T;
}

const statusOf = (err: unknown) => (typeof err === "object" && err !== null && "status" in err ? (err as ApiFailure).status : 0);

type SessionPayload = { snapshot: Snapshot; bookings: BookingsPayload; whatsapp: boolean };

// React strict mode mounts twice in development; one shared promise keeps that to one session.
const opening: Partial<Record<BusinessId, Promise<SessionPayload>>> = {};
function openSession(business: BusinessId): Promise<SessionPayload> {
  return (opening[business] ??= request<SessionPayload>(business, "session", {}).finally(() => {
    delete opening[business];
  }));
}

export function useWaDemo(business: BusinessId) {
  const api = useCallback(<T,>(path: string, body?: unknown) => request<T>(business, path, body), [business]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [bookings, setBookings] = useState<BookingsPayload>({ bookings: [], slots: [] });
  const [pending, setPending] = useState<{ text: string; afterId: number } | null>(null);
  const [rateLimit, setRateLimit] = useState<RateLimitView | null>(null);
  const [error, setError] = useState<DemoError | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<AdminAction | "reply" | "reset" | "link" | null>(null);
  const [link, setLink] = useState<WhatsAppLink | null>(null);
  const [canLink, setCanLink] = useState(false);
  const rev = useRef(-1);
  /** Bumped on reset so answers that belong to the old session are ignored. */
  const epoch = useRef(0);

  const replaceAll = useCallback((p: SessionPayload) => {
    epoch.current++;
    rev.current = p.snapshot.rev;
    setSnapshot(p.snapshot);
    setBookings(p.bookings);
    setPending(null);
    setLoadFailed(false);
    setLink(null);
    // A test number only answers phones registered at Meta, so the button stays out of sight for other visitors.
    setCanLink(p.whatsapp && new URLSearchParams(window.location.search).has("wa"));
  }, []);

  const apply = useCallback((next: Snapshot, forEpoch: number) => {
    if (forEpoch !== epoch.current || next.rev <= rev.current) return;
    rev.current = next.rev;
    setSnapshot(next);
    api<BookingsPayload>("bookings")
      .then((b) => {
        if (forEpoch === epoch.current) setBookings(b);
      })
      .catch(() => undefined);
  }, [api]);

  const load = useCallback(async () => {
    try {
      replaceAll(await openSession(business));
    } catch {
      setLoadFailed(true);
    }
  }, [business, replaceAll]);

  const recover = useCallback(
    async (err: unknown) => {
      const status = statusOf(err);
      if (status === 401) {
        await load();
        setError("expired");
      } else if (status === 429) setError("rateLimited");
      else if (status === 409) setError("conflict");
      else setError(status === 0 ? "offline" : "generic");
    },
    [load],
  );

  useEffect(() => {
    let cancelled = false;
    openSession(business)
      .then((p) => !cancelled && replaceAll(p))
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
  }, [business, replaceAll]);

  const ready = snapshot !== null;
  // Messages arrive from a phone then: the tab is watched without being clicked. Same while waiting for the code.
  const watching = Boolean(snapshot?.whatsapp) || link !== null;
  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let lastActive = Date.now();

    const tick = async () => {
      timer = undefined;
      if (stopped || document.hidden) return;
      const at = epoch.current;
      try {
        const next = await api<Snapshot | { rev: number; unchanged: true }>(`messages?rev=${Math.max(0, rev.current)}`);
        if (!("unchanged" in next)) apply(next, at);
        setError((e) => (e === "offline" ? null : e));
      } catch (err) {
        if (at === epoch.current && (statusOf(err) === 0 || statusOf(err) === 401)) await recover(err);
      }
      schedule();
    };
    const schedule = () => {
      if (stopped || document.hidden || timer) return;
      const idle = Date.now() - lastActive;
      if (idle > STOP_AFTER_MS) return;
      timer = setTimeout(tick, idle > IDLE_AFTER_MS && !watching ? IDLE_POLL_MS : POLL_MS);
    };
    const wake = () => {
      const wasIdle = Date.now() - lastActive > IDLE_AFTER_MS;
      lastActive = Date.now();
      if (wasIdle && timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule();
    };
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
        timer = undefined;
      } else {
        lastActive = Date.now();
        void tick();
      }
    };

    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [api, ready, watching, apply, recover]);

  /** Returns false when the message was not accepted, so the composer can keep the text. */
  async function send(text: string, lang: Lang, turnstileToken?: string): Promise<boolean> {
    const at = epoch.current;
    setError(null);
    setPending({ text, afterId: snapshot?.messages.at(-1)?.id ?? 0 });
    try {
      const r = await api<{ snapshot: Snapshot; rateLimit: RateLimitView }>("send", { text, lang, ...(turnstileToken ? { turnstileToken } : {}) });
      if (at === epoch.current) setRateLimit(r.rateLimit);
      apply(r.snapshot, at);
      return true;
    } catch (err) {
      if (at === epoch.current) {
        if (statusOf(err) === 429) setRateLimit((r) => (r ? { ...r, remaining: 0 } : r));
        await recover(err);
      }
      return false;
    } finally {
      if (at === epoch.current) setPending(null);
    }
  }

  async function run(kind: NonNullable<typeof busy>, fn: () => Promise<void>): Promise<boolean> {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      await recover(err);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const handoff = (action: AdminAction) =>
    run(action, async () => {
      const at = epoch.current;
      apply((await api<{ snapshot: Snapshot }>("admin/handoff", { action })).snapshot, at);
    });

  const adminReply = (text: string) =>
    run("reply", async () => {
      const at = epoch.current;
      apply((await api<{ snapshot: Snapshot }>("admin/reply", { text })).snapshot, at);
    });

  const createLink = () => run("link", async () => setLink((await api<{ link: WhatsAppLink }>("link", { action: "create" })).link));

  const unlink = () =>
    run("link", async () => {
      const at = epoch.current;
      setLink(null);
      apply((await api<{ snapshot: Snapshot }>("link", { action: "unlink" })).snapshot, at);
    });

  const reset = () =>
    run("reset", async () => {
      epoch.current++;
      replaceAll(await api<SessionPayload>("reset", {}));
    });

  return { snapshot, bookings, pending, rateLimit, error, dismissError: () => setError(null), loadFailed, retryLoad: load, busy, send, handoff, adminReply, reset, canLink, link, createLink, closeLink: () => setLink(null), unlink };
}

export type WaDemoState = ReturnType<typeof useWaDemo>;
