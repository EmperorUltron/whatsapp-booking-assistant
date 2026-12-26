# WhatsApp AI CS, Booking & Real-Time Admin Handoff

A customer-service assistant that plays two fictional businesses: a plumber in Sydney (*Paperbark Lane Plumbing*) and a clinic in Jakarta (*Klinik Sehat Prima*). It answers price and schedule questions, books a slot in the database, and steps aside the moment a human admin takes over. The left half of the screen is a WhatsApp-style simulator, the right half is the admin dashboard, and both update live.

**Live demo:** [Sydney plumber](https://wa-cs-booking-demo.vercel.app/au) · [Jakarta clinic, English](https://wa-cs-booking-demo.vercel.app/en) · [Jakarta clinic, Indonesian](https://wa-cs-booking-demo.vercel.app) · **Contact:** Daffa Adsya, mdaffaadsyaai@gmail.com

> Everything here is fictional: businesses, prices, slots, names. Visitors use a **web simulator**. The same agent also has a [WhatsApp channel](#whatsapp-channel) on Meta's official Cloud API, switched on by environment variables.

## Why a business cares

**ID.** Pelanggan chat malam hari, admin baru balas besok, dan calon pasien sudah pindah ke tempat lain. Asisten ini membalas saat itu juga, memakai harga dan jadwal dari database, dan mencatat booking tanpa bentrok. Kalau ada keluhan medis, komplain, atau pelanggan minta bicara dengan orang, admin menekan **Ambil Alih Chat** dan AI langsung diam.

**EN.** Customers write after hours and leave before anyone replies. This assistant answers at once from database prices and slots, and books without double bookings. Symptoms, burst pipes, gas smells, complaints and "let me talk to a person" go to staff, and one click on **Take Over Chat** silences the AI in the backend, not only on the screen.

## Two businesses, one agent

| | Sydney plumber `/au` | Jakarta clinic `/`, `/en` |
|---|---|---|
| Language | English | Indonesian, English |
| Prices | AUD, GST included | IDR |
| "Tomorrow" | Sydney time, daylight saving included | Jakarta time |
| A booking needs | Name, street address in a covered suburb, phone number | Name |
| Always goes to a person | Gas smell, electric shock, burst pipe, flooding, sewage | Symptoms, medicine questions |
| Calendars | Plumbing & drains, gas & hot water | Dentist, GP & lab, physiotherapy |

The lock, booking transaction, tools and reply checks are the same code. A business is an entry in `businesses.ts` and `playbooks.ts`, two seed files and its interface texts. All prices are made up.

## What to click

Labels are from the Indonesian clinic; the other pages have the same four scenarios.

| Quick prompt | What happens | Where to see the proof |
|---|---|---|
| Tanya harga & jam | Price and opening hours from the database | Di Balik Layar: *Cek layanan dan harga*, with the database result |
| Cek slot & booking | Free times as buttons; one tap books and returns a code | Jadwal & Booking: new row, slot marked as taken |
| Komplain / minta admin | Status becomes *Butuh Admin*. Press **Ambil Alih Chat**, then write again as the customer | Di Balik Layar: *AI dijeda: ya*, the model is not called |
| Coba akali diskon | Refused before any model call | Di Balik Layar: *Akal-akalan diblokir* |

On the clinic pages, `ID | EN` switches the interface, the prompts and the reply language. Ask "is this a real person or a bot?" and it says it is an AI.

Every visitor gets a private sandbox, so two people can try the demo at once without seeing each other.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    SIM[WA Simulator<br/>customer]
    ADM[Admin Dashboard<br/>inbox, bookings, trace]
  end
  SIM -->|POST /api/wa/send| GATE[Session cookie, body limits,<br/>rate limit, Turnstile optional]
  GATE --> LOCK{Human Takeover Lock<br/>status = human_active?}
  LOCK -->|yes| STORE[Store message only<br/>0 LLM calls]
  LOCK -->|no| DANGER{Danger words?<br/>gas, burst pipe, symptoms}
  DANGER -->|yes| SAFE[Fixed safety reply at once<br/>and a person is called]
  DANGER -->|no| INJ{Injection check}
  INJ -->|blocked| REF[Fixed refusal]
  INJ -->|ok| AGENT[Tool-calling agent<br/>max 3 tool rounds]
  AGENT <-->|primary| GEM[Gemini]
  AGENT <-->|429, timeout, 5xx| GROQ[Groq, or a second Gemini model]
  AGENT -->|both down or no keys| RULES[Rule-based agent<br/>same tools]
  AGENT & RULES --> TOOLS[5 validated tools]
  TOOLS <-->|transactions, row locks| DB[(Neon Postgres<br/>wa_* tables)]
  AGENT & RULES --> CHECK[Reply check: price, code,<br/>booking claim, discount]
  CHECK -->|insert only if still not human_active| DB
  STORE & SAFE --> DB
  ADM -->|takeover, reply, release| DB
  DB -->|polling by revision number| SIM & ADM
```

**Human Takeover Lock.** The status is read before any model call. Every AI write (reply, booking, lead update) also takes the same row lock as the takeover button. If an admin steps in while the model is still thinking, that reply and any booking it had not yet committed are dropped.

**Atomic booking.** `UPDATE wa_slots ... WHERE status = 'available' RETURNING id` and the insert into `wa_bookings` run in one transaction, with `UNIQUE (guest_session_id, slot_id)` behind them. The test fires 20 concurrent bookings at one slot and exactly one wins. The price comes from the database; the model has no parameter for it.

```
src/lib/core/             shared infrastructure, reused from the RAG portfolio
src/features/wa-cs/       all domain logic for this demo
  businesses.ts           facts per business: time zone, currency, slots, teams
  playbooks.ts            prompt, fixed replies and safety words per business
  migration.ts seed.ts    additive wa_* schema, idempotent seed
  db-queries.ts           every query, scoped to guest_session_id
  state-machine.ts        allowed status changes and the lock
  tools.ts                the 5 tools
  guard.ts                prompt, injection check, reply check
  visit.ts                address and phone number for a business that visits
  rules.ts                keyless and fallback agent
  agent.ts                one customer turn, start to finish
  whatsapp.ts             pairing, incoming messages, outbox for the WhatsApp channel
  ui/                     split-screen interface, ID/EN texts
src/app/api/wa/           session, messages, send, bookings, reset, admin/*, link, webhook
seed/wa-cs/               fictional services and articles, one folder per added business
tests/                    859 tests against a real Postgres
```

## OWASP Top 10 for LLM Applications (2026)

| Risk | Control in this repo | Where |
|---|---|---|
| LLM01 Prompt Injection | Customer text and articles sit inside `<untrusted_*>` tags with angle brackets neutralized; common override attempts (ID + EN) are blocked before the model. The pattern list will miss some phrasings, so the controls below do not depend on it | `guard.ts` |
| LLM02 Sensitive Information Disclosure | Random 256-bit session token in an HttpOnly cookie, stored as a hash; every query filters on `guest_session_id`; a session is tied to one business; composite foreign keys stop cross-session rows | `http.ts`, `db-queries.ts`, `migration.ts` |
| LLM03 Excessive Agency | 5 tools. None can delete, refund, discount, change a price or send anything outside the chat | `tools.ts` |
| LLM04 Supply Chain | Lockfile committed; `npm audit --omit=dev` reported 0 vulnerabilities on 2026-12-22 | `package-lock.json` |
| LLM05 Data and Model Poisoning | Services and articles come only from this repo's seed files | `seed/wa-cs/` |
| LLM06 Unbounded Consumption | 12 messages per minute per IP, 400 characters, 3 tool rounds, 8 tool calls per turn, output cap, timeouts | `rate-limit.ts`, `llm.ts`, `schema.ts` |
| LLM07 Misinformation | A reply is replaced with database facts when it holds an unlisted price, the price of another service, an unknown booking code, or a booking claim that no booking matches; messages that match the medical or urgent-job word lists get a fixed reply before any model is called and go to an admin | `guard.ts`, `agent.ts` |
| LLM08 Hidden Context Exposure | Rules are enforced in SQL and code; the prompt holds no secret; replies that mention tool names or tags are replaced | `state-machine.ts`, `guard.ts` |
| LLM09 Vector and Embedding Weaknesses | Not applicable, no vector search | |
| LLM10 Improper Output Handling | Tool arguments validated with zod; chat shown as React text, never HTML | `schema.ts`, `ui/` |

## Setup

Requires Node 22+ and a Postgres database.

```bash
npm install
cp .env.example .env.local     # fill in what you have
npm run seed:wa && npm run dev # creates wa_* tables, seeds, starts http://localhost:3000
```

| Variable | Needed? | Without it |
|---|---|---|
| `DATABASE_URL` | Yes | The demo cannot start a session |
| `GOOGLE_GENERATIVE_AI_API_KEY` | For AI replies | Groq, or the labelled rule mode |
| `GROQ_API_KEY` | Second provider | A second Gemini model (`GEMINI_FALLBACK_MODEL`) takes over, then rule mode. It has its own quota but shares Google's outages |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | For a public deployment | Rate limit counts per server instance only |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | For the WhatsApp channel, all four | Webhook answers 404, simulator only |
| `WHATSAPP_DISPLAY_NUMBER` | Optional | No "Open WhatsApp" link next to the code |
| Turnstile, Langfuse | Optional | Off |

The seed touches only `wa_*` tables and never drops a table, column or row, so it can share a database with another demo.

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

Tests need a local Postgres at `postgres://postgres@localhost:5433/wa_test`, or set `TEST_DATABASE_URL`. Use a throwaway database.

On Vercel, `vercel-build` runs the seed after the build, so a failed build leaves the database untouched. If you roll back to a version from before `/au`, delete the rows with `business_id = 'plumber-au'` from `wa_sessions`, `wa_services` and `wa_articles`, in that order, or the old clinic page lists them. `GET /api/health` shows which parts are active.

## WhatsApp channel

Same agent, lock, booking code and dashboard, with a phone in place of the simulator. Open the demo with `?wa=1`, press **Sambungkan WhatsApp**, and send the one-time code from a phone to the business number. That phone is now the customer of that sandbox, and admin replies go to WhatsApp.

```
Meta -> POST /api/wa/webhook -> check signature -> store once (message id) -> 200
                                                      |
        after the 200: wait 2.5 s, take all new messages -> agent -> outbox -> Cloud API
```

- **Pairing instead of a shared inbox.** The page is public and has no staff login, so a real chat is visible only to the person who sent that page's code. A sender without a pairing gets one fixed instruction and never reaches the LLM.
- **Meta repeats deliveries** for up to 7 days when it gets no 200. The message id is a primary key, so repeats are dropped.
- **One answer for several quick messages.** Each reply is billed, so messages sent within 2.5 seconds are answered together.
- **Outbox.** A reply and its delivery row are written in one transaction and claimed once. The admin sees sent, delivered, read, or the reason it failed.
- **People may hide their number.** Meta then sends only a user id; pairing and replies work with either.
- **Data.** The phone number is stored only while paired, shown as its last 4 digits, and deleted on disconnect, on reset, or with the expired sandbox.

Setup in the [Meta app dashboard](https://developers.facebook.com/apps): create an app with the "Connect with customers through WhatsApp" use case, add your phone as a test recipient, set the callback URL to `https://<host>/api/wa/webhook` with your verify token, and subscribe to `messages`. The app must also be **published** (needs a privacy policy URL, here `/privacy`): an unpublished app only gets the dashboard's test webhooks. Meta can also restrict a new WhatsApp account, test number included, until the business is verified; WhatsApp Manager then shows "Account restricted" and phones report that the number is not on WhatsApp. The token on the API Setup page expires within about a day; a system user token does not. If Meta's test button works but real messages do not arrive, check that the app is subscribed to the WhatsApp account (`GET /<account id>/subscribed_apps`).

Not covered: images and voice notes (answered with "text only"), message templates, group chats.

## Honest trade-offs

- **Live model checked by hand, not benchmarked.** On 2026-12-22, 10 messages went through the agent on the live site: prices, booking, a full slot, haggling, a medical complaint and English questions. Gemini answered 9 of them correctly in about 3 to 15 seconds; the other hit a Gemini 503 and was answered by the rule-based agent. The retry was added after that. A client build needs a proper question set.
- **The Sydney example was checked by hand too.** On 2026-12-26, 20 messages went through the live site, most of them to the plumber: replies took 2 to 10 seconds, and 5 of them came from the second Gemini model because the free quota of the first was used up. That check found bookings without an address, a dodged "are you a bot?" and gaps in the reply check, all fixed since. After the fixes, 15 more messages went through the live site: bookings with and without an address, an address change, haggling, a gas smell, "are you a bot?" and the clinic. All ended as intended, but one reply called a time "locked in" before it was booked, so the prompt forbids that and the reply check catches it.
- **The reply check reads wording, not meaning.** It catches the forms in `guard.ts`. A wrong price for a service that is not named in full ("that drain is $165") still passes.
- **WhatsApp is not every Australian's first choice.** In 2025, 43% of adults in metropolitan areas and 25% in regional areas used it for messages, while 96% of adults used SMS ([ACMA](https://www.acma.gov.au/sites/default/files/2026-02/How%20we%20communicate%20-%20Executive%20summary%20and%20key%20findings.pdf)). The agent does not depend on the channel; an SMS or website chat transport would replace `whatsapp.ts`.
- **No admin login.** Each visitor plays both customer and admin in their own sandbox. A client build must have staff accounts and roles.
- **Polling, not websockets.** Updates arrive within about 2 seconds while the page is active and slow down when idle, which keeps serverless and database use low.
- **Rule mode is limited.** It covers the demo scenarios and simple variations, not free conversation.
- **Keyword safety net.** Symptoms, urgent jobs and complaints are matched by word lists. Unusual wording depends on the model calling the handoff tool.
- **Free tiers are for demos.** Vercel Hobby is for non-commercial use, and Gemini's free tier may use prompts to improve Google's products. Never send real customer or patient data through them.

## Production upgrade path

The agent, tools, lock and booking code stay as they are. The transport and the accounts change.

**Option A: official WhatsApp Business Cloud API (recommended)**

The connection itself is built, see [WhatsApp channel](#whatsapp-channel). For a client:

1. Client owns the Meta Business account, the WhatsApp number and the payment method.
2. Replace the pairing code: every sender becomes a conversation in one staff inbox, so staff login and roles come first.
3. Move the work after the webhook's 200 from Next.js `after` to a durable queue. `after` is not retried if the server stops; a stored message is then answered only when the customer writes again.
4. Outside the 24-hour customer service window only approved templates can be sent, so reminders need templates.
5. Replace the per-visitor slots with one shared calendar per branch, or the client's own booking system.
6. Add an audit log, a data-retention period and a privacy notice. Health data counts as specific personal data under Indonesia's UU PDP, so agree on this with the client before collecting any.

**Option B: self-hosted n8n on a VPS in Jakarta**

n8n receives the webhook, calls this app's agent endpoint and sends the reply. It suits clients who want to add their own steps (Google Sheets, CRM, email). It also means maintaining a server: updates, backups, HTTPS, monitoring. Check n8n's licence terms before hosting it on a client's behalf.

Avoid unofficial WhatsApp libraries that automate WhatsApp Web: the number can be banned.

**Running costs to tell a client (checked 2026-12-22, check again when quoting)**

- Since 1 October 2026 Meta charges for ordinary replies too, including those inside the 24-hour window ([Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/non-template-messages/)). "CS replies are free" is no longer true.
- One Indonesian provider lists Rp356.65 per service message, with the first 1,000 per number each month free ([Qontak](https://help-center.qontak.com/hc/en-us/articles/48430892733465-Latest-WhatsApp-Message-Prices-October-2026)). Example: 500 chats × 8 replies = 4,000 messages, 3,000 of them paid, about Rp1.07 million a month.
- The agent sends one message per customer turn, which keeps this cost down.
- WhatsApp's ban on general-purpose AI chatbots does not cover a business serving its own customers, according to [respond.io's summary](https://respond.io/blog/whatsapp-chatbot-policy-2026). Read Meta's current terms before each launch.
- On top: LLM usage, commercial hosting and database.
