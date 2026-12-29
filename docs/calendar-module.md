# Calendar module

Status: **Phases 0–5 done** (last updated 2026-12-09), plus **notices** (§2.6.1, migration `0019_calendar_notices`, applied to the real database 2026-12-08). Backend calendar integration tests 40/40; frontend calendar tests 15/15, lint, typecheck and build pass. The product owner has checked it in the browser. Open items are in §6.
**meetings** and **announcements**. Followups are held. Adapted from the ExploreWings calendar plan
(`explorewings/docs/calendar-module.md`), fitted to one salon chain: four roles plus salon scope,
India time only, and text ids.
Rules it must sit inside: BR-01 (scope), BR-37 (India dates), BR-41 (activity log), BR-42 (menu
permissions), one round trip per statement, no query inside a loop.

---

## 1. Decisions (owner-confirmed 2026-12-08)

| # | Decision |
|---|---|
| D1 | One **Calendar** module covers tasks, meetings and announcements: one table, one screen, **one `calendar` menu**. It replaces the placeholder `tasks` and `notices` menus. Staff land on `/calendar`. |
| D2 | **Followups are held.** They are not in the schema or the API until they are picked up again. |
| D3 | **Task assignment goes down the chain.** Admin can assign to anyone except another admin, a cluster manager to their salons' managers and staff, a salon manager to their salon's staff, and staff only to themselves. Everyone may also assign a task to themselves. One assignee per task. |
| D4 | **Who sees a task:** the creator, the assignee and admin only (changed 2026-12-15: salon and cluster managers no longer see the tasks of the people under them). |
| D5 | **Tasks are fully featured:** review with reject, **hold** until a date, **cancel requests**, **extension requests**, and **Failed** when the deadline passes. Every step goes into the task's **History tab**. |
| D6 | **Failed** is set by a background job when an open task's deadline passes, and logged. The creator (or admin) recovers it with a new deadline, by reassigning it, by approving a pending extension, or by cancelling it. |
| D7 | **Cancel:** the assignee *requests* it with a reason, and the creator approves or declines. The creator (or admin) can always cancel directly. A cancelled task can be **deleted or reassigned** by the creator. |
| D8 | **Hold:** the assignee (with a reason and a date) or the creator (with a date) puts a task on hold until a date on or before the deadline. The creator lifts it early, or it ends at that date, and the task returns to its previous status. A task on hold does not fail. |
| D9 | **Meetings** are created by admin, cluster managers and salon managers; staff only attend. A meeting is seen by its **members and admin**, with no open/private switch. |
| D10 | **Announcements** (which replace Notices) are posted by admin (to all salons or chosen ones), cluster managers (their own salons) and salon managers (their own salon). Each can have one optional image. |
| D11 | **Notifications come after** the calendar, as a shared module. It will build on the calendar's event log. |
| D12 | **The server decides who can do what.** Every event carries `permissions.actions`, and the frontend shows only those. It never re-implements the rules. |
| D13 | **A task's salon** is the assignee's salon: a staff member's `salon_id`, or a salon manager's **first managed salon** (as Reports does). A task assigned to a cluster manager has no salon, so only the creator, the assignee and admin see it. |
| D14 | **Deadlines** are an India date and time **in the future**: at creation, on reassign, on edit, and when recovering a Failed task. |
| D15 | **A pending extension request stays pending** through review, hold and a cancel request; the creator can still approve or decline it. It is **closed automatically (and logged)** when the task is completed or cancelled, and cleared on reassign. |
| D16 | **Approving an extension with another date:** the date must be after the current deadline and after now. |
| D17 | **A deactivated creator's tasks** stay as they are; **admin** acts on them as the creator. |
| D18 | **Meetings** must start in the future when created. **Announcements** must start today or later. A meeting is cancelled by its creator, an announcement by its poster or admin, and only **before it ends**. |
| D19 | **Salon days off are ignored** by tasks. A deadline on a day off still fails if missed. |

## 2. The module

### 2.1 Types (one table, `calendar_events`, with a `type` column)
| Type | When it shows on the grid | Status stored | Shown as |
|---|---|---|---|
| `task` | The deadline day | §2.3 | The status; `Assigned (n+1)` after a reject; `Extension requested` while one is pending |
| `meeting` | Every India day it covers (one, unless it runs past midnight) | `scheduled`, `cancelled` | `Upcoming` / `Live` / `Ended` / `Cancelled`, worked out when read |
| `announcement`, kind `event` | Every India day from start to end | `scheduled`, `cancelled` | Same as meetings |
| `announcement`, kind `notice` | The day it was published | `published`, `revoked` | `Published` / `Revoked` |

### 2.2 Who does what
| | Admin | Cluster manager | Salon manager | Staff |
|---|---|---|---|---|
| Use Calendar | always | `calendar` menu | `calendar` menu | `calendar` menu |
| Assign a task to | anyone but another admin, or self | own salons' managers and staff, or self | own salon's staff, or self | self |
| See tasks | all | own, and those of people below in their salons | own, and those of their salon's staff | own |
| Create a meeting | yes | yes | yes | no |
| Post an announcement | all salons or chosen ones | own salons | own salon | no |
| Act on a task | as creator on any task (**S**) | as creator or assignee | as creator or assignee | as assignee (or creator of their own) |

Access is `@Roles(...)` + `@Menus('calendar')` in `RolesGuard`. The finer rules are SQL fragments
in `calendar.service.ts`, shared by every endpoint: `VISIBLE` (visibility), `ASSIGNABLE` (D3),
`INVITABLE` (meeting members) and `TASK_SALON` (D13); `toEvent()` works out `permissions` from the
transition rules in `task-transitions.ts`.

### 2.3 Tasks

**Statuses:** `assigned`, `in_progress`, `on_review`, `on_hold`, `cancel_requested`, `completed`,
`cancelled`, `failed`. An extension request does not change the status: it is a pending request
on the task.

Actors: **A** is the assignee, **C** the creator, **S** admin, and **sys** the background job.
"Reviewed" means C ≠ A; "self" means C = A.

| Action | From | To | Who | Fields / effects |
|---|---|---|---|---|
| `start` | `assigned` | `in_progress` | A | – |
| `submit` | `in_progress` | `on_review` | A (reviewed) | optional `note` |
| `approve` | `on_review` | `completed` | C, S | optional `remarks` |
| `reject` | `on_review` | `assigned` | C, S | `note` required; reject count +1 |
| `complete` | `in_progress` | `completed` | A (self) | optional `remarks`; skips review |
| `hold` | `assigned`, `in_progress` | `on_hold` | A, C, S | `holdUntil` required (after now, on or before the deadline). A must also give `holdReason`. Stores the previous status. |
| `resume` | `on_hold` | previous | C, S, sys | sys at `holdUntil`; clears the hold fields |
| `request_cancel` | `assigned`, `in_progress`, `on_hold` | `cancel_requested` | A (reviewed) | `reason` required; stores the previous status. From `on_hold` the hold ends, and a declined request returns to the status before the hold. |
| `approve_cancel` | `cancel_requested` | `cancelled` | C, S | – |
| `decline_cancel` | `cancel_requested` | previous | C, S | optional `note` |
| `withdraw_cancel` | `cancel_requested` | previous | A | – |
| `cancel` | any open status | `cancelled` | C, S | optional `reason` |
| `request_extension` | `assigned`, `in_progress`, `failed` | (unchanged) | A (reviewed) | `until` (after the current deadline and after now) and `reason` required; one pending at a time |
| `approve_extension` | any open status, with a request pending | `failed` → `assigned`, otherwise unchanged | C, S | the deadline becomes the requested date, or another date after the current deadline and after now (D16) |
| `decline_extension` | any open status, with a request pending | (unchanged) | C, S | optional `note` |
| `withdraw_extension` | any open status, with a request pending | (unchanged) | A | – |
| `extend` (Give more time) | `assigned`, `in_progress`, `on_hold`, `failed` | `failed` → `assigned`, otherwise unchanged | C, S | `deadline` required, after the current deadline and after now; optional `note`. Only this task, also in a group (Edit changes the whole group). Closes a pending extension request. |
| `reassign` | `assigned`, `in_progress`, `on_hold`, `failed`, `cancelled` | `assigned` | C, S | `assigneeId` in scope (D3); a new deadline if the old one has passed. Resets the reject count and clears hold, cancel and extension fields. |
| `fail` | `assigned`, `in_progress` | `failed` | sys | deadline < now |

- **Extension requests across moves (D15):** a pending request survives `submit`, `hold`,
  `resume`, `request_cancel`, `decline_cancel`, `withdraw_cancel`, `reject` and `fail`. It is
  closed with a log entry ("Extension request closed: task completed/cancelled") by `approve`,
  `complete`, `approve_cancel` and `cancel`, and cleared by `reassign`.
- **Meetings and announcements** have one action, `cancel` (`scheduled` → `cancelled`): a meeting
  by its creator, an announcement by its poster or admin, only before it ends (D18).

- "Open" means `assigned`, `in_progress`, `on_review`, `on_hold`, `cancel_requested` or `failed`.
- **Failed:** one predicate, `ends_at < now() and status in ('assigned','in_progress')`, is used
  by the job, by read-time display (so a task shows Failed even between job runs), and by the
  status filter. `on_review` and `cancel_requested` never fail (they wait on the creator).
  `on_hold` doesn't fail until the hold ends.
- **No timer** (the Infynix pattern): reads derive the status, and the stored status plus log
  catch up when the task is next touched — an action or edit settles its one task first, and
  opening its History settles it too. `calendar.sweeper.ts` keeps `sweep()` only as the daily
  cron catch-all for tasks nobody opens, behind a transaction-level advisory lock
  (`pg_try_advisory_xact_lock`), so two backend instances never both run it and a crashed sweep
  lets go of the lock; tests call `sweep()` directly.
  Each settle is one set-based statement (`settle.ts`): it ends passed holds, fails overdue tasks
  (a hold ending past the deadline goes straight on to failed), and writes the log rows in CTEs,
  with no loop.
- **C after deactivation (D17):** a deactivated creator can't sign in; admin acts as C on their
  tasks. Nobody else takes over.
- **Edit** (`PATCH`: title, description, deadline, priority): by C or S while the task is
  `assigned`, `in_progress`, `on_hold` or `failed`. A new future deadline on a `failed` task
  returns it to `assigned`. The assignee never edits fields; they only act.
- **Delete:** by C or S, only once the task is `cancelled`. Every other status keeps its record
  (a reject, a reassign, a failure); a task made by mistake is cancelled first, then deleted.
  Otherwise, cancel it first.
- **Self-assigned tasks** skip review, cancel requests and extension requests. The owner simply
  edits the deadline, holds the task, or cancels it.
- The matrix is **data** (`calendar/task-transitions.ts`), not a chain of `if`s. Anything not in
  it is a 400 `INVALID_TRANSITION`. Every action locks the row and checks the `from` the caller sent:
  if someone else acted first, the answer is a 409 with the current task.
- Priority: `low | normal | high`, default `normal`.

### 2.4 History (every type; most useful for tasks)
The event drawer has two tabs: **Details** and **History**. History lists every entry in
`calendar_event_log` since creation, newest first, 20 per page with Load more. Each entry shows
the actor, a readable label, `from → to`, the note or reason, details in `meta`, and the time:

- **Created:** "Assigned to Nisha by Anjali, due 12 Dec 6:00 pm"
- **Status steps:** "Started", "Submitted for review", "Rejected: redo the shelf count",
  "Put on hold until 10 Dec: waiting for stock", "Hold ended", "Cancel requested", "Failed (deadline passed)"
- **Requests:** "Extension requested to 15 Dec", "Extension approved", "Extension declined"
- **Edits:** "Deadline changed 12 Dec → 14 Dec", "Reassigned from Nisha to Ravi", "Title changed"

So the latest entry always matches the current state: a task on hold ends its history on the
hold, a cancelled task ends on the cancel. The log is written in the same statement as the change
(a CTE), never afterwards. History follows the same visibility as the event (404 otherwise).

### 2.5 Meetings
- Fields: title, optional description, `startsAt`, `durationMinutes` (15–720), `location` (a
  place or an `http(s)` link), and members (1–100; the creator is always a member).
- Members are picked from the people the creator can see (§2.2), plus the creator's own
  superiors (their salon manager, cluster manager and admin).
- Edit, cancel and delete are for the creator only. After the meeting ends, it can only be
  deleted. Cancelling keeps it on the grid, marked Cancelled.

### 2.6 Announcements
- Fields: title, description (required for an announcement), `startDate`, `endDate` (India dates, 1–31 days), optional image,
  and the audience (`all`, admin only, or a list of salon ids within the poster's scope).
- `all` means every salon, now and in future. A salon list is kept as it was set (a snapshot).
- **Who sees it:** admin, the poster, everyone whose salon is in the audience, and the cluster
  managers of those salons.
- Image: one JPEG, PNG or WebP ≤2 MB, sniffed from the bytes. It uses the existing storage and the
  Reports file checks, moved to a shared helper. It is served as a 15-minute signed link, and the
  stored image is deleted when it is replaced or removed (after the edit commits) and when the
  announcement, notice or event, is deleted (right after the row is removed; revoking or
  cancelling keeps it). Storage deletes are best effort: a failure is logged and the row change stands.
- Edit, cancel and delete: the poster or admin. An ended announcement can only be deleted.
- Responses carry `phase` (`upcoming` / `live` / `ended`, null once cancelled) next to the stored
  `status` (`scheduled` / `cancelled`); a cancel is `POST /calendar/:id/actions { action: 'cancel', from: 'scheduled' }`.
- Edits: `PATCH` with `imageKey` (a new upload, the old file is deleted after the commit) or
  `removeImage: true`. Uploads go to `POST /calendar/files`, stored as `calendar/<user>/<uuid>.<ext>`.

#### 2.6.1 Notices (owner-confirmed 2026-12-08)
An announcement is one of two kinds, chosen with **Notice** / **Event** tabs when it is created and
fixed after. An **event** is everything in §2.6 above, unchanged (existing announcements became
events). A **notice**:
- Has no start or end date. It is published when posted and shows on that India day (its
  `starts_at` and `ends_at` are the publish moment). A description is required, as for events.
- Same posters, salons, visibility and optional image as an event.
- Statuses: `published`, then `revoked`. Revoking is final: `POST /calendar/:id/actions
  { action: 'revoke', from: 'published', reason? }`, by the poster or admin; the reason shows as
  "Revoked because". There is no re-publish: post a new notice.
- Edit (title, message, salons, image) by the poster or admin while published; dates are a 400.
- Optional **badge** (`badge` column, announcements only, matched to the kind): notices carry
  `warning`, `urgent`, `reminder`, `instruction`, `policy-update`, `congratulations` or
  `achievements`; dated events carry `offer`, `celebration`, `contest`, `training`, `launch`,
  `holiday` or `closure`. Each shown in its own colour. Chosen when posting, changeable or
  clearable (`badge: null`) while published/scheduled; the other kind's badge (or any badge on
  a task or meeting) is a 400.
- Delete only once revoked (a 400 `INVALID_TRANSITION` before that); its image is deleted with it.

### 2.7 Data
```sql
calendar_events(
  id text primary key,
  type text not null check (type in ('task','meeting','announcement')),
  title text not null,                               -- 1–200 after trimming
  description text,                                  -- ≤ 5000
  status text not null,                              -- per-type check
  starts_at timestamptz not null,                    -- task: when assigned
  ends_at timestamptz not null check (ends_at >= starts_at),  -- task: the deadline
  created_by text references users(id) on delete set null,
  -- task
  assignee_id text references users(id) on delete set null,
  salon_id text references salons(id) on delete set null,     -- the assignee's salon, kept for scope
  priority text, reject_count int not null default 0,
  previous_status text,
  hold_reason text, hold_until timestamptz,
  cancel_reason text, remarks text,
  extension_until timestamptz, extension_reason text,         -- a pending request when set
  -- meeting
  location text,
  -- announcement
  kind text,                                         -- 'notice' or 'event'; null for tasks and meetings
  badge text,                                        -- an announcement's badge, matched to its kind; null otherwise
  audience_all boolean, audience_salon_ids text[],
  image_key text unique, image_name text, image_content_type text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (/* status per type: events scheduled/cancelled, notices published/revoked */),
  check (/* task: assignee + priority set; meeting: location set; announcement: audience set */),
  check (/* on_hold ⇔ hold_until set; cancel_requested ⇔ previous_status set */),
  check (/* extension_until and extension_reason set together */),
  check (/* image_key, image_name and image_content_type set together */)
)
calendar_meeting_members(event_id text references calendar_events(id) on delete cascade,
                         user_id text references users(id) on delete cascade,
                         primary key (event_id, user_id))
calendar_event_log(id bigserial primary key,
                   event_id text references calendar_events(id) on delete cascade,
                   actor_id text references users(id) on delete set null,   -- null = the system job
                   action text not null, from_status text, to_status text,
                   note text, meta jsonb not null default '{}',
                   created_at timestamptz not null default now())
```
Indexes: `(type, ends_at)`, `(starts_at)`, `(assignee_id)`, `(created_by)`, `(salon_id)`,
a partial index `(ends_at) where status in ('assigned','in_progress')` for the job,
`(hold_until) where status = 'on_hold'`, `calendar_meeting_members(user_id)`, and
`calendar_event_log(event_id, id desc)`.

### 2.8 API (`/api/v1/calendar`)
| Route | Who | Notes |
|---|---|---|
| `GET /calendar?from&to&type&status&assigneeId&mine` | all, narrowed | `from`/`to` are India dates, covering at most 62 days counting both ends (61 apart); no paging; capped at 2000 rows with `truncated: true`. Visibility is ANDed with every filter. |
| `GET /calendar/:id` | in scope | 404 for an event the caller cannot see |
| `GET /calendar/:id/history?page` | in scope | 20 per page, newest first, plus `hasMore` |
| `GET /calendar/people?q&purpose=task\|meeting&selected` | creators | Assignee or member picker, searched on the server; `selected` first |
| `POST /calendar` | per type (§2.2) | `{ type, ... }`, validated per type; fields of other types are a 400 |
| `PATCH /calendar/:id` | per §2.3, §2.5, §2.6 | Edits fields only, never the status |
| `POST /calendar/:id/actions` | per §2.3 (and `cancel` for meetings and announcements) | `{ action, from, ...fields }`: `from` is the status the caller saw; if the task has moved on, 409 with the task as it stands (`details.event`). Fields the action does not take are a 400. |
| `DELETE /calendar/:id` | per type | Deletes the stored image afterwards (best effort) |
| `POST /calendar/files` | announcement posters | Multipart; 413 too large, 415 wrong type |

Every event in a response carries
`permissions: { canEdit, canDelete, actions: [{ action, label, fields: { name: 'required'|'optional' } }] }`.
Errors: 400 validation / `INVALID_TRANSITION`; 403 visible but not allowed; 404 missing or
invisible; 409 the status changed.

### 2.9 Frontend
As built (v1), after the explorewings calendar. Files: `src/api/calendar.ts` and
`src/modules/calendar/`: `calendar-page.tsx` (page, month grid, schedule lane, New menu),
`event-drawer.tsx` (details, status change, History, footer), `event-form.tsx` (one form, all
three types, plus the image field), `people-picker.tsx` and `labels.ts`.
- Route `/_authed/calendar`. Its loader fetches the current month; a month change or Refresh
  loads that month again (one request).
- **Desktop (≥960px):** **Schedule** on the left (the chosen day's cards, latest change first,
  with Refresh and **New**; New offers only what the role may create) and the month on the right
  (a full-height bordered grid with one dot per type on every day an event covers, and a date
  switcher: the date, as "Tue, 8 Dec 2026", goes to today; the arrows change month). Both fill
  the main area exactly (window − 64px top bar − padding), so the window never scrolls. **Phone:** the month at its natural height (52px rows); tapping any day, the chosen one
  included, opens that day's schedule in a drawer.
- **Schedule cards:** the title, the type with its dot, two or three detail lines with icons
  (task: due time, assignee, salon; meeting: time, place, people; announcement: dates, salons),
  and the status as a squarer badge (4px corners) in the bottom-right corner. Cancelled titles
  are struck through. Depth follows design.md §5: the lane is a recessed track (as the Settings
  tabs), the cards are raised clay (`--clay-card`, `--clay-raised` on hover, `--clay-pressed`
  when pressed).
- **Type marks:** task coral (`--accent`), meeting blue (`--info`), announcement ochre (`--warn`).
  Cards and the drawer name an announcement by its kind, **Notice** or **Event**; a notice card
  shows its publish time and salons.
- **No filters:** picking a date is the only one. No type, status, Mine or person filters, and no
  multi-day announcement bars (dots instead). The API still takes `type`, `status`,
  `assigneeId` and `mine`.
- **Event drawer:** **Details** and **History** tabs, the tab track inset 16px like the cards.
  Details opens with a **Status** card: its heading and the current status as plain coloured text
  (no fill, no header band). Under it, only when `permissions.actions` is not empty, an **Action**
  dropdown (the app's ui-sdk Select) lists what the caller may do; picking one shows its fields
  (reject note, hold date and reason, cancel reason, extension date and reason, new assignee) with
  **Clear** and a confirm button named after the action (red for reject, cancel and decline).
  Nothing changes until it is pressed. The details card below has no Status row. **Edit** and
  **Delete** sit in a footer fixed to the foot of the drawer, on both tabs, for those allowed. A
  409 shows the event as it now stands, with a toast.
- **New/edit form:** task: title, description, assignee (picker scoped by D3), deadline,
  priority. Meeting: title, description, start, duration, location, members. Announcement: title,
  message (required), date range (events only; **Notice** / **Event** tabs at the top on create, Notice first), salons (a folding list; a new announcement starts with every
  salon the poster may reach: "All salons" for admin), and an image (a drop zone for a click or a
  dropped file, checked for type and 2 MB before upload; then a preview with Replace and Remove;
  removing a saved image happens on save, with **Keep it** to undo).
- Every drawer closes on Escape. Reuses `toast`, `alert`, `loader` and `empty-state`; dates are
  picked with native date and datetime inputs (India time) and the ui-sdk Calendar for the month.
  Design rules are in `frontend/design/design.md`.
- **Opening the screen:** the signed-in context (`/auth/me`, `/bootstrap`) is cached per tab in
  `src/api/auth-context.ts` and checked again in the background on each navigation, so the
  calendar's own loader (and its spinner) starts as soon as the menu is clicked. This is app-wide,
  not calendar code; see `scope.md`.

### 2.10 Not in v1
Followups (D2), notifications (D11, the next module), comments and attachments on tasks, recurring
events, reminders, meeting clash checks and RSVPs, and admin reopening a completed task.

## 3. Phases

Each phase ends green on `npm run verify`.

### Phase 0: migration and menu swap
- `drizzle/0018_calendar`: the three tables (§2.7).
- Remove `tasks` and `notices` from `MENUS` (`src/permissions/menus.ts`) and from the frontend
  list (`src/lib/menus.ts`), and add `calendar` (BR-42). In the same migration, give `calendar`
  in `role_menus` to every role that had `tasks` or `notices`, then delete those rows (as `0017`
  did for `salons`).
- Delete `routes/_authed/tasks.tsx` and `notices.tsx`, add `calendar.tsx`, and change staff's
  `landingRoute` from `tasks` to `calendar`.
- Search both apps for every `'tasks'` and `'notices'` menu reference (`menu-glyph.tsx`,
  `adminScreens`, `usualOrder`, menu and permission tests, any seed or fixture granting them) and
  move each one to `calendar`.
- **Done when:** `db:generate` shows no diff, the migration applies, `GET /bootstrap` passes, and
  a staff login lands on `/calendar`.

### Phase 1: tasks
- `src/calendar/`: `calendar.controller.ts`, `calendar.service.ts` (with the scope fragments),
  `task-transitions.ts`, `settle.ts`, `calendar.dto.ts`, `calendar.module.ts`.
- Visibility as one SQL fragment; list, get, create, edit, actions (the full §2.3 matrix),
  delete, people, history; the log written in the same statement as each change.
- **Done when:** the §5 task and history blocks pass.

### Phase 2: the job
- `calendar.sweeper.ts`: the advisory lock, hold expiry, then fail; set-based, logged.
- **Done when:** an expired hold returns to its previous status with a log entry; an overdue task
  becomes `failed` with a log entry; `on_review` and `cancel_requested` are untouched; two
  instances never run the job together.

### Phase 3: meetings and announcements
- Meeting members; announcement audience; the image upload (the file checks shared with Reports).
- **Done when:** the §5 meeting and announcement blocks pass.

### Phase 4: frontend
- `src/api/calendar.ts`, `src/modules/calendar/`: the five files listed in §2.9.
- **Done when:** month navigation, day select, each form, every task action from `permissions`,
  and History work at 360px and 1440px; the frontend specs in §5 pass.

### Phase 5: verification
Full `npm run verify`, frontend tests and build, a browser walk for each role, and a `scope.md`
change-log row.

## 4. Round-trip budget
At most 4 statements per request after the session guard, except where the table says otherwise.
No query inside a loop. The counts are SQL statements, not storage calls: storage calls stay
outside the transaction and are listed separately.

| Endpoint | Statements |
|---|---|
| `GET /calendar` | events in range, with members and permission inputs as JSON (1), plus one storage call per announcement with an image, to sign its link (no SQL) |
| `GET /calendar/:id/history` | settle this task if it is one (+ log), one page + `hasMore` (2) |
| `POST /calendar` (task) | one statement: assignee check, insert and log in CTEs (1) |
| `POST /calendar/:id/actions`, `PATCH /calendar/:id` | begin, settle this task (an ended hold or a passed deadline, + log), lock-select, update (+ log in a CTE), commit (5; reassign adds the assignee lookup) |
| `DELETE /calendar/:id` | one guarded delete (1) |
| sweeper (daily cron only) | try lock, end holds (+ log), fail overdue (+ log), unlock (4) |

## 5. Test matrix
Backend `test/calendar.e2e-spec.ts`:
- **Assignment:** the D3 matrix, including cross-salon 403 and staff → someone else 403.
- **Transitions:** every row of §2.3 allowed for the right actor; every other combination is
  `INVALID_TRANSITION` or 403. Self-assigned skips review, cancel requests and extension requests.
  Reject increments the count. Reassign resets the count and clears holds and requests. Delete is
  allowed only when `assigned` or `cancelled`. Two clashing actions give one success and one 409.
- **Hold:** the date must be after now and on or before the deadline; the assignee needs a reason;
  the hold is lifted early by the creator or ends by the job; a held task doesn't fail.
- **Failed:** the job fails overdue `assigned`/`in_progress` tasks only; read-time display agrees
  with the job; recovery by a new deadline, by reassigning, or by approving an extension.
- **Extension:** one pending at a time; the date must be after the deadline and now; approve
  (requested or another later date), decline and withdraw; it survives submit, hold and a cancel
  request; it is closed and logged on complete or cancel; it is cleared on reassign.
- **Dates:** a past deadline is 400 on create, edit, reassign and recovery; a past meeting start
  is 400; an announcement starting yesterday is 400; cancel after the end is refused.
- **Deactivated creator:** admin can still approve, reassign and cancel their tasks.
- **History:** every action leaves one entry with the right actor, `from → to` and note; the job
  logs with actor null; history is 404 for an invisible event.
- **Visibility:** an invisible event is 404 on every route; the `assigneeId` and `mine` filters
  cannot reveal rows; each role sees what D4, D9 and D10 say.
- **Meetings:** staff can't create; members in scope only; only the creator edits; an ended
  meeting is delete-only.
- **Announcements:** audience scope per role (a manager posts to their salon only); the date range
  limit; image 413/415; the image is removed with the announcement.
- **List:** a 62-day range limit, an impossible date is 400 not 500, the 2000-row cap.

Frontend `src/modules/calendar/*.spec.tsx`: grid with multi-day announcements; actions only from
`permissions`; each action's inline fields required; History paging and labels; each form's
validation; the New menu per role; mobile day drawer.

## 6. Open items
- **Unused uploads stay in storage.** An image uploaded and then replaced before saving, or left
  behind by a cancelled form, is never deleted; nor is a file whose best-effort delete failed (it
  is only logged). A cleanup job for `calendar/` keys no event holds would close both.
- **Admin cannot assign a task to another admin** (`ASSIGNABLE`, `u.role <> 'admin'`). Kept as
  built; a one-line change if wanted.
- **Followups (D2)** come after the Sales module.
- **Not built:** calendar notifications (D11), and the type, status, Mine and
  person filters (dropped from the screen by the owner; the API keeps them).
