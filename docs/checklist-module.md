# Checklists module

Status: **built.** Last updated 2026-12-04.

| Date | What | Migration |
| --- | --- | --- |
| 2026-12-03 | Plain checklist: tick and submit the day; Checklists menu on for managers, locked for staff | `0009_plain_checklist` |
| 2026-12-04 | Each list submitted on its own; the last list submits the day | `0010_list_submissions` |
| 2026-12-04 | Two-tier approval of a submitted day: cluster manager, then admin | `0011_record_approvals` |
| 2026-12-04 | Config: deadlines (checklists close at, approvals close at) and days off | — (`settings` keys) |
| 2026-12-04 | Admin approval switch in Config (off: the cluster manager's approval is final) | `0012_approval_final` |
| 2026-12-04 | Days off dated (changes start tomorrow); switching admin approval off makes pending cluster approvals final | `0013_days_off_dated` |
| 2026-12-04 | Off day status and screens; approvals open when the checklists close; toolbar on top, cards scroll on their own | — |

All are applied to the `.env` database. Code: backend `src/checklists/`, `src/records/`; frontend
`src/modules/checklists/`. Calendar, tasks and requests are planned separately, later (client, 2026-12-03).

## Context
Each salon has one checklist a day. The client wants it **plain first**: the salon manager observes, ticks every item
and submits. A submitted day is then approved in two tiers, cluster manager then admin (client, 2026-12-04;
the "no approvals" decision of 2026-12-03 is reversed). No punch-in photo, late marking, closing
figures or deep cleaning for now; those can be added later.

## What it does
- One **Checklists** menu for admin, cluster managers and salon managers. **Staff:** never, hard block in Permissions
  (locked off).
- **Salon manager, Today:** a card per list (name, "3 left" / "All ticked, ready to submit" / "Submitted", progress
  bar, "2 of 5 ticked"). A card opens its drawer:
  - **Every tick saves as it is made**, one at a time and in order; a tick that fails goes back with the reason. Tick all
    saves the list's changes together.
  - **Submit** only when every item of the list is ticked, confirmed by an alert. It locks that list; a toast says how
    many lists are left, or "Checklist submitted" after the last one, which also submits and locks the day.
  - A submitted list opens read only, with its submitted time and person.
  - The tab row shows only the day's status pill; there is no whole-day Submit button.
- **Past days (salon manager), all days (cluster manager: own salons; admin: every salon):** a card per salon day on
  every screen size, grouped under each date when several salons show. A card opens the day drawer (read only), where
  each list says **"Submitted at 9:42 am by Anjali Krishnan"** or "Not submitted yet".
- **Approval (2 tiers):** once every list is submitted, the **cluster manager** approves the day, then **admin**
  (admin alone when the salon has no cluster manager). The day drawer's header is two tabs: **Checklists** and
  **Approval**, a full-height vertical progress line (Submitted → Cluster manager → Admin) with **Approve** for whoever's
  turn it is (confirmed, then a toast). Cards say "Waiting for you to approve", "Waiting for the cluster manager",
  "Waiting for admin" or "Approved". Salon managers see the same progress, read only. **No reject / send back yet.**
- **Admin approval switch** (admin, Edit checklists → **Config** tab, on by default): **off, the cluster manager's approval
  is final** and the drawer shows the Admin step as "Admin approval not required."; admin approving is `FORBIDDEN` ("Admin approval is off: the cluster
  manager's approval is final."). Salons with no cluster manager are still approved by admin. A cluster approval made
  while it was off is saved as final (`record_approvals.final`), so switching it back on does not reopen those days. Switching it off also marks cluster approvals
  already given (still waiting for admin) as final.
  Every day carries `needsAdmin`.
- **Cluster manager approval switch** (admin, beside it, on by default; `checklist_cluster_approval`, `clusterApproval`): **off, cluster
  managers only view** and admin approves alone; a cluster manager approving or rejecting is `FORBIDDEN`. Days they already decided keep
  that. The two cannot both be off (`400`).
- **Days off** (admin, Edit checklists → **Config** tab): weekdays with no checklist. **Dated** (`checklist_days_off`, migration
  `0013_days_off_dated`): a change starts **tomorrow**, and each day is judged by the days off in force on it, so a
  change never rewrites today or past days. That day has the **Off day**
  status (`exempt`, a blue pill), is never missed, and cannot be filled in, even if it was started before being made a
  day off. Only a day already submitted keeps its status.
  - **Salon manager, Today:** the client's "Closed sign" illustration with "It's an off day" and "No checklists today.
    Enjoy the break." instead of the list cards.
  - **Cluster manager and admin:** every salon keeps its card with the Off day pill; opening it, the day drawer has
    **no tabs**: its header shows the salon and date, its body the illustration ("No checklists and nothing to approve
    for … on …"), centred.
- **Deadlines** (admin, Edit checklists → **Config** tab; the drawer's header is the Checklists / Config tabs):
  **Checklists close at** (e.g. 4:00 pm): after it salon managers cannot tick or submit that day; a day not fully
  submitted is **missed**. **Approvals close at** (e.g. 6:00 pm, after the checklists close): after it the day cannot be
  approved and shows **Not approved in time**. India time, every day; empty = no limit; enforced by the server.
  Salon managers see "Submit by 4:00 pm" / "Closed at 4:00 pm"; the Approval tab shows "Approve by 6:00 pm".
  **Approvals open only when the checklists close**: before then the drawer's Approval tab is disabled (tooltip
  "Approval opens at 4:00 pm"), cards say "Approval opens at 4:00 pm", and approving is `RECORD_LOCKED` ("Approvals open
  at 4:00 pm, when the checklists close."); every day carries `approvalOpen`. No deadline set: always open.
- **Fits the window** (every role): the page never scrolls; the tabs / salon picker / date button / Edit checklists
  bar stays on top and only the cards area scrolls, with the app's thin scrollbar, on every screen size.
- **Paging:** about **100 cards a page**, newest first; **Load earlier days** adds the page before; "No earlier days."
  at the salons' first day.
- **Date button (calendar):** defaults to today; one press on a day of any month loads from that day back; **Reset** in
  its footer goes back to today.
- **Salon picker** (admin, cluster managers): several salons at once; the button shows only the count, "Salons (3)".
- **Admin:** **Edit checklists** button opens the list editor: add, rename, reorder (up/down) and delete lists and items.
- Statuses: **not started**, **in progress**, **submitted** (every list submitted), **missed** (an earlier day not
  submitted), **off day** (a weekday off in the config). Only today can be changed.
- List edits apply from the next new day; days already started keep the items they had (snapshot, BR-16).
- Shared pieces made for this module: toast (`lib/toast.ts`, `defaultcomponents/toast.tsx`), empty state with
  illustration (`defaultcomponents/empty-state.tsx`; off-day art `src/assets/illustrations/off-day.svg`, the client's
  "Closed sign" with its virus parts and "until end of outbreak" line removed), date button (`defaultcomponents/date-button.tsx`), and the
  app-wide error and Page not found screens with the client's 404 illustration.

## Backend
- **Tables:**
  - `records(id, salon_id, date, manager_id, status in ('open','submitted'), submitted_at, submitted_by, created_at,
    unique(salon_id, date))`
  - `record_items(record_id, item_id, list_id, list_name, list_sort, text, sort, checked)`
  - `record_list_submissions(record_id, list_id, submitted_at, submitted_by)` (2026-12-04)
  - `record_approvals(record_id, level in ('cluster','admin'), approved_at, approved_by, final)` (2026-12-04; `final`
    from `0012`: a cluster approval made while admin approval was off)
  - The record and its snapshot of the day lists are made on the first tick, never by a GET.
- `LOCKED_MENUS.staff` includes `checklists` (`src/permissions/menus.ts` and the frontend's `isLocked`).
- `src/checklists/` (list editor):
  - `GET /checklists`
  - admin: `POST /checklists`, `PATCH`/`DELETE /checklists/:listId`, `PUT /checklists/order`, `POST /:listId/items`,
    `PUT /:listId/order`, `PATCH`/`DELETE /checklists/items/:itemId`. At least one list and one item per list
    (`LAST_ITEM`).
- `src/records/` (the salon days):
  - `GET /records?limit=100&before=&salonIds=`: a page of whole days that fits about `limit` cards for the salons shown
    (7 salons → 14 days, 1 salon → up to 92), newest first, as `{ items, nextBefore }`. `nextBefore` is null once the
    salons' first day (`created_at`, India date) is reached.
  - `GET /records?from=&to=` or `?month=`: a plain range (up to 92 days); the frontend no longer uses it.
  - `GET /records/:salonId/:date`: one day; each list carries `submittedAt` and `submittedByName`. Today before it
    starts shows the current lists, unticked.
  - `PATCH /records/:salonId/:date/items/:itemId` `{checked}` and `PATCH .../items` `{items:[{id,checked}]}` (all or
    none).
  - `POST /records/:salonId/:date/lists/:listId/submit` `{items?}`: saves the sent ticks, needs every item of the list
    ticked (`CHECKLIST_INCOMPLETE` with `missing`), locks the list (`RECORD_LOCKED` after), and submits the day when it
    was the last open list. The whole-day `POST .../submit` was removed 2026-12-04.
  - `POST /records/:salonId/:date/approve`: the cluster manager of the salon (`OUT_OF_SCOPE` otherwise), then admin
    ("The cluster manager approves first." while it waits for them; admin alone when the salon has no cluster manager).
    Needs every list submitted (`CHECKLIST_INCOMPLETE`); each level once (`RECORD_LOCKED`). Every day carries
    `approval` (waiting_cluster / waiting_admin / approved), `needsCluster` and who approved each level and when.
  - `POST /records/:salonId/:date/reject` `{note, photos?}` (2026-12-17): whoever's turn it is to approve (the same
    checks as approving) rejects the day instead, with a note (1–1000 characters) and up to five photo keys from
    `POST /records/files` (multipart `file`, JPEG/PNG/WebP, at most 10 MB, cluster manager or admin; keys under
    `records/<their id>/`, only their own accepted). Final: `approval` becomes `rejected`, approving or rejecting again is
    `RECORD_LOCKED` ("This day was rejected."), and no points are given. A day already finally approved cannot be
    rejected. Table `record_rejections(record_id, level, rejected_by, rejected_at, note, photos jsonb)` (migration
    0047). Every day carries `rejectedAt`, `rejectedBy`, `rejectionNote`; one day also `rejectionPhotos` (signed links).
  - `GET /checklists/config` (admin, managers) and `PUT /checklists/config` (admin) `{submitBy, approveBy, exemptDays}`:
    `exemptDays` are weekdays 0 (Sunday) … 6, at most 6 (table `checklist_days_off(from_date, days)`, a PUT adds the row from tomorrow; ticking or submitting on one is
    `RECORD_LOCKED` "There is no checklist today.", started or not);
    `HH:MM` or null, approvals later than checklists; stored as `settings` keys `checklist_submit_by`,
    `checklist_approve_by`, plus `adminApproval` (`checklist_admin_approval`, 'off' or 'on'; left out of a PUT, unchanged). Every day carries `submitBy`, `approveBy` and `fillClosed`; `approval` can be `expired`.
    After the checklist deadline ticks and submits are `RECORD_LOCKED` ("Checklists closed at 4:00 pm today."); after
    the approvals deadline (or on a later day) approving is `RECORD_LOCKED`.
  - Ticking and submitting: only the salon's manager (`FORBIDDEN` for others), only their salon (`OUT_OF_SCOPE`), only
    today (`RECORD_LOCKED`; future dates `FUTURE_DATE`).
- `@Menus('checklists')` on all routes; salon scope (BR-01). Writes lock the day row (`for update`).

## Frontend
- `routes/_authed/checklists.tsx`: loads today's day (salon manager) or the first page of days (others).
- `checklists-page.tsx`: the bar (tabs or salon picker, date button, Edit checklists) and paging; `today-checklist.tsx`
  (list cards), `list-tick-drawer.tsx` (tick and submit), `day-cards.tsx` (salon days), `day-drawer.tsx` and
  `day-lists.tsx` (one day, read only, with submit times), `list-editor-drawer.tsx` (admin), `day-status.tsx` (pills).
- Design rules in `frontend/design/design.md` (Checklists, toast, error screen, date button).

## Later
Reject / send back an approval (reopens past lists), punch-in photo and late marking, notes, closing with sales and cash, deep cleaning, admin filling in on behalf,
whether the Today / History / Records menus merge into this one, calendar and requests.

## Docs
`scope.md` (plain checklist replaces BR-05 to BR-15 for now; endpoints, screens, change log), `auth-plan.md`,
`settings-module.md` (locked menu), `frontend/design/design.md`.

## Verification
- Backend `test/checklists.e2e-spec.ts` (28, with approvals, their opening time, the admin approval switch, deadlines and days off): snapshot on first tick, tick and untick, several ticks at once, submit
  each list and the last one submitting the day, locks, today only, salon scope, staff and menu blocks, list edits
  keeping old days, paging by cards and its end, the list editor. `src/common/dates.spec.ts` (3) for India dates.
- Frontend `src/modules/checklists/checklists.spec.tsx` (17: off-day drawer, disabled Approval tab), `defaultcomponents/toast.spec.tsx` (1),
  `defaultpages/error-page.spec.tsx` (2).
- Lint, type checks, builds; migrations applied to the `.env` database first; Chrome checks without changing real data.
