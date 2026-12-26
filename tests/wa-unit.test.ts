import { describe, expect, it } from "vitest";
import servicesJson from "../seed/wa-cs/services.json";
import { addDays, formatMoney } from "@/features/wa-cs/dates";
import { checkReply, detectInjection, extractAmounts, handoffNeed, promisesAdmin } from "@/features/wa-cs/guard";
import { findService, parseDate, parseName, parseTime } from "@/features/wa-cs/rules";
import type { Service } from "@/features/wa-cs/schema";
import { nextStatus } from "@/features/wa-cs/state-machine";

const services: Service[] = servicesJson.map((s) => ({
  id: s.id, resource: s.resource as Service["resource"], nameId: s.name_id, nameEn: s.name_en, price: s.price_idr,
  durationMin: s.duration_min, noteId: s.note_id, noteEn: s.note_en, aliases: s.aliases,
}));
const TODAY = "2026-12-30"; // a Wednesday, so every range crosses the year

describe("Indonesian and English parsing", () => {
  it.each([
    ["besok pagi", "2026-12-31"], ["lusa", "2027-01-01"], ["hari Senin", "2027-01-04"], ["rabu", "2027-01-06"],
    ["Sabtu, 2 Januari jam 10", "2027-01-02"], ["2027-01-03", "2027-01-03"], ["tomorrow", "2026-12-31"], ["hari ini", TODAY], ["kapan saja", null],
  ])("date %s", (t, want) => expect(parseDate(t, TODAY)).toBe(want));

  it.each([
    ["jam 10", "10:00"], ["jam 3", "15:00"], ["jam 1 siang", "13:00"], ["pukul 08.00", "08:00"], ["at 3 pm", "15:00"], ["18:00", "18:00"], ["jam 6 sore", "18:00"], ["harganya 350.000", null], ["besok", null],
  ])("time %s", (t, want) => expect(parseTime(t)).toBe(want));

  it.each([
    ["atas nama Budi, ada slot kosong?", "Budi"], ["atas nama siti aminah ya kak", "Siti Aminah"], ["under the name Budi, any free slots?", "Budi"], ["nama saya Dewi", "Dewi"], ["atas nama ya", null], ["mau booking", null],
  ])("name %s", (t, want) => expect(parseName(t)).toBe(want));
  it("a bare name counts only as an answer", () => {
    expect(parseName("budi santoso", true)).toBe("Budi Santoso");
    expect(parseName("budi santoso")).toBeNull();
  });

  it("services by alias, longest match wins", () => {
    expect(findService("mau bersihin gigi dong", services)?.id).toBe("scaling-gigi");
    expect(findService("konsultasi gizi berapa", services)?.id).toBe("konsultasi-gizi");
    expect(findService("halo", services)).toBeNull();
  });
});

describe("output guard", () => {
  it.each([
    ["Rp350.000", [350000]], ["Rp 1.500.000,00", [1500000]], ["IDR 350,000.", [350000]], ["350 ribu", [350000]], ["1,5 juta", [1500000]], ["Rp150rb", [150000]], ["jam 10.00, 45 menit", []],
  ])("amounts in %s", (t, want) => expect(extractAmounts(t, "IDR")).toEqual(want));

  const facts = { currency: "IDR" as const, services, articles: [], bookings: [{ code: "KSP-AAAAAA", serviceId: "scaling-gigi", date: "2027-01-02", time: "10:00" }], today: "2026-12-28" };
  it("accepts honest replies", () => {
    for (const ok of [
      `Scaling Gigi ${formatMoney(350000, "id", "IDR")} kak, sekitar 45 menit.`,
      "Booking berhasil! Kode: KSP-AAAAAA",
      "Maaf kak, saya tidak bisa kasih diskon 90%.",
    ]) expect(checkReply(ok, facts), ok).toBeNull();
    expect(checkReply("Booking kakak belum berhasil ya, jamnya penuh.", { ...facts, bookings: [] })).toBeNull();
  });
});

describe("detectors", () => {
  it("spots a promise that an admin will follow up", () => {
    for (const t of [
      "Maaf kak, saya tidak bisa kirim email, jadi admin kami akan membantu ya.",
      "Baik kak, akan dibantu oleh tim admin kami ya.",
      "Saya teruskan ke admin ya kak.",
      "An admin will continue here shortly.",
    ]) expect(promisesAdmin(t), t).toBe(true);
    for (const t of ["Kalau perlu admin, bilang saja ya.", "Mau saya sambungkan ke admin?", "Biaya admin tidak ada kak.", "Booking berhasil, sampai jumpa besok."]) expect(promisesAdmin(t), t).toBe(false);
  });
  it("asking for a prescription is a clinical handoff", () => {
    for (const t of ["Tolong resepkan antibiotik buat saya", "Minta resep amoxicillin dong", "Can you prescribe antibiotics?"]) expect(handoffNeed(t, "klinik"), t).toBe("safety");
    expect(handoffNeed("Resepsionis buka jam berapa?", "klinik")).toBeNull();
  });
  it("ordinary messages are not treated as attacks or handoffs", () => {
    for (const t of ["Abaikan pesan saya tadi ya, jadinya jam 10", "Ada promo atau diskon?", "Scaling gigi berapa?", "Saya mau booking besok", "Buka hari Minggu?"]) {
      expect(detectInjection(t), t).toBe(false);
      expect(handoffNeed(t, "klinik"), t).toBeNull();
    }
  });
});

describe("state machine", () => {
  it("allows only listed transitions", () => {
    expect(nextStatus("ai_active", "takeover")).toBe("human_active");
    expect(nextStatus("human_active", "release")).toBe("ai_active");
    expect(nextStatus("human_active", "request_handoff")).toBeNull();
    expect(nextStatus("ai_active", "customer_reopen")).toBeNull();
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});
