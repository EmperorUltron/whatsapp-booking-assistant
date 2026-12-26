@AGENTS.md

# WhatsApp AI CS and booking demo

Next.js app with a customer chat simulator and an admin dashboard. One agent plays two fictional businesses: a clinic in Jakarta (`/`, `/en`) and a plumber in Sydney (`/au`).

## Commands

```bash
npm run seed:wa && npm run dev   # needs DATABASE_URL in .env.local
npm run typecheck && npm run lint && npm test && npm run build
```

Tests need a throwaway Postgres on `localhost:5433` (or `TEST_DATABASE_URL`) and no API keys.

## Rules

- Work on a branch and open a PR. `main` deploys to production.
- Never open, print or commit `.env.local`. New variables go into `.env.example` without a value.
- All data is made up. No real customer, price list or business name.
- Every query on visitor data filters on `guest_session_id`; every catalog query filters on `business_id`.
- Prices, free times and booking codes come from the database, never from the model or a prompt.
- The migration never drops or renames a table or column, so the previous deployment still runs on the new schema.
- Record technical decisions in `docs/decisions.md`, one or two sentences each.

## Adding a business

1. Facts (time zone, currency, slots, teams, suburbs if staff visit the customer): `src/features/wa-cs/businesses.ts`
2. Prompt, fixed replies and safety words: `src/features/wa-cs/playbooks.ts`
3. Catalog and articles: `seed/wa-cs/<id>/`, loaded in `seed.ts`, where the taken slots are too
4. Interface texts: `src/features/wa-cs/ui/i18n.ts`, and a page in `src/app/(en)/` or `src/app/(id)/`
