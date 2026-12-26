import type { Viewport } from "next";
import type { ReactNode } from "react";
import { Document } from "../document";

export const viewport: Viewport = { themeColor: "#ffffff" };

export default function EnglishLayout({ children }: { children: ReactNode }) {
  return <Document lang="en-AU">{children}</Document>;
}
