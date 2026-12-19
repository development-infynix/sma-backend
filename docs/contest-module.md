# Contest module

Status: **plan only** (written 2026-12-18, redesigned the same day). Nothing is built: `contests` is still a greyed-out
placeholder (`frontend/src/lib/menus.ts`, `DISABLED_MENUS`), and no table, route or screen exists. This is M7 of
`scope.md` (`:1588`), narrowed to what the owner has actually asked for. Open questions are in §10 and their answers go
into §1. Rules it must sit inside: BR-01 (scope), BR-22…BR-27, BR-37 (India dates), BR-41 (activity log), BR-42
(menus), one round trip per statement, no query inside a loop.

---

## 1. Decisions

| # | Decision |
|---|---|
| D1 | A **contest** is a target for one **service or product**. Hitting it pays **points** into the existing ledger (`source` `contest`) — never money *(owner, 2026-12-18)*. |
| D2 | A contest has a **kind**: `product` or `service` *(owner, 2026-12-18)*. |
| D3 | **Who may take part** follows the kind: a **product** contest is open to the salon manager **and** its staff; a **service** contest is open to **staff only** (a manager sells no services of their own). The server refuses anyone else (`ROLE_NOT_ELIGIBLE`) *(owner, 2026-12-18)*. |
| D4 | Taking part means **submitting your own work with proof**: the participant uploads a photo of the bill or the work and submits it. An entry is a person's submission, not a salon's *(owner, 2026-12-18)*. Whether a salon manager or a cluster manager may submit **on someone else's behalf** is an admin toggle (D18), off by default. |
| D5 | **A target is allocated to each participant.** Each person's progress is the sum of their own verified entries; hitting their target earns them the contest's points *(owner, 2026-12-18)*. Nobody is measured against the salon's total. |
| D6 | **Verification is one level**: the cluster manager of that salon (or admin) marks an entry `verified` or `rejected`. Rejected entries count nowhere. A verified entry is final and its proof stays viewable to admin. |
| D7 | A person's pocket of earned points is **confirmed** when their verified quantity reaches the target. That is the moment it is paid — recomputed from entries every time, never stored (`point_awards_once` makes it pay once). |
| D8 | **Period** is either `week` (the target is re-won every Monday-start week, so a month-long contest can pay several times) or `contest` (once for the whole run). |
| D9 | **Admin** creates contests for all salons or any of them; a **cluster manager** only for their own salons and can only edit or end what they created. Salon managers and staff cannot create one. |
| D10 | A participant logs a submission on **the day it happened** (or up to 14 days back), only on the contest's weekdays inside its range and only at their own salon. Whether a proof photo and a bill number are needed to submit is set by the admin toggles in D19. |
| D11 | The points are attributed to the **pocket's last sale day**, so a week finished on the 31st and verified on the 2nd lands in the month it was won. |
| D12 | A contest is **Live** between its dates while `active`, **Upcoming** before it, **Finished** after it, **Ended** when it is stopped early. Ending or finishing keeps every entry and its status. |
| D13 | Nothing is a cron job: progress, status and eligibility are worked out from the rows when they are read. |
| D14 | The points are set on **Rewards → Applications** as a default (`on` plus points), and a contest may carry **its own** points instead; a zero earns nothing. There is no separate Contests card on the Rewards screen (removed 2026-12-18). |
| D15 | Contest points are **never taken back**, not when an entry is later rejected and not when the contest is deleted. Only an admin resetting a person's points removes them. |
| D16 | **No ranking updates** in this build: no publishing, no read receipts *(owner 2026-12-18; `scope.md` §13 said so twice)*. |
| D17 | **Incentives stays a separate, later screen.** This build pays points and does not build `/incentives`, its CSV or its menu. |
| D18 | **Who may submit for someone else** is an admin toggle, not a hard rule: `managersSubmit` lets a salon manager submit for their own staff; `clusterSubmit` lets a cluster manager submit for anyone in their cluster. Both **off** by default, so everyone submits their own work *(owner, 2026-12-18)*. Taking part in a contest is still governed by the kind (D3): a toggle widens who may **file** an entry, never who is **eligible**. |
| D19 | **What a submission must carry** is also an admin toggle: `photoRequired` (a proof image) and `billRequired` (a bill number or note). Both **on** by default. At least one may be off; the server refuses an entry that satisfies neither `PROOF_REQUIRED` / `BILL_REQUIRED` *(owner, 2026-12-18)*. |
| D20 | Both sets of toggles live in one **Contests settings drawer** for admin, opened from the Contests page header like deep clean's (`frontend/src/modules/deepclean/settings-drawer.tsx`), on `GET`/`PUT /contests/settings`. The points default of D14 stays where it is, in Rewards → Applications. |

## 2. What it does

```
contests         id text pk, title, kind ('product'|'service'), item (text: the service or product),
                 target_qty int, period ('week'|'contest'), days text,
                 start_date date, end_date date, points int, description,
                 active bool default true, created_by, created_at
contest_salons   contest_id, salon_id, pk (contest_id, salon_id)
contest_entries  id, contest_id, salon_id, user_id, date, qty, note, photos jsonb,
                 status ('pending'|'verified'|'rejected'), verified_by, verified_at, created_at
```

- `item` replaces the old `service` column: it names what is being sold, e.g. "Keratin treatment" or "Shampoo 200ml".
- `days` is a CSV of JS weekdays, `0` Sunday … `6` Saturday, e.g. `5,6,0`; at least one.
- `target_qty` 1–9999, per participant (D5). `points` is the override of D14; `null` means the Applications default.
- `photos` is the same JSON list the record rejections use: `[{key, name, contentType}]`, at most 3.
- `end_date >= start_date`; a contest may not be created to end in the past.
- `contest_salons` with **zero rows means every salon, including ones added later** — the rule of `scope.md` §4.5.
- Checks: `qty between 1 and 50`, `note` at most 200 characters, `kind` in the two values, `status` in the three
  values, `verified_by`/`verified_at` present exactly when `status <> 'pending'`, and whatever D19 requires: at least
  one photo while `photoRequired` is on, a non-empty `note` while `billRequired` is on.
- Indexes: `contest_entries (contest_id, user_id)`, `contest_entries (contest_id, salon_id)`, `contest_entries
  (status)`, `contests (active, end_date)`.

### Who takes part (D3)

Participants are **derived**, never enrolled, exactly as a deep clean session is derived from its schedule:

```
product:  u.active and ((u.role = 'staff' and u.salon_id = s.id) or (u.role = 'manager' and u.id = s.manager_id))
service:  u.active and u.role = 'staff' and u.salon_id = s.id
```

for every salon in the contest's scope. Nobody else may log an entry for it, and a person deactivated by the server's
next request stops appearing. `contest_salons` empty means every live salon.

### Submitting work (D4, D10)

Eligible days, newest first: from `max(start_date, today − 14)` to `min(end_date, today)`, keeping only days whose
weekday is in `days`. A future day is never offered and is refused (`400 DAY_NOT_ELIGIBLE`); so is a non-eligible
weekday, a day outside the range, a salon outside `contest_salons`, a contest that is not live, or a person the
contest's kind does not admit (`403 ROLE_NOT_ELIGIBLE`).

A submission is a quantity, an optional bill number or note, and **a proof photo** (multipart, JPEG/PNG/WebP, at most
10 MB, sniffed, stored through `FILES_DISK` like deep clean's before/after photos, served as a 15-minute signed URL).
Photo and bill are each required or optional per D19. `userId` may be sent only when D18 allows it: otherwise the entry
is always the caller's own and a foreign `userId` is `403 ROLE_NOT_ELIGIBLE`. More than one submission a day is fine
(two bills).

The participant deletes their own submission only while it is `pending`; `verified` and `rejected` are immutable to
them. The admin may always delete a wrong one, which also deletes its proof.

### Verifying (BR-24)

Cluster manager: entries at salons in their cluster. Admin: anywhere. `PATCH /contests/entries/:id/verify` takes
`{ decision: 'verified' | 'rejected' }` and sets `verified_by`/`verified_at` once. `POST /contests/:id/verify-all`
verifies every pending entry of that contest inside the actor's scope and answers how many it changed. The verifier
sees the proof photo before deciding. Rejected entries are excluded from every count, before and after.

### Pockets (BR-25, reshaped by D5)

Per contest, per salon, per participant, per bucket, computed from the non-rejected entries; nothing is stored.

- `period = week`: key is the Monday of the entry's week (`YYYY-MM-DD`); the current week is always present so the
  screen can show an empty progress bar.
- `period = contest`: one pocket keyed `all`.
- Per pocket: `count` (all non-rejected), `verified`, `pending`, `last` (latest entry date of the pocket),
  `achieved` (`count >= target`), `confirmed` (`verified >= target`).
- There is no `earner`: the pocket **is** the person (D5). The prototype's "manager with the highest quantity"
  (`scope.md` BR-25) is dropped.

### Points (BR-26, replaced)

When a pocket turns `confirmed`, `awardContestPoints` writes `coalesce(contests.points, <applications default>)` to
`point_awards` for **that person only**:

| Column | Value |
|---|---|
| `source` | `contest` |
| `source_id`, `source_key` | The contest, and the bucket key (`"2026-12-14"` or `"all"`) |
| `label` | The contest's title and the period, e.g. "Weekend Hair Spa · whole contest" |
| `earned_on` | The pocket's `last` sale day, so a week won late in the month counts in that month |
| `salon_id` | The pocket's salon |

`point_awards_once` is `(source, source_id, source_key, user_id)`, so the person is already in the key and verifying
three then one more never pays twice. Recomputing is safe and is what runs: after each verify and after verify-all, in
the same transaction, every confirmed pocket of that contest is offered to the ledger again.

Nothing is paid while the Applications rule is off and the contest carries no `points`, while the effective points
are 0, or to an admin or HR. **Nothing is ever deleted** (D15).

### The Applications card (D14)

`settings` key `points_contests`, stored as `{on, points, since}` like the other applications — no `rejection`, no
`custom` flag: a contest's own points are the override. `GET`/`PUT /points/applications` gain the `contests` field and
`points` 1–10000. **There is no Contests card on Rewards → Allocation**: that card was removed on 2026-12-18 and the
override is set on the contest itself.

### Contest settings (D18, D19, D20)

One drawer in the Contests page header, admin only, on `GET`/`PUT /contests/settings`. Four `settings` toggles in the
shape of `deepclean_photos_required` (`src/deepclean/settings.ts:6`, `isOn()` as SQL, `'on'`/`'off'`, unset means on):

| Key | Default | Effect when **on** |
|---|---|---|
| `contests_managers_submit` | off | A salon manager may file an entry for a staff member of their own salon |
| `contests_cluster_submit` | off | A cluster manager may file an entry for anyone in their cluster |
| `contests_photo_required` | on | `PROOF_REQUIRED` unless the entry carries at least one image |
| `contests_bill_required` | on | `BILL_REQUIRED` unless `note` is non-empty |

Both submit toggles off is the intended default (everyone files their own work, D4). The two requirement toggles may
both be off; an entry that then carries neither a photo nor a bill is accepted on quantity alone, which is the only
case where that happens. Turning a toggle on never invalidates an existing entry — the check applies when an entry is
filed. Like all `settings`, saving writes `settings_log` (BR-41).

## 3. Backend

### Files

- `src/db/schema/contests.ts`, registered in `src/db/schema/index.ts`.
- `drizzle/0050_contests.sql` (0049 is deep cleans) + `meta/0050_snapshot.json` and `meta/_journal.json`.
- `src/contests/contests.module.ts`, `contests.controller.ts`, `contests.service.ts`, `contests.dto.ts`.
- `src/contests/pockets.ts` — `keyOf(period, date)`, `participantsOf(kind, salon)`, `pocketsFor(entries, target)`,
  `eligibleDays(contest, today)`: pure functions, no database, so the spec is a table of literals.
- `src/contests/settings.ts` — the four keys, `readContestSettings`, `saveContestSettings`, modelled on
  `src/deepclean/settings.ts`.
- `src/points/contests-award.ts` — `awardContestPoints(client, contestId)`; imported by the service only.
- `src/common/codes.ts` — reuse `DAY_NOT_ELIGIBLE`; add `ROLE_NOT_ELIGIBLE`, `PROOF_REQUIRED`, `BILL_REQUIRED`.
- `src/app.module.ts` — register the module.

### Endpoints

| Method | Path | Who | Does |
|---|---|---|---|
| GET | `/contests?view=live\|all` | admin, cluster, manager | Scoped contests with the caller's pockets (admin and cluster: every participant's) |
| GET | `/contests/:id` | same | One contest, its pockets and its entries in scope |
| POST | `/contests` | admin, cluster | Create (cluster: own salons only, at least one) |
| PATCH | `/contests/:id` | creator, admin | Title, kind, item, target, dates, days, points, description, salons |
| POST | `/contests/:id/end` | creator, admin | `active = false` |
| DELETE | `/contests/:id` | creator, admin | Contest and its entries; points already paid stay (D15) |
| POST | `/contests/:id/entries` | admin, cluster, manager, staff (D3 + D18) | `{userId?, date, qty, note?}` + multipart proof |
| DELETE | `/contests/entries/:id` | the author, while pending | Remove it and its proof |
| PATCH | `/contests/entries/:id/verify` | cluster (their cluster), admin | `{decision}` |
| POST | `/contests/:id/verify-all` | cluster, admin | `{ changed }` |
| GET | `/contests/mine?month=` | manager, staff | This month's confirmed and pending points, targets hit, live contests |
| GET | `/contests/settings` | admin | The four toggles of D18/D19 |
| PUT | `/contests/settings` | admin | Save them; `settings_log` |

`@Controller('contests') @Menus('contests') @Roles('admin', 'cluster', 'manager', 'staff')`; every salon touched goes
through `assertSalonAccess`. Editing a contest that already has entries may not move `start_date` past an existing
entry's date, nor drop a salon that has entries. Deleting is allowed whatever the entries' statuses; the awards it
already made are left in the ledger.

### Photo upload

The same shape as `POST /deepclean/:id/photos/:side` (`deepclean.controller.ts:60`): `request.file({ limits: {
fileSize: 10 MB, files: 1 } })`, `FST_REQ_FILE_TOO_LARGE` mapped to `FILE_TOO_LARGE`, `sniffFile` for the real type,
keys under `contests/<contestId>/<entryId>/<uuid>.<ext>`, and `files.signedUrl(key, { expiresIn: '15m', disposition:
'inline' })` when the entry is read.

### Menu

- Remove `contests` from `DISABLED_MENUS` and `LATER` in `frontend/src/lib/menus.ts`; add it to `usualOrder`
  (`cluster` after `checklists`, `manager` next to `checklists`, `staff` next to `reports`). `incentives` and
  `dashboard` stay greyed (D17).
- Backend: nothing to change in `src/permissions/menus.ts`; `contests` is already a `MENUS` key, and staff is a
  `MENU_ROLES` entry that may hold it (`LOCKED_MENUS.staff` locks only `checklists` and `sales:targets`).
- Rewards → Allocation: **no change**. The Contests card was removed on 2026-12-18 (owner); the Applications drawer
  still holds the default, and **Star of the month** stays the only placeholder.

## 4. Frontend

- `routes/_authed/contests.tsx` replaces the `AuthenticatedScreen` placeholder.
- `api/contests.ts` — types and calls above, with `Pocket` and `ContestEntry` exported.
- `modules/contests/`:
  - `contests-page.tsx` — the role switch: the participant view (manager, staff) or the organiser view (admin,
    cluster); paging; `view` toggle.
  - `contest-card.tsx` — title, kind chip (Product / Service), status pill, rule chips (item · target per person per
    week or in total · days · dates · +points).
  - `contest-form.tsx` — the drawer: name, kind, item, target, period, points (blank = the default), dates, weekday
    picker, salon picker (admin only, all unticked = every salon), description.
  - `my-pockets.tsx` — the participant's own bucket cards: progress bar, verified and pending, and the points earned
    badge; the "you are not in this contest" line for a manager on a service contest.
  - `submit-work.tsx` — day picker offering only eligible days, quantity, bill/note, the proof upload, Submit; the
    bill field and the photo upload are required or optional per the settings, and a "for" picker appears only when
    D18 lets the caller file for someone else.
  - `settings-drawer.tsx` — admin: the four toggles of D18/D19, in the shape of
    `modules/deepclean/settings-drawer.tsx` (Drawer + `Switch`, `useLoad`, busy guard, one Save).
  - `my-entries.tsx` — the participant's submissions, statuses, the proof thumbnail, Remove while pending.
  - `verify-queue.tsx` + `verify-dialog.tsx` — pending submissions above the list with the proof photo, Verify /
    Reject, and Verify all.
  - `participant-table.tsx` — organiser view: one row per participant per salon with their target and progress.
  - `contests.spec.tsx` — the day picker's refused days, the Verify all count, the pending-only Remove, the proof
    being required to submit.
- Design notes go into `frontend/design/design.md` (Contests section) once built.

## 5. Tests

- `src/contests/pockets.spec.ts` — week vs contest pockets, Monday boundary and year boundary, rejected excluded, the
  current week's empty pocket, a pocket per person (two people in one salon never share progress).
- `src/contests/participants.spec.ts` — D3: a manager is in a product contest and not in a service one; staff are in
  both; a `manager` entry on a service contest is `ROLE_NOT_ELIGIBLE`; an inactive person drops out.
- `src/contests/eligible.spec.ts` — BR-22: non-eligible weekday, future day, the 14-day edge (today−14 in, today−15
  out), salon not in scope, before `start`, after `end`.
- `src/contests/settings.spec.ts` — defaults with no rows (`managersSubmit`/`clusterSubmit` off, both requirements
  on), each toggle round-trips through `isOn`, and every save writes a `settings_log` row.
- `test/contests.e2e-spec.ts` (type-checks only here, no live Postgres):
  - Submit with a proof → verify → pocket confirmed → exactly one award to that person; verifying again pays nothing;
    a colleague in the same salon earns their own, separately.
  - With `photoRequired` on, a submission with no photo is refused (`PROOF_REQUIRED`); with `billRequired` on, an
    empty note is refused (`BILL_REQUIRED`); turning both off accepts a bare quantity. A 12 MB photo is
    `FILE_TOO_LARGE` whatever the toggles say.
  - `managersSubmit` off: a manager filing for staff is `403`; on: it is accepted, and still refused for a staff
    member of another salon. `clusterSubmit` off: a cluster manager filing for staff is `403`; on: only inside their
    cluster. A manager filing for **themselves** on a service contest is `ROLE_NOT_ELIGIBLE` in every case (D3).
  - Reject changes every count to its before-value and deleting a verified contest leaves every award in place.
  - `period = week` pays once per week achieved; `period = contest` once.
  - Cluster cannot verify outside their cluster (`OUT_OF_SCOPE`); staff cannot verify at all (`FORBIDDEN`).
  - Staff cannot submit for another salon or another person; cannot delete a verified entry; cannot edit a contest.
  - Ending a contest keeps entries and their statuses; `view=live` hides finished ones.
  - Applications off → no award; a contest's own `points` override the default; override 0 → no award.
- Frontend `modules/contests/contests.spec.tsx`.

## 6. Acceptance

- [ ] A staff member submits a sale with a photo, the cluster manager verifies it, and their target confirms with the
      points in their own Points screen, once — and their colleague's target is untouched.
- [ ] A product contest lets the salon manager take part; a service contest refuses them.
- [ ] Admin turns on `managersSubmit` and a salon manager can file for a staff member; turning it back off refuses the
      same request.
- [ ] Admin turns `photoRequired` off and a proof-less entry is accepted; turning it back on refuses it, while the
      entry already filed keeps its status.
- [ ] Rejected submissions change no number anywhere, before and after verification.
- [ ] Verify all touches only pending entries in the actor's scope and says how many it changed.
- [ ] Week and whole-contest modes both pay the documented number of times.
- [ ] A staff member never sees another salon's entries; a cluster manager never verifies outside their cluster.
- [ ] `npm run verify` green in `backend/`; `npx tsc -b && npx vitest run` green in `frontend/`.

## 7. Do not

- No rupees and no `incentives` CSV: that screen is later (D17).
- No stored pocket or bonus totals: they are derived on read, and the ledger is the only record of what was paid.
- No cron that closes contests: status is computed from the dates.
- No un-verify, no editing a quantity after it is submitted, no deleting a verified entry.
- No deleting or reversing an award (D15). Nothing in this module runs a `delete from point_awards`.
- No ranking updates, no push notifications, no per-weekday targets (D16).
- No linking an entry to a `payments` row: a contest submission is a photo plus a free-text bill number.
- No salon-wide target and no `earner`: the pocket is the person (D5).
- No contest participants table: the roster is derived (D3, D13).
- No hard-coded "only the owner may file": that rule is the D18 toggle, so the code reads the setting rather than
  assuming the caller. Never derive eligibility from the toggles either.

## 8. Order of work

1. Migration `0050_contests` + Drizzle schema.
2. `pockets.ts`, `participantsOf`, `eligibleDays` + their specs (pure, no database).
3. Service: create, edit, end, delete, list with pockets.
4. Entries: submit with proof, delete, verify, verify-all.
5. `awardContestPoints` + its e2e cases.
6. Controller, DTOs, module, `/contests/settings` + `settings.ts`, menu un-greying.
7. Frontend: API client, page, cards, form, submit-work, queue, participant table, settings drawer.
8. E2E and frontend specs; `npm run verify`.

## 9. Changes to `scope.md` this plan asks for

| Where | Now | Becomes |
|---|---|---|
| §4.5 / BR-22 | `service text`, `bonus integer not null default 0`, entries on a salon | `kind` (`product`/`service`), `item`, nullable `points`, and entries carry `user_id` + `photos` |
| BR-23 | A manager logs a sale, qty 1–50 | The **participant** submits their own work with the proof the settings ask for; managers take part only in product contests, and may file for staff only when the D18 toggle is on |
| BR-25 | `earner` = the manager with the highest quantity | Dropped: pockets are per person |
| BR-26 | The bonus goes to that manager in a month | Each participant whose own verified total reaches the target, `earned_on` the pocket's last sale day |
| §13, open question 4 | "team targets in addition to per-manager attribution" | Answered: per-participant targets, no team target |
| §9 M7 | Incentives roll-up and `GET /incentives.csv` | Still listed, moved after this build (D17) |
| §7.1 API | no contest settings | Add `GET`/`PUT /contests/settings` for the D18/D19 toggles |

## 10. Open questions

None blocking. The owner answered the three that mattered on 2026-12-18 and they are D18, D19 and D14 above.

| Asked | Answer | Landed as |
|---|---|---|
| Who may submit a contest entry? | "for admin in the settings we can enable cluster manager and salon manager with toggle on" | D18: two toggles, both off by default, so everyone files their own work |
| Is the proof photo required? | "same goes to settings drawer toggle if photo required, bill required" | D19: two toggles, both on by default, one drawer (D20) |
| Where are contest points set? | "like deepclean in rewards application drawer with default points for contest and override by each contest also" | D14: `points_contests` default plus a per-contest override |

Still to confirm before M7 is built: nothing. Open items that do not block the plan are in §11.

## 11. Later

A monthly contest report, rupees beside points, the Incentives roll-up and its CSV, contest figures in the Analytics
screen, ranking updates if they are picked up again, and a proof gallery for the month per salon.

## 12. Prototype coverage

Every element of `V.contests`, `V.mycontests`, `editContest` and the contest helpers in the HTML is accounted for:

| Prototype | Here |
|---|---|
| `V.contests` organiser screen, "New contest", empty state, "Created by … · N salons" | §4 `contests-page.tsx`, `contest-card.tsx` |
| Sales-to-verify table with Verify / Reject per row | §4 `verify-queue.tsx`; gains the proof photo and the participant column |
| "Verify all N" | `POST /contests/:id/verify-all` |
| Edit / End buttons, `canEditContest` | `PATCH`, `POST /end` under D9 |
| Delete inside the edit form | `DELETE /contests/:id` under D15 |
| `ruleChips` (item, target per week or in total, days, dates, +points) | `contest-card.tsx`; "+points" reads points, not rupees |
| Salon table: current period, progress bar, verified, status pill, points earned | `participant-table.tsx`, one row per person instead of per salon |
| `bucketLabel` (the week's eligible days inside the range) | `pockets.ts` `bucketLabel` |
| `V.mycontests` tiles "My points this month" / "Waiting for check" with targets hit | `contests-page.tsx` tiles fed by `GET /contests/mine` |
| Bucket cards: count / target, "N to go", bar, verified · pending, earned badge | `my-pockets.tsx` |
| Day picker from `eligibleDates`, qty 1–50, bill/note, Log sale | `submit-work.tsx`; adds the proof upload || "Sales count only on …" lock message when no day is eligible | same component |
| "My logged sales" fold with statuses and pending-only Remove | `my-entries.tsx` |
| `cStatus`, `isLive`, `daysLabel` | §2 status rules |
| `eligibleDates` 14-day window | §2 "Submitting work" |
| `canVerify` (admin anywhere, cluster in their cluster) | §3 roles, `assertSalonAccess` |
| `buckets` `users` map and `earner` | Replaced by per-person pockets (D5) |
| `bonusFor` month totals | `GET /contests/mine?month=` reading the ledger |
| `pubUpdate`, `latestUpdate`, "Your rank: n of m", ranking update cards | **Not built** (D16) |
| `V.incentives` and `copyCSV` | **Not built** (D17) |
| Rupee `+200 per week achieved` | **Not built**: points only (D1) |

Left to the three questions in §10: who may submit, whether the proof is required, and where the points live.

