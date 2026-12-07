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
- **Works.** 1–100, each 1–5000 characters after trimming.
- **Attachment.** At most one: a link (`http`/`https`, ≤2048) or a file, never both (a check
  constraint pins the shape). Modes `none` / `url` / `file`, plus `keep` on edit. A link sent
  with mode `none` is a 400.
- **Files.** One file ≤10 MB: PDF, JPEG/PNG/WebP/GIF/HEIC, Word, Excel, PowerPoint, CSV, text.
  The type comes from the bytes (signature), the extension only picks within the family. Key
  `reports/<user>/<uuid>.<ext>`; the file's own name never becomes part of a key. Responses
  carry a 15-minute signed link, never the key. Replacing, removing or deleting a report deletes
  the stored file after the database change commits (best effort, logged).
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

The settings screen is one progress bar of checkpoints per filing role; admin moves where the
chain ends.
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
| `PATCH /reports/settings` | admin | Approvals toggle + chains + due time + late-submission toggle + days off (into `checklist_days_off`, from tomorrow); 400 on a configured chain with a gap |
| `GET /reports/people?q&limit&selected` | admin, cluster, manager | Person filter, server-side search, `selected` always included |
| `POST /reports/files` | filers | Multipart, ≤10 MB; 413 too large, 415 wrong type |
| `GET /reports/:id` | in scope | 404 for a report the caller may not see |
| `POST /reports` | cluster, manager, staff | `{ date, reports: string[] }`; date must be today; 409 already filed, 400 off day / bad link / after cutoff when late submissions are disabled; admin 403 |
| `PATCH /reports/:id` | author, ≤15 min | `{ date, reports: string[] }`; date cannot change; stamps `edited_at`, clears approvals when content changed |
| `DELETE /reports/:id` | author, ≤15 min | Removes the stored file |
| `POST /reports/:id/approve` | the tier whose turn it is, in scope | 403 out of turn, 409 already approved |

### 2.7 Frontend
- Route `/_authed/reports`; its loader fetches the first 100 reports and settings. The Reports
  page fetches later report batches on demand. Sidebar entry; `landingRoute` candidate.
- **Bar** (on top; only the cards scroll, as Checklists): person filter (admin, cluster,
  manager), salon picker (admin, cluster), date button (all dates or a specific date), **New report**
  (filers; disabled after the due time when late submissions are disabled), settings button
  (admin). Icon-only below 960px, as Checklists.
- **Cards**: `role-card` on `--surface`, 1–4 columns; date, filed by, works count, submitted
  time, Edited, Late in `--bad`, and the chain state in coral ("Submitted", "Approved by Salon
  manager", …).
- **Drawer (view)**: report details, the attachment as a link or a download, numbered works,
  and the **vertical approval line** (as the checklist Approval tab): filer, then each
  checkpoint done with name and time, "Skipped: no cluster manager", or waiting, with
  **Approve** for whoever's turn it is.
- **Drawer (new / edit)**: numbered work rows (Enter adds, Backspace on an empty row removes),
  attachment with a Link / Upload switch, Submit; editing only within the 15 minutes.
- **Settings drawer (admin)**: the checkpoint progress bar per filing role, the due time, the
  shared days off.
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
- `src/reports/reports.repository.ts` (raw SQL, one shared column list, page+total in one
  statement, writes returning the full report through a CTE), `reports.service.ts`,
  `reports.controller.ts`, `reports.module.ts`, `dto/`.
- Routes: list, `GET /:id`, create, update, delete, settings GET/PATCH, people. Guards per
  §2.6, D10 and D15.
- Scope from D11: `scopeSalonIds(actor)` in SQL, `assertSalonAccess` for any `:salonId`.
- **Done when:** a staff member files, a duplicate is 409, a future or off-day date is 400,
  an impossible date is **400 not 500** (use `isDate` from `src/common/dates.ts`; add a
  `weekdayOf` helper there, it does not exist yet), and the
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
- Signed 15-minute download links in every response; the key never leaves the server.
- Delete the stored file after the row changes commit (best effort, logged).
- **Done when:** someone else's key is 400, a 10 MB + 1 byte upload is 413, a renamed binary
  is 415, and the file is gone from storage after `DELETE /reports/:id`.

### Phase 5 — frontend
- `src/api/reports.ts`, `src/routes/_authed/reports.tsx` (`@Menus('reports')`),
  `src/modules/reports/`: `reports-page.tsx`, `report-card.tsx`, `report-drawer.tsx`,
  `report-form.tsx`, `report-chain.tsx` (the vertical progress line), `report-settings-drawer.tsx`
  (the checkpoint progressbar), `people-filter.tsx`, plus empty states.
- Reuse: `defaultcomponents/toast.tsx`, `alert.tsx`, `loader.tsx`, `date-button.tsx`,
  `empty-state.tsx`; design rules in `frontend/design/design.md`.
- **Done when:** grid, drawer, new/edit form and the admin's checkpoints work at 360 px and
  1440 px, the cards area scrolls while the bar stays put, Load more appends up to 100 reports,
  and the frontend specs in §6 pass.

### Phase 6 — verification
`npm run verify` passed: lint, typecheck, 31 unit tests, 399 integration tests (one todo),
and build. Focused frontend reports tests and the production build passed. The read-only
browser pass for admin, cluster, manager, and staff was also completed manually.

## 4. Round-trip budget

Target ≤4 statements per request. No query inside a loop; storage
calls outside the transaction.

| Endpoint | Statements |
|---|---|
| `GET /reports` | begin, session guard, page+total, commit |
| `GET /reports/:id` | begin, session guard, select, commit |
| `POST /reports` | begin, session guard, settings+today, insert (+steps), commit |
| `PATCH /reports/:id` | begin, session guard, lock+update (clears steps in the same statement), commit |
| `POST /reports/:id/approve` | begin, session guard, update step in place, commit |
| `GET/PATCH /reports/settings` | begin, session guard, settings (+ the shared days off), commit |

## 5. Where it plugs in

| Concern | File |
|---|---|
| Menu key | `src/permissions/menus.ts`, `frontend/src/lib/menus.ts` |
| Route guard | `src/common/roles.guard.ts` (`@Roles` + `@Menus`) |
| Scope | `src/common/scope.ts` (`scopeSalonIds`, `assertSalonAccess`) |
| India dates | `src/common/dates.ts` (`todayInKolkata`, `isDate`, `weekdayOf`) |
| Errors + envelope | `src/common/http-exception.filter.ts`, `envelope.interceptor.ts` |
| Paging | `src/common/pagination.ts` |
| Activity log (BR-41) | `src/settings-log/settings-log.service.ts` — not used by reports in v1 (only authors change their own reports, D15) |
| Sidebar and landing | `frontend/src/modules/shell/app-shell.tsx`, `frontend/src/lib/menus.ts` (`landingRoute`) |

## 6. Test matrix

Backend `test/reports.e2e-spec.ts`:

- **Filing:** one per person per day (409), trimming, bounds, `forbiddenNonWhitelisted`,
  future date, off day, impossible date (400, never 500), `page`/`limit`/`userId` 400.
- **Scope:** staff 404 for someone else's, manager 403, cross-salon `OUT_OF_SCOPE`,
  list narrowed to `scopeSalonIds`.
- **Late:** after the due time; changing the due time re-judges. Late submissions remain allowed
  and tagged when the toggle is off; when on, new creates are rejected after the cutoff, existing
  reports retain their late state and their author edit window. Only today can be filed (D14).
- **Window:** author edits and deletes just before 15 min and is refused at and after expiry
  (DB clock); admin and anyone else are refused (D15).
- **Chain:** snapshot at filing, `skipped` when nobody is allocated, out-of-turn 403, double
  approve 409, edit clearing approvals, toggle persistence/on-off behavior, and no existing report
  mutation when settings change.
- **Attachments:** own key only, 413/415, signed link shape, file deleted with the report.
- **People:** `selected` first, search escaped, staff refused.

Frontend `src/modules/reports/*.spec.tsx`: cards and their states, drawer per role, due-time
cutoff disabling the New report action while a page remains open, the
progressbar with a skipped tier, new/edit form with heading alerts, the admin checkpoint
drawer, empty states, keyboard paths.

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

## 8. Definition of done

`npm run verify` green, migrations applied to the configured database, every role walked once
in a browser, the `scope.md` change-log row added, and D11–D17 built as written.
