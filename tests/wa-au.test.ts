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
import { parseDate, parseName, parseTime } from "@/features/wa-cs/rules";
import type { Snapshot } from "@/features/wa-cs/schema";
import { seedWa } from "@/features/wa-cs/seed";
import { dictFor } from "@/features/wa-cs/ui/i18n";
import { call, customerOf, lastAi, visitor } from "./helpers";

const plumber = BUSINESSES["plumber-au"];
const tomorrow = () => addDays(localToday(plumber.timeZone), 1);
/** A customer whose address and number are known, so these tests are about names and times only. See wa-visit.test.ts. */
const newSession = async () => (await customerOf("plumber-au")).guestSessionId;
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

  it.each(["I can smell gas in the kitchen", "There's a gas leak!", "smells like rotten eggs near the heater", "There's a hissing sound coming from the gas meter", "strong gassy smell outside", "my carbon monoxide alarm is going off", "How much to fix a gas leak?",
    "do you guys come out, i smell gas and its urgent", "Is there someone available, I smell gas and it's an emergency", "Is there anyone there, gas leak, emergency", "Do you test for gas leaks? I can smell it in the kitchen", "do you check for gas leaks, my kitchen stinks",
    "I smell gas and the heater is sparking", "strong gas smell and there are sparks from the power point", "I hit a gas pipe with a shovel", "We smelt gas last night", "There's a strong smell of LPG", "my carbon monoxide alarm says 80ppm", "I cant turn the gas off", "I get headaches when the heater is on",
    "My gas water heater is leaking and I feel dizzy", "The gas hot water system is leaking, we can all smell it", "gas is coming out of the pipe", "house is full of gas", "we are sick from the gas", "the kids got sick after we turned the gas heater on", "my wife is sick, I think it's the gas heater", "my whole family is sick and the gas heater is on", "gas fumes in the garage", "my head hurts whenever the gas heater runs", "we've all been ill since we turned the gas heater on", "I'm ill and I think it's the gas heater", "I'm ill just being near the gas heater", "we're all ill, could it be the gas heater?", "my wife was ill after using the gas stove", "gas pipe came off the wall and it's hissing", "the gas heater is making us sick",
  ])("gas: %s", (t) => {
    expect(answer(t)).toContain("131 909");
  });
  it.each(["the hot water unit is sparking", "I got an electric shock from the tap", "got a zap from the tap", "I got shocked when I touched the tap", "Water is leaking onto the power point", "my shower tingles when I touch it", "water is getting into the power outlet", "water is coming out of the light switch", "water is leaking onto the switch", "got zapped by the dishwasher"])("electricity: %s", (t) => {
    expect(answer(t)).toMatch(/don't touch anyone.*000.*13 13 88/);
    expect(answer(t)).not.toContain("flames");
  });
  it.each(["my husband is unconscious in the laundry", "he isn’t breathing", "he isnt breathing", "she stopped breathing", "I can't breathe", "my dad has collapsed", "I burnt my hand badly on the hot water", "my son collapsed", "she's not responding"])("a person in trouble: %s", (t) =>
    expect(answer(t)).toMatch(/^Please call Triple Zero \(000\) now/));
  it.each(["The cooktop is sparking and there's a fire", "hot water unit is on fire", "smoke is coming out of the heater", "I smell gas and the wall is on fire", "there is smoke in the laundry", "smoke from the hot water system", "burning smell from the power point", "kitchen fire", "flames from the hot water system", "I can see flames", "flames going up the wall", "orange flames from the heater", "there's flames out of the heater", "the heater started to smoke", "the outlet is starting to smoke", "the water heater exploded", "there are flames blowing out of the gas heater", "flames blowing out of the heater", "flames blowing out under the gas heater", "There's a flame blowing out of my gas heater", "a flame is blowing out, it's huge", "flame blowing out the front of my hot water system", "The flame is blowing out the back of the cooktop", "the hot water unit has blown up", "there are flames blowing out everywhere from the heater", "the pipe on the gas heater exploded", "the hot water tank just blew up", "something exploded in the laundry", "the boiler exploded", "my heater caught alight", "flames won't go out", "flames out the back of the heater", "electrical fire", "gas explosion", "Fire!", "my house is burning"])("fire: %s", (t) => expect(answer(t)).toMatch(/^Get everyone out now/));

  it.each([
    "A pipe burst in the laundry", "pipe has bursted", "busted pipe under the sink, water all over", "A pipe broke and water is going all over the floor", "Bathroom is flooding", "sewage coming up the shower", "poo is coming up through the shower",
    "water everywhere", "the ceiling is leaking", "Water is dripping from the ceiling", "There's a leak in my ceiling", "I can’t turn the tap off", "can't turn off the tap", "cannot shut the water off", "the tap won't turn off",
    "It's an emergency", "Do you have an emergency plumber available right now?", "Not an emergency but there's water everywhere",
    "How much for an emergency plumber, my kitchen is flooding", "is there a plumber free my pipe burst", "how much to fix a burst pipe, its flooding my house", "do you have a plumber available my toilet is overflowing",
    "Is there someone who can come, sewage is in my shower", "Do you do emergency jobs? My bathroom is flooding", "cant turn the water off", "tap wont turn off", "I can't stop the water", "Can you fix a burst pipe?", "sewer is backing up", "the flexi hose blew up and there's water everywhere", "the pipe exploded under the sink", "the pipe under my bathroom sink just exploded", "the toilet exploded and water is everywhere", "the sink exploded with water", "washing machine exploded, water all over the laundry",
  ])("urgent: %s", (t) => {
    expect(handoffNeed(t, "plumber-au")).toBe("safety");
    expect(answer(t)).toBeNull();
  });

  it.each([
    "How much to fix a leaking tap?", "Book a gas safety check tomorrow", "My toilet won't stop running", "Do you do hot water systems?", "Is the drain clearing price per drain?",
    "Do you do gas leak detection?", "How much is a gas leak test?", "no gas smell, just want a gas check", "Do you install carbon monoxide alarms?", "The cooktop igniter sparks but won't light",
    "It's not urgent, just a dripping tap", "Not an emergency, can I book for tomorrow?", "Do you charge extra for emergency call outs?", "Is there an after hours emergency plumber?", "Do you fix burst pipes and how much?",
    "Hi, do you do gas leak checks? What's the price?", "how do you check for gas leaks?", "do you test for gas leaks?", "What does a gas leak smell like?", "I need a sewer inspection", "My gas heater is broken",
    "call me Dave", "just call me Dave", "will the plumber call me before arriving?", "Do you service gas fires?", "Do you check smoke alarms?", "We have gas hot water and want to switch to electric", "My tap is leaking, can we switch to Friday", "where is the hot water switch", "I'm sick of my gas heater not working",
    "My hot water heater is broken and I'm sick of cold showers", "can the plumber not smoke in the house", "we had a house fire last year and need new pipes", "I won't wake up before 9, book 11am", "The pilot flame keeps going out", "The flame keeps going out", "The flame keeps going out on my hot water unit, can I book a service?", "ill turn the gas heater off before you come", "the flame goes out when I turn the tap on", "the water is light brown", "my water bill blew up this quarter", "my gas bill blew up", "prices have exploded", "my water usage exploded this quarter", "the pilot is alight but no hot water", "ill take the gas heater service tomorrow", "ill book the gas check for tomorrow", "When is the gas fitter coming?",
  ])("ordinary: %s", (t) => {
    expect(handoffNeed(t, "plumber-au")).toBeNull();
  });

  it.each(["I'd like to speak to the manager", "can someone call me", "call me please", "Please call me back", "put me through to a manager", "I need someone to call me", "would you call me please", "real person please", "I want to speak to a manager", "Can I talk to a real person?"])("wants a person: %s", (t) => expect(handoffNeed(t, "plumber-au")).toBe("human_request"));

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
    const facts = { currency: "AUD" as const, services: await db.listServices("plumber-au"), articles: await db.listArticles("plumber-au"), bookings: [], today: "2026-12-28" };
    expect(checkReply("Blocked Drain Clearing is $289 including GST, about 60 minutes.", facts)).toBeNull();
    expect(checkReply("I can do the drain for $250.", facts)).toBe("unknown_price");
    expect(checkReply("You're all booked in for Friday!", facts)).toBe("unbacked_booking_claim");
    expect(checkReply("You're all set for tomorrow at 9am!", facts)).toBe("unbacked_booking_claim");
    expect(checkReply("Your code is PLP-ABC123.", facts)).toBe("unknown_booking_code");
    expect(checkReply("Sure, 10% off for you.", facts)).toBe("discount_promise");
  });

  it("no article promises a follow-up that nobody was asked for", async () => {
    for (const a of await db.listArticles("plumber-au")) expect(promisesAdmin(a.bodyEn), a.id).toBe(false);
  });

  it("a promise that the team will follow up is recognised", () => {
    for (const t of ["One of our team will continue here shortly.", "I've passed this to our team.", "Our team will get back to you shortly.", "I've let our team know and they'll be in touch.", "I'll check with the team and get back to you.", "Someone from our team will let you know.", "Someone will call you back.", "Someone will call you before 5 pm today.", "A plumber will call you shortly.", "Someone will give you a call shortly.", "One of our plumbers will call you back soon.", "Our team will reach out to you.", "You'll hear from us shortly.", "Our plumber will be in touch.", "I've sent this through to the team.", "I'll find out and let you know.", "I've notified a team member.", "We’ll get back to you shortly."]) expect(promisesAdmin(t), t).toBe(true);
    for (const t of ["Would you like me to pass this to our team?", "The plumber will arrive between 9 and 11.", "The plumber will call you before arriving.", "The plumber will give you a call before arriving.", "I'll let you know the free times once you pick a day."]) expect(promisesAdmin(t), t).toBe(false);
  });
});

it.each([
  ["plumber-au", "en", ["My toilet won't stop running", "tomorrow arvo", "1pm", "Mia", "yes"], "plp-toilet-repair"],
  ["plumber-au", "en", ["I need a plumber tomorrow", "blocked sink", "11am", "my name is Joe O'Brien"], "plp-blocked-drain"],
  ["plumber-au", "en", ["How much to fix a leaking tap?", "tomorrow arvo", "1pm", "it's Karen O'Brien"], "plp-leaking-tap"],
  ["plumber-au", "en", ["how much is a gas check", "yes please", "day after tomorrow", "9am", "Dave Smith"], "plp-gas-check"],
  ["plumber-au", "en", ["Leaking tap please", "tomorrow", "1pm", "yes", "call me Dave"], "plp-leaking-tap"],
  ["klinik", "id", ["Booking scaling gigi besok jam 1 siang an Budi"], "scaling-gigi"],
  ["klinik", "id", ["Fisioterapi", "besok", "jam 1 siang", "Budi", "ya"], "fisioterapi"],
] as const)("rule mode follows its own questions to a booking (%s)", async (business, lang, messages, serviceId) => {
  const { guestSessionId: id } = await customerOf(business);
  for (const m of messages) await handleCustomerMessage(id, m, lang);
  expect((await db.getBookings(id)).bookings.map((b) => b.serviceId)).toEqual([serviceId]);
});

describe("rule mode answers common questions", () => {
  const ask = async (business: "klinik" | "plumber-au", text: string) => {
    const { guestSessionId: id } = await customerOf(business);
    await handleCustomerMessage(id, text, "en");
    return lastAi((await db.getSnapshot(id)) as Snapshot).body;
  };
  it.each([
    ["Hey mate", "Paperbark Lane"], ["What are your rates?", "$289"], ["Do you take card?", "PayID"], ["Do you work weekends?", "7 days a week"], ["are you open 24/7?", "7 days a week"],
    ["My toilet is blocked", "Blocked Drain Clearing"], ["The kitchen sink is blocked", "Blocked Drain Clearing"], ["my toilet’s blocked", "Blocked Drain Clearing"], ["the toilet is completely blocked", "Blocked Drain Clearing"], ["the toilet won't flush, it's not blocked", "Toilet Repair"], ["blocked loo", "Blocked Drain Clearing"], ["dunny is blocked", "Blocked Drain Clearing"],
    ["G’day mate", "Paperbark Lane"], ["Do you take cards?", "PayID"], ["do you work saturday?", "7 days a week"], ["hours?", "7 days a week"], ["what are your opening times", "7 days a week"],
    ["Can you come to unit 3/12 Smith St Newtown tomorrow for a blocked drain", "Free Blocked Drain Clearing times"], ["Do you charge extra for emergency call outs?", "not priced"],
    ["What times are free tomorrow for a leaking tap?", "7:00 am, 11:00 am"],
  ])("%s", async (q, want) => expect(await ask("plumber-au", q)).toContain(want));

  it.each([
    ["klinik", "id", "Scaling gigi berapa?", ["ok makasih", "ya nanti saya kabari"], /^Sama-sama/],
    ["plumber-au", "en", "How much to fix a leaking tap?", ["ok thanks", "sure, I'll think about it", "please don't bother"], /^No worries/],
  ] as const)("a polite close is not a yes to booking (%s)", async (business, lang, question, closings, want) => {
    for (const closing of closings) {
      const { guestSessionId: id } = await customerOf(business);
      await handleCustomerMessage(id, question, lang);
      await handleCustomerMessage(id, closing, lang);
      expect(lastAi((await db.getSnapshot(id)) as Snapshot).body, closing).toMatch(want);
    }
  });

  it.each([
    ["plumber-au", "en", ["Leaking tap tomorrow", "1pm"], ["no thanks", "ok thanks", "not sure yet", "let me think about it", "sorry changed my mind", "yep that works", "nah", "forget it", "too expensive", "leave it", "stop", "hold on", "sounds good", "perfect", "Great", "book it", "hello", "Friday", "another time", "doesn't matter", "yes mate", "blocked sink", "whatever you reckon", "thank you", "Thank You", "no worries", "correct", "Hot Water", "After Christmas", "It's TBC", "MAYBE LATER", "Skip It"]],
    ["klinik", "id", ["Scaling gigi besok", "jam 1 siang"], ["nanti dulu ya", "ok makasih", "tidak jadi", "oke", "siap", "ga usah", "lain kali", "kemahalan"]],
  ] as const)("only a name books, when a name was asked for (%s)", async (business, lang, start, refusals) => {
    for (const refusal of refusals) {
      const { guestSessionId: id } = await customerOf(business);
      for (const m of [...start, refusal]) await handleCustomerMessage(id, m, lang);
      expect((await db.getBookings(id)).bookings, refusal).toEqual([]);
    }
  });

  it("an unclear name is read back, and can be corrected", async () => {
    const id = await newSession();
    const say = async (m: string) => {
      await handleCustomerMessage(id, m, "en");
      return lastAi((await db.getSnapshot(id)) as Snapshot).body;
    };
    await say("Leaking tap tomorrow");
    await say("1pm");
    expect(await say("dan")).toContain('Leaking Tap Repair, ');
    expect((await db.getLead(id)).name).toBeNull();
    expect(await say("no, it's Karen")).toContain("You're booked, Karen!");
    expect((await db.getBookings(id)).bookings.map((b) => [b.customerName, b.time])).toEqual([["Karen", "13:00"]]);
  });

  it.each([
    ["plumber-au", "en", ["Leaking tap tomorrow", "1pm", "dave"], ["yes", "Yes please", "ok thanks", "correct", "that's right", "yes, book it", "yes the name is correct", "Yes, Dave", "yep that works", "yes that's my name", "yes that is correct", "yes 👍", "yes, my name is Dave", "yes it is", "Yes, please go ahead and book"], "Dave"],
    ["plumber-au", "en", ["Leaking tap tomorrow", "1pm", "dave"], ["ok it's Karen", "please change it to Karen", "please use Karen", "no, my name is Karen", "yes but the name is Karen"], "Karen"],
    ["plumber-au", "en", ["Leaking tap tomorrow", "1pm", "dave"], ["ok let me ask my wife first", "ok wait", "ok hang on", "please wait a minute", "ok but I need to ask my landlord", "okay I'll confirm later", "thanks", "no", "the name is wrong", "the name’s wrong", "No, the name is not right", "the name is not Dave", "my name is Karen, please don’t book it yet", "It's Karen, but let me check with my husband first",
      "Karen Jones, but hold on a sec", "my name is Karen, I want to think about it",       "Dave is the wrong name", "Dave is not my name", "Dave, sorry I mean Karen", "Dave, actually no", "Dave please hold off", "the name is incorrect", "the name is spelt wrong", "the name is a typo", "the name is actually Karen",
      "my name is Karen, I'll confirm later", "It's Karen, actually no", "Karen Smith, one sec", "It's Karen, I'm not ready", "It's Karen, please hold", "It's Karen, before you book, what's the price?"], null],
    ["klinik", "id", ["Scaling gigi besok", "jam 1 siang", "budi"], ["ya", "ya makasih", "iya kak, terima kasih", "betul", "sip", "ya, namanya sudah benar"], "Budi"],
    ["klinik", "id", ["Scaling gigi besok", "jam 1 siang", "budi"], ["mau tanya dulu ke suami", "ya sebentar", "ya tunggu", "ya bukan Budi tapi Karen", "bukan, karen", "salah", "namanya salah", "namanya bukan Budi", "atas nama Sari, tapi saya tanya suami dulu ya", "atas nama Sari Dewi, eh gak jadi", "Budi is wrong", "Budi, eh maksudnya Sari", "Budi, sebentar ya", "namanya keliru", "atas nama Sari, ntar dulu", "atas nama Sari, konfirmasi besok ya"], null],
    ["klinik", "id", ["Scaling gigi besok", "jam 1 siang", "budi"], ["mau ganti nama jadi Karen", "namanya Karen", "bukan, atas nama Karen"], "Karen"],
  ] as const)("only a plain yes confirms the name that was read back (%s)", async (business, lang, start, replies, booked) => {
    for (const reply of replies) {
      const { guestSessionId: id } = await customerOf(business);
      for (const m of [...start, reply]) await handleCustomerMessage(id, m, lang);
      expect((await db.getBookings(id)).bookings.map((b) => b.customerName), reply).toEqual(booked ? [booked] : []);
    }
  });

  it.each([
    ["plumber-au", "Leaking tap tomorrow at 1pm, my name is Karen, don't lock it in yet"],
    ["plumber-au", "Can you hold 1pm tomorrow for a leaking tap? Name is Karen. I'll confirm later"],
    ["plumber-au", "Hi, I'm thinking about booking a blocked drain tomorrow at 1pm, name is Karen, not sure yet"],
    ["klinik", "Dental scaling tomorrow at 1pm, name is Karen, I'll let you know"],
    ["klinik", "Is there a slot tomorrow at 13:00 for dental scaling? My name is Karen"],
  ] as const)("a first message without a clear request to book is not booked (%s: %s)", async (business, text) => {
    const { guestSessionId: id } = await customerOf(business);
    await handleCustomerMessage(id, text, "en");
    expect((await db.getBookings(id)).bookings).toEqual([]);
  });

  const offer = prompt("booking");
  it.each(["7am is too early", "11am is too late", "11am doesn't suit", "I can’t do 11am", "not 7am", "7am won't work", "I'm busy at 11am", "neither, 11am clashes", "is 1pm available?", "what about 1pm?", "anything after 11am?", "11am or 7am, which is better?", "maybe 11am, need to check", "I'll check if 11am works"])(
    "a doubt or question about an offered time does not book it: %s",
    async (text) => {
      const id = await newSession();
      for (const m of [offer, text]) await handleCustomerMessage(id, m, "en");
      expect((await db.getBookings(id)).bookings).toEqual([]);
    },
  );
  it.each(["11am", "11am please", "I'll take 11am", "11:00 am works for me", "yes, 11am", "let's do 11am thanks", "11"])("a plain choice of an offered time books it: %s", async (text) => {
    const id = await newSession();
    for (const m of [offer, text]) await handleCustomerMessage(id, m, "en");
    expect((await db.getBookings(id)).bookings.map((b) => [b.customerName, b.time])).toEqual([["Sam", "11:00"]]);
  });
  it("a refused time is left out of the next offer", async () => {
    const id = await newSession();
    for (const m of [offer, "7am is too early"]) await handleCustomerMessage(id, m, "en");
    const { body, buttons } = lastAi((await db.getSnapshot(id)) as Snapshot);
    expect(body).toContain("11:00 am");
    expect(body).not.toContain("7:00 am");
    expect(buttons.map((b) => b.label)).not.toContain("7:00 am");
  });

  it.each([
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "7am is too early", "11", "Dave Smith"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "I can't do 1pm", "11", "it's karen", "yes"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow at 9am", "11", "Dave Smith"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "1pm", "dave", "11am is better", "yes"], "11:00"],
    ["klinik", "id", ["Mau booking scaling gigi besok", "jam 8 kepagian", "13", "Budi Santoso"], "13:00"],
    ["klinik", "en", ["Can I book dental scaling tomorrow", "10am doesn't suit me", "13", "Anna Lee"], "13:00"],
    ["plumber-au", "en", ["My hot water is not working, can I book a service tomorrow at 1pm? Name is Dave", "yes"], "13:00"],
    ["plumber-au", "en", ["Toilet not flushing, book tomorrow at 11am, name is Karen", "yes"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "I'm busy in the morning, 1pm please", "Dave Smith"], "13:00"],
    ["plumber-au", "en", ["Can I book a blocked drain tomorrow, name is Sam", "I can't make 7am, can you book me in at 11am?", "yes"], "11:00"],
    ["plumber-au", "en", ["Can I book a blocked drain tomorrow", "7am is too early, book me in at 11am please", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow at 7am", "make it 11", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow at 7am", "that's too early", "11", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow at 7am", "actually can we do 11", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "11 please", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "7 is too early for me", "11 works", "Sam Jones"], "11:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "7am's no good for me", "1", "Sam Jones"], "13:00"],
    ["plumber-au", "en", ["Can I book a leaking tap tomorrow", "11am", "dave", "no 1pm", "yes"], "13:00"],
    ["klinik", "en", ["Hi, I'm after dental scaling tomorrow. 8am is too early for me, can you book me at 10am? My name is Anna", "yes"], "10:00"],
    ["klinik", "en", ["can I book dental scaling tomorrow, my name is Anna", "8am won't work, please book at 1pm", "yes"], "13:00"],
    ["klinik", "id", ["mau booking scaling gigi besok, atas nama Budi", "jam 8 kepagian, booking jam 10 aja", "ya"], "10:00"],
    ["klinik", "en", ["I'm not feeling great, can I book a general consultation tomorrow at 10:00, my name is Anna", "yes"], "10:00"],
  ] as const)("the time that was agreed is the time that is booked (%s, %s: %s)", async (business, lang, messages, time) => {
    const { guestSessionId: id } = await customerOf(business);
    for (const m of messages) await handleCustomerMessage(id, m, lang);
    expect((await db.getBookings(id)).bookings.map((b) => b.time)).toEqual([time]);
  });
  it.each(["book a leaking tap tomorrow, I can't be home at 7am, name is Mia", "Can I book a leaking tap tomorrow at 7am or 11am? Name is Mia", "please book a leaking tap tomorrow, name is Mia, not at 7am"])("no single agreed time, no booking: %s", async (text) => {
    const id = await newSession();
    await handleCustomerMessage(id, text, "en");
    expect((await db.getBookings(id)).bookings).toEqual([]);
  });

  // Wording for "not that time" never ends, so free text is read back and the refused time is not what is read.
  const sam = "Can I book a leaking tap tomorrow, name is Sam";
  it.each([
    "I can't make it at 7am, can you book me in at 11?", "I can't make it at 7am, book 11 instead", "I can't make the 7am, can you book me in at 11?", "I can't do the 7am, please book 11",
    "I'm not available at 7am, please book me in for 11", "I'm unavailable at 7am, book me in at 11 please", "I'm working at 7am, can you book me in at 11?", "7am isn't possible, can you book the 11 o'clock?",
    "7am is not possible, book 11 please", "7am doesnt suit, can you book me in at 11?", "I cant make 7am, can you book me in at 11?", "7am is really too early, can you book me in at 11?",
    "Instead of 7am, book me in for 11am", "I can't make 7am can you book me in at 11am", "please don't book 7am, book 11am",
    "I can't do 7am so 11am please", "I'm busy at 7am so 11am please", "7am is too early so I'll take 11am", "7am is too early and 11am would be perfect", "7am is too early 11am is better", "how about 11",
    "11am as I'm working in the afternoon", "11am would be great if you're not too busy", "can we do 11am if that's not a problem", "can't you do 11am?", "11am because I'm busy at 7am", "I'd like 11am and I can't do 7am", "I'm free at 11am and busy at 7am", "make it 11am not 7am", "I said 11am not 7am",
  ])("a refused time is never booked, and the other one is read back: %s", async (text) => {
    const id = await newSession();
    for (const m of [sam, text]) await handleCustomerMessage(id, m, "en");
    const snap = (await db.getSnapshot(id)) as Snapshot;
    expect((await db.getBookings(id)).bookings).toEqual([]);
    expect(lastAi(snap).body).toMatch(/^Just checking.* at 11:00 am, under the name "Sam"/);
    await handleCustomerMessage(id, "yes", "en");
    expect((await db.getBookings(id)).bookings.map((b) => b.time)).toEqual(["11:00"]);
  });
  it.each([
    ...["I can't do 7am or 11am", "7am and 11am don't work for me", "7 and 11 don't work", "both 7am and 11am are bad for me", "I can't do 7am and 11am on that day", "7am and 11am are too early", "7am, 11am don't work for me", "neither 7am nor 11am works"].map((t) => [sam, t, ["7:00 am", "11:00 am"]] as const),
    ["Can I book a leaking tap tomorrow, 7am and 11am don't work for me, name is Sam", null, ["7:00 am", "11:00 am"]], [sam, "I can't make it at 7am", ["7:00 am"]], [sam, "7am is bad for me, please book a later one", ["7:00 am"]],
    ["Can you book a leaking tap tomorrow, I can't do 7am or 11am, name is Sam", null, ["7:00 am", "11:00 am"]], ["Can I book a leaking tap tomorrow? I can't make it at 7am. My name is Sam", null, ["7:00 am"]],
    ["Can you book a leaking tap tomorrow, any time except 7am, name is Sam", null, ["7:00 am"]], ["Can you book a leaking tap tomorrow, I'm not available at 7am, name is Sam", null, ["7:00 am"]],
  ] as const)("refused times are left out of the offer: %s / %s", async (first, second, gone) => {
    const id = await newSession();
    for (const m of second ? [first, second] : [first]) await handleCustomerMessage(id, m, "en");
    const { body } = lastAi((await db.getSnapshot(id)) as Snapshot);
    expect((await db.getBookings(id)).bookings).toEqual([]);
    expect(body).toContain("1:00 pm");
    for (const t of gone) expect(body.replaceAll("11:00 am", t === "7:00 am" ? "" : "11:00 am")).not.toContain(t);
  });
  it.each(["I can't make the 8am, can you book me in at 10?", "I'm not available for 8am, please book me at 10", "8am isn't possible, can you book me in at 10?", "I cant make 8am, can you book me in at 10?", "8am is hard for me, please book me at 10"])("the clinic does not book a refused time: %s", async (text) => {
    const { guestSessionId: id } = await db.createSession("klinik");
    for (const m of ["Can I book dental scaling tomorrow, name is Sam", text, "yes"]) await handleCustomerMessage(id, m, "en");
    expect((await db.getBookings(id)).bookings.map((b) => b.time)).toEqual(["10:00"]);
  });
  it.each([
    ["plumber-au", "en", "Please book a leaking tap tomorrow at 11am under the name Sam", 1], ["plumber-au", "en", "Hi, can I book a leaking tap tomorrow at 11am, my name is Sam Jones", 1], ["plumber-au", "en", "Can I book a leaking tap tomorrow at 11am if it rains, name is Sam", 0],
    ["plumber-au", "en", "11am is a nightmare, book a leaking tap tomorrow, name is Sam", 0], ["klinik", "id", "Mau booking scaling gigi besok jam 10 atas nama Budi", 1], ["klinik", "id", "Mau booking scaling gigi besok jam 10 kalau suami setuju, atas nama Budi", 0],
    ...["name is Sam but not sure", "my name is Sam but I'm not sure", "name is Sam but call first", "my name is Sam or maybe later", "name is Sam only if cheap", "my name is Sam if that's ok", "name is Sam unless it rains", "name is Sam pending confirmation", "name is TBC", "my name is Sam Pending"].map((n) => ["plumber-au", "en", `Can I book a leaking tap tomorrow at 11am, ${n}`, 0] as const),
    ...["kalau suami setuju", "tapi belum pasti", "jangan dulu ya", "asal murah"].map((n) => ["klinik", "id", `Mau booking scaling gigi besok jam 10 atas nama Budi ${n}`, 0] as const),
    ["klinik", "id", "Booking scaling gigi besok jam 10 atas nama Siti Nur'aini ya kak", 1], ["plumber-au", "en", "Can I book a leaking tap tomorrow at 11pm, name is Sam", 0],
  ] as const)("one message books only when it holds nothing but the request (%s, %s: %s)", async (business, lang, text, n) => {
    const { guestSessionId: id } = await customerOf(business);
    await handleCustomerMessage(id, text, lang);
    expect((await db.getBookings(id)).bookings).toHaveLength(n);
  });

  it.each([
    ["plumber-au", "en", sam, "7:00 am", "11:00 am", ["I can't do 7am", "7am is too early", "I'm busy at 7am", "7am won't work for me", "not 7am", "7am clashes with work", "I've got a meeting at 7am so I can't"], ["11am is better", "11am please", "can you book me in at 11am", "I'd like 11am", "I can do 11am", "make it 11am", "I want 11am", "can we do 11am", "let's go with 11am", "11am instead"], [", ", " so ", " and ", " "]],
    ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", "08.00", "10.00", ["jam 8 gak bisa", "jam 8 kepagian", "jangan jam 8", "gak bisa jam 8", "bukan jam 8", "jam 8 saya kerja jadi gak bisa"], ["jam 10 aja", "booking jam 10 aja", "bisa jam 10", "mau jam 10", "saya pilih jam 10", "maunya jam 10", "jam 10 lebih cocok"], [", ", " jadi ", " dan ", " "]],
  ] as const)("any mix of a refused and a wanted time never proposes the first or hides the second (%s)", async (business, lang, first, refused, wanted, noes, yeses, joins) => {
    const wrong: string[] = [];
    for (const no of noes) for (const yes of yeses) for (const join of joins) for (const text of [no + join + yes, yes + join + no]) {
      const { guestSessionId: id } = await customerOf(business);
      for (const m of [first, text]) await handleCustomerMessage(id, m, lang);
      const { body } = lastAi((await db.getSnapshot(id)) as Snapshot);
      const booked = (await db.getBookings(id)).bookings.length > 0;
      if (booked || !body.includes(wanted) || (/Just checking|Saya cek dulu/.test(body) && body.includes(refused))) wrong.push(`${text} => ${body}`);
    }
    expect(wrong).toEqual([]);
  }, 30_000);

  it.each([
    ...["I'm busy until 11am", "I'm at work until 11am, anything after that?", "I can't do anything other than 11am", "I can't come any earlier than 11am", "is 11am not available?"].map((t) => ["plumber-au", "en", sam, t, ["7:00 am", "11:00 am", "1:00 pm"]] as const),
    ...["saya gak bisa sebelum jam 10", "sibuk sampai jam 10 kak", "gak bisa selain jam 10", "gak bisa jam 10?"].map((t) => ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", t, ["08.00", "10.00", "13.00"]] as const),
  ] as const)("an unclear no gets every free time (%s, %s: %s / %s)", async (business, lang, first, text, times) => {
    const { guestSessionId: id } = await customerOf(business);
    for (const m of [first, text]) await handleCustomerMessage(id, m, lang);
    const { body } = lastAi((await db.getSnapshot(id)) as Snapshot);
    for (const t of times) expect(body).toContain(t);
  });
  it.each([
    ["plumber-au", "en", sam, "tomorrow isn't great in the morning, 1pm?", "at 1:00 pm"], ["plumber-au", "en", sam, "tomorrow not too early please", "11:00 am"], ["plumber-au", "en", sam, "tomorrow doesn't work at 7am, 11am is fine", "11:00 am"], ["plumber-au", "en", sam, "I can't do tomorrow morning, afternoon is fine", ": 1:00 pm"],
    ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", "besok gak bisa jam 8, jam 10 aja", "jam 10.00"], ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", "besok gak bisa pagi, jam 13 aja", "jam 13.00"], ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", "besok gak ada yang sore kak", "13.00"],
  ] as const)("a no about part of a day keeps the day (%s, %s: %s / %s)", async (business, lang, first, text, reply) => {
    const { guestSessionId: id } = await customerOf(business);
    for (const m of [first, text]) await handleCustomerMessage(id, m, lang);
    const { body } = lastAi((await db.getSnapshot(id)) as Snapshot);
    expect(body).toContain(reply);
    expect(body).toContain(formatDate(addDays(localToday(BUSINESSES[business].timeZone), 1), lang));
  });
  it.each([["plumber-au", "en", sam, "I can't do tomorrow", "which day"], ["plumber-au", "en", sam, "tomorrow doesn't work for me", "which day"], ["klinik", "id", "Mau booking scaling gigi besok atas nama Budi", "besok gak bisa", "untuk hari apa"]] as const)("a refused day asks for another one (%s, %s: %s / %s)", async (business, lang, first, text, reply) => {
    const { guestSessionId: id } = await customerOf(business);
    for (const m of [first, text]) await handleCustomerMessage(id, m, lang);
    expect(lastAi((await db.getSnapshot(id)) as Snapshot).body).toContain(reply);
  });

  it.each(["bisa jam 10 gak kak?", "ada jam 10 gak?", "jam 10 masih available gak?", "jam 8 gak bisa jam 10 aja", "jam 8 terlalu pagi jam 10 aja kak", "jam 10 aja soalnya jam 8 kepagian", "jam 10 aja karena siang sibuk"])("the clinic answers about the time that was asked for: %s", async (text) => {
    const { guestSessionId: id } = await db.createSession("klinik");
    for (const m of ["Mau booking scaling gigi besok", text]) await handleCustomerMessage(id, m, "id");
    expect(lastAi((await db.getSnapshot(id)) as Snapshot).body).toContain("Jam 10.00 masih kosong");
  });
  it.each(["I can't make tomorrow, what about the day after tomorrow", "not tomorrow, the day after tomorrow please"])("a refused day is not offered: %s", async (text) => {
    const id = await newSession();
    for (const m of ["Can I book a leaking tap tomorrow", text]) await handleCustomerMessage(id, m, "en");
    expect(lastAi((await db.getSnapshot(id)) as Snapshot).body).toContain(formatDate(addDays(tomorrow(), 1), "en"));
  });

  it("refusing the only listed time does not claim the day is full", async () => {
    const id = await newSession();
    for (const m of ["Can I book a leaking tap tomorrow afternoon, name is Sam", "1pm doesn't suit"]) await handleCustomerMessage(id, m, "en");
    const { body } = lastAi((await db.getSnapshot(id)) as Snapshot);
    expect(body).toContain("7:00 am, 11:00 am");
    expect(body).not.toContain("fully booked");
  });
  it("a long run of numbers is answered at once", async () => {
    const id = await newSession();
    await handleCustomerMessage(id, "Can I book a leaking tap tomorrow", "en");
    const started = Date.now();
    for (const t of ["1 ".repeat(190) + "x", "11.30 ".repeat(60) + "x", "ok ".repeat(120) + "x", "! ".repeat(190) + "x"]) await handleCustomerMessage(id, t, "en");
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it("the clinic books a plain choice in Indonesian, and not a doubt", async () => {
    for (const [text, n] of [["jam 10 aja kak", 1], ["jam 8 kepagian", 0], ["jam 10 bisa?", 0]] as const) {
      const { guestSessionId: id } = await db.createSession("klinik");
      for (const m of ["Mau booking scaling gigi besok atas nama Budi", text]) await handleCustomerMessage(id, m, "id");
      expect((await db.getBookings(id)).bookings, text).toHaveLength(n);
    }
  });
  it.each(["I won't book a leaking tap tomorrow at 1pm, name is Karen", "I might book a leaking tap tomorrow at 1pm, name is Karen", "Do I need an appointment for a leaking tap tomorrow at 1pm? Name is Karen"])("not a request to book: %s", async (text) => {
    const id = await newSession();
    await handleCustomerMessage(id, text, "en");
    expect((await db.getBookings(id)).bookings).toEqual([]);
  });

  it("a condition in the same message as every detail is read back, not booked", async () => {
    const id = await newSession();
    await handleCustomerMessage(id, "Leaking tap tomorrow at 1pm, my name is Karen, but don't book it yet", "en");
    expect((await db.getBookings(id)).bookings).toEqual([]);
    expect(lastAi((await db.getSnapshot(id)) as Snapshot).body).toContain('under the name "Karen", at 12 Paperbark Lane, Newtown, phone 0491 570 006?');
    await handleCustomerMessage(id, "yes", "en");
    expect((await db.getBookings(id)).bookings.map((b) => b.customerName)).toEqual(["Karen"]);
  });

  it.each(["I'm at 11 The Esplanade, my tap is leaking, can someone come tomorrow? My name is Al Smith", "Please book a blocked drain for tomorrow at 7 Forbes St Newtown, name is Dave", "Blocked drain at 11 Isabella St, can you come tomorrow? My name is Al Smith", "Please book a blocked drain for tomorrow at 7 Smith St Newtown, name is Dave", "Leaking tap at 1/45 Smith St Marrickville, can you come tomorrow? My name is Karen", "I'm at 4/27 George Street, my tap is leaking. Can someone come tomorrow? Name is Al Smith", "Please book a leaking tap tomorrow at 7 Smith, name is Dave"])(
    "a house number is not a time: %s",
    async (text) => {
      const id = await newSession();
      await handleCustomerMessage(id, text, "en");
      expect((await db.getBookings(id)).bookings).toEqual([]);
      expect(lastAi((await db.getSnapshot(id)) as Snapshot).body).toContain("7:00 am");
    },
  );
  it("still reads a bare hour", () => {
    for (const t of ["tomorrow at 9", "at 9 please", "at 9 tomorrow", "at 9 on Friday", "tomorrow at 9, name is Budi", "come at 9?", "at 9 my tap is leaking", "at 9 instead", "at 9 besok", "at 9 - my name is Ayu"]) expect(parseTime(t), t).toBe("09:00");
    for (const t of ["at 1 please", "at 1 tomorrow?", "at 1."]) expect(parseTime(t), t).toBe("13:00");
  });

  it("a clinic question that mentions a number of hours is not about opening hours", async () => {
    expect(await ask("klinik", "how many hours do I need to fast for the blood test?")).not.toContain("open every day");
  });
  it("\"an appointment\" is not a customer called Appointment", () => {
    expect(parseName("I need an appointment tomorrow")).toBeNull();
    expect(parseName("booking a.n. Budi")).toBe("Budi");
    expect(parseName("booking an Budi", false, "id")).toBe("Budi");
  });
  it("reads a name out of a short answer", () => {
    expect(parseName("My name’s Karen", true)).toBe("Karen");
    expect(parseName("I’m Dave from Newtown", true)).toBe("Dave");
    for (const t of ["yes", "yes please", "how long does it take"]) expect(parseName(t, true), t).toBeNull();
    for (const [t, want] of [["put it under Dave Smith", "Dave Smith"], ["ok, Dave", "Dave"], ["Dave, thanks", "Dave"], ["Linh Do", "Linh Do"], ["It's for Mary Jane O'Brien", "Mary Jane O'Brien"]] as const) expect(parseName(t, true), t).toBe(want);
  });
  it("reads day-first dates, but not 24/7", () => {
    expect(parseDate("27/12 please", "2026-12-24")).toBe("2026-12-27");
    expect(parseDate("2/1", "2026-12-30")).toBe("2027-01-02");
    for (const t of ["book tap 27/12 near King Street", "27/12 at Smith Street"]) expect(parseDate(t, "2026-12-24"), t).toBe("2026-12-27");
    for (const t of ["open 24/7?", "1/2 inch tap", "unit 3/12 Smith St", "3/12 Smith St Newtown"]) expect(parseDate(t, "2026-12-24"), t).toBeNull();
  });
});
