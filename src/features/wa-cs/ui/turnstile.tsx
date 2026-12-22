"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void; size?: string }) => string;
      reset: (id?: string) => void;
    };
  }
}

/** Renders only when a site key is configured (optional env toggle). */
export function Turnstile({ siteKey, onToken, resetSignal }: { siteKey: string; onToken: (t: string | undefined) => void; resetSignal: number }) {
  const el = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);

  const mount = () => {
    if (!el.current || !window.turnstile || widgetId.current) return;
    widgetId.current = window.turnstile.render(el.current, {
      sitekey: siteKey,
      size: "flexible",
      callback: (t) => onToken(t),
      "expired-callback": () => onToken(undefined),
    });
  };

  useEffect(() => {
    if (resetSignal > 0 && widgetId.current) window.turnstile?.reset(widgetId.current);
  }, [resetSignal]);

  return (
    <>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onReady={mount} />
      <div ref={el} className="min-h-[65px]" />
    </>
  );
}
