# Settings module

Status: **in progress** (stage M3, `scope.md` §9). Last updated 2026-12-02.
Covers the admin **Settings** screen and the backend it calls: users and salons.
Business rules referenced: BR-01 (scope), BR-03 (disabled users), BR-04 (who may write).

---

## 1. What exists today

| Area | Built | Not built yet |
| --- | --- | --- |
| Users: list | `GET /users`, Users tab table | search / filter (removed at the client's request) |
| Users: create | `POST /users`, Create user form | — |
| Users: view | details drawer, container cards (Account / Contact / Access) | — |
| Users: change | `PATCH /users/:id`, edit **in place** in the same drawer | — |
| Users: password | `PATCH /users/:id/password`, optional **New password** field in the drawer's edit mode (admin only) | self-service change by the user |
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
| Who | `admin` (everyone), `cluster` (managers and staff of their salons), `manager` (their own staff). `staff` → 403 `FORBIDDEN`. |
| Returns | `UserRow[]`, ordered admin → cluster → manager, then by name |
| Query budget | 1 statement (≤ 3 per request including the session guard) |

```ts
type UserRow = {
  id: string
  name: string
  role: 'admin' | 'cluster' | 'manager' | 'staff'
  username: string
  email: string | null
  phone: string | null
  active: boolean
  salons: Array<{ id: string; name: string }> // managed (manager) or supervised (cluster) / worked at (staff); [] for admin
}
```

Password hashes are never selected or returned.

### 2.2 `POST /users`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | `{ name, role, username, email?, phone?, password, salonId? }` (`salonId` for staff only; a salon manager's staff default to their own salon) |
| Success | 201, the new `UserRow` (`active: true`, `salons: []`) |
| Id | `crypto.randomUUID()` |

Input handling (`src/users/create-user.dto.ts`):

| Field | Rule | Message on failure |
| --- | --- | --- |
| `name` | trimmed, 1–80 chars | `Enter a name.` |
| `role` | `cluster`, `manager` or `staff` (one admin account, see §4); only `staff` unless admin | `Choose cluster manager, salon manager or staff. There is only one admin account.` |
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

Conflicts are checked before insert and again by the unique indexes (Postgres `23505`), so two admins creating the same username at once still get a clean 409. Only a bcrypt hash (cost 10) is stored. A new user can sign in immediately. Sign-in trims the username and ignores its case.

### 2.3 Salons (read)

The Salons tab uses the `salons` array already returned by `GET /bootstrap` (scoped: admin all, cluster own, manager own):

```ts
type SalonSummary = { id; name; code; location; managerId: string | null; clusterId: string | null; managerName: string | null; clusterName: string | null; openTime: string | null; closeTime: string | null }
```

The ids are there so the edit form can preselect the current managers; the names are
there so the table and the details drawer need no lookup.

It is loaded at sign-in, so it updates on reload. Switch to `GET /salons` (`scope.md` §6.2) once salons can be edited.

### 2.4 `POST /salons`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | `{ name, code, location, managerId?, clusterId?, openTime?, closeTime? }` (times `HH:MM`; closing after opening, else 400) |
| Success | 201, the new salon in the `SalonSummary` shape, plus `displaced?` (BR-02) |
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
(`salons_manager_id_unique`), a cluster manager many. A manager who already runs a salon is
moved: the old salon is freed in the same transaction and returned as
`displaced: { salonId, salonName }` (BR-02). An unassigned salon shows
"Not allocated" in both columns.

Errors:

| Status | Code | When | `details` |
| --- | --- | --- | --- |
| 400 | `VALIDATION` | any rule above fails, or an assignment is unknown / wrong role / disabled | `{ message: string[] }` |
| 409 | `CONFLICT` | code already used (`managerId` only if the unique index is hit despite the locks) | `{ field: 'code' \| 'managerId' }` |
| 403 | `FORBIDDEN` | caller is not admin, or origin not allowed | — |
| 401 | `UNAUTHORIZED` | no / expired session | — |

The code is checked before insert, and the code and the manager allocation by the unique
indexes (`23505`), so a concurrent duplicate still gets a clean 409. The response carries
the managers' names, so the row can be rendered without another request.

### 2.5 `PATCH /users/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | any of `{ name, role, username, email, phone, salonId }` — only what is sent changes |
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
returned, and this endpoint cannot change passwords (that is `/password`, §2.8).

### 2.6 `PATCH /salons/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` → 403 `FORBIDDEN`; no session → 401. |
| Body | any of `{ name, code, location, managerId, clusterId, openTime, closeTime }` — only what is sent changes |
| Success | 200, the updated salon in the `SalonSummary` shape, plus `displaced?` (BR-02) |

Same field rules as `POST /salons`, with two differences: `code` is compared against the
other salons only (keeping your own code is fine), and `managerId` / `clusterId` sent as
`null` (or a blank string) **free** that allocation. A manager who runs a
*different* salon is moved off it and that salon is returned as `displaced` (BR-02). The users
and salons involved are locked (users first) in one transaction, so a concurrent disable,
archive or move is never overwritten. Unknown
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

Disabling (BR-03) runs in one transaction: `users.active = false` and all their `sessions`
rows are deleted, so they are signed out at once. Sign-in then answers 403
`ACCOUNT_DISABLED`. **Everything assigned to them stays**, salons included, so enabling
restores it all. The admin account cannot be disabled (400 "The admin account cannot be
deactivated."). 404 for an unknown id.

### 2.8 `PATCH /users/:id/password`

| | |
| --- | --- |
| Who | `admin` only (only the admin sets passwords). `cluster` / `manager` → 403; no session → 401. |
| Body | `{ password }`, checked against the password policy (400 `VALIDATION` "Password needs …") |
| Success | 200, `{ id }` |

Stores a new bcrypt hash and, in the same transaction, deletes every session the user has,
so the old password's sign-ins end at once. When the admin changes their **own** password,
their current session is kept and only their other sessions end. Works on disabled
accounts too (they still cannot sign in until enabled). 404 for an unknown id.

### 2.9 `DELETE /salons/:id`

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
| Seed: no demo people or salons (2026-12-02). `db:seed` adds only a missing admin, settings and checklists, and changes nothing that exists | `src/db/seed/` |
| Test people and salons (34 users, 5 salons) live in the tests and only reach throwaway schemas | `test/fixture.ts` |
| Test passwords follow `<Name>@1234` (admin: `Admin@123`) | `test/fixture.ts` |
| `GET /bootstrap` `salons[]` now carries `managerId` / `clusterId` next to the names, so the salon edit form can preselect the current managers | `src/auth/auth.service.ts` (`scoped_salons`) |

Production runs `npm run migrate` on deploy; it does not run the seed. Production users therefore have `email = null` until one is set, and none of the demo users exist there.

---

## 4. Rules and decisions

| Decision | Detail | Recorded |
| --- | --- | --- |
| Passwords | ≥ 8 chars, a lowercase letter, an uppercase letter, a number, a special character (whitespace does not count) | `password-policy.ts`, used by `POST /users` and the seed |
| One admin account | Head office has a single admin (created by `db:seed` on a new database). `POST /users` refuses `role: admin`; the form shows Admin as unavailable. | `scope.md` §17, 2026-11-30 |
| Staff are users | Role `staff`, one salon (`users.salon_id`, migration `0003_staff_role`). Admin manages all; cluster and salon managers only the staff of their own salons, through the same `/users` routes (checked per target in `users.service`). Admin places staff in Settings → Users. Cluster managers use **Salons & Users** (`/salons`), salon managers **Staff** (`/staff`). **Not built:** the approval rule. | `scope.md` BR-39, 2026-12-02 |
| Users have an email | optional and unique | `scope.md` §4.1, §17 |
| No People menu | users managed in Settings | `scope.md` §7.1, §17 |
| Edit in place | One drawer per record: the footer's Edit swaps the body into a form; there is no second drawer. Saving returns to the view and reloads the list. | `design.md` §5 Drawer, 2026-11-30 |
| Role changes free allocations | `PATCH /users/:id` nulls `salons.manager_id` / `cluster_id` when the role leaves `manager` / `cluster` (BR-03). `PATCH /salons/:id` does the same when an allocation is sent as null. | `users.service.ts`, `salons.service.ts`, 2026-11-30 |
| One salon per manager, moved on reassignment | BR-02: assigning a manager who runs another salon frees that salon in the same transaction and returns `displaced`. Done on `POST /salons` and `PATCH /salons/:id`, so one save covers it; the separate `PATCH /salons/:id/allocation` in `scope.md` §6.2 is not built. | `salons.service.ts`, 2026-12-02 |
| Deactivation blocks sign-in only | Salons and all assigned work stay with the user, who shows as Deactivated (also on their salon) and cannot sign in. They stay selectable only as the current manager of that salon. | `scope.md` BR-03, `users.service.ts`, `salon-person.tsx`, `manager-move.ts`, 2026-12-02 |
| Delete = archive | `DELETE /salons/:id` sets `archived`; nothing is hard-deleted. | `salons.service.ts`, 2026-11-30 |
| Who sets passwords | Admin for anyone; cluster and salon managers for their staff (BR-39). At most 72 bytes (bcrypt). Details save first, then the password; if only the password fails, the form says so, the saved details are shown, and it stays open. | `users.service.ts`, `user-edit-form.tsx`, 2026-12-02 |
| Sign-in limit | 10 failed sign-ins per minute per address, 20 per account → 429 `RATE_LIMITED`. Successes do not count. In memory, per process. | `login-limiter.ts`, 2026-12-02 |
| Disabled accounts stay private | `ACCOUNT_DISABLED` is answered only after the right password. | `auth.service.ts`, 2026-12-02 |
| Drawers stay open while saving | Closing is blocked until the save settles; user and salon edits send only changed fields. | `user-details-drawer.tsx`, `user-edit-form.tsx`, 2026-12-02 |
| Confirm destructive actions | Deactivate, Activate and Delete open the shared Alert (`src/defaultcomponents/alert.tsx`) above the drawer; it stays open while the request runs and shows failures inline. | `design.md` §5 Dialog, Drawer, 2026-11-30 |
| Density pass | Global type scale down ~6% (body 15px) and control heights 44 → 40; drawer actions 32px; in-drawer edit forms use a compact variant. | `design.md` §3.2, §4, §5 Drawer, 2026-11-30 |

## 5. Roles and salon rules — verified state

> **Predates the staff role** (verified 2026-11-30). The code now has four roles and BR-39
> permissions on `/users`; where this section says admin only for `/users` writes, managers
> may also change the staff of their own salons. The approval rule (BR-38) and
> on-behalf (BR-40) are not built.

Checked against the code on **2026-11-30** (controllers, services, DTOs, both drawer
components), not against the earlier plan. This is the section to read before touching
users or allocations.

### 5.1 Model

Three roles. There is **no allocation table**: an allocation *is* two nullable columns
on the salon, which is why every rule below lives in one of two places.

| Role | Allocated through | Cardinality | Scope (`salonIds`) |
| --- | --- | --- | --- |
| `admin` | nothing | exactly one account | every non-archived salon |
| `cluster` | `salons.cluster_id` (indexed) | many salons | `where cluster_id = me` |
| `manager` | `salons.manager_id` (unique) | **at most one** | `where manager_id = me` |

Scope is recomputed from those columns on every request in `session.guard.ts`, so an
allocation change takes effect on the next call — no re-login, no cached actor.

### 5.2 Who may call what (from the controllers)

| Action | admin | cluster | manager |
| --- | --- | --- | --- |
| `GET /users` | everyone | salon managers whose salon is in their cluster | 403 |
| `POST /users` | ✓ | 403 | 403 |
| `PATCH /users/:id` (`/active`, `/password`) | ✓ | 403 | 403 |
| `POST /salons`, `PATCH /salons/:id`, `DELETE /salons/:id` | ✓ | 403 | 403 |
| Settings screen (nav) | ✓ | hidden | hidden |

The cluster branch of `GET /users` is therefore **API-only**: a cluster manager has no
screen that calls it (Settings is hidden for them).

### 5.3 Invariants and where they are enforced

| Rule | Enforced in | Failure |
| --- | --- | --- |
| One admin account | `CreateUserDto` (cluster/manager only) + `users.service.update` (`(before===admin) !== (role===admin)`) | 400 `{ field: 'role' }` |
| The admin cannot be deactivated | `users.service.setActive` | 400 "The admin account cannot be deactivated." |
| A manager runs at most one salon | `salons_manager_id_unique` **and** row locks plus `release()` in `create`/`update` | old salon freed, returned as `displaced` |
| A cluster manager may hold many salons | nothing, by design | — |
| Only the right role may occupy an allocation column | `salons.service.check()` | 400 "Choose a salon manager; that account is not one." |
| Only an active account may be allocated | `check()` | 400 "That salon manager's account is disabled." |
| **Only allocations that change are re-validated** | `salons.service.update` passes `check()` `undefined` for unchanged ids | editing a salon whose manager was later disabled still works |
| Role change frees allocations | `users.service.update` nulls `manager_id` / `cluster_id` in the same request | 200, `salons: []` |
| Disable ends sessions and keeps allocations | `users.service.setActive` (one transaction) | 200, `salons` unchanged |
| Archive frees allocations and hides the salon | `salons.service.archive` (sets `archived`, nulls both columns) | 200; the salon 404s on `PATCH` afterwards |
| Salon code is unique | DB unique + pre-check; upper-cased before both | 409 `{ field: 'code' }` |
| Password policy + revocation | `SetPasswordDto` (`password-policy.ts`) and `setPassword`, which deletes every other session | 400 / 200 |
| Only admin writes | `@Roles('admin')` on all write routes | 403 |

### 5.4 UI rules on top

- **Create user**: role radio is salon manager (default) / cluster, with Admin shown but
disabled; password checklist is live.
- **Edit user**: admin's role is locked to admin and locked out for everyone else; an
optional **New password** field appears in the same form (saving it signs the user out
everywhere). Helper text says a role change frees any salon they run.
- **Create / edit salon**: manager dropdown = all active managers, with "(runs X)" on those who
run another salon; choosing one shows a warning before saving (`manager-move-warning.tsx`).
Cluster dropdown = all active cluster managers; *Unassigned* clears an allocation.
- **Footer actions** confirm through the shared `Alert` before calling the API
(Deactivate/Activate, Delete). Deleting a salon archives it; records are kept.

### 5.5 Behaviours that look surprising but are intended

- A deactivated manager keeps their salon, so nobody runs its day until they are activated or replaced (BR-03).
- Assigning a manager who runs another salon moves them in one save and leaves the old salon
  unallocated (BR-02).
- An archived salon keeps its code, so the code cannot be reused by a new salon (the DB
  unique index is global and neither pre-check filters `archived`).
- `PATCH /salons/:id` 404s for an archived salon — it is hidden, not editable.
- A cluster manager's `GET /users` never includes other cluster accounts or the admin.

### 5.6 Open gaps and risks

| # | Gap | Where it bites | Suggested move |
| --- | --- | --- | --- |
| 1 | ~~No BR-02 "move anyway" flow~~ | — | done 2026-12-02 |
| 2 | A code stays taken forever after archive | `create`/`update` code checks (no `archived` filter) | decide: allow reuse (partial unique index on `archived = false`) or keep and document |
| 3 | No audit trail | `users`/`salons` writes; `users.created_at` exists but is never returned | add `created_by` / `updated_by` if the client wants traceability |
| 4 | An unallocated manager looks fine in the table | `users-table.tsx` Status column; the "not allocated" count was removed at the client's request | optional subtle "no salon" hint; needs a client decision |
| 5 | Cluster accounts can read `GET /users` with no screen for it | `users.controller.list` vs `app-shell.tsx` nav | decided 2026-12-02: cluster and salon managers get a **Staff** screen (BR-39) |
| 6 | Users can be disabled but never deleted | by design? not stated anywhere | confirm with the client and record it here |
| 7 | Password reset is allowed for a disabled account | `setPassword` (works by design; they still cannot sign in) | keep, but say so in the UI copy |

### 5.7 Order I would work them in

1. ~~Gap 1 (move/BR-02)~~ — done 2026-12-02.
2. Gap 2 (code reuse) — cheap, and prevents a confusing 409 on a new salon.
3. Gap 5 (Staff screen) — decided 2026-12-02; build with the staff role (BR-39).
4. Gaps 3, 4, 6, 7 — defer until the client asks; each needs a decision or a line of copy, not code.

---

## 6. Frontend (for reference)

Repo `sma-frontend`, `src/modules/settings/`:

| File | What it is |
| --- | --- |
| `settings-page.tsx` | Tabs **Users** / **Salons** (ui-sdk Tabs, recessed neumorphic track). Each tab's action sits at the right of the tab row: **Create user** (`FaUserPlus`) on Users, **Create salon** on Salons — the client's `public/store-create.svg` store-with-plus glyph. Icon-only on phone. |
| `users-table.tsx` | Name, Role, Username, Email, Phone, Status. Header and footer fixed; only rows scroll; always 70% of the window tall on desktop. Footer: total, active, disabled. Rows open the details drawer; the name is a button for keyboard users. |
| `user-details-drawer.tsx` | One drawer per user with two modes. **View**: name in the compact 48px header, container cards — **Account** (role, username, status), **Contact** (email, phone), **Access** (what they see, plus the salons they manage/supervise as chips) — and a footer with **Edit** (primary bevel) and **Deactivate** (danger; **Activate** for a disabled user; hidden for the admin), confirmed by the Alert. **Edit**: the same drawer swaps its body for the edit form; saving returns to the view with the saved values. |
| `user-edit-form.tsx` | The edit body (a plain form, not a drawer): prefilled name, role, username, optional email/phone, and an optional **New password** with the live rule checklist (after saving, the drawer confirms the user was signed out everywhere). Admin is locked on the admin account and unavailable for everyone else; helper text explains the role/allocation effect. 409s show under the clashing field. |
| `create-user-drawer.tsx` | Right drawer form: name, role (salon manager default; cluster; admin disabled), username, optional email/phone, password with a live 5-rule checklist. 409s show under the clashing field. On success the list reloads. |
| `salons-table.tsx` | Name, Code, Location, Manager, Cluster manager; "Not allocated" when empty; footer count. Rows open the salon details; the name is a button for keyboard users. |
| `salon-details-drawer.tsx` | One drawer per salon, same two modes. **View**: compact header, container cards — **Salon** (code, location), **Allocation** (salon manager, cluster manager, "Not allocated" pill when missing, staff count), **Access** (who can see it) — footer **Edit** and **Delete** (archives, confirmed by the Alert). **Edit**: swaps in the salon edit form. |
| `salon-edit-form.tsx` | The salon edit body (a plain form): prefilled name, code, location, plus the manager/cluster dropdowns from `assign-select.tsx` (every active manager; those running another salon are marked, with a warning before they are moved). After a move the drawer confirms it. Only changed fields are sent. Saving returns the drawer to the view. |
| `assign-select.tsx` | Shared optional manager dropdown ("Unassigned" first) used by the create and edit salon forms. |
| `create-salon-drawer.tsx` | Right drawer form: salon name, code (2–6 letters/numbers, upper-cased), location, and two optional dropdowns — **Salon manager** (all active managers; one running another salon is marked and warned about) and **Cluster manager** (all active ones), both defaulting to *Unassigned*. A 409 shows under the code field, or as a form error for a manager conflict. On success the page reloads, so the new salon appears with its allocations. |
| `src/api/users.ts` | `listUsers`, `createUser`, `updateUser(id, input)`, `setUserActive(id, active)`, `setUserPassword(id, password)` → `GET/POST /users`, `PATCH /users/:id`, `/active`, `/password`. |
| `src/api/salons.ts` | `createSalon`, `updateSalon(id, input)`, `archiveSalon(id)` → `POST /salons`, `PATCH /salons/:id`, `DELETE /salons/:id`. |
| `src/routes/_authed/settings.tsx` | Loads `GET /users`; salons from bootstrap; shows the default `Loader` while loading. |
| `src/routes/_authed/salons.tsx`, `viewer.ts` | Cluster manager's **Salons & Users**: the same `SettingsPage` with `viewer="cluster"` (no Create salon, salons and managers view only, staff managed). Admin still sees the placeholder; managers and staff are sent to their landing page. |
| `src/routes/_authed/staff.tsx`, `staff-page.tsx` | Salon manager's **Staff**: the same table and drawers with `viewer="manager"` (no role or salon choice). Other roles are sent to their landing page. |
| `password-policy.ts`, `password-rules.tsx` | The password rules (mirroring the server) and the live checklist, shared by Create user and the edit form. |
| `src/defaultcomponents/alert.tsx` | Shared confirmation dialog (ui-sdk `AlertDialog`): title, consequence, Cancel + action at the 32px drawer-action size; stays open while the action runs, shows errors inline. |
| `src/defaultcomponents/loader.tsx` | Shared spinner (Uiverse.io, PriyanshuGupta28), theme-aware, announced to screen readers. |

Phone: rows become separate cards, the tabs stay pinned under the top bar, and the table footer docks to the bottom of the screen.

Density (2026-11-30, `design.md` §3.2/§4/§5): body 15px, table 13/12 with 40px rows,
controls 40px, drawer actions 32px. The in-drawer edit forms use `.user-form--compact`
so their labels, fields and buttons match the read-only view they replace; the create
drawers keep the roomier sizes. Form controls stay 16px below 640px so iOS does not zoom.

---

## 7. Tests

| Suite | Covers |
| --- | --- |
| `test/users.e2e-spec.ts` (7) | `GET /users`: admin sees all in order; salons per user; email; no password data; cluster sees own managers only (BR-01); manager 403 (BR-04); ≤ 3 statements |
| `test/create-user.e2e-spec.ts` (15) | `POST /users`: create + appears in list + can sign in; bcrypt hash stored; trimming/lower-casing/blank → null; username and email conflicts (409 + field); weak password, bad email, bad username, unknown role, second admin, missing name (400); unknown fields refused; cluster and manager 403; 401 without session |
| `test/create-salon.e2e-spec.ts` (25) | `POST /salons`: create + appears in `GET /bootstrap`; `archived = false`; trimming and code upper-casing; taken code 409 + field (including a different case); blank/long/invalid name, code and location (400); unknown fields refused (no id/archived smuggling); cluster and manager 403; 401 without session; a manager's bootstrap never gains the new salon (BR-01). Assignments: both set and the salon lands on that manager's bootstrap next request; a cluster manager keeps several salons; blank ids count as not given; a manager who already runs a salon is moved and `displaced` returned (BR-02), and nobody moves when the salon is refused; unknown id and wrong role → 400 per field; a disabled account → 400 (BR-03) |
| `test/update-user.e2e-spec.ts` (20) | `PATCH /users/:id`: edit + list reflects it; only sent fields change; blank email/phone cleared to null; username and email conflicts (409 + field) and keeping your own values is not a conflict; blank name, short/bad username, bad email, long phone (400); unknown fields refused (no password/active/id smuggling); role manager→cluster frees the salon, cluster→manager frees their salons (BR-03), same role keeps them; promoting someone or demoting the admin refused (400 field `role`); the admin can edit their own details; 404 for an unknown id; cluster and manager 403; 401 without session; no password data |
| `test/update-salon.e2e-spec.ts` (28) | `PATCH /salons/:id`: edit + bootstrap reflects it; only sent fields change; reallocation of manager and cluster manager; allocations freed when sent as null/blank; a manager running another salon is moved with `displaced` (BR-02; own manager is fine), nobody moves on a refused edit, two simultaneous moves leave one salon, a concurrent archive/free/disable is not overwritten; taken code → 409 field `code` (own code is fine); blank/bad name, code and location, unknown or wrong-role or disabled accounts → 400; unknown fields refused (no id/archived smuggling); 404 unknown id; cluster and manager 403; 401 without session |
| `test/user-active.e2e-spec.ts` (12) | `PATCH /users/:id/active`: cluster and manager 403; 401; bad bodies 400; the admin cannot be disabled; 404; disabling ends the live session, blocks sign-in (`ACCOUNT_DISABLED`), deletes session rows and keeps the salon; a deactivated manager can be replaced but not given another salon; enabling restores sign-in with the salon still theirs; disabling a cluster manager keeps all their salons |
| `test/user-password.e2e-spec.ts` (10) | `PATCH /users/:id/password`: cluster and manager 403; 401; weak, missing and extra-field bodies 400; 404; old password stops working and the new one signs in, bcrypt hash stored; every open session ends; the admin changing their own password stays signed in while their other sessions end |
| `test/archive-salon.e2e-spec.ts` (8) | `DELETE /salons/:id`: cluster and manager 403; 401; archives (row kept, leaves bootstrap, manager freed); gone from the manager's and cluster manager's scope; the freed manager can take another salon; archiving or editing again is 404; unknown id 404 |
| `test/scope.e2e-spec.ts` (25 + 1 todo) | `GET /users`, `POST /users`, `PATCH /users/:id`, `PATCH /users/:id/active`, `PATCH /users/:id/password`, `POST /salons`, `PATCH /salons/:id` and `DELETE /salons/:id` refuse requests without a session (no cookie and forged cookie), plus health/login stay public |
| Frontend `src/modules/settings/*.spec.tsx` (10 files) | tabs, Create user / Create salon action visibility, users table (rows, name button, footer actions, edit mode in the same drawer and back on Cancel), user details drawer (click and keyboard, container groups), salon details drawer (facts, unallocated, access note, footer, edit mode and back, closed), create user form (submit, password checklist, conflict, default role, admin disabled), user edit form (prefill, save, role change, email conflict, one-admin error, admin role locked, cancel), salon edit form (prefill, save, freeing allocations, offered managers, code and manager conflicts, validation, cancel), create salon form (submit with code upper-cased, unassigned default, filter to free managers, assigning both, back to unassigned, taken code, manager conflict, server error), salons table |

Totals (2026-12-02): **24 unit + 240 integration** on the backend (one `todo` for the
future `OUT_OF_SCOPE` case), **120** frontend tests across all files (including
`alert.spec.tsx`, the deactivate/delete flows and the new-password field).

Per file: `scope` 25 (+1 todo), `users` 8, `staff` (new), `user-active` 12, `user-password` 10,
`create-user` 15, `create-salon` 25, `update-user` 20, `update-salon` 28, `archive-salon` 8,
`auth` 17, `actor` 12.

Run: `npm run verify` (backend: lint, typecheck, unit, integration, build). Integration
tests use a throwaway Postgres schema per file; dev data is untouched. The frontend's
`vitest.config.ts` sets `testTimeout: 20_000` because the form specs type through
userEvent in jsdom and exceeded the 5s default when files run in parallel.

---

## 8. History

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

## 9. Next

Ordered so the implementing agent can take them top down; the first three come from §5.6.

1. ~~**BR-02 move flow (§5.6 gap 1)**~~ — done 2026-12-02.
2. **Salon code reuse after archive (§5.6 gap 2)** — decide whether a new salon may reuse an
   archived salon's code (partial unique index on `archived = false`) or keep the global
   one and document it. Touches `drizzle/` (new migration), `salons.service` pre-checks.
3. **Staff role, Staff screen and role menus (§5.6 gap 5)** — decided; build per `scope.md` M3
   item 7 (BR-38–BR-40). Settings stays admin only.
4. **`GET /salons`** — retire the bootstrap projection (`scope.md` §6.2). Needed once salon
   filters/paging or a non-bootstrap salon list appear.
5. **Checklists and workflow settings** — `/checklists` editor (BR-16), `GET`/`PATCH
   /settings` (BR-17).
6. **Admin hand-over** — with one admin account there is no way to replace them in the app;
   decide whether a "transfer admin" action is needed.
7. **Deferred, decision-only (§5.6 gaps 3, 4, 6)** — audit columns, an "unallocated manager"
   hint in the table (the count was removed on request), and whether users may ever be
   deleted rather than disabled.