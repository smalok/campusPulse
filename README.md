# CampusPulse — Smart Attendance Monitoring System

Geofenced college attendance management platform for laboratories, workshops, seminars, and academic events with server-verified location validation, Excel/CSV/Google Sheets roster import, event-isolated `.xlsx` attendance reporting, Gemini-assisted email drafting, scheduled reminders, and absentee explanation workflows.

## Architecture & Tech Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Vite, Lucide icons, Recharts, Google Maps (`@vis.gl/react-google-maps`) with automatic interactive OpenStreetMap/Leaflet fallback
- **Backend:** Node.js, Express.js, TypeScript (`tsx`), `express-rate-limit`, `multer`
- **Database:** PostgreSQL + Drizzle ORM (`drizzle-orm`, `pg`), supporting standard `DATABASE_URL` (Supabase / local PostgreSQL) or Cloud SQL `SQL_*` credentials, with SQL migrations and Row Level Security (RLS) policies in `drizzle/`
- **Authentication & Multi-Admin RBAC:** Firebase Auth (Google SSO) + local college email/password (`scrypt` + HMAC-SHA256 tokens), enforced on every backend route. Supports one or multiple **Main Admins** (`isMainAdmin = true`) who provision/deactivate **Sub-Admins**, grant **Co-Main Admin** access (keeping their own role) or **Transfer Main Admin** ownership, and assign initial passwords (always safeguarding at least one active Main Admin).
- **AI & Centralized Gmail Mailer:** `@google/genai` (server-side draft generation only), `nodemailer` backed by one centralized institutional Gmail SMTP configuration (encrypted at rest in `mail_settings` with AES-256-GCM via `MAIL_ENCRYPTION_KEY`/`SESSION_SECRET`, or `.env` `SMTP_*`, or recorded internal outbox fallback). Absentee notices link students directly to `/?action=respond&eventId=<id>&ref=<code>`, redirecting straight to that event's response form immediately after login.
- **Spreadsheets:** `exceljs` + `papaparse` for deterministic parsing and single-event `.xlsx` report generation

## Environment Variables

Copy `.env.example` to `.env` and populate values as needed:

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` or `SQL_HOST` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` | Yes (for runtime DB) | PostgreSQL connection (`DATABASE_SSL=true` supported for Supabase) |
| `SESSION_SECRET` | Recommended | Signs local `cp.*` session tokens consistently across restarts (and encrypts stored SMTP credentials unless `MAIL_ENCRYPTION_KEY` is set) |
| `MAIL_ENCRYPTION_KEY` | Recommended (if configuring Gmail SMTP in UI) | 16+ character key for AES-256-GCM encryption of centralized Gmail SMTP App Passwords in `mail_settings` |
| `GEMINI_API_KEY` | For AI email drafting | Server-side Gemini email draft generation |
| `APP_URL` | Recommended | Base URL embedded in reminder and absentee deep-links |
| `VITE_GOOGLE_MAPS_API_KEY` | Optional | Google Maps & Places UI; falls back to interactive Leaflet/OpenStreetMap when unset |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional | Optional `.env` fallback for centralized institutional SMTP; Main Admin can also store encrypted Gmail App Password settings in the **Mail Settings** UI |
| `ADMIN_EMAILS` | Optional | Comma-separated emails automatically granted **Main Admin** privileges on sign-in / creation |
| `ADMIN_SETUP_SECRET` | Optional | Extra secret required for first-run `/api/auth/claim-admin` |
| `INBOUND_EMAIL_WEBHOOK_SECRET` | Optional | Shared secret validating `POST /api/webhooks/inbound-email` replies |

## Setup & Commands

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Apply database schema and RLS migrations** (requires `DATABASE_URL` or `SQL_*` variables in `.env`):
   ```bash
   npm run db:migrate
   ```
   *(You can also generate new Drizzle migrations after schema changes via `npm run db:generate`.)*
3. **Run development server** (Express API + Vite HMR on port `3000`):
   ```bash
   npm run dev
   ```
4. **Type-check, build production frontend, and run automated tests:**
   ```bash
   npm run lint
   npm run build
   npm test
   ```
5. **Run in production mode** (serves built `dist/` + API):
   ```bash
   NODE_ENV=production npm start
   ```
