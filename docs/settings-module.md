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
| Users: view | details drawer, container cards (Account / Contact / Access) | — |
| Users: change | `PATCH /users/:id`, edit **in place** in the same drawer | reset password (`PATCH /users/:id/password`) |
| Users: disable | `PATCH /users/:id/active`, **Deactivate** / **Activate** in the drawer footer, confirmed by an Alert | — |
| Salons: list | Salons tab table (from `GET /bootstrap`) | dedicated `GET /salons` |
| Salons: view | details drawer, container cards (Salon / Allocation / Access) | — |
| Salons: create | `POST /salons`, Create salon form (optional manager + cluster manager) | — |
| Salons: change | `PATCH /salons/:id` (edit + reallocate or free), edit in place in the same drawer | — |
| Salons: delete | `DELETE /salons/:id` archives (never a hard delete), **Delete** in the drawer footer, confirmed by an Alert | — |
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
type SalonSummary = { id; name; code; location; managerId: string | null; clusterId: string | null; managerName: string | null; clusterName: string | null }
```

The ids are there so the edit form can preselect the current managers; the names are
there so the table and the details drawer need no lookup.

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

### 2.5 `PATCH /users/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | any of `{ name, role, username, email, phone }` — only what is sent changes |
| Success | 200, the updated `UserRow` (with `salons` re-read) |

| Field | Rule | Message on failure |
| --- | --- | --- |
| `name` | trimmed, 1–80 | `Enter a name.` |
| `role` | `admin`, `cluster` or `manager`; see the one-admin rule below | `Choose admin, cluster manager or salon manager.` |
| `username` | trimmed, lower-cased, `^[a-z0-9._-]{3,32}$` | `Username must be 3–32 characters: …` |
| `email` | optional; trimmed, lower-cased, valid, ≤ 254; blank clears it (null) | `Enter a valid email address.` |
| `phone` | optional; trimmed, ≤ 20; blank clears it (null) | `Phone must be 20 characters or fewer.` |
| anything else | refused (`forbidNonWhitelisted`) | 400 `VALIDATION` |

Role rules: the admin keeps `admin` and nobody else can be given it — anything else is
400 `VALIDATION` "There is only one admin account." (details `{ field: 'role' }`). Changing
someone away from `manager`/`cluster` **frees their salons** (BR-03) by nulling
`salons.manager_id` / `salons.cluster_id`; keeping the same role leaves allocations alone.

Errors: 400 `VALIDATION`, 404 `NOT_FOUND` ("That user no longer exists."),
409 `CONFLICT` with `details.field` `username`/`email`, 403, 401. Password hashes are never
returned, and this endpoint cannot change passwords (that is `/password`, not built).

### 2.6 `PATCH /salons/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | any of `{ name, code, location, managerId, clusterId }` — only what is sent changes |
| Success | 200, the updated salon in the `SalonSummary` shape |

Same field rules as `POST /salons`, with two differences: `code` is compared against the
other salons only (keeping your own code is fine), and `managerId` / `clusterId` sent as
`null` (or a blank string) **free** that allocation. A manager is refused with 409 when
they already run a *different* salon; the salon's own manager is not a conflict. Unknown
ids, the wrong role and disabled accounts are 400 `VALIDATION`, as in create. Errors:
404 `NOT_FOUND` ("That salon no longer exists."), 409 `{ field: 'code' | 'managerId' }`,
400, 403, 401. An archived salon is 404 (it can no longer be edited). Only allocations
that **change** are validated, so renaming a salon still works after its manager has been
disabled.

### 2.7 `PATCH /users/:id/active`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403; no session → 401. |
| Body | `{ active: boolean }` (anything else is 400 `VALIDATION`) |
| Success | 200, the updated `UserRow` |

Disabling (BR-03) runs in one transaction: `users.active = false`, every salon they run or
supervise is freed (`manager_id` / `cluster_id` → null), and all their `sessions` rows are
deleted, so they are signed out at once. Sign-in then answers 403 `ACCOUNT_DISABLED`.
Enabling only turns sign-in back on; salons are **not** re-allocated. The admin account
cannot be disabled (400 "The admin account cannot be deactivated."). 404 for an unknown id.

### 2.8 `DELETE /salons/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403; no session → 401. |
| Success | 200, `{ id, archived: true }` |

Salons are never hard-deleted (`scope.md` §6.2, FAQ 9). The row is archived
(`archived = true`) and its manager and cluster manager are freed, so the manager can be
given another salon. It leaves `GET /bootstrap`, the Salons tab and every user's scope;
its records and history stay. The code stays reserved by the archived row. Archiving an
unknown or already archived salon is 404.

---

## 3. Data

| Change | Where |
| --- | --- |
| `users.email text unique` (nullable) | migration `drizzle/0002_dry_hulk.sql`; schema `src/db/schema/organization.ts` |
| Seed: every demo user gets `<username>@example.com`; re-running the seed backfills emails on existing users | `src/db/seed/seed.ts`, `fixture.ts` |
| Seed: 20 more demo users (4 cluster `c3`–`c6`, 16 manager `m7`–`m22`), all unallocated; 29 users in total | `src/db/seed/fixture.ts` |
| Seed passwords follow `<Name>@1234` (admin: `Admin@123`) | see `creds.txt` / `creds.pdf` (local only, not in git) |
| `GET /bootstrap` `salons[]` now carries `managerId` / `clusterId` next to the names, so the salon edit form can preselect the current managers | `src/auth/auth.service.ts` (`scoped_salons`) |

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
| Edit in place | One drawer per record: the footer's Edit swaps the body into a form; there is no second drawer. Saving returns to the view and reloads the list. | `design.md` §5 Drawer, 2026-11-30 |
| Role changes free allocations | `PATCH /users/:id` nulls `salons.manager_id` / `cluster_id` when the role leaves `manager` / `cluster` (BR-03). `PATCH /salons/:id` does the same when an allocation is sent as null. | `users.service.ts`, `salons.service.ts`, 2026-11-30 |
| One salon per manager | Checked in both salon endpoints against `salons_manager_id_unique`; a manager who already runs a different salon gets 409 `{ field: 'managerId' }`. The salon's own manager is not a conflict. | `salons.service.ts`, 2026-11-30 |
| Deactivation frees salons | Disabling a user clears their allocations, ends their sessions and blocks sign-in (BR-03). Re-enabling does not hand the salons back. A separate "on leave" state that keeps the salon is not built. | `users.service.ts`, 2026-11-30 |
| Delete = archive | `DELETE /salons/:id` sets `archived`; nothing is hard-deleted. | `salons.service.ts`, 2026-11-30 |
| Confirm destructive actions | Deactivate, Activate and Delete open the shared Alert (`src/defaultcomponents/alert.tsx`) above the drawer; it stays open while the request runs and shows failures inline. | `design.md` §5 Dialog, Drawer, 2026-11-30 |
| Density pass | Global type scale down ~6% (body 15px) and control heights 44 → 40; drawer actions 32px; in-drawer edit forms use a compact variant. | `design.md` §3.2, §4, §5 Drawer, 2026-11-30 |

---

## 5. Frontend (for reference)

Repo `sma-frontend`, `src/modules/settings/`:

| File | What it is |
| --- | --- |
| `settings-page.tsx` | Tabs **Users** / **Salons** (ui-sdk Tabs, recessed neumorphic track). Each tab's action sits at the right of the tab row: **Create user** (`FaUserPlus`) on Users, **Create salon** on Salons — the client's `public/store-create.svg` store-with-plus glyph. Icon-only on phone. |
| `users-table.tsx` | Name, Role, Username, Email, Phone, Status. Header and footer fixed; only rows scroll; always 70% of the window tall on desktop. Footer: total, active, disabled. Rows open the details drawer; the name is a button for keyboard users. |
| `user-details-drawer.tsx` | One drawer per user with two modes. **View**: name in the compact 48px header, container cards — **Account** (role, username, status), **Contact** (email, phone), **Access** (what they see, plus the salons they manage/supervise as chips) — and a footer with **Edit** (primary bevel) and **Deactivate** (danger; **Activate** for a disabled user; hidden for the admin), confirmed by the Alert. **Edit**: the same drawer swaps its body for the edit form; saving returns to the view with the saved values. |
| `user-edit-form.tsx` | The edit body (a plain form, not a drawer): prefilled name, role, username, optional email/phone. Admin is locked on the admin account and unavailable for everyone else; helper text explains the role/allocation effect. 409s show under the clashing field. |
| `create-user-drawer.tsx` | Right drawer form: name, role (salon manager default; cluster; admin disabled), username, optional email/phone, password with a live 5-rule checklist. 409s show under the clashing field. On success the list reloads. |
| `salons-table.tsx` | Name, Code, Location, Manager, Cluster manager; "Not allocated" when empty; footer count. Rows open the salon details; the name is a button for keyboard users. |
| `salon-details-drawer.tsx` | One drawer per salon, same two modes. **View**: compact header, container cards — **Salon** (code, location), **Allocation** (salon manager, cluster manager, "Not allocated" pill when missing), **Access** (who can see it) — footer **Edit** and **Delete** (archives, confirmed by the Alert). **Edit**: swaps in the salon edit form. |
| `salon-edit-form.tsx` | The salon edit body (a plain form): prefilled name, code, location, plus the manager/cluster dropdowns from `assign-select.tsx` (this salon's own manager is offered, managers who run another salon are not). Saving returns the drawer to the view. |
| `assign-select.tsx` | Shared optional manager dropdown ("Unassigned" first) used by the create and edit salon forms. |
| `create-salon-drawer.tsx` | Right drawer form: salon name, code (2–6 letters/numbers, upper-cased), location, and two optional dropdowns — **Salon manager** (only active managers who run no salon yet) and **Cluster manager** (all active ones), both defaulting to *Unassigned*. A 409 shows under the code field, or as a form error for a manager conflict. On success the page reloads, so the new salon appears with its allocations. |
| `src/api/users.ts` | `listUsers`, `createUser`, `updateUser(id, input)`, `setUserActive(id, active)` → `GET/POST /users`, `PATCH /users/:id`, `PATCH /users/:id/active`. |
| `src/api/salons.ts` | `createSalon`, `updateSalon(id, input)`, `archiveSalon(id)` → `POST /salons`, `PATCH /salons/:id`, `DELETE /salons/:id`. |
| `src/routes/_authed/settings.tsx` | Loads `GET /users`; salons from bootstrap; shows the default `Loader` while loading. |
| `src/defaultcomponents/alert.tsx` | Shared confirmation dialog (ui-sdk `AlertDialog`): title, consequence, Cancel + action at the 32px drawer-action size; stays open while the action runs, shows errors inline. |
| `src/defaultcomponents/loader.tsx` | Shared spinner (Uiverse.io, PriyanshuGupta28), theme-aware, announced to screen readers. |

Phone: rows become separate cards, the tabs stay pinned under the top bar, and the table footer docks to the bottom of the screen.

Density (2026-11-30, `design.md` §3.2/§4/§5): body 15px, table 13/12 with 40px rows,
controls 40px, drawer actions 32px. The in-drawer edit forms use `.user-form--compact`
so their labels, fields and buttons match the read-only view they replace; the create
drawers keep the roomier sizes. Form controls stay 16px below 640px so iOS does not zoom.

---

## 6. Tests

| Suite | Covers |
| --- | --- |
| `test/users.e2e-spec.ts` (7) | `GET /users`: admin sees all in order; salons per user; email; no password data; cluster sees own managers only (BR-01); manager 403 (BR-04); ≤ 3 statements |
| `test/create-user.e2e-spec.ts` (15) | `POST /users`: create + appears in list + can sign in; bcrypt hash stored; trimming/lower-casing/blank → null; username and email conflicts (409 + field); weak password, bad email, bad username, unknown role, second admin, missing name (400); unknown fields refused; cluster and manager 403; 401 without session |
| `test/create-salon.e2e-spec.ts` (24) | `POST /salons`: create + appears in `GET /bootstrap`; `archived = false`; trimming and code upper-casing; taken code 409 + field (including a different case); blank/long/invalid name, code and location (400); unknown fields refused (no id/archived smuggling); cluster and manager 403; 401 without session; a manager's bootstrap never gains the new salon (BR-01). Assignments: both set and the salon lands on that manager's bootstrap next request; a cluster manager keeps several salons; blank ids count as not given; a manager who already runs a salon → 409 field `managerId` with no row written; unknown id and wrong role → 400 per field; a disabled account → 400 (BR-03) |
| `test/update-user.e2e-spec.ts` (20) | `PATCH /users/:id`: edit + list reflects it; only sent fields change; blank email/phone cleared to null; username and email conflicts (409 + field) and keeping your own values is not a conflict; blank name, short/bad username, bad email, long phone (400); unknown fields refused (no password/active/id smuggling); role manager→cluster frees the salon, cluster→manager frees their salons (BR-03), same role keeps them; promoting someone or demoting the admin refused (400 field `role`); the admin can edit their own details; 404 for an unknown id; cluster and manager 403; 401 without session; no password data |
| `test/update-salon.e2e-spec.ts` (22) | `PATCH /salons/:id`: edit + bootstrap reflects it; only sent fields change; reallocation of manager and cluster manager; allocations freed when sent as null/blank; a manager already running another salon → 409 field `managerId` (own manager is fine); taken code → 409 field `code` (own code is fine); blank/bad name, code and location, unknown or wrong-role or disabled accounts → 400; unknown fields refused (no id/archived smuggling); 404 unknown id; cluster and manager 403; 401 without session |
| `test/user-active.e2e-spec.ts` (11) | `PATCH /users/:id/active`: cluster and manager 403; 401; bad bodies 400; the admin cannot be disabled; 404; disabling ends the live session, blocks sign-in (`ACCOUNT_DISABLED`), deletes session rows and frees the salon; enabling restores sign-in without re-allocating; disabling a cluster manager frees all their salons |
| `test/archive-salon.e2e-spec.ts` (8) | `DELETE /salons/:id`: cluster and manager 403; 401; archives (row kept, leaves bootstrap, manager freed); gone from the manager's and cluster manager's scope; the freed manager can take another salon; archiving or editing again is 404; unknown id 404 |
| `test/scope.e2e-spec.ts` | `GET /users`, `POST /users`, `PATCH /users/:id`, `PATCH /users/:id/active`, `POST /salons`, `PATCH /salons/:id` and `DELETE /salons/:id` refuse requests without a session (no cookie and forged cookie), plus health/login stay public |
| Frontend `src/modules/settings/*.spec.tsx` (10 files, 54 tests) | tabs, Create user / Create salon action visibility, users table (rows, name button, footer actions, edit mode in the same drawer and back on Cancel), user details drawer (click and keyboard, container groups), salon details drawer (facts, unallocated, access note, footer, edit mode and back, closed), create user form (submit, password checklist, conflict, default role, admin disabled), user edit form (prefill, save, role change, email conflict, one-admin error, admin role locked, cancel), salon edit form (prefill, save, freeing allocations, offered managers, code and manager conflicts, validation, cancel), create salon form (submit with code upper-cased, unassigned default, filter to free managers, assigning both, back to unassigned, taken code, manager conflict, server error), salons table |

Totals (2026-11-30): **20 unit + 155 integration** on the backend (one `todo` for the
future `OUT_OF_SCOPE` case), **83** frontend tests across all files (including
`alert.spec.tsx` and the deactivate/delete flows).

Run: `npm run verify` (backend: lint, typecheck, unit, integration, build). Integration
tests use a throwaway Postgres schema per file; dev data is untouched. The frontend's
`vitest.config.ts` sets `testTimeout: 20_000` because the form specs type through
userEvent in jsdom and exceeded the 5s default when files run in parallel.

---

## 7. History

| Commit | Repo | Change |
| --- | --- | --- |
| `cb96f24` | backend | `GET /users` with email; email migration; 20 more demo users |
| `44568ea` | backend | `POST /users`; one-admin rule |
| `e62e38e` | frontend | Settings tabs and users table; People menu removed; phone menu button |
| `e1fda3d` | frontend | Loader; Salons tab rename; phone pill and dark-mode shading |
| `690186b` | frontend | Create user form, user details drawer, Salons list, 70% table height |
| (this commit) | backend | `PATCH /users/:id`, `PATCH /users/:id/active`, `PATCH`/`DELETE /salons/:id` with allocations, bootstrap manager ids, their tests, this doc |
| (this commit) | frontend | Alert dialog, Deactivate/Activate and Delete wired, create/edit salon + user drawers, container-card details drawers with in-place edit, footers, `public/store-create.svg`, global density pass, compact in-drawer forms |

---

## 8. Next

1. **Reset password** — `PATCH /users/:id/password`, policy-checked; ends existing sessions.
2. **Salons** — `GET /salons`, and the displaced-manager warning (BR-02) when taking a salon from someone. Creation, editing and archiving already assign and free managers.
3. **Checklists and workflow settings** — `/checklists` editor (BR-16), `GET`/`PATCH /settings` (BR-17).
4. **Admin hand-over** — with one admin account there is no way to replace them in the app; decide whether a "transfer admin" action is needed.