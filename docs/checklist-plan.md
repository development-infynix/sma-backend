# Checklist plan

Status: **built.** Last updated 2026-12-04.

| Date | What | Migration |
| --- | --- | --- |
| 2026-12-03 | Plain checklist: tick and submit the day; Checklists menu on for managers, locked for staff | `0009_plain_checklist` |
| 2026-12-04 | Each list submitted on its own; the last list submits the day | `0010_list_submissions` |

Both are applied to the `.env` database. Code: backend `src/checklists/`, `src/records/`; frontend
`src/modules/checklists/`. Calendar, tasks and requests are planned separately, later (client, 2026-12-03).

## Context
Each salon has one checklist a day. The client wants it **plain first**: the salon manager observes, ticks every item
and submits. There are no approvals for the checklist (client, 2026-12-03). No punch-in photo, late marking, closing
figures or deep cleaning for now; those can be added later.

## What it does
- One **Checklists** menu for admin, cluster managers and salon managers. **Staff:** never, hard block in Permissions
  (locked off like Staff and Salons & Users).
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
- **Paging:** about **100 cards a page**, newest first; **Load earlier days** adds the page before; "No earlier days."
  at the salons' first day.
- **Date button (calendar):** defaults to today; one press on a day of any month loads from that day back; **Reset** in
  its footer goes back to today.
- **Salon picker** (admin, cluster managers): several salons at once; the button shows only the count, "Salons (3)".
- **Admin:** **Edit checklists** button opens the list editor: add, rename, reorder (up/down) and delete lists and items.
- Statuses: **not started**, **in progress**, **submitted** (every list submitted), **missed** (an earlier day not
  submitted). Only today can be changed.
- List edits apply from the next new day; days already started keep the items they had (snapshot, BR-16).
- Shared pieces made for this module: toast (`lib/toast.ts`, `defaultcomponents/toast.tsx`), empty state with
  illustration (`defaultcomponents/empty-state.tsx`), date button (`defaultcomponents/date-button.tsx`), and the
  app-wide error and Page not found screens with the client's 404 illustration.

## Backend
- **Tables:**
  - `records(id, salon_id, date, manager_id, status in ('open','submitted'), submitted_at, submitted_by, created_at,
    unique(salon_id, date))`
  - `record_items(record_id, item_id, list_id, list_name, list_sort, text, sort, checked)`
  - `record_list_submissions(record_id, list_id, submitted_at, submitted_by)` (2026-12-04)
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
Punch-in photo and late marking, notes, closing with sales and cash, deep cleaning, admin filling in on behalf,
whether the Today / History / Records menus merge into this one, calendar and requests.

## Docs
`scope.md` (plain checklist replaces BR-05 to BR-15 for now; endpoints, screens, change log), `auth-plan.md`,
`settings-module.md` (locked menu), `frontend/design/design.md`.

## Verification
- Backend `test/checklists.e2e-spec.ts` (18): snapshot on first tick, tick and untick, several ticks at once, submit
  each list and the last one submitting the day, locks, today only, salon scope, staff and menu blocks, list edits
  keeping old days, paging by cards and its end, the list editor. `src/common/dates.spec.ts` (3) for India dates.
- Frontend `src/modules/checklists/checklists.spec.tsx` (11), `defaultcomponents/toast.spec.tsx` (1),
  `defaultpages/error-page.spec.tsx` (2).
- Lint, type checks, builds; migrations applied to the `.env` database first; Chrome checks without changing real data.
