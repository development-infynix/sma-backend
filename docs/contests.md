# Contests (2026-12-19)

A contest is a target for one product or service. Each person reaches it on their own, with work that was
checked, and earns points. It never pays money, and it does not count in Incentives.

## Who does what

| Who | What |
| --- | --- |
| Admin | Hosts: creates for every salon or some; edits, ends and deletes any, and removes participants; checks any work; the settings |
| Cluster manager with the Contests menu | Checks work from their salons. Hosts for their own salons once admin allows it |
| Salon manager with the menu | Takes part in product contests only. Hosts for their own salon once admin allows it, without checking the work |
| Staff with the menu | Take part in product and service contests |

Cluster and salon managers edit, end and delete, and remove participants from, only what they created, also after hosting is switched off for them. A
salon manager sees everyone's progress and work in a contest they host.

Who may join follows the contest's `kind` and salons: the active staff, and for a product contest the salon's manager too. `contest_salons` with no rows means every salon, ones added later too.

## Participating

- People join themselves (`contest_participants`), from when the contest is created until its last day to participate
  (`join_by`, set by the host, on or before the end date). Work before they joined counts, within the rules below.
- Everyone who can open the contest sees who joined and their progress. Photos and bill numbers stay with the person,
  the host and whoever checks the work.
- They can leave until they submit work. After that only the host can remove them.
- Someone the host removed cannot join again; the host can add them back, also after the last day. Meanwhile their work is
  kept, but is not shown, checked or counted. Points already given stay.

## The target

`target_qty` for each person, over the whole contest. A contest has a start and an end date, and every day between
them counts.

A person's progress (`src/contests/progress.ts`) is worked out on read: waiting and verified work together show it, and
only verified work reaches the target for points.

## Product image

Optional, one for each product contest (`contests.image`; JPEG, PNG or WebP, 10 MB), shown on its card and in its details.
Changing the contest to a service removes it.

## Submitting work

- A day, a quantity (1 to 50), a bill number or note, and up to 3 photos (JPEG, PNG or WebP, 10 MB each).
- For today or up to 14 days back, while the contest is live (`DAY_NOT_ELIGIBLE` otherwise).
- Everyone submits their own work only; nobody can submit for someone else.
- It can be removed while it waits: by whoever sent it in, or admin. Admin can also remove a rejected one. A
  verified one stays.

## Checking

Once, by the salon's cluster manager or admin: verified or rejected, for good. "Verify all" takes every one waiting at
the caller's salons. Work from an ended or finished contest can still be checked.

## Points

Given when verified work reaches the target, once (`source` `contest`, `source_id` the contest,
`source_key` `all`, `earned_on` the last day sold). The contest's own points (0: none), or the
default in Rewards, Applications (`settings` `points_contests`), which gives nothing while off nor for months before it
was switched on. Points stay when the contest is changed or deleted.

They are offered after each check and after an edit, as a lower target may already be reached. A contest that is
given points later pays those who had already reached it at the next of these.

## Settings (admin, the gear)

| Setting | `settings` key | Until saved |
| --- | --- | --- |
| Cluster managers can host | `contests_cluster_host` | off |
| Salon managers can host | `contests_managers_host` | off |
| Photo required | `contests_photo_required` | on |
| Bill number or note required | `contests_bill_required` | on |

A change is in the activity log. Work already submitted stays as it is.

## Editing

Once someone joined: product or service stays, and so does their salon. Once work is in, the dates must include it.
An ended contest cannot be edited.

## Endpoints (`/contests`)

`GET /` (`view` `live` or `all`), `GET /mine`, `GET|PUT /settings`, `GET /:id`, `POST /`, `PATCH /:id` (the whole
contest), `POST|DELETE /:id/image`
(multipart `file`), `POST /:id/end`, `DELETE /:id`, `POST|DELETE /:id/join`, `POST|DELETE /:id/participants/:userId` (add back, remove), `POST /:id/entries` (multipart: `date`, `qty`, `note`, `photo`),
`POST /:id/verify-all`, `PATCH /entries/:id/verify`, `DELETE /entries/:id`.
