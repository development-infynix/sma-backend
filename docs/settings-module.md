# Settings module

Status: **in progress** (stage M3, `scope.md` §9). Last updated 2026-11-30.
Covers the admin **Settings** screen and the backend it calls: users and salons.
Business rules referenced: BR-01 (scope), BR-03 (disabled users), BR-04 (who may write).

---

## 1. What exists today

| Area | Built | Not built yet |
| --- | --- | --- |
| Users: list | `GET /users`, Users tab table | search / filter (removed at the client's request) |
| Users: create | `POST /users`, Create user form | — |
| Users: view | details drawer (frontend only, uses the list data) | — |
| Users: change | — | edit, disable/enable, reset password (`PATCH /users/:id`, `/active`, `/password`) |
| Salons: list | Salons tab table (from `GET /bootstrap`) | dedicated `GET /salons` |
| Salons: create | `POST /salons`, Create salon form | — |
| Salons: change | — | edit, re-allocate after creation (`PATCH /salons/:id/allocation`), archive |
| Checklists, workflow settings | — | `/checklists` editor, `GET`/`PATCH /settings` |

Navigation: the old **People** menu and `/people` route were removed. User management lives in **Settings → Users**. The Settings menu item is admin-only.

---

## 2. API

All routes sit under `/api/v1`, need a session cookie, and use the standard envelope: `{ data }` on success, `{ error: { code, message, details? } }` on failure. Requests that change data must come from an origin in `CORS_ORIGINS`.

### 2.1 `GET /users`

| | |
| --- | --- |
| Who | `admin` (everyone), `cluster` (only the salon managers of salons in their cluster). `manager` → 403 `FORBIDDEN`. |
| Returns | `UserRow[]`, ordered admin → cluster → manager, then by name |
| Query budget | 1 statement (≤ 3 per request including the session guard) |

```ts
type UserRow = {
  id: string
  name: string
  role: 'admin' | 'cluster' | 'manager'
  username: string
  email: string | null
  phone: string | null
  active: boolean
  salons: Array<{ id: string; name: string }> // managed (manager) or supervised (cluster); [] for admin
}
```

Password hashes are never selected or returned.

### 2.2 `POST /users`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | `{ name, role, username, email?, phone?, password }` |
| Success | 201, the new `UserRow` (`active: true`, `salons: []`) |
| Id | `crypto.randomUUID()` |

Input handling (`src/users/create-user.dto.ts`):

| Field | Rule | Message on failure |
| --- | --- | --- |
| `name` | trimmed, 1–80 chars | `Enter a name.` |
| `role` | `cluster` or `manager` only (one admin account, see §4) | `Choose cluster manager or salon manager. There is only one admin account.` |
| `username` | trimmed, lower-cased, `^[a-z0-9._-]{3,32}$` | `Username must be 3–32 characters: letters, numbers, dot, dash or underscore.` |
| `email` | optional; trimmed, lower-cased, valid address, ≤ 254; blank → `null` | `Enter a valid email address.` |
| `phone` | optional; trimmed, ≤ 20; blank → `null` | `Phone must be 20 characters or fewer.` |
| `password` | password policy (`src/auth/password-policy.ts`) | `Password needs …` (lists the unmet rules) |
| anything else | refused (`forbidNonWhitelisted`) | 400 `VALIDATION` |

Errors:

| Status | Code | When | `details` |
| --- | --- | --- | --- |
| 400 | `VALIDATION` | any rule above fails | `{ message: string[] }` (readable messages) |
| 409 | `CONFLICT` | username taken / email in use | `{ field: 'username' \| 'email' }` |
| 403 | `FORBIDDEN` | caller is not admin, or origin not allowed | — |
| 401 | `UNAUTHORIZED` | no / expired session | — |

Conflicts are checked before insert and again by the unique indexes (Postgres `23505`), so two admins creating the same username at once still get a clean 409. Only a bcrypt hash (cost 10) is stored. A new user can sign in immediately.

### 2.3 Salons (read)

The Salons tab uses the `salons` array already returned by `GET /bootstrap` (scoped: admin all, cluster own, manager own):

```ts
type SalonSummary = { id; name; code; location; managerName: string | null; clusterName: string | null }
```

It is loaded at sign-in, so it updates on reload. Switch to `GET /salons` (`scope.md` §6.2) once salons can be edited.

### 2.4 `POST /salons`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | `{ name, code, location, managerId?, clusterId? }` |
| Success | 201, the new salon in the `SalonSummary` shape |
| Id | `crypto.randomUUID()` |

Input handling (`src/salons/create-salon.dto.ts`):

| Field | Rule | Message on failure |
| --- | --- | --- |
| `name` | trimmed, 1–80 chars | `Enter a salon name.` |
| `code` | trimmed, upper-cased, `^[A-Z0-9]{2,6}$`, unique | `Code must be 2–6 letters or numbers.` |
| `location` | trimmed, 1–120 chars | `Enter a location.` |
| `managerId` | optional; trimmed, ≤ 64, blank → not given | see `Assignments` below |
| `clusterId` | optional; trimmed, ≤ 64, blank → not given | see `Assignments` below |
| anything else | refused (`forbidNonWhitelisted`) | 400 `VALIDATION` |

Assignments (optional, both checked in `salons.service.ts` with one query): the id must
be an existing user of the right role — `managerId` a salon manager, `clusterId` a
cluster manager — and an active account. A salon manager may run **one** salon
(`salons_manager_id_unique`), a cluster manager many. An unassigned salon shows
"Not allocated" in both columns.

Errors:

| Status | Code | When | `details` |
| --- | --- | --- | --- |
| 400 | `VALIDATION` | any rule above fails, or an assignment is unknown / wrong role / disabled | `{ message: string[] }` |
| 409 | `CONFLICT` | code already used, or that manager already runs a salon | `{ field: 'code' \| 'managerId' }` |
| 403 | `FORBIDDEN` | caller is not admin, or origin not allowed | — |
| 401 | `UNAUTHORIZED` | no / expired session | — |

The code and the manager allocation are checked before insert and again by the unique
indexes (`23505`), so a concurrent duplicate still gets a clean 409. The response carries
the managers' names, so the row can be rendered without another request.

---

## 3. Data

| Change | Where |
| --- | --- |
| `users.email text unique` (nullable) | migration `drizzle/0002_dry_hulk.sql`; schema `src/db/schema/organization.ts` |
| Seed: every demo user gets `<username>@example.com`; re-running the seed backfills emails on existing users | `src/db/seed/seed.ts`, `fixture.ts` |
| Seed: 20 more demo users (4 cluster `c3`–`c6`, 16 manager `m7`–`m22`), all unallocated; 29 users in total | `src/db/seed/fixture.ts` |
| Seed passwords follow `<Name>@1234` (admin: `Admin@123`) | see `creds.txt` / `creds.pdf` (local only, not in git) |

Production runs `npm run migrate` on deploy; it never runs the seed. Production users therefore have `email = null` until one is set, and none of the demo users exist there.

---

## 4. Rules and decisions

| Decision | Detail | Recorded |
| --- | --- | --- |
| Passwords | ≥ 8 chars, a lowercase letter, an uppercase letter, a number, a special character (whitespace does not count) | `password-policy.ts`, used by `POST /users` and the seed |
| One admin account | Head office has a single admin (seeded). `POST /users` refuses `role: admin`; the form shows Admin as unavailable. | `scope.md` §17, 2026-11-30 |
| Staff are not users | Only admin, cluster manager and salon manager log in. | client confirmed; `auth-plan.md` §1 still describes a `staff` role and is out of date |
| Users have an email | optional and unique | `scope.md` §4.1, §17 |
| No People menu | users managed in Settings | `scope.md` §7.1, §17 |

---

## 5. Frontend (for reference)

Repo `sma-frontend`, `src/modules/settings/`:

| File | What it is |
| --- | --- |
| `settings-page.tsx` | Tabs **Users** / **Salons** (ui-sdk Tabs, recessed neumorphic track). Each tab's action sits at the right of the tab row: **Create user** (`FaUserPlus`) on Users, **Create salon** on Salons — the client's `public/store-create.svg` store-with-plus glyph. Icon-only on phone. |
| `users-table.tsx` | Name, Role, Username, Email, Phone, Status. Header and footer fixed; only rows scroll; always 70% of the window tall on desktop. Footer: total, active, disabled. Rows open the details drawer; the name is a button for keyboard users. |
| `user-details-drawer.tsx` | Right drawer: name in a compact 56px header; role, username, email, phone, status, scope, and the salons they manage/supervise. |
| `create-user-drawer.tsx` | Right drawer form: name, role (salon manager default; cluster; admin disabled), username, optional email/phone, password with a live 5-rule checklist. 409s show under the clashing field. On success the list reloads. |
| `salons-table.tsx` | Name, Code, Location, Manager, Cluster manager; "Not allocated" when empty; footer count. |
| `create-salon-drawer.tsx` | Right drawer form: salon name, code (2–6 letters/numbers, upper-cased), location, and two optional dropdowns — **Salon manager** (only active managers who run no salon yet) and **Cluster manager** (all active ones), both defaulting to *Unassigned*. A 409 shows under the code field, or as a form error for a manager conflict. On success the page reloads, so the new salon appears with its allocations. |
| `src/api/salons.ts` | `createSalon(input)` → `POST /salons`. |
| `src/routes/_authed/settings.tsx` | Loads `GET /users`; salons from bootstrap; shows the default `Loader` while loading. |
| `src/defaultcomponents/loader.tsx` | Shared spinner (Uiverse.io, PriyanshuGupta28), theme-aware, announced to screen readers. |

Phone: rows become separate cards, the tabs stay pinned under the top bar, and the table footer docks to the bottom of the screen.

---

## 6. Tests

| Suite | Covers |
| --- | --- |
| `test/users.e2e-spec.ts` (7) | `GET /users`: admin sees all in order; salons per user; email; no password data; cluster sees own managers only (BR-01); manager 403 (BR-04); ≤ 3 statements |
| `test/create-user.e2e-spec.ts` (15) | `POST /users`: create + appears in list + can sign in; bcrypt hash stored; trimming/lower-casing/blank → null; username and email conflicts (409 + field); weak password, bad email, bad username, unknown role, second admin, missing name (400); unknown fields refused; cluster and manager 403; 401 without session |
| `test/create-salon.e2e-spec.ts` (24) | `POST /salons`: create + appears in `GET /bootstrap`; `archived = false`; trimming and code upper-casing; taken code 409 + field (including a different case); blank/long/invalid name, code and location (400); unknown fields refused (no id/archived smuggling); cluster and manager 403; 401 without session; a manager's bootstrap never gains the new salon (BR-01). Assignments: both set and the salon lands on that manager's bootstrap next request; a cluster manager keeps several salons; blank ids count as not given; a manager who already runs a salon → 409 field `managerId` with no row written; unknown id and wrong role → 400 per field; a disabled account → 400 (BR-03) |
| `test/scope.e2e-spec.ts` | `GET /users`, `POST /users` and `POST /salons` refuse requests without a session |
| Frontend `src/modules/settings/*.spec.tsx` | tabs, Create user and Create salon action visibility, users table, details drawer (click and keyboard), create form (submit, password checklist, conflict, default role, admin disabled), create salon form (submit with code upper-cased, unassigned default, dropdown options filtered to free managers, assigning both, back to unassigned, taken code, manager conflict, server error), salons table |

Run: `npm run verify` (backend: lint, typecheck, unit, integration, build). Integration tests use a throwaway Postgres schema per file; dev data is untouched.

---

## 7. History

| Commit | Repo | Change |
| --- | --- | --- |
| `cb96f24` | backend | `GET /users` with email; email migration; 20 more demo users |
| `44568ea` | backend | `POST /users`; one-admin rule |
| `e62e38e` | frontend | Settings tabs and users table; People menu removed; phone menu button |
| `e1fda3d` | frontend | Loader; Salons tab rename; phone pill and dark-mode shading |
| `690186b` | frontend | Create user form, user details drawer, Salons list, 70% table height |

---

## 8. Next

1. **Edit user** — `PATCH /users/:id` (name, role, username, email, phone). Role change away from manager/cluster clears allocations (BR-03); changing someone to admin is refused (one admin). Edit button in the details drawer.
2. **Disable / enable** — `PATCH /users/:id/active`; disabling ends the user's sessions (already enforced by the session guard) and frees their salon. The admin cannot disable themselves.
3. **Reset password** — `PATCH /users/:id/password`, policy-checked; ends existing sessions.
4. **Salons** — `GET /salons`, edit, re-allocation after creation with the displaced-manager warning (BR-02), archive. Creation already assigns an optional manager and cluster manager; changing them later needs the allocation endpoint.
5. **Checklists and workflow settings** — `/checklists` editor (BR-16), `GET`/`PATCH /settings` (BR-17).
6. **Admin hand-over** — with one admin account there is no way to replace them in the app; decide whether a "transfer admin" action is needed.
