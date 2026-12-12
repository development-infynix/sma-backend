# Leave module and the HR role

Status: **built** (2026-12-10). The owner confirmed the draft decisions L1–L20 ("yes start") and then changed several while the screens were built. This document describes the module **as built** (last updated 2026-12-10, after admin hard delete and the in-thread decision); §7 lists what changed from the draft and why.

- Code: `backend/src/leaves`, `backend/src/db/schema/leaves.ts`, `frontend/src/modules/leaves`, `frontend/src/api/leaves.ts`.
- Tests: `backend/test/leaves.e2e-spec.ts` (37 tests).
- Migrations: 0026 (HR role), 0027 (leave tables), 0028 (drop contact and cover), 0029 (leave settings + 5 sample policies), 0030 (emergency proof), 0031 (HR-then-admin step), 0032 (HR may delete), 0033 (casual leave per month), 0034 (reason optional for casual leave and comp off), 0035 (drop the written policies), 0036 (onsite / unapproved leave after a rejection), 0037 (comp off: worked day, single day, reason optional), 0038 (drop Earned / annual and Maternity / paternity). All applied to the database in `backend/.env`.
- Related: [auth-plan.md](auth-plan.md) (roles, actor, scope), [settings-module.md](settings-module.md) (users, activity log), [reports-module.md](reports-module.md) (attachment rules and the 15-minute window reused here), `scope.md` §1.2, §2, BR-01, BR-38, BR-40, BR-42.
- Out of this module: leave balances and entitlements, payroll, attendance, shifts and rosters (still out of scope, §1.2).

On screen the menu is called **Off days** (2026-12-11), and the wording says "off day"; leave type names (Casual leave, Sick leave, …) and the code (`leaves`, `/leaves`) are unchanged.

## 1. Rules

| # | Rule |
| --- | --- |
| L1 | **The HR role**, `hr`: sees every salon, for leave only. No salon of its own (`users.salon_id` null). More than one HR account is allowed. |
| L2 | **HR accounts** are created by admin only, in Settings → Users. |
| L3 | **Everyone applies only for their own leave**: HR, cluster managers, salon managers and staff. Admin does not apply. Nobody applies for someone else. |
| L4 | **No employees without a login.** Every staff member is a user (BR-39). |
| L5 | **Who decides** depends on the *Approval* policy (§2.4): **HR only** (HR or admin decides, final), or **HR, then admin** (HR decides first; HR approving passes it to admin; HR rejecting is final; admin cannot act before HR). Nobody decides their own leave. Managers never decide. **HR's own leave goes straight to admin** under either setting: it starts as `hr_approved` (*Waiting for admin*, no HR step), and no HR person can decide, mark or delete it, their own or another HR person's. All other rules are the same. |
| L6 | **Who sees what**: the applicant their own; a salon manager also their salon's staff; a cluster manager also the managers and staff of their salons; HR and admin all. Managers **view only**: the requests, their threads and updates, and the Staffs tab for the same people; only HR and admin decide, mark or delete. On the Staffs tab a manager sees only leave taken in their own salons. |
| L7 | **Leave types**: Casual, Sick, Emergency, Comp off, Unpaid (Earned / annual and Maternity / paternity were removed in 0038). Admin chooses which are on offer (§2.4); at least one. |
| L8 | **Dates**: from and to, inclusive. A single day may be a full day, first half or second half; a range is full days. From is at most 7 days back and at most **30 days ahead** of the day of applying; at most 60 days in one application. |
| L9 | **Days** are calendar days, inclusive; a half day is 0.5. Derived, never stored. |
| L10 | **Overlap**: one person cannot have two waiting or approved applications sharing a day (`409`). |
| L11 | **An application holds** type, dates, half, and a reason (1–1000 characters; **optional for casual leave and comp off**, required for every other type). **No attachment is needed to apply.** A medical certificate or proof is submitted later from the leave's thread (§2.3). |
| L12 | **Prior notice**: admin sets N days (0 = none). Every type except Sick and Emergency must start at least N days ahead. |
| L12c | **Comp off** is one day (full or half), for one past day worked; its reason is optional. After applying, the applicant's next thread step is **Day you worked** (a date before today, before the day off, and **in the same month as the day off**; `POST /leaves/:id/worked-on {date}`, logged `worked_on`; changeable while waiting). Until it is picked the leave reads *Waiting for worked day* and **cannot be approved**; then the usual HR / admin approval follows. One worked day pays for one comp off (waiting or approved; a cancelled or rejected one frees it). |
| L12b | **Casual leave per month**: admin sets how many casual leaves each person may apply for per month (default 1; 0 = no limit). Counted by the month the leave starts in; waiting and approved ones count, so a **rejected or cancelled one frees the place**. A further one in that month is `409 CONFLICT` with `details: {month, limit, used}`. Checked inside the apply transaction, after the person lock, so two at once cannot both pass. |
| L13 | **Medical certificate / proof**: admin sets each Optional or Mandatory. Mandatory blocks *approval* until the file is submitted; it never blocks applying. |
| L14 | **Cancelling**: the applicant may cancel a waiting request only within **15 minutes of sending it** (as Reports' edit window), then must ask HR. Decided leave (approved, rejected) is never cancelled. **Deleting**: admin, and HR when admin turns on *HR can delete leave records* in the policies, from the trash icon on a card; a hard delete of the application, its history and its file, after a confirm. |
| L14b | **After a rejection: onsite or unapproved leave.** Rejected means the person is expected at work. **Only for sick and emergency leave** (often rejected on the day itself; a planned leave rejected ahead is not asked): right after the rejection HR and admin see the step with the day it opens (*You can mark onsite or unapproved leave from Sat, 12 Dec*); once the off day's first day has come, HR or admin marks whether they were: **Onsite** or **Unapproved leave** (`POST /leaves/:id/attendance {mark}`). The mark is **final** (marking again is `409`); it is logged (`onsite`, `unapproved_leave`). The status stays `rejected`; it reads *Unapproved leave* when marked so, and *Not approved* otherwise (onsite included), and the funnel has an *Unapproved leave* status. |
| L15 | **Notes**: required to reject; none to approve. The applicant sees them in the thread. |
| L16 | **Never edited.** To change a request, cancel it within the window and apply again. |
| L17 | **Menus**: `leaves`, on for cluster, manager, staff and HR; admin always. HR has only Leaves, locked (their all-salon scope must not reach Clients or Sales). HR lands on `/leaves`. |
| L18 | **HR and other modules**: HR files no reports, is not in Calendar, and has no Sales, Clients or Checklists access. Every other endpoint refuses `hr` (`403`). |
| L19 | **History**: every change (applied, attached, HR approved, approved, rejected, cancelled) is kept in the leave's own log with actor, role and note. |
| L20 | **No effect on other modules** in v1 (§6). |

## 2. The module

### 2.1 Who does what

| | admin | hr | cluster | manager | staff |
| --- | --- | --- | --- | --- | --- |
| Apply (own leave) | no | yes, to admin | yes | yes | yes |
| See applications | all | all | own + their salons' managers and staff | own + their salon's staff | own |
| Submit or replace the certificate / proof | no | own, while waiting | own, while waiting | own, while waiting | own, while waiting |
| Decide, *HR only* | yes | yes, except HR's | no | no | no |
| Decide, *HR then admin* | after HR approves; HR's directly | first, except HR's | no | no | no |
| Cancel a waiting request | no | own, within 15 min | own, within 15 min | own, within 15 min | own, within 15 min |
| Delete an off day (hard) | yes | if the policy allows, except HR's | no | no | no |
| View policies | yes | yes | yes | yes | yes |
| Edit policies | yes | no | no | no | no |

### 2.2 Statuses

```
pending ──HR approves (HR then admin)──▶ hr_approved ──admin approves──▶ approved
   │                                         │
   ├─HR/admin approves (HR only)──▶ approved  └─admin rejects──▶ rejected
   ├─HR/admin rejects──▶ rejected
   └─applicant cancels (≤15 min)──▶ cancelled ◀── applicant cancels (≤15 min) ── hr_approved
HR's own request starts at hr_approved
admin may delete any application (hard delete; it leaves no trace)
```

Shown as: *Waiting for document* (waiting, and a mandatory medical certificate or proof is not submitted yet: the API's `waitingForDocument`; still `pending` underneath), *Waiting for worked day* (a comp off whose worked day is not picked yet: `waitingForWorkedDay`), *Waiting for HR* (`pending`), *Waiting for admin* (`hr_approved`), *Approved*, *Not approved*, *Unapproved leave* (rejected and marked unapproved), *Cancelled*. `hr_approved` still blocks the dates (L10).

### 2.3 Screens

**Off days** (`/leaves`): one list for every role; everyone but staff also gets a **Staffs** tab (below). The bar, in order:

1. **+ Leave** (not for admin).
2. **Filter** (funnel): salon, and status (Waiting for applicant, Waiting for HR, Waiting for admin, Approved, Not approved, Unapproved leave, Cancelled, All).
3. **Month** picker (leave touching that month).
4. **Policies** (`BsPersonFillExclamation` icon, "Policies" label on desktop): opens the policies drawer for everyone; admin gets **Edit**.

Each card shows the person ("(you)" for one's own), type · salon, then the dates with the day count in brackets, e.g. *Sun, 20 Dec – Mon, 21 Dec (2 days)*, and the status. **Admin** (and HR, when the policy allows) also gets a **trash icon** at the card's top right: it asks *Delete this leave?* (naming the person, type and dates), then hard-deletes it (L14). An empty month shows a custom illustration.

**Apply drawer**: type (only the enabled ones), from / to (starting on the earliest day the notice allows; for comp off a single **Day off**, no To), full or half day (single day), a live days line, the notice line, the casual limit line, reason (*Reason (optional)* for casual and comp off). For Sick and Emergency, a note says the certificate / proof is submitted later from the leave; for comp off, that the worked day is picked next. **Send to HR**.

**Leave drawer**, one **thread**, oldest first:

1. **Requested**: collapsed to type and dates; opens to days, salon and reason.
2. **Medical certificate** / **Proof** (Sick and Emergency only, while waiting and nothing is submitted):
   - the applicant: a highlighted step, marked Mandatory or Optional, with **Submit medical certificate**;
   - others: *Waiting for the medical certificate*, shown only when Mandatory.
2b. **Day you worked** (comp off, while waiting and not picked): the applicant gets a highlighted step with a date picker (before today and before the day off) and **Submit**; others see *Waiting for the day worked*. Once picked: *Worked on Mon, 7 Dec*, with an edit icon for the applicant while waiting; an earlier pick says *Changed later*.
3. **Medical certificate submitted**: icon buttons at the card's bottom right: **download** (everyone who can see the leave) and **edit** (the applicant, while waiting, to replace the file). No file name or "Replace" text. An earlier, replaced file says *Replaced by a later file*.
4. **Approved by HR**, **Approved / Not approved by admin**, **Cancelled**, **Marked onsite / Marked unapproved leave**, each with actor, time and note.
5. Dashed steps for what it still waits for: *Waiting for HR*, *Then admin*, *Waiting for admin*. For the person who decides now (HR, or admin after HR), that step is **Your decision** with **Approve** and **Reject** (Approve is disabled while a mandatory document or a comp off's worked day is missing). **Reject** opens a *Reason for rejecting* box with **Back** and **Confirm reject**; approving needs no note.
5b. After a sick or emergency leave is rejected, HR and admin see a dashed step with the day marking opens; from that day they see *Was <name> at work on these days?* with **Unapproved leave** and **Onsite**; once marked, the step is replaced by *Marked onsite* / *Marked unapproved leave* (final).

Footer, for the applicant only, while the request waits (HR and admin have no footer; they decide in the thread):

- a **mm:ss timer** "left to cancel" and **Cancel request**. At 0:00 the timer reads *You can no longer cancel this request* and the button is disabled. The timer counts from the request's send time.

**Tabs (everyone but staff)**: *Off days* (the requests, as above) and *Staffs*; the open tab is remembered in the browser. Staff see the one list, no tabs. The page fits the window: the bar stays put and only the area under it scrolls.

**Staffs tab**: everyone for HR and admin; for a cluster manager the managers and staff of their salons, for a salon manager their staff, both **view only** (no Approve, Reject, marking or delete):

- **Bar**: search by name, and a salon filter (All salons, Cluster managers and HR for HR and admin, each salon; hidden for someone with one salon).
- **Cards**, one per person who takes off days (cluster managers, salon managers, staff; deactivated people only if they have records): name; role · salon (*Inactive* if deactivated); *N days off this month* (approved days and unapproved leave, only the part inside the month; a half day 0.5). 100 cards, then **Load more** (server side).
- **Person drawer** (a card opens it):
  - Bar, at the right: a **month switch** (this month first; the server returns that month's off days), then an icon-only **info** button. Its popover, styled as the month list: Role, Salon, Account (Active / Inactive), then under the month's name: Waiting, Approved, Unapproved leave, All.
  - The month's off day cards, newest first, titled by type, with the salon, dates and status; 100, then **Load more**. No summary tiles. Admin (and HR when the policy allows) gets the same **trash icon** on each card as on the Off days tab, with the same confirm (L14).
  - A card **opens its thread inside the card** (no second drawer): a small loader replaces the status while the thread loads out of sight, then the card opens with the thread under a divider, with every action HR and admin have on the Off days tab. Clicking the card again closes it; one is open at a time. After an action the cards refresh without flicker.
  - A month with no off days: the illustration and *No off days in <month>*, centred in the drawer.

**Policies drawer**: rules (prior notice, medical certificate, emergency proof, longest, back-dated, approval, rejecting), the leave types on offer, and who changed them last. The policies are **derived from the settings only**; there are no separately written policies (dropped in 0035). Admin's edit form, in order: prior notice, Casual leave per month ("Each person: [1] a month"), Deleting (switch: *HR can delete leave records*; on, HR is granted permission to hard delete leave records), off day types (checkboxes), Approval (HR only / HR, then admin), Medical certificate for sick leave (Optional / Mandatory), Proof for emergency leave (Optional / Mandatory).

### 2.4 Data

```
leaves
  id               text primary key                       -- crypto.randomUUID()
  person_id        text not null → users, on delete restrict
  applied_by       text not null → users, on delete restrict   -- always = person_id now (L3)
  salon_id         text → salons, on delete set null      -- snapshot at applying; null for a cluster manager
  type             text not null  check in the 5 types
  from_date, to_date  date not null
  half             text not null default 'full'  check in ('full','first','second')
  reason           text  check null or 1..1000 chars; check (type = 'casual' or reason is not null)  -- 0034
  attachment_key   text unique, attachment_name, attachment_size, attachment_content_type
  status           text not null default 'pending'
                   check in ('pending','hr_approved','approved','rejected','cancelled')
  hr_decided_by    text → users, on delete set null       -- HR's step under "HR then admin"
  hr_decided_at    timestamptz
  hr_note          text  check ≤ 1000
  decided_by       text → users, on delete set null       -- the final decision
  decided_at       timestamptz
  decision_note    text  check ≤ 1000
  worked_on        date  check null or type = 'comp_off'; check (type <> 'comp_off' or from_date = to_date)  -- 0037
  attendance       text  check null or (in ('onsite','unapproved') and status = 'rejected')  -- 0036
  attendance_by    text → users, on delete set null
  attendance_at    timestamptz
  created_at, updated_at  timestamptz not null default now()
  check (to_date >= from_date and to_date - from_date < 60)
  check (half = 'full' or from_date = to_date)
  check ((status in ('pending','hr_approved')) = (decided_at is null))
  index (person_id, from_date), (salon_id, from_date), (status, from_date)

leave_activity_log
  id         bigserial primary key
  leave_id   text not null → leaves, on delete cascade
  actor_id   text → users, on delete set null
  action     text not null  check in ('applied','attached','hr_approved','approved','rejected','cancelled','onsite','unapproved_leave','worked_on')
  note       text                                         -- the file name for 'attached'
  created_at timestamptz not null default now()
  index (leave_id, id desc)

leave_settings                                            -- one row: id boolean pk default true check (id)
  notice_days               integer not null default 3, check 0..60
  sick_report_required      boolean not null default true
  emergency_proof_required  boolean not null default false
  admin_approval            boolean not null default true   -- true = HR, then admin
  hr_can_delete             boolean not null default false  -- HR may hard-delete, as admin (0032)
  casual_per_month          integer not null default 1, check 0..31  -- 0 = no limit (0033)
  leave_types               text[] not null default all 7  -- non-empty subset of the 7
  updated_by                text → users, on delete set null
  updated_at                timestamptz not null default now()
```

- **Overlap (L10)** is checked in the insert's transaction after `select … for update` on the person's `users` row.
- **Cancel window (L14)**: `CANCEL_WINDOW_MINUTES = 15` in `leaves.service.ts`. The guarded update checks `clock_timestamp() < created_at + interval '15 minutes'`, so the database clock decides, as in Reports. The response carries `canCancel` and `cancellableUntil`; the screen's timer is worked out from `createdAt`.
- The database row (2026-12-10): notice 3 days, sick Mandatory, emergency Optional, HR then admin, all 5 types. (The 5 sample written policies seeded by 0029 were dropped with the column in 0035.)

**Role plumbing** (0026): `users_role_check` and `role_menus_role_check` gain `'hr'`; `role_menus` rows `hr` → `leaves`, and `leaves` for cluster, manager and staff; `LOCKED_MENUS.hr` = every menu but `leaves`.

### 2.5 API (`/api/v1`)

| Method | Path | Roles | Purpose |
| --- | --- | --- | --- |
| GET | `/leaves` | all five, narrowed by L6 | `status?` (also `document` = waiting on the applicant: a mandatory document or a comp off's worked day, which `pending` then leaves out; `unapproved`), `salonId?`, `mine?`, `month?` (YYYY-MM), `page`; 20 a page |
| GET | `/leaves/policies` | all five | the settings row (§2.4) plus `noticeExempt` and who changed it |
| PATCH | `/leaves/policies` | admin | `{noticeDays, sickReportRequired, emergencyProofRequired, adminApproval, hrCanDelete, casualPerMonth, leaveTypes}` |
| GET | `/leaves/people` | admin, HR, cluster, manager (narrowed by L6; `403` for a salon not theirs) | Staffs tab: HR, cluster managers, salon managers and staff (active, or inactive with records), by name, each with this month's `summary` {month, days, waiting, approved, unapproved, total}; `search?`, `salonId?` (`none` = cluster managers), `page`; 100 a page |
| GET | `/leaves/people/:personId` | admin, HR, cluster, manager (narrowed by L6) | that person, the month's `summary`, and their off days touching `month?` (YYYY-MM, default this month), newest first; `page`; 100 a page; `404` for anyone who takes no off days, or is not theirs to see |
| GET | `/leaves/:id` | in view | one application with `canDecide`, `canCancel`, `cancellableUntil`; the attachment's name, size and type (no link); `404` if not in view |
| GET | `/leaves/:id/file` | in view | `{url}`: a download link signed when Download is clicked, valid 5 minutes |
| GET | `/leaves/:id/history` | in view | 20 a page, newest first, with `actorRole` |
| POST | `/leaves/files` | HR, cluster, manager, staff | multipart, the reports file rules (≤10 MB, image or PDF, sniffed); `413`, `415` |
| POST | `/leaves` | HR, cluster, manager, staff | `{type, from, to, half, reason?}` only (reason required unless casual) (an `attachmentKey` is `400`); for oneself only. Refuses a type that is off and a start inside the notice |
| POST | `/leaves/:id/attachment` | the applicant | `{attachmentKey, attachmentName?}` while `pending` or `hr_approved`; replaces any earlier file, which is then deleted from storage; logs `attached` |
| POST | `/leaves/:id/approve` | hr, admin | `{note?}`; per L5 |
| POST | `/leaves/:id/reject` | hr, admin | `{note}` required |
| POST | `/leaves/:id/cancel` | the applicant, while waiting, ≤15 min | approved leave: `409` |
| POST | `/leaves/:id/worked-on` | the applicant | comp off only, while waiting: `{date}` before today and before the day off; one worked day per comp off (`409`) |
| POST | `/leaves/:id/attendance` | hr, admin | `{mark: 'onsite' \| 'unapproved'}` on a rejected sick or emergency leave, from its first day; once; `409` otherwise |
| DELETE | `/leaves/:id` | admin; hr when `hrCanDelete` | hard delete: the row, its history (cascade) and its file |

Errors:

- out of view: `404` on read, `403 OUT_OF_SCOPE` on act; deciding one's own: `403`;
- a date outside L8, a type that is off, or inside the notice: `400 VALIDATION`;
- overlap: `409 CONFLICT` with the existing dates;
- not in a decidable state, HR acting on `hr_approved`, or admin acting on `pending` under *HR then admin*: `409`;
- approving without a mandatory certificate / proof: `409` ("Ask the applicant to submit it.");
- cancelling after 15 minutes: `409 RECORD_LOCKED` ("…only within 15 minutes of sending it. Ask HR.", or "Ask admin." for HR's own).

### 2.6 Other code the role touches

- `auth/actor.ts` `Role`, `isRole`; `auth.service.ts` `resolveActor` (HR gets every live salon) and the unsupported-role guard.
- `users/*.dto.ts` accept `hr`; only admin creates or edits HR.
- Frontend: `api/session.ts` `Role`, the role labels, the Create user role choices, `lib/menus.ts` (`MENU_KEYS`, `MENU_ROLES`, `landingRoute` hr → `/leaves`). The Leaves menu icon is `MdEventBusy`.
- Settings → Permissions lists HR with only Leaves, locked.
- `test/fixture.ts` has one HR user (`leela`, h1).

## 3. Accounts

The real database has one HR account, **Leela Varghese** (`leela`), created 2026-12-10 with a dummy email and phone; the password is in `creds.txt`. It was inserted directly, so there is no `user_created` entry in the settings activity log.

## 4. Round-trip budget

At most 4 statements per request after the session guard. `POST /leaves`: begin, lock the person, overlap check + insert + log in CTEs, commit. Approve, reject, cancel, attach: a read, then one guarded update with the log in a CTE. Delete: a read (scope), then one delete (history cascades); the file is removed after, best effort. `GET /leaves`: one statement with the page and total (no tile counts; the calendar endpoint was removed). `GET /leaves/people`: one statement (page, total, each person's month summary). `GET /leaves/people/:personId`: two (the person with the month summary; the month's page with its total).

## 5. Tests

Backend `test/leaves.e2e-spec.ts` (59, all passing): HR role and the refusal of every other module; applying (own only, dates, notice with exempt types, types that are off); overlap including parallel applications; deciding under both approval settings (HR then admin, HR only); mandatory and optional certificate / proof, and attaching later; cancelling (the window, `RECORD_LOCKED` after 15 minutes, nobody cancels approved leave); casual leave per month (the limit, per person, other types not counted, rejected and cancelled free the place, counted by start month); only admin deletes, and HR when the policy allows; who sees what; history; the policies endpoints; replaced files deleted and the download link; comp off (one day, reason optional, the worked day before approval, one worked day per comp off); onsite / unapproved leave after a rejection; the Staffs endpoints (who is listed, search and salon filter, a person's month of records, days off counting unapproved leave, a manager's own people only and view only).

`beforeEach` resets the settings row to notice 0, nothing mandatory, HR only, all types, so each test sets only what it checks.

Frontend: the full suite (260) and the build pass; the leave screens were checked by screenshot with the real CSS.

## 6. Open items

- **Menu badges** (draft L16): not built; no notification inbox yet (BR-31).
- **Leave and reports**: a person on approved leave is not excused from a report.
- **Leave and Sales targets**: leave does not change the salon's staff count.
- **Leave and Calendar**: assigning a task to someone on leave is allowed; a warning could come later.
- **Holidays**: none, so days are calendar days (L9).
- **Balances**: no entitlements or balances.

## 7. Changes from the draft (owner, 2026-12-10)

| Draft | As built |
| --- | --- |
| Tabs: Requests, Calendar, My leave, Team; count tiles | One list for every role (filter, month, Policies); everyone but staff also a Staffs tab (each person's off days by month); no tiles, no calendar screen |
| A salon manager may apply for their staff (`personId`, `GET /leaves/people`) | Everyone applies only for themselves; `personId` removed. `GET /leaves/people` now serves the Staffs tab |
| Contact and cover fields | Removed (0028 drops the columns) |
| Attachment with the application | Submitted later from the thread; never needed to apply |
| HR decides, admin on behalf | Admin's choice: HR only, or HR then admin (0031, `hr_approved`) |
| No policies | `leave_settings`: notice, certificate / proof Optional or Mandatory, types on offer, casual per month, HR delete (0029–0033); no written policies (dropped in 0035) |
| Cancel a pending request any time; HR/admin cancel approved leave | The applicant within 15 minutes of sending, with a timer; approved leave is not cancelled; admin hard-deletes from the card |
| Decision cards with HR facts (approved days this year, salon clashes) | One thread per leave; the facts are not computed |
| Decide in a footer with a note box | Approve / Reject inside the thread's *Your decision* step; Reject opens a reason box with Confirm reject |
| No deleting | Admin hard-deletes from a trash icon on the card, after a confirm |
