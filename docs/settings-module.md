# Settings module

Status: **in progress** (stage M3, `scope.md` §9). Last updated 2026-12-07.
Covers users and salons: the admin **Settings** screen, the cluster manager's
**Salons & Staffs** view under Settings, the salon manager's **Staff**, and the backend they call.
Business rules referenced: BR-01 (scope), BR-02 (one salon per manager), BR-03 (deactivated
users), BR-04 (who may write), BR-39 (staff accounts), BR-41 (activity log), BR-42 (menu permissions). BR-38 (approvals) and BR-40 (admin on
behalf) are decided in `scope.md` and not built.

---

## 1. What exists today

| Area | Built | Not built yet |
| --- | --- | --- |
| Users: list | `GET /users`, Users tab table | search / filter (removed at the client's request) |
| Users: create | `POST /users`, Create user form; staff get a salon | — |
| Users: view | details drawer, container cards (Account / Contact / Access) | — |
| Users: change | `PATCH /users/:id`, edit **in place** in the same drawer | — |
| Users: password | `PATCH /users/:id/password`, optional **New password** field in the drawer's edit mode (admin for anyone, managers for their staff); own password: `POST /auth/password`, key button by the account in the sidebar (every role) | — |
| Users: disable | `PATCH /users/:id/active`, **Deactivate** / **Activate** in the drawer footer, confirmed by an Alert | — |
| Salons: list | Salons tab table (from `GET /bootstrap`) | dedicated `GET /salons` |
| Salons: view | details drawer, container cards (Salon with hours / Allocation with staff count / Access) | — |
| Salons: create | `POST /salons`, Create salon form (optional manager, cluster manager, opening and closing time) | — |
| Salons: change | `PATCH /salons/:id` (edit, hours, reallocate or free), edit in place in the same drawer | — |
| Salons: hours | opening and closing time per salon; Hours column and drawer row. Admin edits, others view | hours that differ by weekday; nothing uses the hours yet (no "late" calculation) |
| Activity log (BR-41) | `settings_log`, `GET /settings/logs`, **Logs** button and drawer | a button for staff (to be discussed); logs of other modules |
| Menu permissions (BR-42) | `role_menus`, `GET`/`PUT /permissions`, **Permissions** tab with a card per role | per-person exceptions (not wanted); screens of other modules for the extra roles |
| Checklists (plain) | built 2026-12-03, its own module: `backend/docs/checklist-module.md` | — |
| Staff accounts (BR-39) | role `staff`, one salon each; **Settings → Salons & Staffs** for cluster managers, **Staff** (the same `/settings` screen) for salon managers | approvals (BR-38), on-behalf (BR-40) |
| Salons: delete | `DELETE /salons/:id` archives (never a hard delete), **Delete** in the drawer footer, confirmed by an Alert | — |
| Checklists, workflow settings | — | `/checklists` editor, `GET`/`PATCH /settings` |

Navigation: the old **People** menu and `/people` route were removed. Admins use **Settings → Users / Salons**. Cluster managers have a hard-coded **Salons & Staffs** sidebar entry that opens the scoped Users / Salons view under `/settings`; it is not a permission menu. Salon managers have the same entry, named **Staff**, showing their salon's staff. It is one menu with a name per role, always there for these three roles and not a permission; `/staff` redirects to `/settings`. The obsolete `salons` and `staff` permissions were removed (`staff` in migration `0040`, 2026-12-12); staff cannot access account management.

---

## 2. API

All routes sit under `/api/v1`, need a session cookie, and use the standard envelope: `{ data }` on success, `{ error: { code, message, details? } }` on failure. Requests that change data must come from an origin in `CORS_ORIGINS`.

### 2.1 `GET /users`

| | |
| --- | --- |
| Who | `admin` (everyone), `cluster` (managers and staff of their salons), `manager` (their own staff). `staff` → 403 `FORBIDDEN`. |
| Returns | `UserRow[]`, ordered admin → cluster → manager → staff, then by name |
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
| Who | `admin` (managers and staff); `cluster` and `manager` only `staff`, in their own salons (BR-39). `staff` → 403 `FORBIDDEN`; no session → 401. |
| Body | `{ name, role, username, email?, phone?, password, salonId? }` (`salonId` for staff only; a salon manager's staff default to their own salon) |
| Success | 201, the new `UserRow` (`active: true`; `salons` holds the staff salon, else `[]`) |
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
| `salonId` | staff only, an existing salon that is not archived. Admin: optional. Cluster manager: required, one of theirs. Salon manager: optional, only their own | `Choose a salon.` / `That salon does not exist.` / `You are not allocated to a salon yet.` / `Only staff are given a salon here. Allocate managers from the salon.` |
| anything else | refused (`forbidNonWhitelisted`) | 400 `VALIDATION` |

Errors:

| Status | Code | When | `details` |
| --- | --- | --- | --- |
| 400 | `VALIDATION` | any rule above fails | `{ message: string[] }` (readable messages) |
| 409 | `CONFLICT` | username taken / email in use | `{ field: 'username' \| 'email' }` |
| 403 | `FORBIDDEN` | caller is staff, a manager creating anyone but staff, or origin not allowed | — |
| 403 | `OUT_OF_SCOPE` | the salon is not one of the caller's | — |
| 401 | `UNAUTHORIZED` | no / expired session | — |

Conflicts are checked before insert and again by the unique indexes (Postgres `23505`), so two people creating the same username at once still get a clean 409. Only a bcrypt hash (cost 10) is stored. A new user can sign in immediately. Sign-in trims the username and ignores its case. The chosen salon is locked until commit, so it cannot be archived meanwhile.

### 2.3 Salons (read)

The Salons tab uses the `salons` array already returned by `GET /bootstrap` (scoped: admin all, cluster own, manager own, staff own):

```ts
type SalonSummary = { id; name; code; location; managerId: string | null; clusterId: string | null; managerName: string | null; clusterName: string | null; openTime: string | null; closeTime: string | null }
```

The ids are there so the edit form can preselect the current managers; the names are
there so the table and the details drawer need no lookup.

Scope is applied in SQL. The array is read with bootstrap, and a salon save reloads it. `GET /salons` (`scope.md` §6.2) is not built.

### 2.4 `POST /salons`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` / `staff` → 403 `FORBIDDEN`; no session → 401. |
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
| `openTime`, `closeTime` | optional, either alone; `HH:MM` 24-hour, India time; blank → not given; closing after opening, same day | `Enter the opening time as HH:MM.` / `Enter the closing time as HH:MM.` / `Closing time must be after opening time.` |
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
| Who | `admin` for anyone; `cluster` and `manager` only for staff in their salons (BR-39): anyone else is 403 `FORBIDDEN`, staff of another salon 403 `OUT_OF_SCOPE`. `staff` → 403; no session → 401. |
| Body | any of `{ name, role, username, email, phone, salonId }` — only what is sent changes |
| Success | 200, the updated `UserRow` (with `salons` re-read) |

| Field | Rule | Message on failure |
| --- | --- | --- |
| `name` | trimmed, 1–80 | `Enter a name.` |
| `role` | `admin`, `cluster`, `manager` or `staff`; only admin may change it; see the one-admin rule below | `Choose admin, cluster manager, salon manager or staff.` |
| `username` | trimmed, lower-cased, `^[a-z0-9._-]{3,32}$` | `Username must be 3–32 characters: …` |
| `email` | optional; trimmed, lower-cased, valid, ≤ 254; blank clears it (null) | `Enter a valid email address.` |
| `phone` | optional; trimmed, ≤ 20; blank clears it (null) | `Phone must be 20 characters or fewer.` |
| `salonId` | staff only. Admin: any salon, or null/blank for none. Cluster manager: between their own salons, never none. Salon manager: cannot move staff (403). A deactivated person must be activated first | `Choose a salon.` / `Activate this account before changing its salon.` |
| anything else | refused (`forbidNonWhitelisted`) | 400 `VALIDATION` |

Role rules: the admin keeps `admin` and nobody else can be given it — anything else is
400 `VALIDATION` "There is only one admin account." (details `{ field: 'role' }`). Changing
someone away from `manager`/`cluster` **frees their salons** (BR-03) by nulling
`salons.manager_id` / `salons.cluster_id`; changing away from `staff` clears `users.salon_id`.
Keeping the same role leaves allocations alone. The user row is locked first, so two edits at
once apply one after the other.

Errors: 400 `VALIDATION`, 404 `NOT_FOUND` ("That user no longer exists."),
409 `CONFLICT` with `details.field` `username`/`email`, 403, 401. Password hashes are never
returned, and this endpoint cannot change passwords (that is `/password`, §2.8).

### 2.6 `PATCH /salons/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` / `staff` → 403 `FORBIDDEN`; no session → 401. |
| Body | any of `{ name, code, location, managerId, clusterId, openTime, closeTime }` — only what is sent changes |
| Success | 200, the updated salon in the `SalonSummary` shape, plus `displaced?` (BR-02) |

Same field rules as `POST /salons`, with two differences: `code` is compared against the
other salons only (keeping your own code is fine), and `managerId` / `clusterId` sent as
`null` (or a blank string) **free** that allocation. `openTime` / `closeTime` sent as `null`
or blank are cleared, and a single changed time is checked against the saved other one. A manager who runs a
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
| Who | `admin` for anyone; `cluster` and `manager` only for staff in their salons (as §2.5). `staff` → 403; no session → 401. |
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
| Who | `admin` for anyone; `cluster` and `manager` only for staff in their salons (as §2.5). `staff` → 403; no session → 401. |
| Body | `{ password }`, checked against the password policy (400 `VALIDATION` "Password needs …") |
| Success | 200, `{ id }` |

Stores a new bcrypt hash and, in the same transaction, deletes every session the user has,
so the old password's sign-ins end at once. When the admin changes their **own** password,
their current session is kept and only their other sessions end. Works on disabled
accounts too (they still cannot sign in until enabled). 404 for an unknown id.

### 2.9 `DELETE /salons/:id`

| | |
| --- | --- |
| Who | `admin` only. `cluster` / `manager` / `staff` → 403; no session → 401. |
| Success | 200, `{ id, archived: true }` |

Salons are never hard-deleted (`scope.md` §6.2, FAQ 9). The row is archived
(`archived = true`), its manager and cluster manager are freed, so the manager can be
given another salon, and its staff are left without a salon (admin places them again). It leaves `GET /bootstrap`, the Salons tab and every user's scope;
its records and history stay. Its code can be used again by another salon (2026-12-03). Archiving an
unknown or already archived salon is 404.

### 2.10 `GET /settings/logs`

| | |
| --- | --- |
| Who | every role; no session → 401 |
| Query | `before` (last page's `nextBefore`), `limit` 1–100, default 50; anything else is 400 |
| Success | `{ items, nextBefore }`, newest first |

| Action | Seen by, besides admin |
| --- | --- |
| Sign in, sign out | the person; the salon manager (staff) and cluster manager (staff, salon managers) of their salon then |
| Create, edit, activate, deactivate | whoever did it; the person; their managers then |
| Salon assignment or move | whoever did it; the person; the managers of the old and the new salon |
| Password change | whoever did it; the person |
| Salon create, edit, delete; role menus changed | whoever did it (admin) |

Whatever someone did is also seen by the managers above them. An edit, activation or deactivation keeps the person's salon at
the time in `subject_salon_id` (activations and deactivations since 2026-12-03; earlier ones lack it, so their managers do not see those). One SQL statement decides what each role gets (BR-41 in `scope.md`). Entries are written by
`SettingsLogService.record` inside the change's own transaction (sign-in and sign-out inside
their statement), so refused, failed and no-change saves leave none. Names are copies and there
are no foreign keys. An archived salon is in nobody's scope, so its entries are then visible to
admin and to the people who made them. Failed sign-ins, expired sessions and sessions ended by a
deactivation or password change are not entries. History starts on 2026-12-02.

### 2.11 `GET /permissions`, `PUT /permissions/:role`

Admin only (BR-42). `GET` returns `{ cluster, manager, staff }`, each a list of menus that are on. `PUT` takes
`{ menus }`, the whole list for one role, and returns it. 400 `VALIDATION` for an unknown role or menu,
duplicates, an empty list, or `checklists` for staff. The 10 permission menus exclude the hard-coded Settings screen. A save that changes nothing writes nothing;
otherwise `permissions_changed` is logged with what was turned on and off.

The session guard reads the caller's menus on every request (same statement as their salons) into
`actor.menus`. `/users` and the logs belong to the Settings screen, which admin, cluster and salon
managers always have: their scope limits them, not a menu. Any other menu that is off answers 403
`FORBIDDEN` "You do not have access to this menu." Admin always passes.

---

## 3. Data

| Change | Where |
| --- | --- |
| `users.email text unique` (nullable) | migration `drizzle/0002_dry_hulk.sql`; schema `src/db/schema/organization.ts` |
| `users.salon_id` (staff only, checked by `users_salon_staff_check`), role `staff` | migration `drizzle/0003_staff_role.sql` |
| `settings_log` | migrations `drizzle/0005_settings_log.sql`, `0006_settings_log_subject_salon.sql`; schema `src/db/schema/settings-log.ts` |
| `role_menus` (role, menu; a row = on), filled with the menus each role had | migration `drizzle/0007_role_menus.sql`; schema `src/db/schema/role-menus.ts` |
| `salons.code` unique among live salons only (`salons_code_unique`, partial) | migration `drizzle/0008_salon_code_reuse.sql` |
| `salons.open_time`, `salons.close_time` (`HH:MM`, nullable; checked format and order) | migration `drizzle/0004_salon_hours.sql` |
| Seed: no demo people or salons (2026-12-02). `db:seed` adds only a missing admin, settings and checklists, and changes nothing that exists | `src/db/seed/` |
| Test people and salons (34 users, 5 salons) live in the tests and only reach throwaway schemas | `test/fixture.ts` |
| Test passwords follow `<Name>@1234` (admin: `Admin@123`) | `test/fixture.ts` |
| `GET /bootstrap` `salons[]` carries `managerId` / `clusterId` next to the names (the edit form preselects them) and `openTime` / `closeTime` | `src/auth/auth.service.ts` (`scoped_salons`) |

Production runs `npm run migrate` on deploy; it does not run the seed. Production users therefore have `email = null` until one is set, and the first admin must be created by running `db:seed` with `SEED_ADMIN_PASSWORD`.

**Deploying:** run the migrations before the new code; it reads `salon_id`, `open_time` and
`close_time`, every request reads `role_menus`, and sign-in writes to `settings_log`. Migrations up to `0009` are applied to the database in `.env` (2026-12-03), where the 7
real salons are set to 09:30–20:00.

---

## 4. Rules and decisions

| Decision | Detail | Recorded |
| --- | --- | --- |
| Passwords | ≥ 8 chars, a lowercase letter, an uppercase letter, a number, a special character (whitespace does not count) | `password-policy.ts`, used by `POST /users` and the seed |
| One admin account | Head office has a single admin (created by `db:seed` on a new database). `POST /users` refuses `role: admin`; the form shows Admin as unavailable. | `scope.md` §17, 2026-11-30 |
| Staff are users | Role `staff`, one salon (`users.salon_id`, migration `0003_staff_role`). Admin manages all; cluster and salon managers only the staff of their own salons, through the same `/users` routes (checked per target in `users.service`). Admin places staff in Settings → Users. Cluster managers use **Salons & Staffs** under Settings; salon managers use **Staff** (`/staff`). **Not built:** the approval rule. | `scope.md` BR-39, 2026-12-02 |
| Salon hours | One optional opening and closing time per salon, the same every day (assumed, §5.6). Admin sets them. Separate from the chain-wide `open_time` setting, which bootstrap only passes on. | `salons.service.ts`, `hours-fields.tsx`, 2026-12-02 |
| Seed without demo data | `db:seed` has no people or salons and changes nothing that exists. | `scope.md` §17, 2026-12-02 |
| Users have an email | optional and unique | `scope.md` §4.1, §17 |
| No People menu | users managed in Settings | `scope.md` §7.1, §17 |
| Edit in place | One drawer per record: the footer's Edit swaps the body into a form; there is no second drawer. Saving returns to the view and reloads the list. | `design.md` §5 Drawer, 2026-11-30 |
| Role changes free allocations | `PATCH /users/:id` nulls `salons.manager_id` / `cluster_id` when the role leaves `manager` / `cluster`, and `users.salon_id` when it leaves `staff` (BR-03). `PATCH /salons/:id` does the same when an allocation is sent as null. | `users.service.ts`, `salons.service.ts`, 2026-11-30 |
| One salon per manager, moved on reassignment | BR-02: assigning a manager who runs another salon frees that salon in the same transaction and returns `displaced`. Done on `POST /salons` and `PATCH /salons/:id`, so one save covers it; the separate `PATCH /salons/:id/allocation` in `scope.md` §6.2 is not built. | `salons.service.ts`, 2026-12-02 |
| Deactivation blocks sign-in only | Salons and all assigned work stay with the user, who shows as Deactivated (also on their salon) and cannot sign in. They stay selectable only as the current manager of that salon. | `scope.md` BR-03, `users.service.ts`, `salon-person.tsx`, `manager-move.ts`, 2026-12-02 |
| Delete = archive | `DELETE /salons/:id` sets `archived`; nothing is hard-deleted. | `salons.service.ts`, 2026-11-30 |
| Menus per role | Admin only; whole roles, not people. The 10 registered permission menus exclude the hard-coded Settings screen. Dashboard, Deep clean, Contests and Incentives are not built: greyed out and shown off in the drawer, not counted, their saved setting kept. At least one other stays on; staff never get Checklists. Off is hidden and blocked on the server at once. Never widens scope or BR-39. Menu keys live in code (`src/permissions/menus.ts`, `frontend/src/lib/menus.ts`) and must match. | `scope.md` BR-42, 2026-12-03 |
| Own password | Everyone, whatever menus they have. Needs the current one (wrong guesses count like failed sign-ins, 400 not 401); must differ; ends their other sessions, keeps this one; logged as `password_changed`. | `auth.service.ts`, 2026-12-03 |
| Who sets passwords | Admin for anyone; cluster and salon managers for their staff (BR-39). At most 72 bytes (bcrypt). Details save first, then the password; if only the password fails, the form says so, the saved details are shown, and it stays open. | `users.service.ts`, `user-edit-form.tsx`, 2026-12-02 |
| Admin locked out | `npm run admin:reset-password` (deployed: `admin:reset-password:prod`) sets the password from `ADMIN_NEW_PASSWORD`, reactivates the account, ends its sessions and logs it as "Server command". Needs server and database access; refuses unless there is exactly one admin. | `src/db/reset-admin.ts`, 2026-12-03 |
| Sign-in limit | 10 failed sign-ins per minute per address, 20 per account → 429 `RATE_LIMITED`. Successes do not count. In memory, per process. | `login-limiter.ts`, 2026-12-02 |
| Disabled accounts stay private | `ACCOUNT_DISABLED` is answered only after the right password. | `auth.service.ts`, 2026-12-02 |
| Drawers stay open while saving | Closing is blocked until the save settles; user and salon edits send only changed fields. | `user-details-drawer.tsx`, `user-edit-form.tsx`, 2026-12-02 |
| Confirm destructive actions | Deactivate, Activate and Delete open the shared Alert (`src/defaultcomponents/alert.tsx`) above the drawer; it stays open while the request runs and shows failures inline. | `design.md` §5 Dialog, Drawer, 2026-11-30 |
| Density pass | Global type scale down ~6% (body 15px) and control heights 44 → 40; drawer actions 32px; in-drawer edit forms use a compact variant. | `design.md` §3.2, §4, §5 Drawer, 2026-11-30 |

## 5. Roles and salon rules — verified state

Checked against the code on **2026-12-02**. Read this before touching users or allocations.

### 5.1 Model

Four roles. There is **no allocation table**: managers are allocated by two nullable columns
on the salon, staff by one nullable column on the user.

| Role | Allocated through | Cardinality | Scope (`salonIds`) |
| --- | --- | --- | --- |
| `admin` | nothing | exactly one account | every non-archived salon |
| `cluster` | `salons.cluster_id` (indexed) | many salons | `where cluster_id = me` |
| `manager` | `salons.manager_id` (unique) | **at most one** | `where manager_id = me` |
| `staff` | `users.salon_id` (indexed) | **at most one**; many staff per salon | their own salon |

Scope is recomputed from those columns on every request in `session.guard.ts`, so an
allocation change takes effect on the next call — no re-login, no cached actor. Lists are
filtered in SQL; the frontend's `viewer` only hides controls.

### 5.2 Who may call what

| Action | admin | cluster | manager | staff |
| --- | --- | --- | --- | --- |
| `GET /users` | everyone | managers and staff of their salons | own staff | 403 |
| `POST /users` | managers and staff | staff, in a salon of theirs | staff, in own salon | 403 |
| `PATCH /users/:id` | anyone | staff of their salons, incl. moving between them | own staff, no moving | 403 |
| `PATCH /users/:id/active`, `/password` | anyone (admin cannot be deactivated) | staff of their salons | own staff | 403 |
| change a role | ✓ | 403 | 403 | 403 |
| `POST /salons`, `PATCH /salons/:id`, `DELETE /salons/:id` | ✓ | 403 | 403 | 403 |
| Screen | Settings | Settings → Salons & Staffs | Staff | none |

Staff without a salon can be managed by admin only. A manager who is replaced loses control
of the salon's staff on the next request; the staff stay with the salon.

### 5.3 Invariants and where they are enforced

| Rule | Enforced in | Failure |
| --- | --- | --- |
| One admin account | `CreateUserDto` (cluster/manager/staff only) + `users.service.update` (`(before===admin) !== (role===admin)`) | 400 `{ field: 'role' }` |
| The admin cannot be deactivated | `users.service.setActive` | 400 "The admin account cannot be deactivated." |
| A manager runs at most one salon | `salons_manager_id_unique` **and** row locks plus `release()` in `create`/`update` | old salon freed, returned as `displaced` |
| A cluster manager may hold many salons | nothing, by design | — |
| Only the right role may occupy an allocation column | `salons.service.check()` | 400 "Choose a salon manager; that account is not one." |
| Only an active account may be allocated | `check()` | 400 "That salon manager's account is disabled." |
| **Only allocations that change are re-validated** | `salons.service.update` passes `check()` `undefined` for unchanged ids | editing a salon whose manager was later disabled still works |
| Role change frees allocations | `users.service.update` nulls `manager_id` / `cluster_id` / `salon_id` in the same transaction | 200, `salons: []` |
| Disable ends sessions and keeps allocations | `users.service.setActive` (one transaction) | 200, `salons` unchanged |
| Archive frees allocations and hides the salon | `salons.service.archive` (sets `archived`, nulls both columns and its staff's `salon_id`) | 200; the salon 404s on `PATCH` afterwards |
| Salon code is unique | DB unique + pre-check; upper-cased before both | 409 `{ field: 'code' }` |
| Password policy + revocation | `SetPasswordDto` (`password-policy.ts`) and `setPassword`, which deletes every other session | 400 / 200 |
| Only admin writes salons | `@Roles('admin')` on the salon write routes | 403 |
| Managers change only their own staff | `users.service` `lockTarget`, `newStaffSalon`, `assertMayMove` | 403 `FORBIDDEN` / `OUT_OF_SCOPE` |
| Only staff have `salon_id` | service + `users_salon_staff_check` | 400 |
| Closing after opening, valid times | DTOs, `checkHours`, `salons_hours_check` and the two format checks | 400 |
| No lost updates | rows locked in transactions, users before salons, in id order | — |

### 5.4 UI rules on top

- **Create user**: for admin the role radio is salon manager (default) / cluster / staff, with
  Admin shown but disabled, and staff may be given a salon. A cluster manager creates staff only
  and must choose a salon (preselected if they have one). A salon manager sees neither choice.
  Password checklist is live.
- **Edit user**: admin's role is locked to admin and locked out for everyone else; an
optional **New password** field appears in the same form (saving it signs the user out
everywhere). Helper text says a role change frees any salon they run.
Managers see no role choice; only admin and cluster managers see the staff salon.
- **Create / edit salon**: manager dropdown = all active managers, with "(runs X)" on those who
run another salon; choosing one shows a warning before saving (`manager-move-warning.tsx`).
Cluster dropdown = all active cluster managers; *Unassigned* clears an allocation.
- **Salon details** show hours ("9:30 am – 8:00 pm" or "Not set") and the staff count
  ("7", "7 (1 deactivated)" or "No staff yet").
- **Cluster manager**: salons and salon managers are view only (no Create salon, Edit or Delete);
  with no salons the page says to ask the admin.
- **Footer actions** confirm through the shared `Alert` before calling the API
(Deactivate/Activate, Delete). Deleting a salon archives it; records are kept.

### 5.5 Behaviours that look surprising but are intended

- A deactivated manager keeps their salon, so nobody runs its day until they are activated or replaced (BR-03).
- Assigning a manager who runs another salon moves them in one save and leaves the old salon
  unallocated (BR-02).
- An archived salon keeps its code in its row, and another salon may use the same code (the unique index and
  both pre-checks look at live salons only, 2026-12-03).
- `PATCH /salons/:id` 404s for an archived salon — it is hidden, not editable.
- A cluster manager's `GET /users` never includes other cluster accounts, the admin, or people
  without one of their salons. Likewise a salon manager sees their staff only.
- Deactivated staff cannot be moved until activated, but stay in their salon and count there.
- Admin opening `/salons` still sees a placeholder; they manage salons in Settings.

### 5.6 Open gaps and risks

| # | Gap | Where it bites | Suggested move |
| --- | --- | --- | --- |
| 1 | ~~No BR-02 "move anyway" flow~~ | — | done 2026-12-02 |
| 2 | ~~A code stays taken forever after archive~~ | — | done 2026-12-03: unique among live salons only, migration `0008_salon_code_reuse` |
| 3 | ~~No audit trail~~ | — | done 2026-12-02: the activity log (BR-41) records who did what. `created_by` / `updated_by` columns on the rows are a different thing and not planned unless the client asks |
| 4 | An unallocated manager or staff member looks fine in the table | `users-table.tsx` Status column; the "not allocated" count was removed at the client's request | optional subtle "no salon" hint; needs a client decision |
| 5 | ~~Cluster accounts can read `GET /users` with no screen~~ | — | done; available in the cluster Settings view |
| 6 | ~~Users can be disabled but never deleted~~ | — | client, 2026-12-04: keep disable only, no delete for now |
| 7 | ~~Password reset is allowed for a disabled account~~ | — | kept by design; done 2026-12-04: the edit form and the saved message say a deactivated account cannot sign in until it is activated again |
| 8 | ~~Are hours the same every day?~~ | — | client, 2026-12-04: yes, one opening and closing time per salon |
| 9 | Does "late" use each salon's own opening time? | `scope.md` says so; not built | confirm before building it |
| 10 | Approval chain default | decided `cluster`; DB, seed and code fallback are still `cluster_admin`. Checklist approvals are two-tier (cluster, then admin) for now | client, 2026-12-04: checklists now have an **Admin approval** switch in Config (off: cluster manager only); the BR-38 chain setting is still to align |
| 11 | ~~Delete alert does not mention staff~~ | — | done 2026-12-03 |
| 12 | No full click-through in a real browser yet (main pages, Permissions and Change password were looked at) | Settings, Salons & Staffs, Staff | try each role before calling the module done |
| 13 | Most passwords follow a known pattern; no forced change at first sign-in | — | client, 2026-12-04: accepted, internal app |
| 14 | The per-address sign-in limit trusts any `X-Forwarded-For` (the per-account limit still holds) | — | client, 2026-12-04: accepted, internal app |
| 15 | ~~Admin can set their own password without the current one~~ | — | done 2026-12-04: `PATCH /users/:id/password` refuses your own id (400, "Change your own password with Change password…"); the admin's edit form shows that line instead of the field |
| 16 | ~~A password reset at the instant of a sign-in can leave that session alive~~ | — | done 2026-12-04: `signIn` makes the session only if the checked hash is still current and the account active, holding the user row (`for share`), so a reset waits and then signs it out |
| 17 | ~~Switching off the Checklists menu does not hide checklist data~~ | — | done 2026-12-04: `GET /bootstrap` sends the lists only to roles with the Checklists menu on; the chain settings stay (not checklist data, and the frontend does not read them) |

Gaps 13–17 come from the code review of 2026-12-03 (roles, permissions, salons, users), which found no way to see or
change what a role may not. The client chose to fix them later.

### 5.7 Order I would work them in

1. ~~Gap 1 (move/BR-02)~~ — done 2026-12-02.
2. ~~Gap 2 (code reuse)~~ — done 2026-12-03.
3. ~~Gap 5 (Staff screens)~~ — done 2026-12-02.
4. Gap 12 (browser check per role); gap 11 is done.
5. Gaps 8 and 9 — confirm before anything uses the hours. Gap 10 — with BR-38.
6. Gap 13 before launch, with 14–16; gap 17 with the checklist screens.
7. Gaps 4, 6, 7 — defer until the client asks; each needs a decision or a line of copy, not code.

---

## 6. Frontend (for reference)

Repo `sma-frontend`, `src/modules/settings/`:

| File | What it is |
| --- | --- |
| `settings-page.tsx` | Tabs **Users** / **Salons** / **Permissions** (admin only) (ui-sdk Tabs, recessed neumorphic track). Each tab's action sits at the right of the tab row: **Create user** (`FaUserPlus`) on Users, **Create salon** on Salons — the client's `public/store-create.svg` store-with-plus glyph. Icon-only on phone. |
| `users-table.tsx` | Name, Role, Username, Email, Phone, Status. Header and footer fixed; only rows scroll; always 70% of the window tall on desktop. Footer: total, active, disabled. Rows open the details drawer; the name is a button for keyboard users. |
| `user-details-drawer.tsx` | One drawer per user with two modes. **View**: name in the compact 48px header, container cards — **Account** (role, username, status), **Contact** (email, phone), **Access** (what they see, plus the salons they manage/supervise as chips) — and a footer with **Edit** (primary bevel) and **Deactivate** (danger; **Activate** for a disabled user; hidden for the admin), confirmed by the Alert. **Edit**: the same drawer swaps its body for the edit form; saving returns to the view with the saved values. |
| `user-edit-form.tsx` | The edit body (a plain form, not a drawer): prefilled name, role (admin only), staff salon (not for salon managers), username, optional email/phone, and an optional **New password** with the live rule checklist (after saving, the drawer confirms the user was signed out everywhere). Admin is locked on the admin account and unavailable for everyone else; helper text explains the role/allocation effect. 409s show under the clashing field. |
| `create-user-drawer.tsx` | Right drawer form: name, role (admin only: salon manager default; cluster; staff; admin disabled), salon for staff, username, optional email/phone, password with a live 5-rule checklist. 409s show under the clashing field. On success the list reloads. |
| `salons-table.tsx` | Name, Code, Location, Hours, Manager, Cluster manager; "Not allocated" when empty; footer count. Rows open the salon details; the name is a button for keyboard users. |
| `salon-details-drawer.tsx` | One drawer per salon, same two modes. **View**: compact header, container cards — **Salon** (code, location, hours), **Allocation** (salon manager, cluster manager, "Not allocated" pill when missing, staff count), **Access** (who can see it) — footer **Edit** and **Delete** (archives, confirmed by the Alert). **Edit**: swaps in the salon edit form. |
| `salon-edit-form.tsx` | The salon edit body (a plain form): prefilled name, code, location, hours, plus the manager/cluster dropdowns from `assign-select.tsx` (every active manager; those running another salon are marked, with a warning before they are moved). After a move the drawer confirms it. Only changed fields are sent. Saving returns the drawer to the view. |
| `assign-select.tsx` | Shared optional manager dropdown ("Unassigned" first) used by the create and edit salon forms. |
| `create-salon-drawer.tsx` | Right drawer form: salon name, code (2–6 letters/numbers, upper-cased), location, optional hours, and two optional dropdowns — **Salon manager** (all active managers; one running another salon is marked and warned about) and **Cluster manager** (all active ones), both defaulting to *Unassigned*. A 409 shows under the code field, or as a form error for a manager conflict. On success the page reloads, so the new salon appears with its allocations. |
| `hours-fields.tsx`, `salon-hours.tsx`, `hours.ts` | The two time inputs, the read-only hours text, and the formatting and order check. |
| `manager-move.ts`, `manager-move-warning.tsx`, `salon-person.tsx` | Manager dropdown options and the BR-02 move warning; an allocated person with their Deactivated pill. |
| `log-button.tsx`, `settings-log-drawer.tsx`, `log-icon.tsx`, `log-text.ts`, `src/api/settings-log.ts` | **Logs**: icon only (`MdHistory`), `secondary` button, right of the create action; a right drawer with one raised card per entry, grouped by day (India time), Load more, retry. |
| `permissions-tab.tsx`, `permissions-drawer.tsx`, `src/api/permissions.ts` | **Permissions**: a card per role (people, menus on); its drawer has a switch per menu, saved together. |
| `src/modules/shell/change-password-drawer.tsx` | **Change password** (own), opened from the key button in the account block. |
| `src/lib/menus.ts`, `src/modules/shell/menu-glyph.tsx` | The menu list: labels, order, who may open what, `landingRoute(actor)`; icons. Used by the sidebar, the route guard (`_authed.tsx`) and the drawer. |
| `src/api/users.ts` | `listUsers`, `createUser`, `updateUser(id, input)`, `setUserActive(id, active)`, `setUserPassword(id, password)` → `GET/POST /users`, `PATCH /users/:id`, `/active`, `/password`. |
| `src/api/salons.ts` | `createSalon`, `updateSalon(id, input)`, `archiveSalon(id)` → `POST /salons`, `PATCH /salons/:id`, `DELETE /salons/:id`. |
| `src/routes/_authed/settings.tsx` | Admin Settings and cluster manager's **Salons & Staffs** view; loads `GET /users`, salons from bootstrap, and shows the default `Loader` while loading. |
| `src/routes/_authed/salons.tsx` | Legacy redirect to Settings for admin/cluster; other roles return to their landing screen. |
| `src/routes/_authed/staff.tsx`, `staff-page.tsx` | Salon manager's **Staff**: the same table and drawers with `viewer="manager"` (no role or salon choice). Rendered by `settings.tsx` for salon managers; `staff.tsx` only redirects old links to `/settings`. |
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
| `test/users.e2e-spec.ts` (8) | `GET /users`: admin sees all in order; salons per user; email; no password data; cluster sees own managers and staff (BR-01); manager own staff; staff 403; ≤ 3 statements |
| `test/create-user.e2e-spec.ts` (15) | `POST /users`: create + appears in list + can sign in; bcrypt hash stored; trimming/lower-casing/blank → null; username and email conflicts (409 + field); weak password, bad email, bad username, unknown role, second admin, missing name (400); unknown fields refused; cluster and manager 403; 401 without session |
| `test/create-salon.e2e-spec.ts` (25) | `POST /salons`: create + appears in `GET /bootstrap`; `archived = false`; trimming and code upper-casing; taken code 409 + field (including a different case); blank/long/invalid name, code and location (400); unknown fields refused (no id/archived smuggling); cluster and manager 403; 401 without session; a manager's bootstrap never gains the new salon (BR-01). Assignments: both set and the salon lands on that manager's bootstrap next request; a cluster manager keeps several salons; blank ids count as not given; a manager who already runs a salon is moved and `displaced` returned (BR-02), and nobody moves when the salon is refused; unknown id and wrong role → 400 per field; a disabled account → 400 (BR-03) |
| `test/update-user.e2e-spec.ts` (22) | `PATCH /users/:id`: edit + list reflects it; only sent fields change; blank email/phone cleared to null; username and email conflicts (409 + field) and keeping your own values is not a conflict; blank name, short/bad username, bad email, long phone (400); unknown fields refused (no password/active/id smuggling); role manager→cluster frees the salon, cluster→manager frees their salons (BR-03), same role keeps them; promoting someone or demoting the admin refused (400 field `role`); the admin can edit their own details; 404 for an unknown id; cluster and manager 403; 401 without session; no password data |
| `test/update-salon.e2e-spec.ts` (28) | `PATCH /salons/:id`: edit + bootstrap reflects it; only sent fields change; reallocation of manager and cluster manager; allocations freed when sent as null/blank; a manager running another salon is moved with `displaced` (BR-02; own manager is fine), nobody moves on a refused edit, two simultaneous moves leave one salon, a concurrent archive/free/disable is not overwritten; taken code → 409 field `code` (own code is fine); blank/bad name, code and location, unknown or wrong-role or disabled accounts → 400; unknown fields refused (no id/archived smuggling); 404 unknown id; cluster and manager 403; 401 without session |
| `test/user-active.e2e-spec.ts` (12) | `PATCH /users/:id/active`: cluster and manager 403; 401; bad bodies 400; the admin cannot be disabled; 404; disabling ends the live session, blocks sign-in (`ACCOUNT_DISABLED`), deletes session rows and keeps the salon; a deactivated manager can be replaced but not given another salon; enabling restores sign-in with the salon still theirs; disabling a cluster manager keeps all their salons |
| `test/user-password.e2e-spec.ts` (10) | `PATCH /users/:id/password`: cluster and manager 403; 401; weak, missing and extra-field bodies 400; 404; old password stops working and the new one signs in, bcrypt hash stored; every open session ends; the admin changing their own password stays signed in while their other sessions end |
| `test/archive-salon.e2e-spec.ts` (9) | `DELETE /salons/:id`: cluster and manager 403; 401; archives (row kept, leaves bootstrap, manager freed); gone from the manager's and cluster manager's scope; the freed manager can take another salon; archiving or editing again is 404; unknown id 404 |
| `test/staff.e2e-spec.ts` (38) | BR-39: who may create, edit, deactivate and reset staff; moving between salons; out of scope; role changes; staff follow the salon; archive leaves staff without one; database check; staff refused on salons |
| `test/salon-hours.e2e-spec.ts` (13) | hours on create and edit, clearing, order (also against the saved time), bad values, admin only, database checks, bootstrap |
| `test/seed.e2e-spec.ts` (3) | empty database gets one admin, settings and checklists only; needs a proper admin password; changes nothing in a database in use |
| `test/settings-log.e2e-spec.ts` (25) | BR-41: what is recorded and what is not, who sees what, moves, replacement managers, paging |
| `test/reset-admin.e2e-spec.ts` (6) | the admin password reset command: bad passwords, not exactly one admin, recovery, nobody else touched, log entry |
| `test/permissions.e2e-spec.ts` (20) | BR-42: defaults, admin only, validation, live effect, blocked accounts and log, scope unchanged, log entries, concurrent saves |
| `test/own-password.e2e-spec.ts` (7) | own password: every role, sessions, log, bad input, session and origin, guess limit |
| `test/scope.e2e-spec.ts` (32 + 1 todo) | `GET /users`, `POST /users`, `PATCH /users/:id`, `PATCH /users/:id/active`, `PATCH /users/:id/password`, `POST /salons`, `PATCH /salons/:id` and `DELETE /salons/:id` refuse requests without a session (no cookie and forged cookie), plus health/login stay public |
| Frontend `src/modules/settings/*.spec.tsx` (12 files, 120 tests) | tabs, Create user / Create salon action visibility, users table (rows, name button, footer actions, edit mode in the same drawer and back on Cancel), user details drawer (click and keyboard, container groups), salon details drawer (facts, unallocated, access note, footer, edit mode and back, closed), create user form (submit, password checklist, conflict, default role, admin disabled), user edit form (prefill, save, role change, email conflict, one-admin error, admin role locked, cancel), salon edit form (prefill, save, freeing allocations, offered managers, code and manager conflicts, validation, cancel), create salon form (submit with code upper-cased, unassigned default, managers running another salon marked and warned about, assigning both, back to unassigned, taken code, manager conflict, server error), salons table, salon hours and staff count, the cluster manager's view, the salon manager's Staff page |

Totals (2026-12-03): **24 unit + 307 integration** on the backend (one `todo` for the
future `OUT_OF_SCOPE` case), **168** frontend tests across all files (including
`alert.spec.tsx`, the deactivate/delete flows and the new-password field).

Per file: `scope` 32 (+1 todo), `settings-log` 25, `reset-admin` 6, `permissions` 20, `own-password` 7, `users` 8, `staff` 38, `user-active` 12, `user-password` 10,
`create-user` 15, `create-salon` 25, `update-user` 22, `update-salon` 28, `archive-salon` 9,
`salon-hours` 13, `seed` 3, `auth` 19, `actor` 15.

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
| (earlier) | backend | `PATCH /users/:id`, `PATCH /users/:id/active`, `PATCH`/`DELETE /salons/:id` with allocations, bootstrap manager ids, their tests, this doc |
| (earlier) | frontend | Alert dialog, Deactivate/Activate and Delete wired, create/edit salon + user drawers, container-card details drawers with in-place edit, footers, `public/store-create.svg`, global density pass, compact in-drawer forms |
| 2026-12-02 | backend | BR-02 move with `displaced`; deactivation keeps assignments; row locking; sign-in limit and casing; staff role (`0003`); salon hours (`0004`); seed without demo data; activity log (`0005`, `0006`) |
| 2026-12-02 | frontend | Staff in Settings; Salons & Users; Staff; move warning; salon hours; staff count in the salon drawer; Logs; `secondary` button colour |
| 2026-12-03 | backend | Admin password reset command; menu permissions (`0007`), `@Menus`; salon code reuse (`0008`); own password |
| 2026-12-03 | frontend | Sign-out confirmation; Permissions tab and drawer; sidebar, route guard and landing from `actor.menus`; Change password |
| 2026-12-07 | frontend/backend | Move the cluster salon-and-staff view under Settings; remove the `salons` permission menu; keep the salon manager's Staff menu |
| 2026-12-12 | frontend/backend | One Settings menu: Settings (admin), Salons & Staffs (cluster), Staff (salon manager), all at `/settings`; the `staff` and `approvals` permission menus removed (`0040`), `history` too (`0039`); unbuilt menus greyed out in the sidebar and Permissions |

---

## 9. Next

Settings is finished before other menus are started (client, 2026-12-02).

1. **Browser check of each role** (§5.6 gap 12).
2. **Decide: is the Workflow tab part of finishing Settings?** `GET`/`PATCH /settings` (BR-17)
   is not built. The `/checklists` editor (BR-16) is its own menu, later.
3. ~~Salon code reuse after archive (gap 2)~~ — done 2026-12-03.
4. **Confirm the hours questions (gaps 8 and 9).**
5. ~~Delete salon copy (gap 11)~~ — done 2026-12-03.
6. **Admin hand-over** — with one admin account there is no way to replace them in the app;
   decide whether a "transfer admin" action is needed. A **lost admin password** is recovered with
   `npm run admin:reset-password` (§4); `db:seed` does not help, because the account still exists.
7. **`GET /salons`** — only once filters, paging or a non-bootstrap list are needed.
8. **Deferred, decision-only (gaps 4, 6, 7).**
9. **Security fixes, deferred by the client 2026-12-03 (gaps 13–16).** Gap 13 must be done before launch.

Later, with the other menus: approvals (BR-38, and the `cluster` chain default), admin on
behalf (BR-40), checklists editor.
