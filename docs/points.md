# Points

Points reward the people who run the salons. Everyone but admin can earn them. Modules give points;
one ledger records them, and Rewards shows them. There is no Incentives screen (dropped 2026-12-19).

## The ledger

`point_awards`: one row per person per award.

| Column | Meaning |
| --- | --- |
| `user_id`, `salon_id` | Who earned it, at which salon |
| `source` | The module that gave it: `checklist`, `approval`, `rejection`, `target`, `deepclean` or `contest` |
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
  It settles for this month and the one before within seconds of a payment or a target change, and every
  half hour as a safety net. If a target no longer holds (a payment
  cancelled, a target raised) the points are taken back. Months before it was switched on never earn.
- **Deep clean** (`deepClean`, `source` `deepclean`): the salon's active staff and its manager earn it for each deep
  clean, at its final approval (deep-clean.md). The points are the default, always needed while it is on. `custom`:
  whoever creates a deep clean chooses, its own points or the default.
- **Contests** (`contests`, `source` `contest`): each person who completes all of a contest's tasks, verified, once
  (contests.md). This is the default; a contest may have its own points, also while this is off.

Switching one off stops new points; points already given stay. New points apply to later awards only.

## Points to stars (2026-12-18)

Admin sets how many points make a star (`settings`, `points_stars`; none set, no stars) and, optionally, how many
stars are a hike. Everyone who earns points collects stars; nobody spends them.

- All points ever earned count. `point_stars` has a row for each star with the points it took; progress to the
  next star is the points earned less those. Stars follow the points within seconds (a half-hourly sweep is
  the safety net), and saving the rule gives those already due.
- **Changing the points for a star never touches the stars already earned**: only the next ones. Lowering it may give
  stars at once (the screen asks first).
- Points taken back later (a sales target no longer reached) do not take a star back; the next one takes longer.
- The hike is a milestone to show (3 of 10 stars); the app does nothing when it is reached.

## Reading

`GET /points/mine?month=YYYY-MM` (default this month): the caller's total and each award, newest first.
Cluster, manager, staff and HR; admin earns none. The sidebar's account card shows this month's total.

## Rewards screen (2026-12-18)

Its own screen (`/rewards`). The ledger is the only source: nothing on the
screen keeps its own totals. It is not a permission: admin, cluster managers, salon managers and staff
have it (staff only while they have some menu); HR does not, as HR earns nothing yet.

- **My points** (not admin): the month's total, what gave it, and every award by day.
- **Analytics**: removed 2026-12-18, until its figures and charts are decided. `GET /points/insights` still
  returns the earlier ones; no screen reads it.
- **Allocation** (everyone with the screen): three cards, one per way to earn or use points: Checklists,
  Applications, Points to stars. Checklists opens the
  item points as set now; there admin's pencil on a checklist edits its name, items and points in one save (`PUT /checklists`), and Add checklist makes one.
  Applications opens the four above, and so does Contests. Points to stars opens a drawer: **Settings** (admin) and **Progress**, each
  person's way to the next star and the stars they have. The Star of the month card was removed on 2026-12-18 (owner).

One person's points are in Settings, the user drawer's **Points** tab: every award, this month first, then any month or all (100 at a time).
Staff never see other people's points.

| Endpoint | Who | Gives |
| --- | --- | --- |
| `GET /points/insights?month=` | admin, cluster, manager | The month's figures (no screen reads them now), at the reader's salons only |
| `GET /points/people/:userId?month=&page=` | admin, cluster, manager | That person's awards, 100 a page, every month unless one is given. Admin: anyone; others: at the reader's salons (`OUT_OF_SCOPE` otherwise) |
| `GET /points/rules` | admin, cluster, manager, staff | Each checklist with its items' points, and the applications |
| `GET /points/stars?q=` | admin, cluster, manager, staff | The rule, and each person's progress and stars. Admin: everyone; managers: their salons' people and themselves; staff: themselves. `q`: only names or salons with it |
| `PUT /points/stars` | admin | `{points, hike: {on, stars}}`; answers as the GET |
| `PUT /points/applications` | admin | Every application: on or off, and points (`deepClean` may be left out: unchanged) |
