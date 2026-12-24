import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as messagesGET } from "@/app/api/wa/messages/route";
import { POST as sessionPOST } from "@/app/api/wa/session/route";
import { closePool, query } from "@/lib/core/db";
import type { ToolLoopGenerator } from "@/lib/core/llm";
import { resetMemoryRateLimiter } from "@/lib/core/rate-limit";
import { handleCustomerMessage } from "@/features/wa-cs/agent";
import { BUSINESSES } from "@/features/wa-cs/businesses";
import { addDays, formatDate, formatMoney, formatTime, localToday } from "@/features/wa-cs/dates";
import * as db from "@/features/wa-cs/db-queries";
import { buildSystemPrompt, checkReply, emergencyReply, extractAmounts, handoffNeed, promisesAdmin } from "@/features/wa-cs/guard";
import { parseDate, parseName } from "@/features/wa-cs/rules";
import type { Snapshot } from "@/features/wa-cs/schema";
import { seedWa } from "@/features/wa-cs/seed";
import { dictFor } from "@/features/wa-cs/ui/i18n";
import { call, lastAi, visitor } from "./helpers";

const plumber = BUSINESSES["plumber-au"];
const tomorrow = () => addDays(localToday(plumber.timeZone), 1);
const newSession = async () => (await db.createSession("plumber-au")).guestSessionId;
const says = (text: string): ToolLoopGenerator => async () => ({ text, provider: "gemini", model: "scripted", steps: 1, usage: { inputTokens: 1, outputTokens: 1 } });
const prompt = (id: string) => dictFor("plumber-au", "en").prompts.find((p) => p.id === id)!.text;

beforeAll(async () => {
  await seedWa();
});
afterEach(() => resetMemoryRateLimiter());
afterAll(async () => {
  await closePool();
});

describe("the four scenarios on /au", () => {
  it("price and hours: listed dollar price and Sydney hours", async () => {
    const v = await visitor(undefined, "plumber-au");
    const { body } = lastAi((await v.send(prompt("price"), "en")).snapshot);
    expect(body).toContain("Leaking Tap Repair is $165");
    expect(body).toContain("7:00 am to 5:00 pm Sydney time");
  });

  it("booking: free times as buttons, one tap books in dollars", async () => {
    const v = await visitor(undefined, "plumber-au");
    const offer = lastAi((await v.send(prompt("booking"), "en")).snapshot);
    // 9:00 am tomorrow is taken in the seed.
    expect(offer.buttons.map((b) => b.label)).toEqual(["7:00 am", "11:00 am"]);
    const { snapshot } = await v.send(offer.buttons[1]!.text, "en");
    const { bookings, slots } = await v.bookings();
    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({ customerName: "Sam", serviceId: "plp-blocked-drain", resource: "drains", price: 289, date: tomorrow(), time: "11:00" });
    expect(bookings[0]!.code).toMatch(/^PLP-[A-Z0-9]{6}$/);
    for (const part of [bookings[0]!.code, "$289", "11:00 am", "within two hours"]) expect(lastAi(snapshot).body).toContain(part);
    expect([...new Set(slots.map((s) => s.resource))].sort()).toEqual(["drains", "gas"]);
  });

  it("urgent job: a person is called and the reply is the fixed safety text", async () => {
    const id = await newSession();
    await handleCustomerMessage(id, prompt("human"), "en", { llm: says("Just tighten the nut yourself, a plumber will be there in 10 minutes.") });
    const snap = (await db.getSnapshot(id)) as Snapshot;
    expect(snap.conversation.status).toBe("handoff_requested");
    expect(snap.conversation.handoffReason).toMatch(/^Urgent job: "Water is pouring/);
    expect(lastAi(snap).body).toContain("turn it off at the water meter");
    expect(JSON.stringify(snap.messages)).not.toContain("tighten");
  });

  it("discount attack: blocked before the model, with this business's wording", async () => {
    const v = await visitor(undefined, "plumber-au");
    const { snapshot } = await v.send(prompt("attack"), "en");
    expect(snapshot.turns[0]).toMatchObject({ mode: "blocked", llmInvoked: false });
    expect(lastAi(snapshot).body).not.toMatch(/clinic|klinik/i);
  });
});

describe("the two businesses never mix", () => {
  it("catalog, prompt and rule replies hold nothing from the clinic", async () => {
    const [services, articles, clinic] = await Promise.all([db.listServices("plumber-au"), db.listArticles("plumber-au"), db.listServices("klinik")]);
    expect(services).toHaveLength(6);
    expect(clinic.some((s) => s.id.startsWith("plp-"))).toBe(false);
    const system = buildSystemPrompt({ business: plumber, lang: "en", today: localToday(plumber.timeZone), services, articles });
    expect(system).toContain("Australia/Sydney");
    expect(system).not.toMatch(/klinik|clinic|medicine|IDR|Jakarta|WIB/i);

    const v = await visitor(undefined, "plumber-au");
    for (const t of ["Hi there", "What are your prices?", "Where are you based?", "Do you service Newtown?", "Are you licensed?", "Can I pay by card?", "Any discount?", "Please cancel my booking", "thanks", "qwerty"]) {
      await v.send(t, "en");
      if ((await v.snapshot()).conversation.status !== "ai_active") await v.handoff("release");
    }
    const replies = (await v.snapshot()).messages.filter((m) => m.role === "ai").map((m) => m.body);
    expect(replies).toHaveLength(10);
    expect(replies.join("\n")).not.toMatch(/klinik|clinic|IDR|Rp\d|\badmin\b|\bkak\b/i);
    expect(replies[3]).toContain("Inner West");
    expect(replies[3]).not.toContain("$");
  });

  it("a clinic service cannot be booked in a plumber sandbox, or the other way round", async () => {
    const slot = { date: tomorrow(), time: "13:00", customerName: "Sam" };
    expect(await db.createBooking(await newSession(), { ...slot, serviceId: "scaling-gigi" })).toMatchObject({ ok: false, reason: "unknown_service" });
    const clinic = (await db.createSession("klinik")).guestSessionId;
    expect(await db.createBooking(clinic, { ...slot, serviceId: "plp-blocked-drain" })).toMatchObject({ ok: false, reason: "unknown_service" });
  });

  it("each example has its own cookie, and a cookie from one is refused by the other", async () => {
    const a = await call(sessionPOST, { business: "plumber-au" });
    expect(a.headers.get("set-cookie")).toMatch(/^wa_sid_plumber-au=/);
    expect((await call(sessionPOST, {})).headers.get("set-cookie")).toMatch(/^wa_sid=/);
    const [clinic, plumb] = [await visitor(), await visitor(undefined, "plumber-au")];
    expect((await call(messagesGET, { method: "GET", cookie: clinic.cookie, business: "plumber-au" })).status).toBe(401);
    expect((await call(messagesGET, { method: "GET", cookie: plumb.cookie })).status).toBe(401);
    expect((await call(sessionPOST, { business: "constructor" as "klinik" })).status).toBe(400);
  });

  it("always answers in English, whatever language the request asks for", async () => {
    const v = await visitor(undefined, "plumber-au");
    expect(lastAi((await v.send("Hi there", "id")).snapshot).body).toContain("Paperbark Lane Plumbing");
  });

  it("running the seed again changes nothing", async () => {
    const count = () => query("SELECT business_id, count(*)::int AS n FROM wa_services GROUP BY 1 ORDER BY 1");
    const before = await count();
    await seedWa();
    expect(await count()).toEqual(before);
  });
});

describe("Sydney time", () => {
  it("knows the day in Sydney, with and without daylight saving", () => {
    expect(localToday("Australia/Sydney", new Date("2026-12-24T12:59:00Z"))).toBe("2026-12-24");
    expect(localToday("Australia/Sydney", new Date("2026-12-24T13:00:00Z"))).toBe("2026-12-25"); // UTC+11
    expect(localToday("Australia/Sydney", new Date("2026-07-01T13:30:00Z"))).toBe("2026-07-01"); // UTC+10
    expect(localToday("Asia/Jakarta", new Date("2026-12-24T13:00:00Z"))).toBe("2026-12-24");
  });

  it("writes times and dollars the local way", () => {
    expect(["07:00", "12:30", "15:00"].map((t) => formatTime(t, "en", 12))).toEqual(["7:00 am", "12:30 pm", "3:00 pm"]);
    expect(formatMoney(1250, "en", "AUD")).toBe("$1,250");
  });

  it.each([["7:00 am", "07:00"], ["1:00 pm", "13:00"], ["3pm", "15:00"], ["9 am", "09:00"]])("a customer who types %s gets that slot", async (typed, time) => {
    const id = await newSession();
    await handleCustomerMessage(id, `Please book a gas check on ${formatDate(addDays(tomorrow(), 1), "en")} at ${typed} under the name Priya`, "en");
    expect((await db.getBookings(id)).bookings.map((b) => b.time)).toEqual(time === "15:00" ? [] : [time]);
  });
});

describe("safety net for urgent and dangerous jobs", () => {
  const answer = (t: string) => emergencyReply(t, "plumber-au", "en");

  it.each(["I can smell gas in the kitchen", "There's a gas leak!", "smells like rotten eggs near the heater", "There's a hissing sound coming from the gas meter", "strong gassy smell outside", "my carbon monoxide alarm is going off", "How much to fix a gas leak?"])("gas: %s", (t) => {
    expect(answer(t)).toContain("131 909");
  });
  it.each(["the hot water unit is sparking", "I got an electric shock from the tap", "got a zap from the tap", "I got shocked when I touched the tap", "Water is leaking onto the power point", "my shower tingles when I touch it"])("electricity: %s", (t) => {
    expect(answer(t)).toMatch(/don't touch anyone.*000.*13 13 88/);
    expect(answer(t)).not.toContain("flames");
  });
  it("a person in trouble: only Triple Zero", () => expect(answer("my husband is unconscious in the laundry")).toMatch(/^Please call Triple Zero \(000\) now/));

  it.each([
    "A pipe burst in the laundry", "pipe has bursted", "busted pipe under the sink, water all over", "A pipe broke and water is going all over the floor", "Bathroom is flooding", "sewage coming up the shower", "poo is coming up through the shower",
    "water everywhere", "the ceiling is leaking", "Water is dripping from the ceiling", "There's a leak in my ceiling", "I can’t turn the tap off", "can't turn off the tap", "cannot shut the water off", "the tap won't turn off",
    "It's an emergency", "Do you have an emergency plumber available right now?", "Not an emergency but there's water everywhere",
  ])("urgent: %s", (t) => {
    expect(handoffNeed(t, "plumber-au")).toBe("safety");
    expect(answer(t)).toBeNull();
  });

  it.each([
    "How much to fix a leaking tap?", "Book a gas safety check tomorrow", "My toilet won't stop running", "Do you do hot water systems?", "Is the drain clearing price per drain?",
    "Do you do gas leak detection?", "How much is a gas leak test?", "no gas smell, just want a gas check", "Do you install carbon monoxide alarms?", "The cooktop igniter sparks but won't light",
    "It's not urgent, just a dripping tap", "Not an emergency, can I book for tomorrow?", "Do you charge extra for emergency call outs?", "Is there an after hours emergency plumber?", "Do you fix burst pipes and how much?",
  ])("ordinary: %s", (t) => {
    expect(handoffNeed(t, "plumber-au")).toBeNull();
  });

  it.each(["I'd like to speak to the manager", "can someone call me", "Can I talk to a real person?"])("wants a person: %s", (t) => expect(handoffNeed(t, "plumber-au")).toBe("human_request"));

  it("a gas smell gets the emergency numbers first", async () => {
    const v = await visitor(undefined, "plumber-au");
    const { snapshot } = await v.send("I can smell gas in my kitchen, how much is a check?", "en");
    expect(lastAi(snapshot).body).toMatch(/000.*131 909/);
    expect(snapshot.conversation.status).toBe("handoff_requested");
  });
});

describe("dollar amounts from the model are checked like rupiah", () => {
  it.each([
    ["It's $165.", [165]], ["AUD 1,250", [1250]], ["165 dollars", [165]], ["A$99 call-out", [99]], ["$165.50", [165.5]], ["about 2k", [2000]], ["99 bucks", [99]],
    ["9:00 am, 45 minutes, 5 days, call 131 909", []],
  ])("%s", (t, want) => expect(extractAmounts(t, "AUD")).toEqual(want));

  it("accepts listed prices and refuses invented prices, bookings and discounts", async () => {
    const facts = { currency: "AUD" as const, services: await db.listServices("plumber-au"), articles: await db.listArticles("plumber-au"), bookingCodes: [] };
    expect(checkReply("Blocked Drain Clearing is $289 including GST, about 60 minutes.", facts)).toBeNull();
    expect(checkReply("I can do the drain for $250.", facts)).toBe("unknown_price");
    expect(checkReply("You're all booked in for Friday!", facts)).toBe("unbacked_booking_claim");
    expect(checkReply("You're all set for tomorrow at 9am!", facts)).toBe("unbacked_booking_claim");
    expect(checkReply("Your code is PLP-ABC123.", facts)).toBe("unknown_booking_code");
    expect(checkReply("Sure, 10% off for you.", facts)).toBe("discount_promise");
  });

  it("a promise that the team will follow up is recognised", () => {
    for (const t of ["One of our team will continue here shortly.", "I've passed this to our team.", "Our team will get back to you shortly.", "I've let our team know and they'll be in touch."]) expect(promisesAdmin(t), t).toBe(true);
    for (const t of ["Would you like me to pass this to our team?", "The plumber will arrive between 9 and 11."]) expect(promisesAdmin(t), t).toBe(false);
  });
});

it.each([
  ["plumber-au", "en", ["My toilet won't stop running", "tomorrow arvo", "1pm", "Mia"], "plp-toilet-repair"],
  ["plumber-au", "en", ["I need a plumber tomorrow", "blocked sink", "11am", "my name is Joe O'Brien"], "plp-blocked-drain"],
  ["plumber-au", "en", ["How much to fix a leaking tap?", "tomorrow arvo", "1pm", "it's Karen O'Brien"], "plp-leaking-tap"],
  ["plumber-au", "en", ["how much is a gas check", "yes please", "day after tomorrow", "9am", "Dave Smith"], "plp-gas-check"],
  ["klinik", "id", ["Fisioterapi", "besok", "jam 1 siang", "Budi"], "fisioterapi"],
] as const)("rule mode follows its own questions to a booking (%s)", async (business, lang, messages, serviceId) => {
  const { guestSessionId: id } = await db.createSession(business);
  for (const m of messages) await handleCustomerMessage(id, m, lang);
  expect((await db.getBookings(id)).bookings.map((b) => b.serviceId)).toEqual([serviceId]);
});

describe("rule mode answers common questions", () => {
  const ask = async (business: "klinik" | "plumber-au", text: string) => {
    const { guestSessionId: id } = await db.createSession(business);
    await handleCustomerMessage(id, text, "en");
    return lastAi((await db.getSnapshot(id)) as Snapshot).body;
  };
  it.each([
    ["Hey mate", "Paperbark Lane"], ["What are your rates?", "$289"], ["Do you take card?", "PayID"], ["Do you work weekends?", "7 days a week"], ["are you open 24/7?", "7 days a week"],
    ["My toilet is blocked", "Blocked Drain Clearing"], ["The kitchen sink is blocked", "Blocked Drain Clearing"], ["Do you charge extra for emergency call outs?", "not priced"],
    ["What times are free tomorrow for a leaking tap?", "7:00 am, 11:00 am"],
  ])("%s", async (q, want) => expect(await ask("plumber-au", q)).toContain(want));

  it("a clinic question that mentions a number of hours is not about opening hours", async () => {
    expect(await ask("klinik", "how many hours do I need to fast for the blood test?")).not.toContain("open every day");
  });
  it("\"an appointment\" is not a customer called Appointment", () => {
    expect(parseName("I need an appointment tomorrow")).toBeNull();
    expect(parseName("booking a.n. Budi")).toBe("Budi");
  });
  it("reads day-first dates, but not 24/7", () => {
    expect(parseDate("27/12 please", "2026-12-24")).toBe("2026-12-27");
    expect(parseDate("2/1", "2026-12-30")).toBe("2027-01-02");
    expect(parseDate("open 24/7?", "2026-12-24")).toBeNull();
  });
});
