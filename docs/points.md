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
  admin's approval, or the cluster manager's when admin approval is off.
- Nothing before the final approval; a day that is never approved gives nothing.

## Reading

`GET /points/mine?month=YYYY-MM` (default this month): the caller's total and each award, newest first.
Cluster, manager, staff and HR; admin earns none. The sidebar's account card shows this month's total.

## Rewards screen (2026-12-18)

Its own screen (`/rewards`), separate from Incentives. The ledger is the only source: nothing on the
screen keeps its own totals. It is not a permission: admin, cluster managers, salon managers and staff
have it (staff only while they have some menu); HR does not, as HR earns nothing yet.

- **My points** (not admin): the month's total, what gave it, and every award by day.
- **People** (admin, cluster manager, salon manager): the month at the reader's salons as figures and
  charts: points given (against the month before, up to the same day while the month is running), people
  earning, average per person, best day; points by day, by salon, by what gave them, and the top five.
- **Allocation** (everyone with the screen): six cards, one per way to earn or use points: Checklists,
  Cross verifications, Contests, Deep clean, Points to stars, Star of the month. Checklists opens the
  item points as set now; there admin's pencil on a checklist edits its name, items and points in one save (`PUT /checklists`), and Add checklist makes one. The other five are placeholders.

One person's points are in Settings, the user drawer's **Points** tab: every award, this month first, then any month or all (100 at a time).
Staff never see other people's points.

| Endpoint | Who | Gives |
| --- | --- | --- |
| `GET /points/insights?month=` | admin, cluster, manager | The People tab's figures, at the reader's salons only |
| `GET /points/people/:userId?month=&page=` | admin, cluster, manager | That person's awards, 100 a page, every month unless one is given. Admin: anyone; others: at the reader's salons (`OUT_OF_SCOPE` otherwise) |
| `GET /points/rules` | admin, cluster, manager, staff | Each checklist with its items' points |
