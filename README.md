# sma-backend

API for Salon Manager: sign-in, sessions, role-scoped access for admins, cluster managers and salon managers, and salon, checklist and settings data.

Built with NestJS on Fastify, PostgreSQL via `pg` and Drizzle migrations, and cookie sessions.

## Getting started

```bash
npm install
cp .env.example .env   # then fill in DATABASE_URL and the other values
npm run db:migrate
npm run db:seed        # demo users, salons, settings and checklists
npm run dev
```

The API listens on `http://localhost:4000/api/v1`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start with watch mode |
| `npm run build` / `npm start` | Build to `dist/` and run it |
| `npm test` | Run the Vitest suite |
| `npm run lint` | Lint with Oxlint (type-aware) |
| `npm run db:generate` | Generate a migration from schema changes |
| `npm run db:migrate` | Apply migrations |
| `npm run db:seed` | Load or refresh demo data; also updates changed demo passwords and ends those users' sessions |

## Environment

See `.env.example`. Never commit `.env`.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 4000) |
| `CORS_ORIGINS` | Comma-separated frontend origins allowed to call the API. Requests that change data must come from one of these. |
| `SESSION_COOKIE_NAME` | Session cookie name (default `sm_session`) |
| `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | PostgreSQL connection strings (pooled for the app, unpooled for migrations and seeding) |
| `AWS_*`, `S3_BUCKET` | Object storage settings |
| `NODE_ENV` | `production` marks the session cookie `Secure` (HTTPS only) |

## Auth

- `POST /api/v1/auth/login` checks the bcrypt password hash and sets an `HttpOnly; SameSite=Lax` session cookie. Only a SHA-256 hash of the session token is stored.
- Sessions end after 12 hours, after 4 hours idle, or when the account is disabled. `POST /api/v1/auth/logout` deletes the session.
- Every route requires a session unless marked public; role and salon scope are re-read from the database on each request.
- Password rule for any password that is set: at least 8 characters with a lowercase letter, an uppercase letter, a number and a special character (`src/auth/password-policy.ts`).

Design notes: `docs/auth-plan.md`.
