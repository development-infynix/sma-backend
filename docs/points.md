# Points

Points reward the people who run the salons. Everyone but admin can earn them. Modules give points;
one ledger records them; Incentives (later) adds them up.

## The ledger

`point_awards`: one row per person per award.

| Column | Meaning |
| --- | --- |
| `user_id`, `salon_id` | Who earned it, at which salon |
| `source` | The module that gave it: `checklist` now, `contest` next |
| `source_id`, `source_key` | What gave it (a checklist award: the salon day and the list) |
| `label` | What people read, for example "Opening checklist" |
| `points` | Copied in when awarded: later changes never rewrite an award |
| `earned_on` | The day it counts for (India date), so the month it falls in |

An award is given once: `(source, source_id, source_key, user_id)` is unique.

## Checklists (first source)

- Admin may give each checklist item points (a whole number, 1 to 1000) or none: Settings → Checklists,
  the award button on the item. A checklist is worth the sum of its items' points.
- A salon day copies each item's points when it starts, as it copies the items (BR-16).
- When the day is finally approved, each list gives the sum of its items' points to every active staff
  member of the salon and to its manager (one award per person per list). Finally approved means:
  admin's approval, or the cluster manager's when admin approval is off. Switching admin approval off
  makes every day waiting for admin final, and gives its points then.
- Nothing before the final approval; a day that is never approved gives nothing.

## Applications (2026-12-18)

Three more ways to earn, each switched on by admin with its own points (1 to 10000); all start off. Stored
in `settings` (`points_checklist_approval`, `points_target_completion`, `points_deep_clean`); no table of their own.

- **Checklist approval** (`source` `approval`): the cluster manager who approved a salon day earns it, at
  the day's final approval. A day never finally approved gives nothing.
  **Rejection points**, switched on inside it (`source` `rejection`): the cluster manager also earns for a
  day they reject, at once, as a rejection is final. Either the rejected day's own points (the sum of its
  items', what each person there would have earned; none if it had none) or a custom number. A day admin
  rejects after the cluster manager approved it gives them nothing. Works only while the approval is on.
- **Target completion** (`source` `target`): whoever reaches their own monthly sales target earns it, once
  a month. Staff and salon managers: the paid payments they recorded at the salon against their role's
  target, as the Team card in Sales shows it. Cluster managers: their salons that have a target, together;
  that award has no salon, so only admin and the cluster manager see it.
  A job settles it every minute for this month and the one before. If a target no longer holds (a payment
  cancelled, a target raised) the points are taken back. Months before it was switched on never earn.
- **Deep clean** (`deepClean`): the points each completed deep clean event gives. `custom`: each event
  has its own points, set by whoever creates it, and the rule's are not used (kept for when it is switched off). **Settings only for now:** the Deep
  clean module is not built, so nothing awards them yet. It should read `readApplications`.

Switching one off stops new points; points already given stay. New points apply to later awards only.

## Reading

`GET /points/mine?month=YYYY-MM` (default this month): the caller's total and each award, newest first.
Cluster, manager, staff and HR; admin earns none. The sidebar's account card shows this month's total.

## Rewards screen (2026-12-18)

Its own screen (`/rewards`), separate from Incentives. The ledger is the only source: nothing on the
screen keeps its own totals. It is not a permission: admin, cluster managers, salon managers and staff
have it (staff only while they have some menu); HR does not, as HR earns nothing yet.

- **My points** (not admin): the month's total, what gave it, and every award by day.
- **Analytics** (admin, cluster manager, salon manager): the month at the reader's salons as figures and
  charts: points given (against the month before, up to the same day while the month is running);
  points waiting (submitted salon days without their final approval, and with whom they are); points missed (days
  rejected, started but not submitted, or not approved in time; a day nobody opened has no record, so is not
  counted); people with no points. Then points by salon (a donut, with each salon's points a person), by what
  gave them, and the top five. (`days` is still returned; no screen shows it since 2026-12-18.)
- **Allocation** (everyone with the screen): five cards, one per way to earn or use points: Checklists,
  Applications, Contests, Points to stars, Star of the month. Checklists opens the
  item points as set now; there admin's pencil on a checklist edits its name, items and points in one save (`PUT /checklists`), and Add checklist makes one.
  Applications opens the three above. The other three are placeholders.

One person's points are in Settings, the user drawer's **Points** tab: every award, this month first, then any month or all (100 at a time).
Staff never see other people's points.

| Endpoint | Who | Gives |
| --- | --- | --- |
| `GET /points/insights?month=` | admin, cluster, manager | The Analytics tab's figures, at the reader's salons only |
| `GET /points/people/:userId?month=&page=` | admin, cluster, manager | That person's awards, 100 a page, every month unless one is given. Admin: anyone; others: at the reader's salons (`OUT_OF_SCOPE` otherwise) |
| `GET /points/rules` | admin, cluster, manager, staff | Each checklist with its items' points, and the applications |
| `PUT /points/applications` | admin | Every application: on or off, and points (`deepClean` may be left out: unchanged) |
