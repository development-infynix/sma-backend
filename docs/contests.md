# Contests (2026-12-19)

A contest is a target for one product or service. Each person reaches it on their own, with work that was
checked, and earns points. It never pays money, and it does not count in Incentives.

## Who does what

| Who | What |
| --- | --- |
| Admin | Creates for every salon or some; edits, ends and deletes any; checks any work; the settings |
| Cluster manager with the Contests menu | Creates for their own salons (at least one); edits, ends and deletes only what they created; checks work from their salons |
| Salon manager with the menu | Takes part in product contests only |
| Staff with the menu | Take part in product and service contests |

Nobody enrols. Who takes part is worked out from the contest's `kind` and salons: the active staff, and for a
product contest the salon's manager too. `contest_salons` with no rows means every salon, ones added later too.

## The target

`target_qty` for each person, either once over the whole contest (`period` `contest`) or again each week from
Monday (`week`). Only its weekdays (`days`) between its dates count.

A person's count in a period is a pocket (`src/contests/pockets.ts`), worked out on read: waiting and verified work
together show the progress, and only verified work reaches the target for points.

## Submitting work

- A day, a quantity (1 to 50), a bill number or note, and up to 3 photos (JPEG, PNG or WebP, 10 MB each).
- For today or up to 14 days back, while the contest is live (`DAY_NOT_ELIGIBLE` otherwise).
- It can be removed while it waits: by whoever it is for, whoever sent it in, or admin. Admin can also remove a rejected one. A
  verified one stays.

## Checking

Once, by the salon's cluster manager or admin: verified or rejected, for good. "Verify all" takes every one waiting at
the caller's salons. Work from an ended or finished contest can still be checked.

## Points

Given when verified work reaches the target, once for each period (`source` `contest`, `source_id` the contest,
`source_key` the week's Monday or `all`, `earned_on` the last day sold). The contest's own points (0: none), or the
default in Rewards, Applications (`settings` `points_contests`), which gives nothing while off nor for months before it
was switched on. Points stay when the contest is changed or deleted.

They are offered after each check and after an edit, as a lower target may already be reached. A contest that is
given points later pays those who had already reached it at the next of these.

## Settings (admin, the gear)

| Setting | `settings` key | Until saved |
| --- | --- | --- |
| Salon managers submit for their staff | `contests_managers_submit` | off |
| Cluster managers submit for their salons | `contests_cluster_submit` | off |
| Photo required | `contests_photo_required` | on |
| Bill number or note required | `contests_bill_required` | on |

A change is in the activity log. Work already submitted stays as it is.

## Editing

Once work is in: product or service and the period stay, the dates must include the work, and its salons must stay.
An ended contest cannot be edited.

## Endpoints (`/contests`)

`GET /` (`view` `live` or `all`), `GET /mine`, `GET|PUT /settings`, `GET /:id`, `POST /`, `PATCH /:id` (the whole
contest), `POST /:id/end`, `DELETE /:id`, `POST /:id/entries` (multipart: `date`, `qty`, `note`, `userId`, `photo`),
`POST /:id/verify-all`, `PATCH /entries/:id/verify`, `DELETE /entries/:id`.
