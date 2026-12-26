# Technical decisions

**2026-12-24: one agent, several businesses.** The clinic's rules were spread over the prompt, the guard and the rule-based agent. They now live in `businesses.ts` and `playbooks.ts`, so a second business reuses the lock, booking and checks instead of copying them.

**2026-12-24: a plumber as the Australian example.** Fixed-price call-outs and after-hours enquiries fit the booking flow. A clinic would also bring Australian health privacy rules into every sales conversation.

**2026-12-24: the business is stored with the session.** The page picks one of the visitor's own cookies through a header, but the catalog, calendar and wording follow the session row. A wrong header therefore cannot open another business's data.

**2026-12-24: one cookie per business.** Both examples can be open in two tabs. With one shared cookie, opening the second would replace the first.

**2026-12-24: `price_idr` keeps its name and holds whole units of the business's currency.** Renaming the column would break the deployment that is still running during a release, and make a rollback fail. The code calls it `price`, and the model sees `price_idr` or `price_aud`.

**2026-12-24: the seed runs after the build on Vercel.** A failed build then leaves the live database untouched. Between the seed and the switch to the new deployment, the old clinic page lists the plumber's services too, because its query does not know about businesses; that window is short and only matters again on a rollback.

**2026-12-24: urgent jobs get fixed text.** A gas smell or burst pipe is matched by word lists and answered with checked instructions, because a wrong sentence from a model could hurt someone. The check is skipped only when every sentence is a known question about a service, such as "do you do gas leak detection?". Otherwise the whole message is checked, minus a few short phrases such as "not urgent" and "no gas smell". Anything unclear is treated as a report, so some harmless questions reach a person too. Word lists cannot cover every wording; what they miss depends on the model calling the handoff tool. The gas steps follow [Jemena](https://www.jemena.com.au/gas/safety/) and [NSW Government](https://www.nsw.gov.au/legal-and-justice/consumer-rights-and-protection/safety/gas-safety-requirements-and-consumer-rights) advice, the electricity steps [healthdirect](https://www.healthdirect.gov.au/electric-shocks-and-burns) and [Ausgrid](https://www.ausgrid.com.au/safety/safety-at-home/shocks-and-tingles).

**2026-12-24: without a model, an unclear name is read back before booking.** The rule-based agent cannot tell "Perfect" from "Dave", and a word list never ends. "It's Karen" or "Dave Smith" books at once. Any other reply is read back with the service, day and time, and only a yes or the name alone books it. Without that question, only a plain choice of a time ("11am please") or a complete request with nothing else in it (the text behind a time button) books. The rest is read back, because there is no end to the ways to say "not 7am". For the same reason a time is left out of the next offer only for a few known wordings ("I can't do 7am", "7am is too early"); any other no gets every free time. A day is dropped, and asked for again, under the same rule.

**2026-12-26: a plumber booking needs an address and a phone number.** The tool, the rule-based agent and `createBooking` all refuse without them. The suburb is checked against a list in `businesses.ts`, and a house number or phone number from the model is ignored unless the customer typed it. The clinic's tools have no such fields.

**2026-12-26: danger words are answered before the model is called.** The reply was fixed text already, but it waited for a model whose words were then thrown away, up to about 43 seconds with two timeouts.

**2026-12-26: "are you a bot?" always gets a plain yes.** Code adds the sentence when the model does not say it, and replaces a reply that denies it.

**2026-12-26: a booking claim must match a booking.** One existing booking used to switch the check off. Now the service, day, date and time in the claim are compared, and the correction lists what is really booked, so a false alarm stays harmless. "11:00 am is locked in" counts as a claim too: live Gemini said it before anything was booked.

**2026-12-26: two root layouts.** `<html lang>` can only be set in a root layout, and `/au` and `/en` were announced as Indonesian to browsers and screen readers. The 404 page then needs `global-not-found.tsx`, which Next.js documents for this case but still marks as experimental.

**2026-12-26: plain labels first, technical names second.** Business owners read the admin tabs too, so "Tool Trace & Security" became "Behind the Scenes" and each step has an everyday name. The tool name, the session id and the database result stay next to it as evidence for technical readers.

**2026-12-25: the public pages show the author's name but no contact details.** The demo is linked from Upwork, whose [terms](https://www.upwork.com/legal) also count a site that leads to contact details, so the footer has no email and no link to this repository, whose README has one.
