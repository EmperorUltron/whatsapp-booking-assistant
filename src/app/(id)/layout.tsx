import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Document } from "../document";

export const metadata: Metadata = {
  title: "Klinik Sehat Prima: demo CS WhatsApp AI, booking, dan ambil alih admin",
  description:
    "Demo CS WhatsApp berbasis AI: jawab harga dari database, booking tanpa jadwal ganda, dan admin bisa mengambil alih chat kapan saja. Semua data fiktif.",
};

export const viewport: Viewport = { themeColor: "#ffffff" };

export default function IndonesianLayout({ children }: { children: ReactNode }) {
  return <Document lang="id">{children}</Document>;
}
