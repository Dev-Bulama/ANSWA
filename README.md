# Zatai

An all-in-one AI customer engagement platform for small businesses in Nigeria/Africa (WhatsApp-first)
and the USA (voice + SMS-first): website chatbot, WhatsApp, SMS, AI phone receptionist, unified inbox,
CRM, in-chat commerce, bookings, campaigns, website toolkit and business email.

**Status:** Phase 2 (AI core, knowledge base, playground) complete. See [`docs/PLAN.md`](docs/PLAN.md) and [`docs/progress/`](docs/progress/).

## Quick start (development)

Requires Node 20+ and MySQL 8 or MariaDB 10.6+.

```bash
cp .env.example .env   # fill in DB_* and the SEED_* passwords
npm install
npm run seed:fresh     # migrate + demo data (accounts: docs/DEMO_ACCOUNTS.md)
npm run build          # marketing CSS + dashboard
npm run dev
```

Then open http://localhost:3000 (marketing site) and http://localhost:3000/app (dashboard).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Build plan](docs/PLAN.md)
- [Decisions](docs/DECISIONS.md)
- [Requirements](docs/BUILD_PROMPT.md)
- [Progress reports](docs/progress/)
- [Demo accounts](docs/DEMO_ACCOUNTS.md)
- [Phase 1 screenshots](docs/screenshots/phase-1/index.html) · [Phase 2 screenshots](docs/screenshots/phase-2/index.html)
