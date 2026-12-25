import type { Metadata } from "next";
import Link from "next/link";
import { AUTHOR } from "@/lib/core/author";

export const metadata: Metadata = {
  title: "Kebijakan privasi / Privacy policy | Demo CS WhatsApp AI",
  description: "Data apa yang disimpan demo ini, untuk apa, berapa lama, dan cara menghapusnya.",
};

// Keep in step with the code: SESSION_TTL_HOURS (db-queries.ts), wa_links and wa_inbound (migration.ts).
const SECTIONS: { lang: "id" | "en"; title: string; updated: string; intro: string; parts: { heading: string; items: string[] }[] }[] = [
  {
    lang: "id",
    title: "Kebijakan privasi",
    updated: "Berlaku sejak 26 Desember 2026",
    intro:
      "Klinik Sehat Prima dan Paperbark Lane Plumbing adalah usaha fiktif. Situs ini demo teknis buatan Daffa Adsya Digital, bukan layanan kesehatan atau jasa ledeng. Jangan mengirim data kesehatan, identitas asli, atau rahasia ke demo ini.",
    parts: [
      {
        heading: "Data yang disimpan",
        items: [
          "Isi chat dan booking percobaan yang dibuat di demo. Contoh tukang ledeng juga meminta alamat dan nomor telepon; pakai yang karangan saja.",
          "Kalau WhatsApp disambungkan: nomor WhatsApp atau ID pengguna WhatsApp, dan status kirim pesan. Layar demo hanya menampilkan 4 digit terakhir nomornya.",
          "Satu cookie sesi per contoh usaha supaya demo mengenali percakapan yang sama. Tidak ada cookie iklan atau analitik.",
          "Alamat IP, dipakai sebentar untuk membatasi jumlah permintaan.",
        ],
      },
      {
        heading: "Untuk apa",
        items: ["Hanya untuk menjalankan demo: membalas chat, mencatat booking percobaan, dan mencegah penyalahgunaan. Data tidak dijual dan tidak dipakai untuk iklan."],
      },
      {
        heading: "Pihak yang ikut memproses",
        items: [
          "Meta (WhatsApp) untuk mengirim dan menerima pesan WhatsApp.",
          "Google (Gemini API) untuk menyusun balasan. Isi chat dikirim ke layanan ini tanpa nomor WhatsApp pengirimnya, dan pada paket gratis Google dapat memakainya untuk meningkatkan produknya.",
          "Vercel (hosting), Neon (database), dan Upstash (pembatas permintaan).",
        ],
      },
      {
        heading: "Berapa lama dan cara menghapus",
        items: [
          "Sesi yang tidak dibuka selama 24 jam tidak bisa diakses lagi. Isinya, termasuk nomor WhatsApp, dihapus dari database saat pembersihan otomatis berikutnya.",
          "Untuk menghapus nomor WhatsApp sekarang juga, kirim PUTUS dari WhatsApp atau tekan Putuskan di demo.",
          "Untuk menghapus seluruh chat dan booking percobaan di satu contoh usaha sekarang juga, tekan tombol reset di halaman contoh itu.",
        ],
      },
      { heading: "Pengelola demo", items: [`${AUTHOR}. Selama sesi masih aktif, chat, booking percobaan, dan nomor WhatsApp bisa dihapus sendiri dengan cara di atas. Setelah itu, semuanya dihapus saat pembersihan otomatis berikutnya.`] },
    ],
  },
  {
    lang: "en",
    title: "Privacy policy",
    updated: "Effective 26 December 2026",
    intro:
      "Klinik Sehat Prima and Paperbark Lane Plumbing are fictional businesses. This site is a technical demo by Daffa Adsya Digital, not a health or plumbing service. Do not send health data, real identity details or secrets to it.",
    parts: [
      {
        heading: "What is stored",
        items: [
          "Chat messages and trial bookings made in the demo. The plumber example also asks for an address and a phone number; please make them up.",
          "If you connect WhatsApp: your WhatsApp number or WhatsApp user ID, and message delivery status. The demo only shows the last 4 digits of the number.",
          "One session cookie per example business that keeps your conversation together. No advertising or analytics cookies.",
          "Your IP address, used briefly to limit the number of requests.",
        ],
      },
      {
        heading: "What it is used for",
        items: ["Only to run the demo: answering chats, recording trial bookings and preventing abuse. Data is not sold and not used for advertising."],
      },
      {
        heading: "Who else processes it",
        items: [
          "Meta (WhatsApp) to send and receive WhatsApp messages.",
          "Google (Gemini API) to write replies. Chat text is sent to it without the sender's WhatsApp number, and on the free plan Google may use it to improve its products.",
          "Vercel (hosting), Neon (database) and Upstash (request limits).",
        ],
      },
      {
        heading: "How long, and how to delete it",
        items: [
          "A session that is not opened for 24 hours can no longer be accessed. Its contents, WhatsApp number included, are deleted from the database at the next automatic clean-up.",
          "To delete your WhatsApp number right away, send STOP on WhatsApp or press Disconnect in the demo.",
          "To delete all chats and trial bookings for one example business right away, press the reset button on its page.",
        ],
      },
      { heading: "Who runs this demo", items: [`${AUTHOR}. While your session is active, you can delete your chats, trial bookings and WhatsApp number yourself in the ways described above. After that, the next automatic clean-up deletes them.`] },
    ],
  },
];

const BACK = {
  id: [{ href: "/", label: "Kembali ke demo" }],
  en: [
    { href: "/au", label: "Back to the Sydney plumber demo" },
    { href: "/en", label: "Back to the Jakarta clinic demo" },
  ],
};

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl px-5 py-10 leading-relaxed">
      {SECTIONS.map((s) => (
        <article key={s.lang} id={s.lang} lang={s.lang} className="mt-8 border-t border-line pt-8 first-of-type:border-0 first-of-type:pt-0">
          {s.lang === "id" ? <h1 className="text-2xl font-bold">{s.title}</h1> : <h2 className="text-2xl font-bold">{s.title}</h2>}
          <p className="mt-1 text-sm text-muted">{s.updated}</p>
          <p className="mt-3 flex flex-wrap gap-x-4">
            {BACK[s.lang].map((b) => (
              <Link key={b.href} href={b.href} className="rounded font-semibold text-brand underline underline-offset-4 hover:text-brand-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
                {b.label}
              </Link>
            ))}
          </p>
          <p className="mt-4">{s.intro}</p>
          {s.parts.map((p) => (
            <section key={p.heading} className="mt-6">
              <h3 className="font-semibold">{p.heading}</h3>
              <ul className="mt-2 list-disc space-y-1.5 pl-5">
                {p.items.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
          ))}
        </article>
      ))}
    </main>
  );
}
