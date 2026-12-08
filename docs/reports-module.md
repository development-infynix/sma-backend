# Reports module

Status: **complete.** Phases 0–5
(migrations, backend reports API, approval chain, storage and attachments, and frontend) are
implemented. Migrations `0014_reports`, `0015_report_approvals_toggle`, and
`0016_disable_late_reports` have been applied to the configured database. Full backend
`npm run verify` passed: lint, typecheck, 31 unit tests, 399 integration tests (one todo),
and build. Focused frontend reports tests and the production build have also passed. The
read-only browser walkthrough for admin, cluster, manager, and staff has been completed
manually. Every decision is settled (D1–D17).
Ported from `infynix-os/backend/docs/reports-module.md` and adapted: one chain (no tenants),
four roles, text ids, India dates, this app's design. Rules it must sit inside: BR-01 (scope),
BR-37 (India dates), BR-39 (staff accounts), BR-41 (activity log), BR-42 (menu permissions),
one round trip per statement, no query inside a loop.

---

## 1. Agreed

| # | Decision | Made |
|---|---|---|
| D1 | One report per person per India calendar day; works 1–100, each ≤5000 characters | 2026-12-05 |
| D2 | At most one attachment: a link **or** a file, never both | 2026-12-05 |
| D3 | The approval chain is **dynamic**, set by the admin in Reports settings | 2026-12-05 |
| D4 | When Approvals is enabled, a chain is the filing role's superiors in order, **cut from the tail** — no gaps, never zero configured tiers | 2026-12-05 |
| D5 | Chains: staff `[manager]` / `[manager, cluster]` / `[manager, cluster, admin]`; manager `[cluster]` / `[cluster, admin]`; cluster `[admin]` fixed | 2026-12-05 |
| D6 | **Sign-off only**: nothing withheld, no send-back; an approval never shortens the author's 15-minute window | 2026-12-05 |
| D7 | Tiers act in order; when enabled, the chain is snapshotted at filing (`report_steps` rows); a missing approver is written as `skipped`, never rewired; when disabled, no steps are created. Settings changes never rewrite filed reports | 2026-12-05 |
| D8 | An edit after an approval clears that report's approvals | 2026-12-05 |
| D9 | `reports` menu granted to cluster, manager and staff by default; **not** locked for staff | 2026-12-05 |
| D10 | Every permission window is judged by the **database clock**, never `Date.now()` | 2026-12-05 |
| D11 | **Who sees whose reports: down the chain** — a salon manager sees their salon's staff, a cluster manager their salons' staff and salon managers, admin everyone; staff only their own | 2026-12-05 |
| D12 | **Days off are shared** with checklists (the dated `checklist_days_off` table); admin changes them from either the checklist Config tab or the Reports settings. Reports have their **own due time** (`report_due_time`) and an admin-only `disableLateSubmission` setting, off by default | 2026-12-05 |
| D13 | **File uploads are in v1**: the bucket settings are in `.env`; the storage code is built here (Phase 3) | 2026-12-05 |
| D14 | **Today only**, one report per person per day, filed by the person themselves | 2026-12-05 |
| D15 | **Only the author edits or deletes, within 15 minutes** of submitting; after that the report is locked. **Admin cannot edit or delete** | 2026-12-05 |
| D16 | **Admin files no reports** | 2026-12-05 |
| D17 | **No remarks** in v1. A report shows **Submitted**, then **Approved by {role}** for each tier of its chain ("Approved by Salon manager"); the chain's tiers **approve** (the UI word; the plan's "verify") | 2026-12-05 |

## 2. The module

### 2.1 What it does
Every cluster manager, salon manager and staff member files **one report a day**: a list of
**works** (what they did) and, optionally, one attachment (a link or an uploaded file). Admin
files none. When Approvals is enabled, each report goes up an **approval chain** that admin sets
in the Reports settings;
it shows **Submitted**, then **Approved by {role}** per tier. The UI says "works" ("3 works");
the API field is `reports`.

### 2.2 Who does what
| | Admin | Cluster manager | Salon manager | Staff |
|---|---|---|---|---|
| Use Reports | always | `reports` menu (on by default) | `reports` menu (on by default) | `reports` menu (on by default) |
| File a report | no | yes | yes | yes |
| Edit a report | no | own, within 15 min | own, within 15 min | own, within 15 min |
| Delete a report | no | own, within 15 min | own, within 15 min | own, within 15 min |
| Approve at their tier | any report | own salons | own salon | – |
| See reports | everyone | own salons' staff and salon managers, and their own | own salon's staff, and their own | own only |
| Change Reports settings | yes | no | no | no |

Access: `@Roles(...)` + `@Menus('reports')` in `RolesGuard`; the service only narrows rows by
salon scope. `reports` joins `MENUS` (backend and frontend lists must match, BR-42); not in
`LOCKED_MENUS.staff`: the first menu staff are really given.

### 2.3 Rules
- **Date.** Today only (`todayInKolkata`), by the person themselves; never on a day off. Days off
  are the checklist's dated `checklist_days_off` table. The form sends `date` as `YYYY-MM-DD`;
  filing still accepts only today, and editing cannot change the report date.
- **One per person per day.** `unique (created_by, report_date)`; a duplicate is a 409 from the
  insert itself, never check-then-insert.
- **Salon.** A report keeps the salon it was filed for: the filer's own (a salon manager's first,
  if they have several); a cluster manager's report carries none. A filer with no salon —
  unassigned, or their salon archived — files against none, so every tier but admin is
  `skipped` at filing and only the author and admin can see the report.
- **Works.** 1–100, each 1–5000 characters after trimming.
- **Attachment.** At most one: a link (`http`/`https`, ≤2048) or a file, never both (a check
  constraint pins the shape). Modes `none` / `url` / `file`, plus `keep` on edit. A link sent
  with mode `none` is a 400.
- **Files.** One file ≤10 MB: PDF, JPEG/PNG/WebP/GIF/HEIC, Word, Excel, PowerPoint, CSV, text.
  The type comes from the bytes (signature) and the extension must name that same type (a PNG
  named `.jpg` is a 415); the extension only picks within a family (`.doc`/`.xls`/`.ppt`). Key
  `reports/<user>/<uuid>.<ext>`; the file's own name never becomes part of a key. Every report
  response carries a 15-minute signed link. The key itself comes back only from
  `POST /reports/files`, to the person who uploaded it, and filing accepts a key only under that
  person's own `reports/<user>/` prefix. Replacing, removing or deleting a report deletes
  the stored file after the database change commits (best effort, logged). Editing with `keep`
  never touches the stored file.
- **Edit.** Only the author, within 15 minutes of submitting, judged by the database clock in the
  statement that acts; then the report is read-only. Admin cannot. `edited_at` is stamped when
  the works or the attachment change.
- **Delete.** Only the author, within 15 minutes of submitting, judged by the database clock;
  after that the report is locked. Admin cannot.
- **Late.** `report_due_time` set and `submitted_at` after it on the report's date (India
  time), computed on read. `report_disable_late_submission` defaults to `false`; when enabled,
  new reports are rejected after that cutoff. Existing reports keep their late calculation and
  remain editable under the separate 15-minute author window.
- **No remarks** in v1.

### 2.4 The approval chain
Hierarchy `admin > cluster > manager > staff`. When Approvals is enabled, a filer's chain is
the roles above them, in order, **cut from the tail**: never a gap, never zero configured tiers.

| Filer | Chains admin can choose | Default |
|---|---|---|
| Staff | salon manager · salon manager → cluster manager · salon manager → cluster manager → admin | all three |
| Salon manager | cluster manager · cluster manager → admin | both |
| Cluster manager | admin (fixed) | admin |

The settings screen offers the allowed chains per filing role as a radio group — each option
previewed as a dot-and-line graphic — so admin chooses where each chain ends.
- **Sign-off only:** a report is never withheld or sent back; approvals record who and when.
- **In order:** a tier's checkpoint opens when the one below is done.
- **An edit after an approval clears every approval** on that report.
- **A missing approver is skipped, never rewired:** the salon has no salon manager or cluster
  manager → that step is written `skipped` at filing and the chain goes on (as checklists do).
- **Snapshotted at filing** (`report_steps` rows): changing a chain or disabling Approvals affects new reports only. A report filed with Approvals disabled has no steps and remains Submitted; toggling never rewrites an existing report's chain or approval history.
- **Scope:** a salon manager approves their own salon's staff, a cluster manager their own
  salons, admin anything. The report keeps the salon it was filed for.

### 2.5 Data
```sql
reports(
  id text primary key,
  report_date date not null,
  reports jsonb not null default '[]',              -- string[]
  created_by text references users(id) on delete set null,
  salon_id text references salons(id) on delete set null,   -- snapshot at filing
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  edited_at timestamptz,
  attachment_type text, attachment_url text, attachment_key text,
  attachment_name text, attachment_size int, attachment_content_type text,
  unique (created_by, report_date),
  unique (attachment_key),
  check (jsonb_typeof(reports) = 'array'),
  check (attachment_type is null or attachment_type in ('url','file')),
  check (/* nothing, a link, or a complete file */)
)

report_steps(
  report_id text not null references reports(id) on delete cascade,
  level text not null,                              -- 'manager' | 'cluster' | 'admin'
  position smallint not null,                       -- 1..n, the order to act in
  approved_at timestamptz,
  approved_by text references users(id) on delete set null,
  skipped boolean not null default false,           -- nobody allocated at that tier
  primary key (report_id, level),
  unique (report_id, position)
)
```

Settings (`settings` table): `report_approvals_enabled` (default `true`, preserving existing behavior),
`report_chain_staff` (default `manager,cluster,admin`),
`report_chain_manager` (`cluster,admin`), `report_chain_cluster` (`admin`, fixed),
`report_due_time` (`HH:MM` or empty), `report_disable_late_submission` (`true` or `false`,
default `false`). Days off: the shared `checklist_days_off`.

### 2.6 API (`/api/v1/reports`)
| Route | Who | Notes |
|---|---|---|
| `GET /reports?page&limit&date&userId&salonId` | all, narrowed | Page + total in one statement, newest first, 100 a page |
| `GET /reports/settings` | all | Approvals toggle, chains, due time, late-submission toggle, days off, plus `today`, `todayIsOffDay`, `submittedToday`, `editWindowMinutes` |
| `PATCH /reports/settings` | admin | Approvals toggle + chains (`chainStaff`/`chainManager`/`chainCluster`, also accepted as `reportChain*`) + due time + late-submission toggle + days off (into `checklist_days_off`, from tomorrow); 400 on a configured chain with a gap |
| `GET /reports/people?q&limit&selected` | admin, cluster, manager | Person filter, server-side search; `selected` first and always included; at most `limit` rows (≤50, default 20) |
| `POST /reports/files` | filers | Multipart, ≤10 MB; 413 too large, 415 wrong type |
| `GET /reports/:id` | in scope | 404 for a report the caller may not see |
| `POST /reports` | cluster, manager, staff | `{ date, reports: string[] }`; date must be today; 409 already filed, 400 off day / bad link / after cutoff when late submissions are disabled; admin 403 |
| `PATCH /reports/:id` | author, ≤15 min | `{ date, reports: string[] }`; `reports` is required even when only the attachment changes; date cannot change; stamps `edited_at`, clears approvals when content changed |
| `DELETE /reports/:id` | author, ≤15 min | Removes the stored file |
| `POST /reports/:id/approve` | the tier whose turn it is, in scope | 403 out of turn, 409 already approved |

A report: `id`, `date`, `reports` (the works), `createdBy`, `createdByName`, `createdByRole`,
`salonId`, `salonName`, `submittedAt`, `editedAt`, `late`, `editable`, `deletable`,
`editableUntil`, `attachment` (`null`, `{ type: 'url', url }`, or
`{ type: 'file', url, name, size, contentType }`), and `chain` — one
`{ level, position, skipped, approvedAt, approvedBy }` per step, `approvedBy` the approver's
**name** (the drawer reads "Approved by Meera at 10:30"; the card names the role). The server
computes `editable`, `deletable` and `editableUntil` from its own clock, so no client recomputes
the 15 minutes. A page is `{ items, total, page, limit }`. Settings answers the three chains
both flat (`chainStaff`…) and as `chains: { staff, manager, cluster }`.

The codes matter to the UI as much as the statuses: `VALIDATION` 400, `FORBIDDEN` 403,
`NOT_FOUND` 404, `CONFLICT` 409 (already filed, already approved), `RECORD_LOCKED` 409 — the
15-minute window has passed and the report is read-only, not missing — `DAY_NOT_ELIGIBLE` 400
(a day off), `FILE_TOO_LARGE` 413.

### 2.7 Frontend
- Route `/_authed/reports`; its loader fetches the first 100 reports and settings. The Reports
  page fetches later report batches on demand. Sidebar entry for every role, but not a
  `landingRoute`: that returns `/calendar`, `/today` or `/dashboard`, so `/reports` is only ever
  the fallback when a role's usual first screen is unavailable.
- **Bar** (on top; only the cards scroll, as Checklists): person filter (admin, cluster,
  manager), salon picker (admin, cluster), date button (all dates or a specific date), **New
  report** (filers; disabled on a day off, once today's report is filed, and after the due time
  while late submissions are disabled), settings button (admin). Icon-only below 960px, as
  Checklists.
- **Cards**: `role-card` on `--surface`, as many columns as fit at 260 px each (no cap); date,
  filed by, works count, submitted time, Edited, Late in `--bad`, and the chain state in coral
  ("Submitted", "Approved by Salon manager", …).
- **Drawer (view)**: report details (including "Filed by"), the attachment as a link or a
  download, numbered works, and the **vertical approval line** (as the checklist Approval tab,
  without its leading filer step): each checkpoint done with name and time, "Skipped: no cluster
  manager", or waiting, with **Approve** for whoever's turn it is.
- **Drawer (new / edit)**: numbered work rows (Enter adds, Backspace on an empty row removes),
  attachment as a None / Link / Upload choice, Submit; editing only within the 15 minutes.
- **Settings drawer (admin)**: the allowed chains per filing role as radio groups, each option
  previewed as a dot-and-line graphic; the due time; the shared days off.
- **Loading more**: the server returns up to 100 reports per request; **Load more** appends the
  next batch to the existing list. Changing a date, person, or salon filter starts again at the
  first batch.

### 2.8 Not in v1
Remarks, reject / send back, admin editing or deleting, back-filled reports, per-person
chains, reminders and notifications, cleanup of unattached uploads, bulk approve.

## 3. Phases

Each phase ends green on `npm run verify` before the next starts; integration suites run
against a throwaway schema, so dev data is untouched.

### Phase 0 — the migration
- `drizzle/0014_reports`: `reports` and `report_steps` (§2.5),
  indexes `(report_date)`, `(created_by)`, unique `(created_by, report_date)`,
  unique `(attachment_key)`. No RLS and no per-table grants here — one chain, one database.
- Add `reports` to `MENUS` (`src/permissions/menus.ts`) and to the frontend's list
  (`src/lib/menus.ts`); the two must match (BR-42). `LOCKED_MENUS.staff` unchanged.
- In the same migration (never `db:seed`, which holds no made-up data): `role_menus` rows for
  `cluster`, `manager`, `staff`, and the `report_chain_*` settings at their defaults (D5).
- `src/db/schema/reports.ts`, re-exported from `schema/index.ts`.
- **Done when:** `npm run db:generate` leaves no diff, `db:migrate` applies to the `.env`
  database, `GET /bootstrap` still passes.

### Phase 1 — read and write a report
- `src/reports/reports.service.ts` (raw SQL inline — no separate repository; one shared column
  list, page+total in one statement), `reports.controller.ts`, `reports.module.ts`,
  `reports.dto.ts`, `chain.ts`.
- Routes: list, `GET /:id`, create, update, delete, settings GET/PATCH, people. Guards per
  §2.6, D10 and D15.
- Scope from D11: `actor.salonIds` in the SQL visibility clause. A `salonId` filter outside the
  caller's scope returns an empty list (not `OUT_OF_SCOPE`); `assertSalonAccess` is not used.
- **Done when:** a staff member files, a duplicate is 409, a future or off-day date is 400,
  an impossible date is **400 not 500** (`isDate` from `src/common/dates.ts`; the weekday of a
  day off is worked out inside `isDayOff`, no `weekdayOf` helper), and the
  tests in §6 (first block) pass.

### Phase 2 — the chain
- Chain parsing and validation (`src/reports/chain.ts`): contiguous run of the roles above
  the filer, 1–3 entries, 400 `VALIDATION` on a gap.
- At filing, write one `report_steps` row per tier, in order, `skipped` when the salon has no
  such person allocated.
- `POST /reports/:id/approve`: only the tier whose turn it is, only in scope, DB `now()` for
  the stamp, 403 out of turn, 409 already approved.
- Edit path: content change stamps `edited_at` and clears the report's approvals.
- **Done when:** the §6 chain block passes, and shortening a chain affects only new reports.

### Phase 3 — storage wiring (D13)
`@nestjs/storage` + `S3Disk` in `src/storage/storage.options.ts`, `StorageModule.forRootAsync`
in `AppModule`, `FILES_DISK`. `S3_BUCKET`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` are already in `.env`; the app must refuse to
start without the bucket and endpoint. Integration tests use `InMemoryDisk`.

### Phase 4 — attachments (needs Phase 3)
- `POST /reports/files` → 10 MB cap, byte-sniffed types, key under
  `reports/<user>/<uuid>.<ext>`, client name never in the key.
- Signed 15-minute download links in every report response. The key is returned only by
  `POST /reports/files`, to the person who uploaded it; filing accepts a key only under that
  person's own `reports/<user>/` prefix.
- Delete the stored file after the row changes commit (best effort, logged).
- **Done when:** someone else's key is 400, a 10 MB + 1 byte upload is 413, a renamed binary
  is 415, and the file is gone from storage after `DELETE /reports/:id`.

### Phase 5 — frontend
- `src/api/reports.ts`, `src/routes/_authed/reports.tsx` (`@Menus('reports')`),
  `src/modules/reports/`: `reports-page.tsx`, `report-card.tsx`, `report-drawer.tsx`,
  `report-form.tsx`, `reports-chain.tsx` (the vertical approval line), `report-settings-drawer.tsx`
  (the chain choices per role), `people-filter.tsx`, `salon-filter.tsx`, `report-filter.tsx`;
  empty states are inline in `reports-page.tsx`.
- Reuse: `alert.tsx`, `loader.tsx`, `date-button.tsx`; toasts come from the module's own
  `@/lib/toast` (`createToaster` from `@ui-sdk/react/toast`) — `defaultcomponents/toast.tsx`
  only mounts the `<Toaster/>`. Design rules in `frontend/design/design.md`.
- **Done when:** grid, drawer, new/edit form and the admin's checkpoints work at 360 px and
  1440 px, the cards area scrolls while the bar stays put, Load more appends up to 100 reports,
  and the frontend specs in §6 pass.

### Phase 6 — verification
`npm run verify` passed: lint, typecheck, 31 unit tests, 399 integration tests (one todo),
and build. Focused frontend reports tests and the production build passed. The read-only
browser pass for admin, cluster, manager, and staff was also completed manually.

## 4. Round-trip budget

The original target was ≤4 statements per request. The code as built is over it on the write
paths; storage calls stay outside the transaction. Statements after the session guard:

| Endpoint | As built |
|---|---|
| `GET /reports` | page+total (1) |
| `GET /reports/:id` | select (1) |
| `POST /reports` | day off, settings, salon allocation, then begin, insert, insert steps, reselect, commit (8) |
| `PATCH /reports/:id` | begin, lock-select, update, clear approvals (if changed), reselect, commit (up to 6) |
| `POST /reports/:id/approve` | begin, next step, own-tier check, update step, reselect, commit (6) |
| `GET /reports/settings` | settings, days off, today-is-off (3) |
| `PATCH /reports/settings` | begin, one upsert per changed key (chains upserted in a loop), days off, commit, then GET |

## 5. Where it plugs in

| Concern | File |
|---|---|
| Menu key | `src/permissions/menus.ts`, `frontend/src/lib/menus.ts` |
| Route guard | `src/common/roles.guard.ts` (`@Roles` + `@Menus`) |
| Scope | `actor.salonIds` inside the service's `VISIBLE` SQL clause (`src/common/scope.ts` not used) |
| India dates | `src/common/dates.ts` (`todayInKolkata`, `isDate`) |
| Errors + envelope | `src/common/http-exception.filter.ts`, `envelope.interceptor.ts` |
| Paging | `src/reports/reports.service.ts` (`page`/`limit` inline, 100 a page; the shared `src/common/pagination.ts` is offset-based and unused here) |
| Activity log (BR-41) | `src/settings-log/settings-log.service.ts` — not used by reports in v1 (only authors change their own reports, D15) |
| Sidebar | `frontend/src/modules/shell/app-shell.tsx`, `frontend/src/lib/menus.ts` (sidebar order; `landingRoute` never returns `/reports`) |

## 6. Test matrix

Backend `test/reports.e2e-spec.ts`:

- **Filing:** one per person per day (409), trimming, bounds, `forbiddenNonWhitelisted`,
  future date, off day, impossible date (400, never 500), `page`/`limit`/`userId` 400.
- **Scope:** staff 404 for someone else's, manager 403, list narrowed to the caller's salons
  (an out-of-scope `salonId` filter returns an empty list).
- **Late:** after the due time; changing the due time re-judges. Late submissions remain allowed
  and tagged when the toggle is off; when on, new creates are rejected after the cutoff, existing
  reports retain their late state and their author edit window. Only today can be filed (D14).
- **Window:** author edits and deletes just before 15 min and is refused at and after expiry
  (DB clock); admin and anyone else are refused (D15).
- **Chain:** snapshot at filing, `skipped` when nobody is allocated, out-of-turn 403, double
  approve 409, edit clearing approvals, toggle persistence/on-off behavior, and no existing report
  mutation when settings change.
- **Attachments:** own key only, 413/415, signed link shape, file deleted with the report, file
  kept when only the works are edited (`keep`).
- **People:** `selected` first and kept on a full page, never more than `limit`, search escaped,
  staff refused.

Frontend `src/modules/reports/*.spec.tsx`: cards and their states, drawer per role, due-time
cutoff disabling the New report action while a page remains open, chain states with a skipped
tier, new/edit form with heading alerts, the admin chain-choice drawer, empty states, keyboard
paths.

## 7. Traps not to repeat (from the source module's review)

1. Validate the `date` filter with `isDate` — a regex alone let `2026-02-31` reach Postgres
   and answer 500.
2. One clock. The 15-minute window is judged in SQL (`submitted_at > now() - interval '15
   minutes'`), not in JS against a database timestamp.
3. `people` returns `limit` rows — not `limit + 1`. The source module's extra row broke its
   own documented contract.
4. A create sending a link with mode `none` is a 400. The source module silently dropped it;
   the update path rejected it. Pick one behaviour.
5. Days off live in one place (`checklist_days_off`): the Reports settings must write the same
   dated table as the checklist Config tab, never a copy (D12).

## 8. Known gaps (left as is)

- A page past the end answers `total: 0` (`count(*) over ()` has no row to ride on).
- Attaching a file key already used by an earlier report hits the `attachment_key` unique
  constraint and answers the "already filed today" 409.
- Approving a report filed with Approvals disabled (no steps) answers 409 "already fully approved".
- `approve` settles the 409s before it checks the caller's scope, so an approver outside the
  report's salons learns it exists and is finished instead of getting the 403 they would expect.
- Deleting a user leaves their reports with `created_by` null: only admin can see them, and
  `unique (created_by, report_date)` stops applying to them, since nulls are distinct.
- `today` for filing comes from the Node clock (`todayInKolkata()`); the late cutoff and the
  15-minute window use the database clock (D10).
- A salon manager with several salons files against `actor.salonIds[0]`.

## 9. Definition of done

`npm run verify` green, migrations applied to the configured database, every role walked once
in a browser, the `scope.md` change-log row added, and D11–D17 built as written.
