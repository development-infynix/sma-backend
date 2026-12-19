# Deep cleaning module

Status: **planned (M9). Not started.** Last updated 2026-12-18.

Plan only: no table, migration, endpoint or screen of this module exists yet. `DC_INCOMPLETE` is already in
`src/common/codes.ts`; the menu key `deepclean` is registered and greyed out on both sides; the schedule settings
(`dc_start`, `dc_every`, `dc_window`) are seeded and already reach the frontend in bootstrap.

## Context
Every salon must deep clean on a cycle (fortnightly by default) and prove it: a ticked list plus a before and an after
photo, checked by the cluster manager and then admin, exactly as a salon day's checklist is. The client's prototype
(`Salon Manager Assessment-new.html`, `:517`, `:617-626`, `:1042-1078`) has the whole shape; `scope.md` §4.7 and
BR-32..BR-35 give the rules. Two things the prototype does **not** have are ours to add: the two-tier approval
(prototype: one cluster verify) and the points (prototype: none at all).

Source of truth: `scope.md` (BR-32..BR-35, endpoints, screens, §4.7), this file for the decisions, `points.md`
for the ledger.

## Decisions (client, 2026-12-18)

1. **Two-tier approval, like checklists.** The salon's manager completes and submits; the **cluster manager
   approves**, then **admin** approves (admin alone when the salon has no cluster manager, or when admin approval is
   off and the cluster's approval is final). Same rule as `records.approve` — copied, not reinvented.
2. **Points are paid at the final approval**, not at completion, so a redo before approval costs nothing and no award
   is ever taken back.
3. **Who earns.** Every active staff member of the salon (`users.salon_id`, role `staff`) plus the salon's manager,
   each person the same number. Admin never earns. Mirrors the checklist award.
4. **Default or custom.** By default the Applications rule's points (e.g. 50) are used for every session. With
   `deepClean.custom` on, admin sets the points **on a session date** (not "on creation" — sessions are derived, never
   created) and those are used for that session only.
5. **Sessions are derived on read.** No cron, no materialised calendar: `dcSessions` walks from `dc_start` by
   `dc_every`. A `dc_records` row appears on first touch only (BR-32, M9 "Do not" list).

## What it does

### Schedule (BR-32)
- Sessions fall on `dc_start + k · dc_every` days, k ≥ 0. `dc_start` is seeded as `today − 26` so one session is
  already overdue on a fresh install.
- Only a bounded window is shown and writable: from `today − 6 · dc_every` to `today + 2 · dc_every`. A walk is
  capped at 600 steps so a bad `dc_start` cannot loop.
- Admin edits `dc_start`, `dc_every`, `dc_window` from the Deep clean screen (and Settings). Changing `dc_start`
  moves **future and open** sessions; a session already completed keeps its row and its date.

### Status (BR-33)
Precedence, first match wins:

```
verified   verified_at is set
redo       redo_comment is set (and not verified since)
done       completed_at is set (submitted, waiting for approval)
upcoming   session date > today
due        today <= date + dc_window
overdue    otherwise
```

`dc_window` (default 2) is the grace period: finish within it or the session is overdue. Lateness is recorded and
shown, never a refusal (BR-34).

### Manager flow
- A card per open session (due, overdue, redo), plus the next session and a past-session table.
- The card: the snapshotted `deepclean` checklist with `n of m` ticked, a notes box ("anything that needs repair or
  replacement"), and **two photo slots**, Before and After, each taken from the phone camera.
- **Complete and send for approval** stays disabled until every item is ticked and both photos are in; the reason is
  always written, never just a disabled button ("Tick every item and add both photos to finish.").
- A redo card shows the approver's comment in a red banner.
- A session waiting for approval is read only and says who it waits for.

### Approval (two tiers, like checklists)
- Submitted → **cluster manager approves** → **admin approves**. Each level once, in that order; each approval
  recorded in `dc_approvals` with its level, person and time.
- A salon with no cluster manager: admin alone. Admin approval off (the existing checklist switch): the cluster
  manager's approval is the final one and is stored `final`.
- **Ask for a redo** instead of approving, at whoever's turn it is: a comment is required (`COMMENT_REQUIRED`),
  it clears `completed_at`, deletes both photos' keys from the record (the files stay for the trail), and the session
  reopens for the manager — status `redo` (BR-35).
- Approvers see a verification queue (newest completed first) and a salon × session grid; the verification dialog
  shows before and after side by side, every item's tick, the note, and the two buttons.

### Points
- Paid once, inside the final approval transaction: `point_awards` rows with `source = 'deepclean'`,
  `source_id = <salonId>|<date>`, `source_key = ''`, label `Deep clean · <date>`.
- The number: `dc_records.points`, copied at completion from the effective rule (the session's custom points, else the
  Applications default). Copying it means a later settings change never rewrites a past award.
- `on` off: nothing is paid, and the award already given stays.
- The award is never taken back on a redo after approval (an approved session cannot be redone) or on a settings
  change.
- The cluster manager does **not** earn the approval rule's points for a deep clean (that rule stays checklist-only)
  unless the client asks for it.

## Backend

### Tables (migration `0049_deep_clean`)

```
dc_records       salon_id text references salons(id), date date,
                 notes text not null default '',
                 before_photo jsonb, after_photo jsonb,     -- {key, name, contentType}, null until uploaded
                 points int check (points is null or points > 0),
                 completed_at timestamptz, completed_by text references users(id),
                 redo_comment text, redo_by text references users(id), redo_at timestamptz,
                 primary key (salon_id, date)
                 index dc_records_date_idx (date)
dc_record_items  salon_id text, date date, item_id text, text text, sort int,
                 checked boolean not null default false,
                 primary key (salon_id, date, item_id)
                 foreign key (salon_id, date) references dc_records(salon_id, date) on delete cascade
dc_approvals     salon_id text, date date, level text check (level in ('cluster','admin')),
                 approved_by text references users(id), approved_at timestamptz default now(),
                 final boolean not null default false,
                 primary key (salon_id, date, level)
                 foreign key (salon_id, date) references dc_records(salon_id, date) on delete cascade
dc_session_points salon_id text, date date, points int check (points > 0),
                 set_by text references users(id), set_at timestamptz default now(),
                 primary key (salon_id, date)                      -- admin's custom points per session
```

Photos are two `jsonb` columns, as `record_rejections.photos` does it, not a `photos` table (scope §4.7 sketches one;
nothing else in the codebase uses it, and a rejection photo is already stored this way). Objects live under
`deepclean/<salonId>/<date>/<side>-<uuid>.<ext>` on the files disk.

### Code
- `src/deepclean/sessions.ts` — pure: `sessions(from, to)` and `status(record, date, window, today)`. Unit-tested
  with no database.
- `src/deepclean/deepclean.service.ts` — `startSession` (lazy: insert the record and snapshot the `deepclean` list's
  items in one transaction, `on conflict do nothing`, exactly as `records.startDay`), `list`, `session`, `tick`,
  `note`, `photo`, `complete`, `approve`, `redo`, `schedule`, `setSessionPoints`.
- `src/deepclean/deepclean.controller.ts` — `@Menus('deepclean')`, salon scope (BR-01), `for update` on writes.

### Endpoints (scope.md `:1033-1038` + the two this plan adds)

| Method | Route | Who | Does |
| --- | --- | --- | --- |
| GET | `/deepclean` | any with the menu | Sessions in the window, the manager's open ones, the next, the past page, and the verify queue for approvers |
| GET | `/deepclean/:salonId/:date` | scoped | One session: items, note, both photos (15-minute signed links), `status`, approvals, `redoComment`, `points` |
| PATCH | `/deepclean/:salonId/:date/items/:itemId` | manager, admin | `{checked}` |
| PATCH | `/deepclean/:salonId/:date/notes` | manager, admin | `{notes}` (≤ 1000) |
| POST | `/deepclean/:salonId/:date/photo` | manager, admin | multipart `{side: before\|after, file}`; JPEG/PNG/WebP, ≤ 10 MB, sniffed |
| POST | `/deepclean/:salonId/:date/complete` | manager, admin | → submitted; `409 DC_INCOMPLETE` (with `missing` item ids and which photo) unless every item is ticked and both photos exist; returns `late` |
| POST | `/deepclean/:salonId/:date/approve` | cluster, admin | The next level's approval |
| POST | `/deepclean/:salonId/:date/redo` | cluster, admin | `{comment}` (required) → reopens |
| PUT | `/deepclean/schedule` | admin | `{start, every, window}`; `every` 1..90, `window` 0..30 |
| PUT | `/deepclean/:salonId/:date/points` | admin | `{points}` or `{points: null}` — the custom value, `null` = use the rule |

Errors: `FORBIDDEN` (wrong role), `OUT_OF_SCOPE` (another salon/cluster), `NOT_FOUND` (outside the window),
`RECORD_LOCKED` (after completion; "This session is waiting for approval."), `DC_INCOMPLETE`, `COMMENT_REQUIRED`,
`VALIDATION`, `FILE_TOO_LARGE`, `INVALID_IMAGE`.

### Points code
- `awardDeepCleanPoints(client, salonId, date)` in `src/points/applications.ts`, called from `approve` when the
  approval is the final one, after the `dc_approvals` insert. Reads `readApplications`, falls back to
  `dc_records.points`. `on conflict on constraint point_awards_once do nothing`.

### Menu and settings
- Un-grey `deepclean` in `frontend/src/lib/menus.ts` (`DISABLED_MENUS`, `LATER`) and give it a real route.
- `dc_every` and `dc_window` are doc-only today; this module is the first reader besides bootstrap.

## Frontend
- `routes/_authed/deepclean.tsx` replaces the placeholder.
- `modules/deepclean/`:
  - `deepclean-page.tsx` — the bar (role switch) and paging.
  - `session-card.tsx` — the manager's open session: tick list, notes, two photo slots, the Complete button with its
    reason.
  - `past-sessions.tsx` — the table.
  - `verify-queue.tsx` + `verify-dialog.tsx` — before/after side by side, item ticks, note, Approve / Ask for redo.
  - `session-grid.tsx` — salon × session (cluster, admin).
  - `schedule-card.tsx` — `dc_start`, `dc_every`, `dc_window`, and the per-session custom points (admin).
- Photo upload uses the same multipart helper as the record rejection photos and the report attachment.
- Design rules go in `frontend/design/design.md` (Deep clean section) once built.

## Tests
- `src/deepclean/sessions.spec.ts` — BR-32: anchor, both window edges (`+window`, `+window+1`), the 600-step guard;
  BR-33: all five statuses, redo beating done, verified beating redo.
- `test/deepclean.e2e-spec.ts`:
  - Snapshot on first touch; a later `deepclean` list edit does not change an open session.
  - Complete with an item missing, with no before photo, with no after photo: `DC_INCOMPLETE` each time.
  - Complete on time and late: `late` flag.
  - Approve: cluster then admin; admin refused before the cluster; each level once; a salon with no cluster manager
    is admin alone; admin approval off makes the cluster's approval final.
  - Redo: comment required; reopens; `completed_at` cleared; the manager can complete again.
  - Points: one award per staff member and the manager at the final approval, exactly once; custom points used when
    set; nothing when the rule is off.
  - Lifecycle end to end: `upcoming → due → overdue → done → verified`, then `redo → done → verified`.
  - Changing `dc_start` moves future sessions and leaves completed rows alone.
- Frontend `modules/deepclean/deepclean.spec.tsx`: the Complete button's reason, the verify dialog, the redo comment
  requirement.

## Acceptance (scope.md M9)
- [ ] Completion without both photos returns `DC_INCOMPLETE` and the UI says why in words.
- [ ] A redo reopens the session, clears `completed_at`, and the manager sees it as actionable again.
- [ ] The two-tier approval behaves exactly as a salon day's does.
- [ ] Changing `dc_start` moves future sessions and leaves completed ones untouched.
- [ ] Window edges are right at both ends.
- [ ] Points paid once, to staff and the manager, at the final approval; custom points honoured.
- [ ] `npm run verify` green in `backend/` and `frontend/`.

## Do not
- No cron that materialises sessions; they are derived on read (BR-32).
- No redo history table: the comment is overwritten; the audit log keeps the trail from M11.
- No second rejection mechanism: redo is the rejection here (BR-35).
- No points at completion, and no award taken back.

## Order of work
1. Migration `0049_deep_clean` + Drizzle schema (`src/db/schema/deepclean.ts`, registered in `index.ts`).
2. `sessions.ts` + its spec.
3. Service: start, snapshot, tick, note, photo, complete.
4. Approve / redo with the `records.turn` logic.
5. `awardDeepCleanPoints`.
6. Controller + menu un-greying.
7. Frontend: API client, page, cards, dialogs, schedule.
8. E2E and frontend specs; `npm run verify`.

## Later
Deep-clean reminders in the notification inbox (BR-31, needs M8's inbox), audit-log writes (M11), a redo history,
a per-salon `dc_every` (today one cycle for the chain), and whether the approver's queue should notify anyone.
